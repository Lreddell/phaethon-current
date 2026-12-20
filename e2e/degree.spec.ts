import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { launchElectron } from "./electron";
import { serveStellic } from "../src/server/degree/testing/fake-stellic.ts";

/**
 * The degree audit in the real desktop app: Electron's own sign-in window and
 * the core, against a fake Stellic and a fake school login on this computer,
 * then Settings › Courses on top of what was read. No real school is contacted.
 */

const root = path.resolve(import.meta.dirname, "..");
const shots = path.resolve(root, "ui-shots", "degree");

async function launch(home: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await launchElectron({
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
  const page = await app.firstWindow();
  // Past first-run setup, to the app itself.
  await page.getByRole("heading", { level: 1 }).or(page.getByRole("navigation")).first().waitFor();
  await page.evaluate(() => localStorage.setItem("phaethon.onboarded", "1"));
  await page.reload();
  await page.getByRole("navigation").first().waitFor();
  await attachCore(page);
  return { app, page };
}

/** A second line to the core, so the test can ask it things the way the app does. Gone with the page: attach again after a reload. */
async function attachCore(page: Page): Promise<void> {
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
}

const core = <T,>(page: Page, cmd: string, args: object): Promise<T> =>
  page.evaluate(([c, a]) => (window as unknown as { core: (cmd: string, args: object) => Promise<unknown> }).core(c as string, a as object), [cmd, args] as const) as Promise<T>;

/** The sign-in window, once the person can see it on a page matching `title`. */
async function signInWindow(app: ElectronApplication, main: Page, title: RegExp): Promise<Page> {
  let found: Page | undefined;
  await expect
    .poll(
      async () => {
        for (const w of app.windows()) {
          if (w === main || w.isClosed()) continue;
          const visible = await (await app.browserWindow(w)).evaluate((b) => b.isVisible()).catch(() => false);
          if (visible && title.test(await w.title().catch(() => ""))) {
            found = w;
            return true;
          }
        }
        return false;
      },
      { timeout: 20_000 },
    )
    .toBe(true);
  return found!;
}

/** A picture once nothing is still moving: a dialog caught opening is half there. */
async function shot(page: Page, name: string): Promise<void> {
  // Open and close transitions are well under this; a spinner never finishes, so there is nothing to wait on by name.
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(shots, name) });
}

async function typePassword(window: Page): Promise<void> {
  await window.fill('input[name="username"]', "jstudent");
  await window.fill('input[name="password"]', "correct horse");
  await window.click("#login-button");
}

/** Settings › Courses. ⌘, can land before the shell listens and it toggles, so press again only while Settings is closed. */
async function openCourseSettings(page: Page): Promise<void> {
  const nav = page.getByRole("navigation", { name: "Settings" });
  await expect(async () => {
    if (await page.locator('[data-slot="settings-title"]').isHidden()) await page.keyboard.press("ControlOrMeta+Comma");
    await expect(nav).toBeVisible({ timeout: 3000 });
  }).toPass({ timeout: 20_000 });
  await nav.getByRole("button", { name: /^Courses/ }).click();
  await expect(page.getByRole("heading", { name: "Degree audit" })).toBeVisible({ timeout: 20_000 });
}

test("a degree audit is connected through the school's sign-in, read, shown, shared with a space, and disconnected", async () => {
  test.setTimeout(180_000);
  fs.mkdirSync(shots, { recursive: true });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "phaethon-degree-"));
  fs.mkdirSync(path.join(home, "appdata"), { recursive: true });
  fs.writeFileSync(path.join(home, "appdata", "telemetry-consent.json"), JSON.stringify({ v: 1, configured: true, usage: false, diagnostics: false, reports: false, traces: false }));
  const stellic = await serveStellic();
  let app: ElectronApplication | undefined;
  try {
    let page: Page;
    ({ app, page } = await launch(home));

    // Nothing connected: the row offers to connect, and the dialog checks the address before anything opens.
    await openCourseSettings(page);
    await expect(page.getByText("No degree audit connected.")).toBeVisible();
    await shot(page, "not-connected.png");
    await page.getByRole("button", { name: "Connect Stellic" }).click();
    const dialog = page.getByRole("dialog", { name: "Connect Stellic" });
    await expect(dialog.getByLabel("Address")).toBeFocused();
    await expect(dialog.getByRole("button", { name: "Sign in" })).toBeDisabled();
    await dialog.getByLabel("Address").fill("http://stellic.example.edu");
    await dialog.getByLabel("Address").press("Enter");
    await expect(dialog.getByText(/only connects to secure addresses/)).toBeVisible();
    await shot(page, "connect-dialog.png");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();

    // The first sign-in, by hand: the person types their password on the school's page. (The dialog only
    // takes https addresses, so the fake on this computer is connected the way the dialog would.)
    const connecting = core<{ connection: { signedIn: boolean; schoolName: string }; spaces: string[] }>(page, "degree_connect", { address: stellic.site.base, useSavedCredentials: false });
    await typePassword(await signInWindow(app, page, /Sign in/));
    const connected = await connecting;
    expect(connected.connection).toMatchObject({ signedIn: true, schoolName: "Test State University" });
    expect(stellic.signIns).toBe(1);

    // Settings shows it, signed in.
    await page.reload();
    await page.getByRole("navigation").first().waitFor();
    await attachCore(page);
    await openCourseSettings(page);
    const row = page.getByTestId("degree-audit");
    await expect(row.getByText("Test State University")).toBeVisible();
    await expect(row.getByText("Signed in")).toBeVisible();
    await expect(row.getByText(/^Stellic · 127\.0\.0\.1:\d+ · Read /)).toBeVisible();
    await row.scrollIntoViewIfNeeded();
    await shot(page, "connected.png");

    // The saved copy: programs with their requirements, and courses by term.
    await row.getByRole("button", { name: "View" }).click();
    const viewer = page.getByRole("dialog", { name: "Degree audit" });
    await expect(viewer.getByRole("heading", { name: "Mathematics B.S." })).toBeVisible();
    await expect(viewer.getByText("3.41", { exact: true })).toBeVisible();
    // What's unfinished is open; what's done is folded.
    const core301 = viewer.getByText("MATH-M 303");
    await expect(core301).toBeVisible();
    await expect(viewer.getByText("Still needed · 3 credits")).toBeVisible();
    const done = viewer.getByRole("button", { name: /Programming/ });
    await expect(done).toHaveAttribute("aria-expanded", "false");
    await done.focus();
    await page.keyboard.press("Enter");
    await expect(done).toHaveAttribute("aria-expanded", "true");
    await expect(viewer.getByText("CSCI-C 200")).toBeVisible();
    await shot(page, "viewer-progress.png");
    await viewer.getByRole("tab", { name: "Courses" }).click();
    await expect(viewer.getByRole("table", { name: "Fall 2024" }).getByRole("row", { name: /MATH-M 211 Calculus I 4 A-/ })).toBeVisible();
    await expect(viewer.getByRole("table", { name: "Spring 2025" }).getByRole("row", { name: /F, no credit/ })).toBeVisible();
    await expect(viewer.getByRole("heading", { name: "Transfer credit" })).toBeVisible();
    await shot(page, "viewer-courses.png");
    await page.emulateMedia({ colorScheme: "dark" });
    await shot(page, "viewer-courses-dark.png");
    await viewer.getByRole("tab", { name: "Progress" }).click();
    await shot(page, "viewer-progress-dark.png");
    await page.emulateMedia({ colorScheme: "light", forcedColors: "active" });
    await shot(page, "viewer-progress-forced-colors.png");
    await page.emulateMedia({ colorScheme: "light", forcedColors: "none" });
    await page.setViewportSize({ width: 560, height: 700 });
    await shot(page, "viewer-progress-narrow.png");
    await page.keyboard.press("Escape");
    await expect(viewer).toBeHidden();
    await row.scrollIntoViewIfNeeded();
    await shot(page, "connected-narrow.png");
    await page.setViewportSize({ width: 1280, height: 800 });

    // No space reads it until the person picks one.
    const spaces = await core<{ id: string; name: string }[]>(page, "spaces_list", {});
    const space = spaces[0]!;
    expect((await core<{ spaces: string[] }>(page, "degree_status", {})).spaces).toEqual([]);
    await row.getByRole("combobox", { name: "Spaces that can read your degree audit" }).click();
    await page.getByRole("option", { name: space.name }).click();
    await expect.poll(async () => (await core<{ spaces: string[] }>(page, "degree_status", {})).spaces).toEqual([space.id]);
    await page.keyboard.press("Escape");
    // The list is gone before the next click: one that lands while it closes only finishes closing it.
    await expect(page.getByRole("option", { name: space.name })).toBeHidden();
    await expect(row.getByRole("combobox", { name: "Spaces that can read your degree audit" })).toContainText(space.name);
    await expect(row.getByRole("combobox", { name: "Spaces that can read your degree audit" })).toHaveAttribute("aria-expanded", "false");

    // Refresh: Stellic's own session has ended, the school still knows the browser. Nobody sees a window.
    stellic.expire();
    (stellic.answers.audit.student_audit as { grades_summary: { c_gpa: number } }).grades_summary.c_gpa = 3.5;
    const logged = stellic.site.log.length;
    await row.getByRole("button", { name: "Refresh" }).click();
    // Either toast ends the wait, so a read that failed says why instead of timing out.
    const notices = page.getByRole("region", { name: /Notifications/ });
    await expect(notices.getByText(/Degree audit updated|Couldn’t read your degree audit/).first())
      .toBeVisible({ timeout: 30_000 })
      .catch((e: Error) => {
        // Neither came: what Stellic was asked since the click tells a click that never landed from a read that stopped.
        throw new Error(`${e.message}\nStellic was asked: ${JSON.stringify(stellic.site.log.slice(logged).map((r) => `${r.method} ${r.target.split("?")[0]}`))}`);
      });
    await expect(notices).not.toContainText("Couldn’t read");
    expect(stellic.signIns).toBe(2);
    expect((await core<{ degree: { gpa: number } }>(page, "degree_status", {})).degree.gpa).toBe(3.5);

    // The school has signed the browser out too: the window is shown, and the row says where to look.
    stellic.expire();
    stellic.expireSchool();
    await row.getByRole("button", { name: "Refresh" }).click();
    const asked = await signInWindow(app, page, /Sign in/);
    await expect(row.getByText("Finish signing in in the window that opened.")).toBeVisible();
    expect(await asked.inputValue('input[name="password"]')).toBe("");
    await typePassword(asked);
    await expect(row.getByRole("button", { name: "Refresh" })).toBeVisible({ timeout: 30_000 });
    expect(stellic.signIns).toBe(3);

    // The sign-in never reached the vault.
    const onDisk = fs.readFileSync(path.join(home, "Phaethon", fs.readdirSync(path.join(home, "Phaethon"))[0]!, ".phaethon", "degree.json"), "utf8");
    expect(onDisk).toContain("Mathematics B.S.");
    expect(onDisk).not.toMatch(/sessionid|csrftoken|jstudent/);

    // Disconnecting asks first, then removes the copy.
    await row.getByRole("button", { name: "Disconnect" }).click();
    const confirm = page.getByRole("alertdialog", { name: /Disconnect Test State University\?/ });
    await expect(confirm.getByText("Nothing changes on Stellic.")).toBeVisible();
    await confirm.getByRole("button", { name: "Disconnect" }).click();
    await expect(page.getByText("No degree audit connected.")).toBeVisible();
    expect(await core(page, "degree_status", {})).toEqual({ connection: null, degree: null, spaces: [] });
  } finally {
    await app?.close().catch(() => {});
    await stellic.close();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});
