import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, net, Notification, powerMonitor, protocol, session, shell } from "electron";
import fs from "node:fs";
import { isIP } from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { CHANNEL, IDENTITY } from "../shared/channel.ts";
import { desktopFlowRunUrl } from "../shared/desktop-flow.ts";
import { INTERACTIVE_FRAME_CSP, isInteractiveFramePath } from "../shared/interactive.ts";
import type { AppNotification, AppTarget, HostOp, TrayState } from "../shared/host.ts";
import { SCHEDULER_FLAG } from "../shared/os-scheduler.ts";
import { BackgroundLauncher } from "./background-launcher.ts";
import { explorerArguments, forwardedExplorerArguments } from "./explorer-arguments.ts";
import { ExplorerLink } from "./explorer-link.ts";
import { createTray } from "./tray.ts";
import { desktopStatus, describeStatus, windowsOverlay } from "./windows-status.ts";
import { startCore, type CoreProcess } from "./core-process.ts";
import { loadSignInPage } from "./sign-in-load.ts";
import { inspectSignInPage, keepSessionCookies } from "./sign-in-session.ts";
import { updateCheck, updateDownload, updateInstall } from "./updater.ts";
import { askMailCredential, mailPromptAvailable } from "./mail-credential.ts";
import { knownAppIcon } from "./app-icons.ts";
import { keepWindowState, loadWindowState } from "./window-state.ts";

/**
 * Phaethon's desktop shell. It owns windows and native dialogs, serves the UI
 * from app://phaethon with a strict CSP, and runs the Node core as a child.
 * Everything else (files, keys, agents) lives in the core.
 */

const SCHEME = "app";
const APP_ORIGIN = `${SCHEME}://phaethon`;
const devUrl = process.env.PHAETHON_DEV_URL;
const captureTo = process.env.PHAETHON_CAPTURE;

protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true } }]);

// Chromium keeps its cookie key in a "Phaethon Safe Storage" keychain entry that only the signature
// that wrote it may read. Builds are signed ad hoc, so every update asked for the login password.
// Sign-in cookies are copied to the core's own keychain entry, so the browser profile can do without.
if (process.platform === "darwin") app.commandLine.appendSwitch("use-mock-keychain");

// A <link rel="dns-prefetch"> looks a name up without any request a content policy could refuse, so a
// page could pass data out in the name. Nothing here needs the head start: the app's pages load from
// the app itself, and an interactive figure (src/shared/interactive.ts) must reach nothing at all.
app.commandLine.appendSwitch("blink-settings", "dnsPrefetchingEnabled=false");

// A dev build installs beside the release: its own name, so its own userData (browser profile,
// window state) and single-instance lock. electron-builder.dev.yml names the packaged app the same.
if (CHANNEL === "dev") {
  app.setName(IDENTITY.productName);
  app.setPath("userData", path.join(app.getPath("appData"), IDENTITY.productName));
}

// Match the Start menu shortcut so Windows routes native notifications to the right channel.
if (process.platform === "win32" && app.isPackaged) app.setAppUserModelId(IDENTITY.appIdentifier);

// Headless capture (scripts/capture.mjs) renders offscreen, skips the single-instance lock and uses
// a throwaway browser profile, so a capture never reads or leaves state in the app's real one.
if (captureTo) app.setPath("userData", process.env.PHAETHON_CAPTURE_PROFILE || fs.mkdtempSync(path.join(os.tmpdir(), "phaethon-capture-")));
const scheduledLaunch = process.argv.includes(SCHEDULER_FLAG);
const initialExplorerSelection = process.platform === "win32" ? explorerArguments(process.argv) : undefined;
const launcher = new BackgroundLauncher(() => app.getPath("userData"), app.isPackaged && !captureTo);
const explorer = new ExplorerLink(app.isPackaged && !captureTo);
const hasSingleInstanceLock = Boolean(captureTo) || app.requestSingleInstanceLock({ scheduledLaunch, explorerSelection: initialExplorerSelection ?? null });
if (!hasSingleInstanceLock) {
  app.quit();
}

const distDir = path.join(__dirname, "..");
const webRoot = path.join(distDir, "web");
let core: CoreProcess | undefined;
let queuedExplorerSelection: NonNullable<ReturnType<typeof explorerArguments>> | undefined;
let mainWindow: BrowserWindow | undefined;
const signInWindows = new Map<number, BrowserWindow>();
let quitting = false;
/** The menu-bar icon and what the core last said it should show (and how Phaethon runs in the background). */
let tray: ReturnType<typeof createTray> | undefined;
let trayState: TrayState | undefined;
/** Notifications on screen, kept so their click handler isn't collected. */
const shownNotes = new Set<Notification>();
/** Started at login: no window until asked for. */
// macOS says whether it launched the app at login; Windows and Linux pass the flag set below.
const startHidden = () => scheduledLaunch || process.argv.includes("--hidden") || (process.platform === "darwin" && app.getLoginItemSettings().wasOpenedAtLogin);
const keepRunning = () => (trayState?.keepRunning ?? true) && !captureTo && !!tray;

function csp(): string {
  return [
    "default-src 'self'",
    "connect-src 'self'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "font-src 'self' data:",
    "style-src 'self' 'unsafe-inline'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "worker-src 'self' blob:",
    "frame-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}

function serveApp(): void {
  protocol.handle(SCHEME, async (request) => {
    const url = new URL(request.url);
    const root = path.resolve(webRoot);
    let pathname: string;
    try {
      pathname = decodeURIComponent(url.pathname);
      if (pathname.includes("\0")) throw new Error("Invalid path");
    } catch { return new Response("Bad request", { status: 400 }); }
    let file = path.resolve(root, "." + pathname);
    if (file !== root && !file.startsWith(root + path.sep)) return new Response("Forbidden", { status: 403 });
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(root, "index.html");
    const response = await net.fetch(pathToFileURL(file).toString());
    const headers = new Headers(response.headers);
    // An interactive figure's frame gets its own policy in place of the app's (no network at all, an opaque origin).
    headers.set("Content-Security-Policy", isInteractiveFramePath(pathname) ? INTERACTIVE_FRAME_CSP : csp());
    headers.set("X-Content-Type-Options", "nosniff");
    return new Response(response.body, { status: response.status, headers });
  });
}

function isSafeExternal(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" || u.protocol === "mailto:";
  } catch {
    return false;
  }
}

function hardenContents(window: BrowserWindow, allowedOrigin: string): void {
  const allowed = new URL(allowedOrigin);
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternal(url)) void shell.openExternal(url).catch(() => {});
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event, url) => {
    let permitted = false;
    try {
      const target = new URL(url);
      // Node's URL.origin is "null" for our registered app:// scheme.
      permitted = target.protocol === allowed.protocol && target.host === allowed.host;
    } catch {
      // Not a URL: never navigate to it.
    }
    if (!permitted) {
      event.preventDefault();
      if (isSafeExternal(url)) void shell.openExternal(url).catch(() => {});
    }
  });
  // A frame inside the page (an interactive figure runs whatever a model wrote) may only ever load the
  // app's own documents: it can't be sent to a web address carrying what it was shown. The page's
  // frame-src says the same; this holds in development too, where the page has no policy.
  window.webContents.on("will-frame-navigate", (event) => {
    if (event.isMainFrame) return;
    let permitted = false;
    try {
      const target = new URL(event.url);
      permitted = (target.protocol === allowed.protocol && target.host === allowed.host) || event.url === "about:blank" || event.url === "about:srcdoc";
    } catch {
      // Not a URL: never navigate to it.
    }
    if (!permitted) event.preventDefault();
  });
  window.webContents.on("will-attach-webview", (event) => event.preventDefault());
  // WebRTC opens sockets no content policy governs. With this it may only go through the session's
  // proxy, and closeAppNetwork gives the app's session one that leads nowhere.
  window.webContents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
}

/**
 * The app's own pages are served by the app (or by Vite on this computer in development) and reach the
 * core over a port, never the network; everything that does go out goes from the core or from the
 * sign-in and web-reading windows, which have sessions of their own. So this session's traffic is sent
 * to a proxy that isn't there: whatever a page or a figure inside it tries beyond its content policy
 * (WebRTC, a request a policy missed) has nowhere to go. In development this computer's own addresses
 * stay reachable, for Vite. One thing Chromium itself fetches with this session is kept: the spelling
 * dictionary for the message box, which Linux (and Windows, for a language it has none for) downloads
 * from Google's file servers. Nothing a figure could send there reaches anyone.
 */
const SPELLING_DICTIONARIES = "*.gvt1.com";
async function closeAppNetwork(): Promise<void> {
  await session.defaultSession.setProxy({
    mode: "fixed_servers",
    proxyRules: "http://127.0.0.1:9",
    proxyBypassRules: devUrl ? SPELLING_DICTIONARIES : `<-loopback>;${SPELLING_DICTIONARIES}`,
  });
}

let recording = false;
function protectRecording(event: Electron.Event) {
  if (!recording || !mainWindow) return false;
  event.preventDefault();
  bringBack();
  dialog.showMessageBoxSync(mainWindow, { type: "info", message: "Finish your recording first", detail: "Finish recording or dictating before closing Phaethon." });
  return true;
}

let microphone: { id: string; contents: number; expires: number } | undefined;

function mayCapture(contents: Electron.WebContents | null, url: string, mainFrame: boolean): boolean {
  if (!mainFrame || !contents || contents !== mainWindow?.webContents || !microphone || microphone.contents !== contents.id || microphone.expires <= Date.now()) return false;
  try {
    const allowed = new URL(devUrl ?? APP_ORIGIN);
    const page = new URL(url);
    return page.protocol === allowed.protocol && page.host === allowed.host && !page.username && !page.password;
  } catch { return false; }
}

/** The main composer can request audio under a short grant created by the core. Sign-in partitions get no media permissions. */
function lockPermissions(target: Electron.Session, allowed: ReadonlySet<string>, appSession = false): void {
  target.setPermissionRequestHandler((wc, permission, callback, details) => {
    if (permission !== "media") return callback(allowed.has(permission));
    callback(appSession && "mediaTypes" in details && details.mediaTypes?.length === 1 && details.mediaTypes[0] === "audio" && mayCapture(wc, details.requestingUrl, details.isMainFrame));
  });
  target.setPermissionCheckHandler((wc, permission, origin, details) => permission === "media"
    ? appSession && details.mediaType === "audio" && mayCapture(wc, origin, details.isMainFrame) : allowed.has(permission));
  target.setDevicePermissionHandler(() => false);
}
const APP_PERMISSIONS = new Set(["clipboard-sanitized-write", "fullscreen"]);
const NO_PERMISSIONS = new Set<string>();
const WEB_RENDER_PARTITION = "phaethon-web-ephemeral";
let webRenderSessionReady = false;

function isPrivateIpLiteral(raw: string): boolean {
  const host = raw.toLowerCase().replace(/^\[|\]$/g, "").split("%")[0] ?? "";
  if (isIP(host) === 4) {
    const [a, b, c] = host.split(".").map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b! >= 64 && b! <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b! >= 16 && b! <= 31) ||
      (a === 192 && b === 0 && (c === 0 || c === 2)) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19)) ||
      (a === 198 && b === 51 && c === 100) ||
      (a === 203 && b === 0 && c === 113) ||
      a! >= 224
    );
  }
  if (isIP(host) === 6) {
    if (host === "::" || host === "::1") return true;
    if (host.startsWith("::ffff:")) {
      const tail = host.slice("::ffff:".length);
      return isIP(tail) === 4 ? isPrivateIpLiteral(tail) : true;
    }
    return /^f[c-f]/i.test(host) || /^fe[89ab]/i.test(host) || /^2001:0?db8:/i.test(host);
  }
  return false;
}

function isPublicRenderUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password) return false;
    const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
    if (!h) return false;
    const allowLoopback = process.env.PHAETHON_TEST === "1" && process.env.PHAETHON_WEB_ALLOW_LOOPBACK === "1";
    if (allowLoopback && (h === "localhost" || h.endsWith(".localhost") || h === "127.0.0.1" || h === "::1")) return true;
    if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || h.endsWith(".localdomain") || h.endsWith(".arpa")) {
      return false;
    }
    if (isIP(h)) return !isPrivateIpLiteral(h);
    return true;
  } catch {
    return false;
  }
}

function ensureWebRenderSession(): Electron.Session {
  const s = session.fromPartition(WEB_RENDER_PARTITION);
  if (!webRenderSessionReady) {
    webRenderSessionReady = true;
    lockPermissions(s, NO_PERMISSIONS);
    s.on("will-download", (event) => event.preventDefault());
  }
  return s;
}

async function renderPublicWebPage(rawUrl: string, timeoutMs?: number): Promise<{ url: string; title: string; text: string; links: { text: string; url: string }[] }> {
  if (!isPublicRenderUrl(rawUrl)) throw new Error("Only public http:// and https:// URLs can be rendered.");
  const webSession = ensureWebRenderSession();
  const limitMs = Math.min(15_000, Math.max(2_000, typeof timeoutMs === "number" && Number.isFinite(timeoutMs) ? timeoutMs : 10_000));
  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 900,
    webPreferences: {
      partition: WEB_RENDER_PARTITION,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      images: false,
      spellcheck: false,
    },
  });
  const contents = win.webContents;
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-attach-webview", (event) => event.preventDefault());
  contents.on("will-navigate", (event, nextUrl) => {
    if (!isPublicRenderUrl(nextUrl)) event.preventDefault();
  });
  contents.on("will-redirect", (event, nextUrl) => {
    if (!isPublicRenderUrl(nextUrl)) event.preventDefault();
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const loaded = new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        contents.removeListener("did-finish-load", onDone);
        contents.removeListener("did-fail-load", onFail);
      };
      const onDone = () => {
        cleanup();
        resolve();
      };
      const onFail = (_e: unknown, _code: number, desc: string, _u: string, isMainFrame: boolean) => {
        if (isMainFrame && desc !== "ERR_ABORTED") {
          cleanup();
          reject(new Error(desc || "Failed to load page."));
        }
      };
      contents.once("did-finish-load", onDone);
      contents.on("did-fail-load", onFail);
      timer = setTimeout(() => {
        cleanup();
        resolve();
      }, Math.max(1500, limitMs - 800));
    });
    loaded.catch(() => {});
    await win.loadURL(rawUrl).catch((err) => {
      if ((err as { code?: string })?.code !== "ERR_ABORTED") throw err;
    });
    await loaded;
    // Give client-side SPA frameworks a brief settle window after load.
    await new Promise((r) => setTimeout(r, 600));
    if (win.isDestroyed()) throw new Error("Render window closed.");

    const data = await contents.executeJavaScript(`(() => {
      try {
        const cloneRoot = (document.querySelector('main, article') || document.body || document.documentElement).cloneNode(true);
        cloneRoot.querySelectorAll('script, style, noscript, svg, template, iframe').forEach((n) => n.remove());
        const text = (cloneRoot.innerText || cloneRoot.textContent || '').replace(/\\r\\n/g, '\\n').replace(/\\n{3,}/g, '\\n\\n').trim();
        const links = [];
        const seen = new Set();
        const cur = new URL(window.location.href);
        cur.hash = '';
        for (const a of document.querySelectorAll('a[href]')) {
          if (links.length >= 40) break;
          const href = a.getAttribute('href') || '';
          if (!href || href.startsWith('#')) continue;
          let u;
          try { u = new URL(href, window.location.href); } catch { continue; }
          if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
          u.hash = '';
          const str = u.toString();
          if (str === cur.toString() || seen.has(str)) continue;
          const label = (a.innerText || a.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 120);
          if (!label) continue;
          seen.add(str);
          links.push({ text: label, url: str });
        }
        return { url: window.location.href, title: String(document.title || ''), text, links };
      } catch {
        return null;
      }
    })()`);
    if (!data || typeof data !== "object") throw new Error("Could not extract rendered page content.");
    return data as { url: string; title: string; text: string; links: { text: string; url: string }[] };
  } finally {
    clearTimeout(timer);
    if (!win.isDestroyed()) win.destroy();
    await webSession.clearStorageData().catch(() => {});
  }
}

/**
 * The system's own menu for text: right-click in a field (spelling fixes,
 * cut, copy, paste, select all) or on selected text (copy, select all). The
 * page's own menus (messages, files, code) call preventDefault, so this only
 * appears where the page has none.
 */
function textMenuTemplate(contents: Electron.WebContents, p: Electron.ContextMenuParams): Electron.MenuItemConstructorOptions[] {
  const items: Electron.MenuItemConstructorOptions[] = [];
  if (p.isEditable && p.misspelledWord) {
    for (const word of p.dictionarySuggestions.slice(0, 5)) items.push({ label: word, click: () => contents.replaceMisspelling(word) });
    if (!p.dictionarySuggestions.length) items.push({ label: "No suggestions", enabled: false });
    items.push({ label: "Add to dictionary", click: () => contents.session.addWordToSpellCheckerDictionary(p.misspelledWord) });
    items.push({ type: "separator" });
  }
  if (p.isEditable) {
    items.push({ role: "cut", enabled: p.editFlags.canCut }, { role: "copy", enabled: p.editFlags.canCopy }, { role: "paste", enabled: p.editFlags.canPaste });
    items.push({ type: "separator" }, { role: "selectAll", enabled: p.editFlags.canSelectAll });
  } else if (p.selectionText.trim()) {
    items.push({ role: "copy" }, { type: "separator" }, { role: "selectAll" });
  }
  return items;
}

function textContextMenu(window: BrowserWindow): void {
  window.webContents.on("context-menu", (_event, params) => {
    const template = textMenuTemplate(window.webContents, params);
    if (template.length) Menu.buildFromTemplate(template).popup({ window });
  });
}

/**
 * electron-updater replaces the app only when its installer left app-update.yml
 * in the resources. A dev build has none, and neither has a release packaged
 * with `electron-builder --dir`: offering those an update only failed at install.
 */
function canSelfUpdate(): boolean {
  return app.isPackaged && CHANNEL === "release" && fs.existsSync(path.join(process.resourcesPath, "app-update.yml"));
}

function createMainWindow(): BrowserWindow {
  const min = { width: 380, height: 480 };
  const saved = captureTo ? null : loadWindowState(min);
  const window = new BrowserWindow({
    width: 1240,
    height: 820,
    ...saved?.bounds,
    minWidth: min.width,
    minHeight: min.height,
    title: IDENTITY.productName,
    // Hidden until the first paint, then shown by ready-to-show. Don't set
    // paintWhenInitiallyHidden: false; Electron never fires ready-to-show then,
    // and the window stays hidden for good.
    show: false,
    // The web --background colour (src/web/src/index.css), so the first frame matches.
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#1a1a1a" : "#ffffff",
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
    // The buttons are 14 px across: y = 24 - 7 centres them on the title bar's line (--titlebar-line,
    // 24 px down the 40 px bar), and x is the same 17 px from the window's left edge, as macOS does in a
    // toolbar window. The web side leaves 17 + 54 + 17 px for them (--traffic-light-inset in src/web/src/index.css).
    ...(process.platform === "darwin" ? { trafficLightPosition: { x: 17, y: 17 } } : {}),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: true,
      offscreen: Boolean(captureTo),
    },
  });
  const origin = devUrl ? new URL(devUrl).origin : APP_ORIGIN;
  hardenContents(window, origin);
  textContextMenu(window);
  if (!captureTo) keepWindowState(window);
  // The page's <title> would replace the app's name, which is Phaethon Dev in a dev build.
  window.on("page-title-updated", (event) => event.preventDefault());
  window.once("ready-to-show", () => {
    if (captureTo) return;
    if (saved?.maximized) window.maximize();
    window.show();
  });
  void window.loadURL(devUrl ?? `${APP_ORIGIN}/index.html`);
  return window;
}

async function capture(window: BrowserWindow): Promise<void> {
  const [w, h] = (process.env.PHAETHON_CAPTURE_SIZE ?? "1280x800").split("x").map(Number);
  window.setContentSize(w || 1280, h || 800);
  window.webContents.setFrameRate(30);
  await new Promise<void>((resolve) => window.webContents.once("did-finish-load", () => resolve()));
  // PHAETHON_CAPTURE_SKIP_SETUP=1: capture the app itself rather than first-run setup (and PHAETHON_CAPTURE_THEME=dark|light).
  if (process.env.PHAETHON_CAPTURE_SKIP_SETUP === "1" || process.env.PHAETHON_CAPTURE_THEME) {
    const theme = process.env.PHAETHON_CAPTURE_THEME === "dark" ? "dark" : process.env.PHAETHON_CAPTURE_THEME === "light" ? "light" : null;
    await window.webContents.executeJavaScript(
      `${process.env.PHAETHON_CAPTURE_SKIP_SETUP === "1" ? 'localStorage.setItem("phaethon.onboarded","1");' : ""}${theme ? `localStorage.setItem("phaethon.theme",${JSON.stringify(theme)});` : ""}true`,
    );
    const reloaded = new Promise<void>((resolve) => window.webContents.once("did-finish-load", () => resolve()));
    window.webContents.reload();
    await reloaded;
  }
  await new Promise((r) => setTimeout(r, Number(process.env.PHAETHON_CAPTURE_DELAY || 4000)));
  const image = await window.webContents.capturePage();
  fs.writeFileSync(captureTo!, image.toPNG());
  app.quit();
}

/** Diagnostics: the main window as a PNG, only where main's own environment says (never a path from the page). */
async function snapshot(): Promise<null> {
  const to = process.env.PHAETHON_SNAPSHOT_PATH;
  if (!to || !mainWindow) return null;
  try {
    const image = await mainWindow.webContents.capturePage();
    fs.writeFileSync(to, image.toPNG());
    console.error("[webview] native snapshot written: true");
  } catch {
    console.error("[webview] native snapshot written: false");
  }
  return null;
}

function parentWindow(): BrowserWindow | undefined {
  return BrowserWindow.getFocusedWindow() ?? mainWindow;
}

async function handle(op: HostOp): Promise<unknown> {
  switch (op.op) {
    case "backgroundLauncher":
      return launcher.configure(op.action);
    case "desktopFlowAvailable":
      return process.platform === "win32" && !!app.getApplicationNameForProtocol("ms-powerautomate://");
    case "desktopFlowLaunch":
      if (process.platform !== "win32") throw new Error("Power Automate for desktop requires Windows.");
      await shell.openExternal(desktopFlowRunUrl(op.environmentId, op.workflowId, op.runId));
      return null;
    case "explorerLink":
      return explorer.change(op.action);
    case "pickFolder": {
      const parent = parentWindow();
      const options = { title: op.title, defaultPath: op.defaultPath, properties: ["openDirectory", "createDirectory"] as Array<"openDirectory" | "createDirectory"> };
      const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
      return result.canceled ? null : (result.filePaths[0] ?? null);
    }
    case "pickFiles": {
      const parent = parentWindow();
      const properties: Array<"openFile" | "openDirectory" | "multiSelections"> = [op.folders ? "openDirectory" : "openFile"];
      if (op.multiple) properties.push("multiSelections");
      const options = { title: op.title, defaultPath: op.defaultPath, properties, filters: op.filters };
      const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
      return result.canceled ? [] : result.filePaths;
    }
    case "saveFile": {
      const parent = parentWindow();
      const options = { title: op.title, defaultPath: op.defaultPath, filters: op.filters };
      const result = parent ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options);
      return result.canceled ? null : (result.filePath ?? null);
    }
    case "openPath": {
      const error = await shell.openPath(op.path);
      if (error) throw new Error(error);
      return null;
    }
    case "revealPath":
      shell.showItemInFolder(op.path);
      return null;
    case "microphoneGrant":
      if (!mainWindow?.isFocused() || !mainWindow.isVisible() || captureTo || !/^[0-9a-f-]{36}$/i.test(op.id))
        throw new Error("Bring Phaethon to the front before recording.");
      microphone = { id: op.id, contents: mainWindow.webContents.id, expires: Date.now() + 30_000 };
      return null;
    case "microphoneRelease":
      if (microphone?.id === op.id) microphone = undefined;
      return null;
    case "openExternal":
      if (!isSafeExternal(op.url)) throw new Error("Only web and mail links open outside Phaethon.");
      await shell.openExternal(op.url);
      return null;
    case "mailCredentialAvailable":
      return !captureTo && mailPromptAvailable();
    case "mailCredential":
      if (!mainWindow?.isVisible() || captureTo) throw new Error("Open the Phaethon window to connect a mail account.");
      return askMailCredential(op.user, op.server, op.method, mainWindow.getNativeWindowHandle());
    case "knownAppIcon":
      return knownAppIcon(op.app);
    case "windowOpen": {
      const visible = op.show !== false;
      const window = new BrowserWindow({
        width: op.width ?? 980,
        height: op.height ?? 760,
        title: op.title,
        minWidth: 480,
        minHeight: 480,
        center: true,
        show: visible,
        parent: visible ? mainWindow : undefined,
        // A hidden window signing back in runs its redirects at full speed.
        webPreferences: { partition: op.partition, contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: visible },
      });
      lockPermissions(window.webContents.session, NO_PERMISSIONS);
      const id = window.id;
      signInWindows.set(id, window);
      const contents = window.webContents;
      let hasLoadedPage = false;
      const failed = (code: string) => core?.emit({ kind: "windowLoadFailed", window: id, code });
      // Web pages and the in-page documents SSO frames are built from; never files, app links or the app.
      const signInAllowed = (url: string) => {
        try {
          return ["https:", "http:", "about:", "blob:", "data:"].includes(new URL(url).protocol);
        } catch {
          return false;
        }
      };
      contents.setWindowOpenHandler(({ url }) => {
        // Sign-in pages sometimes open their identity provider in a popup; keep it in the same window.
        if (/^https?:/i.test(url)) void window.loadURL(url).catch(() => {});
        return { action: "deny" };
      });
      contents.on("will-navigate", (event) => {
        if (!signInAllowed(event.url)) event.preventDefault();
      });
      contents.on("will-redirect", (event) => {
        if (!signInAllowed(event.url)) event.preventDefault();
      });
      contents.on("will-attach-webview", (event) => event.preventDefault());
      const navigated = (url: string) => core?.emit({ kind: "windowNavigated", window: id, url });
      contents.on("did-navigate", (_e, url, status) => {
        if (status > 0) hasLoadedPage = true;
        navigated(url);
      });
      contents.on("did-navigate-in-page", (_e, url) => navigated(url));
      contents.on("did-fail-load", (_event, _code, description, _url, isMainFrame) => {
        // After the first page, never repeat a sign-in form submission or a Duo step.
        if (hasLoadedPage && isMainFrame && description !== "ERR_ABORTED") failed(description);
      });
      const signInSession = contents.session;
      window.on("closed", () => {
        signInWindows.delete(id);
        core?.emit({ kind: "windowClosed", window: id });
        // So the school's sign-in outlives this run of the app (see keepSessionCookies).
        void keepSessionCookies(signInSession.cookies).catch(() => {});
      });
      void loadSignInPage(contents, op.url, () => hasLoadedPage).then((error) => {
        if (error !== null) failed(error);
      });
      return id;
    }
    case "windowCookies": {
      const window = signInWindows.get(op.window);
      if (!window) throw new Error("That sign-in window is closed.");
      const cookies = await window.webContents.session.cookies.get(op.url ? { url: op.url } : {});
      return cookies.map((c) => ({ name: c.name, value: c.value, domain: c.domain ?? "", path: c.path ?? "/", secure: c.secure ?? false, httpOnly: c.httpOnly ?? false, expires: c.expirationDate }));
    }
    case "windowLocalStorage": {
      const window = signInWindows.get(op.window);
      if (!window) throw new Error("That sign-in window is closed.");
      let current: URL;
      let target: URL;
      try {
        current = new URL(window.webContents.getURL());
        target = new URL(op.origin);
      } catch {
        return null;
      }
      if (current.origin !== target.origin) return null;
      const value = await window.webContents.executeJavaScript(
        `(() => { try { const v = window.localStorage.getItem(${JSON.stringify(op.key)}); return typeof v === "string" ? v : null; } catch { return null; } })()`,
      );
      return typeof value === "string" ? value : null;
    }
    case "windowAutofill": {
      const window = signInWindows.get(op.window);
      if (!window) throw new Error("That sign-in window is closed.");
      let current: URL;
      try {
        current = new URL(window.webContents.getURL());
      } catch {
        return { filled: false, submitted: false };
      }
      const hostName = current.hostname.toLowerCase();
      const allowedProtocol =
        current.protocol === "https:" ||
        (process.env.PHAETHON_TEST === "1" && current.protocol === "http:" && (hostName === "127.0.0.1" || hostName === "localhost"));
      const allowedHosts = op.allowedHosts.map((h) => h.toLowerCase());
      if (!allowedProtocol || !allowedHosts.includes(hostName)) return { filled: false, submitted: false };
      const script = `((u, p, submit) => {
        const visible = (el) => {
          if (!el || el.disabled || el.readOnly) return false;
          const style = window.getComputedStyle(el);
          if (style.display === "none" || style.visibility === "hidden") return false;
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        };
        const pass = [
          'input[name="j_password"]',
          'input[name="password"]',
          'input#password',
          'input[autocomplete="current-password"]',
          'input[type="password"]'
        ].map((s) => document.querySelector(s)).find((el) => el instanceof HTMLInputElement && visible(el));
        if (!pass) return { filled: false, submitted: false };
        const scope = pass.form || document;
        const user = [
          'input[name="j_username"]',
          'input[name="username"]',
          'input#username',
          'input[autocomplete="username"]',
          'input[type="email"]',
          'input[type="text"]'
        ].map((s) => scope.querySelector(s)).find((el) => el instanceof HTMLInputElement && el !== pass && visible(el));
        if (!user) return { filled: false, submitted: false };
        const setVal = (el, val) => {
          const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
          if (desc && desc.set) desc.set.call(el, val);
          else el.value = val;
          el.dispatchEvent(new Event("input", { bubbles: true }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
        };
        setVal(user, u);
        setVal(pass, p);
        if (!submit) return { filled: true, submitted: false };
        const form = pass.form || user.form;
        const btn = [
          'button[name="_eventId_proceed"]',
          'button[type="submit"]',
          'input[type="submit"]',
          'button#login-button'
        ].map((s) => (form || document).querySelector(s)).find((el) => el instanceof HTMLElement && visible(el));
        if (btn) {
          btn.click();
          return { filled: true, submitted: true };
        }
        if (form) {
          if (typeof form.requestSubmit === "function") form.requestSubmit();
          else form.submit();
          return { filled: true, submitted: true };
        }
        return { filled: true, submitted: false };
      })(${JSON.stringify(op.username)}, ${JSON.stringify(op.password)}, ${JSON.stringify(op.submit !== false)})`;
      const result = await window.webContents.executeJavaScript(script).catch(() => ({ filled: false, submitted: false }));
      return result && typeof result === "object" && "filled" in result ? result : { filled: false, submitted: false };
    }
    case "windowInspect": {
      const window = signInWindows.get(op.window);
      if (!window) throw new Error("That sign-in window is closed.");
      return inspectSignInPage(window.webContents);
    }
    case "windowShow": {
      const window = signInWindows.get(op.window);
      if (window && !window.isDestroyed()) {
        window.show();
        window.focus();
      }
      return null;
    }
    case "windowFocus":
      signInWindows.get(op.window)?.focus();
      return null;
    case "windowClose":
      signInWindows.get(op.window)?.close();
      return null;
    case "partitionClear":
      await session.fromPartition(op.partition).clearStorageData();
      return null;
    case "webRender":
      return renderPublicWebPage(op.url, op.timeoutMs);
    case "focusApp":
      mainWindow?.show();
      mainWindow?.focus();
      return null;
    case "updateCheck":
      return updateCheck();
    case "updateDownload":
      return updateDownload((event) => core?.emit(event));
    case "updateInstall":
      return updateInstall();
    case "dictationStart":
      if (process.platform !== "darwin") throw new Error("Use your operating system's dictation shortcut in the message field.");
      if (!mainWindow) throw new Error("Dictation did not start.");
      mainWindow.focus();
      mainWindow.webContents.focus();
      // The same action AppKit's Edit › Start Dictation sends to the focused field.
      Menu.sendActionToFirstResponder("startDictation:");
      return null;
    case "snapshot":
      return snapshot();
    case "notify":
      return { shown: showNotification(op.notification) };
    case "trayState":
      applyTrayState(op.state);
      return null;
  }
}

/** A system notification; clicking it opens what it's about. One marked whenAway waits out a focused window. */
function showNotification(n: AppNotification): boolean {
  if (!Notification.isSupported()) return false;
  if (n.whenAway && BrowserWindow.getFocusedWindow()) return false;
  const note = new Notification({ title: n.title, body: n.body, silent: n.silent ?? false });
  shownNotes.add(note);
  note.on("click", () => openApp(n.target));
  note.on("close", () => shownNotes.delete(note));
  note.show();
  if (process.env.PHAETHON_TRAY_LOG) console.error(`[tray] notification shown: ${JSON.stringify({ kind: n.kind, title: n.title })}`);
  return true;
}

function applyTrayState(state: TrayState): void {
  const before = trayState;
  trayState = state;
  tray?.update(state);
  if (process.platform === "win32" && mainWindow) {
    const description = describeStatus(state);
    if (!before || describeStatus(before) !== description) mainWindow.setOverlayIcon(windowsOverlay(desktopStatus(state)), description);
  }
  if (process.env.PHAETHON_TRAY_LOG) console.error(`[tray] state: ${JSON.stringify({ running: state.running, queued: state.queued, sending: state.sending.length, automations: state.automations.on, recent: state.recent.length, unseen: state.unseen, keepRunning: state.keepRunning })}`);
  // Start at login, in the menu bar only (packaged builds: a dev build would register Electron itself).
  if (app.isPackaged && before?.openAtLogin !== state.openAtLogin) app.setLoginItemSettings({ openAtLogin: state.openAtLogin, args: ["--hidden"] });
  // A window closed while a reply was being written was only hidden; once nothing runs, it goes (and its memory with it).
  if (state.running === 0 && !state.queued && mainWindow && !mainWindow.isVisible() && hiddenForReply) {
    hiddenForReply = false;
    mainWindow.destroy();
  }
}

let hiddenForReply = false;

/** Shows the window (making one if it was closed), then whatever `target` names. */
function openApp(target?: AppTarget): void {
  if (captureTo) return;
  if (!mainWindow) {
    mainWindow = createMainWindow();
    watchMainWindow(mainWindow);
  }
  if (process.platform === "darwin") void app.dock?.show();
  bringBack();
  if (target) core?.emit({ kind: "openTarget", target });
}

/**
 * Closing the window keeps Phaethon in the menu bar (unless the person turned
 * that off): the window is destroyed, so its memory goes with it, and only the
 * small main process and the core stay. A window closed while a reply is being
 * written, or with messages queued behind it, is hidden until they end, so
 * nothing is cut off.
 */
function watchMainWindow(window: BrowserWindow): void {
  if (process.platform === "win32") {
    window.on("show", () => {
      if (trayState) window.setOverlayIcon(windowsOverlay(desktopStatus(trayState)), describeStatus(trayState));
    });
  }
  window.on("close", (event) => {
    if (protectRecording(event) || quitting || !keepRunning()) return;
    if ((trayState?.running ?? 0) > 0 || (trayState?.queued ?? 0) > 0) {
      event.preventDefault();
      hiddenForReply = true;
      // It stays only to finish that work, so Chromium mustn't slow it down as it does a hidden window.
      window.webContents.setBackgroundThrottling(false);
      window.hide();
      if (process.platform === "darwin") app.dock?.hide();
    }
  });
  window.webContents.on("render-process-gone", () => { recording = false; });
  window.on("closed", () => {
    recording = false;
    if (mainWindow === window) mainWindow = undefined;
  });
}

function bringBack(): void {
  if (captureTo) return;
  if (!mainWindow) return openApp();
  hiddenForReply = false;
  mainWindow.webContents.setBackgroundThrottling(!recording);
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

async function acceptExplorerSelection(selection: NonNullable<ReturnType<typeof explorerArguments>>): Promise<void> {
  if (!core) { queuedExplorerSelection = selection; return; }
  if ((await explorer.change("status")).state !== "active" || !core || quitting) return;
  openApp();
  core.emit({ kind: "explorerSelection", ...selection });
}

if (hasSingleInstanceLock && scheduledLaunch && !launcher.optedIn()) {
  app.quit();
} else if (hasSingleInstanceLock) {
  // The renderer asks for a connection; it gets a MessagePort straight to the core. Only the main
  // window's own frame may ask.
  ipcMain.on("phaethon:recording", (event, active: unknown) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) return;
    recording = active === true;
    mainWindow.webContents.setBackgroundThrottling(!recording && !hiddenForReply);
  });
  ipcMain.on("phaethon:connect", (event) => {
    if (!core || event.sender !== mainWindow?.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) return;
    event.sender.postMessage("phaethon:port", null, [core.connect()]);
  });

  app.on("second-instance", (_event, _args, _cwd, data) => {
    const launch = data as { scheduledLaunch?: boolean; explorerSelection?: unknown } | null;
    if (launch?.scheduledLaunch === true) {
      if (launcher.optedIn()) core?.emit({ kind: "schedulerTick" });
    } else {
      // Electron can append Chromium switches to the second-instance command line.
      const selection = process.platform === "win32" ? forwardedExplorerArguments(launch?.explorerSelection) : undefined;
      if (selection) void acceptExplorerSelection(selection);
      else bringBack();
    }
  });
  // macOS: clicking the Dock icon brings the window back.
  app.on("activate", bringBack);

  app.on("web-contents-created", (_e, contents) => {
    contents.on("will-attach-webview", (event) => event.preventDefault());
  });

  app.whenReady().then(async () => {
    lockPermissions(session.defaultSession, APP_PERMISSIONS, true);
    await closeAppNetwork();
    core = await startCore({
      entry: path.join(distDir, "server", "main.mjs"),
      appVersion: app.getVersion(),
      env: { PHAETHON_PACKAGED: app.isPackaged ? "1" : "", PHAETHON_SELF_UPDATE: canSelfUpdate() ? "1" : "0" },
      handle,
      onExit: (code) => {
        if (!quitting) {
          dialog.showErrorBox("Phaethon stopped", `Phaethon's core stopped unexpectedly (code ${code}). Restart the app to continue.`);
          app.quit();
        }
      },
    });
    serveApp();
    powerMonitor.on("resume", () => core?.emit({ kind: "schedulerTick" }));
    if (scheduledLaunch) core.emit({ kind: "schedulerTick" });
    if (!captureTo)
      tray = createTray({
        open: openApp,
        action: (action) => {
          if (process.env.PHAETHON_TRAY_LOG) console.error(`[tray] action: ${JSON.stringify(action)}`);
          core?.emit({ kind: "trayAction", action });
        },
        quit: () => app.quit(),
      });
    if (!captureTo && startHidden()) {
      if (process.platform === "darwin") app.dock?.hide();
    } else {
      mainWindow = createMainWindow();
      watchMainWindow(mainWindow);
      if (captureTo) void capture(mainWindow);
    }
    if (initialExplorerSelection) void acceptExplorerSelection(initialExplorerSelection);
    if (queuedExplorerSelection) {
      void acceptExplorerSelection(queuedExplorerSelection);
      queuedExplorerSelection = undefined;
    }
  });

  app.on("window-all-closed", () => {
    // Phaethon stays in the menu bar to run reminders, automations and timed sends; the Dock icon goes with the window.
    if (keepRunning()) {
      if (process.platform === "darwin") app.dock?.hide();
      return;
    }
    app.quit();
  });

  app.on("before-quit", (event) => {
    if (protectRecording(event) || quitting || !core) return;
    event.preventDefault();
    quitting = true;
    core.emit({ kind: "quitting" });
    void core.stop().finally(() => app.quit());
  });
}
