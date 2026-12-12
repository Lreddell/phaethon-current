import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { serveSso } from "../src/server/lms/testing/fake-sso.ts";

/**
 * Signing back in to a course site in the real desktop app: Electron's own
 * hidden sign-in window, its cookie store on disk, and the core, against a
 * fake Canvas and a fake school login on this computer. No real school is
 * contacted.
 */

const root = path.resolve(import.meta.dirname, "..");

type Main = { made: number; shown: number[] };

async function launch(home: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({
    args: [...(process.platform === "linux" ? ["--no-sandbox", "--disable-gpu"] : []), root, `--user-data-dir=${path.join(home, "profile")}`],
    env: {
      ...env,
      PHAETHON_HOME: home,
      PHAETHON_APP_DATA: path.join(home, "appdata"),
      PHAETHON_TEST: "1",
      PHAETHON_LMS_ALLOW_LOOPBACK: "1",
      PHAETHON_KEYRING: "memory",
      PHAETHON_CLAUDE_BIN: path.join(home, "no-claude"),
      PHAETHON_CODEX_BIN: path.join(home, "no-codex"),
      PHAETHON_GEMINI_BIN: path.join(home, "no-gemini"),
    },
  });
  // Which sign-in windows are made, and which the person gets to see.
  await app.evaluate(({ app: electronApp }) => {
    const seen: Main = { made: 0, shown: [] };
    (globalThis as { signInWindows?: Main }).signInWindows = seen;
    electronApp.on("browser-window-created", (_e, w) => {
      seen.made++;
      if (w.isVisible()) seen.shown.push(w.id);
      w.on("show", () => seen.shown.push(w.id));
    });
  });
  const page = await app.firstWindow();
  // Past first-run setup, to the app itself.
  await page.getByRole("heading", { level: 1 }).or(page.getByRole("navigation")).first().waitFor();
  await page.evaluate(() => localStorage.setItem("phaethon.onboarded", "1"));
  await page.reload();
  await page.getByRole("navigation").first().waitFor();
  // A second line to the core, so the test can ask it things the way the app does.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const onPort = (event: MessageEvent) => {
          if ((event.data as { phaethon?: string } | null)?.phaethon !== "core-port" || !event.ports[0]) return;
          window.removeEventListener("message", onPort);
          const port = event.ports[0];
          const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: unknown) => void }>();
          let next = 1;
          port.onmessage = (e) => {
            const frame = JSON.parse(String(e.data)) as { t: string; id: number; value?: unknown; error?: unknown };
            const w = waiting.get(frame.id);
            if (!w || (frame.t !== "ok" && frame.t !== "err")) return;
            waiting.delete(frame.id);
            if (frame.t === "ok") w.resolve(frame.value);
            else w.reject(new Error(String(frame.error)));
          };
          port.start();
          (window as unknown as { core: (cmd: string, args: object) => Promise<unknown> }).core = (cmd, args) =>
            new Promise((ok, reject) => {
              const id = next++;
              waiting.set(id, { resolve: ok, reject });
              port.postMessage(JSON.stringify({ t: "req", id, cmd, args }));
            });
          resolve();
        };
        window.addEventListener("message", onPort);
        (window as unknown as { phaethonDesktop: { connect(): void } }).phaethonDesktop.connect();
      }),
  );
  return { app, page };
}

const core = <T,>(page: Page, cmd: string, args: object): Promise<T> =>
  page.evaluate(([c, a]) => (window as unknown as { core: (cmd: string, args: object) => Promise<unknown> }).core(c as string, a as object), [cmd, args] as const) as Promise<T>;

/** How many windows the app has made, and how many of them the person has seen (the app's own window included). */
const windowCounts = async (app: ElectronApplication): Promise<{ made: number; shown: number }> => {
  const seen = await app.evaluate(() => (globalThis as unknown as { signInWindows: Main }).signInWindows);
  return { made: seen.made, shown: new Set(seen.shown).size };
};

/** The sign-in window, once the person can see it on a page matching `title`. */
async function signInWindow(app: ElectronApplication, main: Page, title: RegExp): Promise<Page> {
  await expect
    .poll(
      async () => {
        for (const w of app.windows()) {
          if (w === main || w.isClosed()) continue;
          const visible = await (await app.browserWindow(w)).evaluate((b) => b.isVisible()).catch(() => false);
          if (visible && title.test(await w.title().catch(() => ""))) return true;
        }
        return false;
      },
      { timeout: 20_000 },
    )
    .toBe(true);
  return app.windows().find((w) => w !== main && !w.isClosed())!;
}

test("a course site's session is renewed in a hidden window, and the school's sign-in survives a restart", async () => {
  test.setTimeout(180_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "phaethon-sign-in-again-"));
  fs.mkdirSync(path.join(home, "appdata"), { recursive: true });
  fs.writeFileSync(path.join(home, "appdata", "telemetry-consent.json"), JSON.stringify({ v: 1, configured: true, usage: false, diagnostics: false, reports: false, traces: false }));
  const sso = await serveSso();
  const address = sso.canvas.base;
  let app: ElectronApplication | undefined;
  try {
    let page: Page;
    ({ app, page } = await launch(home));

    // The first sign-in, by hand: the person types their password in the school's page.
    const connecting = core<{ id: string; signedIn: boolean }>(page, "lms_connect", { kind: "canvas", address });
    const first = await signInWindow(app, page, /School login/);
    await first.fill("#username", "jstudent");
    await first.fill("#password", "correct horse");
    await first.click("#login-button");
    const connection = await connecting;
    expect(connection.signedIn).toBe(true);
    expect(sso.passwords).toBe(1);
    const start = await windowCounts(app);

    // Canvas's session ends; the school still knows the browser. Nobody sees a window.
    sso.expireCanvas();
    const courses = await core<{ name: string }[]>(page, "lms_courses", { connection: connection.id });
    expect(courses.map((c) => c.name)).toEqual(["Algorithms"]);
    expect(sso.signIns).toBe(2);
    expect(sso.passwords).toBe(1);
    // One more window was made, and it was never shown.
    expect(await windowCounts(app)).toEqual({ made: start.made + 1, shown: start.shown });
    await expect(page.getByText("Signing back in to Canvas…")).toHaveCount(0);

    // The school has signed the browser out too: the same window is shown, with nothing typed in it.
    sso.expireCanvas();
    sso.expireIdp();
    const again = core<{ name: string }[]>(page, "lms_courses", { connection: connection.id });
    await expect(page.getByText("Signing back in to Canvas…")).toBeVisible();
    const asked = await signInWindow(app, page, /School login/);
    await expect(page.getByText("Sign in to Canvas in the window that opened")).toBeVisible();
    await expect(page.getByText("Signing back in to Canvas…")).toHaveCount(0);
    expect(await asked.inputValue("#password")).toBe("");
    expect(sso.passwords).toBe(1);
    await asked.fill("#username", "jstudent");
    await asked.fill("#password", "correct horse");
    await asked.click("#login-button");
    expect((await again).map((c) => c.name)).toEqual(["Algorithms"]);
    await expect(page.getByText("Sign in to Canvas in the window that opened")).toHaveCount(0);
    expect(await windowCounts(app)).toEqual({ made: start.made + 2, shown: start.shown + 1 });

    // Duo: the prompt is shown to the person, never approved for them.
    sso.duo = true;
    sso.expireCanvas();
    const duo = core<{ name: string }[]>(page, "lms_courses", { connection: connection.id });
    const prompt = await signInWindow(app, page, /Duo/);
    expect(sso.idp.log.filter((r) => r.target.startsWith("/duo/approve"))).toHaveLength(0);
    await prompt.click("#approve");
    expect((await duo).map((c) => c.name)).toEqual(["Algorithms"]);

    const passwords = sso.passwords;

    // Quit and start again. The school's cookie had no expiry; it is still there, and the device
    // is remembered, so signing in passes without the password or Duo. (The test keychain is in memory, so the course site's
    // own session is gone: this is a fresh sign-in riding on the school's.)
    await app.close();
    app = undefined;
    sso.expireCanvas();
    ({ app, page } = await launch(home));
    const after = await core<{ id: string; signedIn: boolean }>(page, "lms_connect", { kind: "canvas", address });
    expect(after).toMatchObject({ id: connection.id, signedIn: true });
    expect(sso.passwords).toBe(passwords);
    expect(sso.idp.log.filter((r) => r.target.startsWith("/duo/approve"))).toHaveLength(1);
  } finally {
    await app?.close().catch(() => {});
    await sso.close();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});
