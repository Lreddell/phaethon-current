import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";

/**
 * The real desktop app: a window closed while a reply is being written, with
 * a message queued behind it, stays (hidden) until the queued message has
 * gone and been answered, and only then is destroyed.
 */
test("closing the window mid-reply keeps it until the queued messages have gone", async () => {
  test.setTimeout(90_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "phaethon-desktop-queue-"));
  const root = path.resolve(import.meta.dirname, "..");
  const script = path.join(home, "fake-script.json");
  fs.writeFileSync(script, JSON.stringify({ claude: true, steps: [{ delayMs: 4000, text: "Answer one." }, { delayMs: 3000, text: "Answer two." }] }));
  // Every privacy choice saved as off, as the browser tests do (e2e/core.ts).
  fs.mkdirSync(path.join(home, "appdata"), { recursive: true });
  fs.writeFileSync(path.join(home, "appdata", "telemetry-consent.json"), JSON.stringify({ v: 1, configured: true, usage: false, diagnostics: false, reports: false, traces: false }));
  const electronEnv = { ...process.env };
  delete electronEnv.ELECTRON_RUN_AS_NODE;
  const args = [...(process.platform === "linux" ? ["--no-sandbox", "--disable-gpu"] : []), root, `--user-data-dir=${path.join(home, "profile")}`];
  const asked = () => (fs.existsSync(`${script}.requests.jsonl`) ? fs.readFileSync(`${script}.requests.jsonl`, "utf8").trim().split("\n").filter(Boolean).length : 0);
  const app = await electron.launch({
    args,
    env: {
      ...electronEnv,
      PHAETHON_HOME: home,
      PHAETHON_APP_DATA: path.join(home, "appdata"),
      PHAETHON_TEST: "1",
      PHAETHON_KEYRING: "memory",
      PHAETHON_FAKE_PROVIDER: script,
      PHAETHON_TRAY_LOG: "1",
      PHAETHON_CLAUDE_BIN: path.join(home, "no-claude"),
      PHAETHON_CODEX_BIN: path.join(home, "no-codex"),
      PHAETHON_GEMINI_BIN: path.join(home, "no-gemini"),
    },
  });
  // What main last heard from the core about replies and queued messages.
  let tray = { running: 0, queued: 0 };
  app.process().stderr?.on("data", (chunk: Buffer) => {
    for (const m of chunk.toString().matchAll(/\[tray\] state: (\{.*\})/g)) tray = JSON.parse(m[1]!);
  });
  const windows = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => ({ visible: w.isVisible() })));
  try {
    const page = await app.firstWindow();
    await expect.poll(async () => (await windows())[0]?.visible, { timeout: 20_000 }).toBe(true);
    await page.evaluate(() => localStorage.setItem("phaethon.onboarded", "1"));
    await page.reload();
    const box = page.getByRole("textbox", { name: "Message" });
    await box.fill("one");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
    await box.fill("two");
    await page.keyboard.press("Enter");
    await expect(page.locator('[data-slot="queued-message"]')).toHaveCount(1);

    // Main hears of the reply and the queued message (a moment after the window shows them), then the window is closed.
    await expect.poll(() => tray, { timeout: 5000 }).toMatchObject({ running: 1, queued: 1 });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
    await expect.poll(windows, { timeout: 5000 }).toEqual([{ visible: false }]);
    // The first reply ends; the window is still there and sends the queued message.
    await expect.poll(asked, { timeout: 20_000 }).toBe(2);
    expect(await windows()).toEqual([{ visible: false }]);
    // Once that is answered too, nothing is left to wait for: the window goes.
    await expect.poll(windows, { timeout: 20_000 }).toEqual([]);
    expect(asked()).toBe(2);
  } finally {
    await app.close();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});
