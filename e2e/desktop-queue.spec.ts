import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { launchElectron } from "./electron";

/**
 * The real desktop app: a window closed while a reply is being written, with
 * a message queued behind it, stays (hidden) until the queued message has
 * gone and been answered, and only then is destroyed.
 */
test("closing the window mid-reply keeps it until the queued messages have gone", async () => {
  test.setTimeout(150_000);
  const t0 = Date.now();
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
  const app = await launchElectron({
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
  const log: string[] = [];
  app.process().stderr?.on("data", (chunk: Buffer) => {
    log.push(...chunk.toString().split("\n").filter((l) => l.includes("[tray]")).map((l) => `+${Date.now() - t0}ms ${l.trim()}`));
    for (const m of chunk.toString().matchAll(/\[tray\] state: (\{.*\})/g)) tray = JSON.parse(m[1]!);
  });
  let failDump = async () => "";
  const windows = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => ({ visible: w.isVisible() })));
  try {
    const page = await app.firstWindow();
    page.on("console", (m) => log.push(`+${Date.now() - t0}ms [console ${m.type()}] ${m.text()}`));
    page.on("crash", () => log.push(`+${Date.now() - t0}ms [renderer crashed]`));
    page.on("close", () => log.push(`+${Date.now() - t0}ms [page closed]`));
    failDump = async () => {
      const state = await page
        .evaluate(async () => {
          // How long a zero-delay timer takes shows whether the hidden window is being throttled.
          const before = performance.now();
          await new Promise((r) => setTimeout(r, 0));
          return {
            visibility: document.visibilityState,
            timerMs: Math.round(performance.now() - before),
            queue: document.querySelector('[data-slot="queue"]')?.textContent ?? null,
            stop: [...document.querySelectorAll("button")].some((b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").trim() === "Stop"),
            tail: (document.querySelector("main") ?? document.body).innerText.slice(-400),
          };
        })
        .catch((e) => String(e));
      return `windows: ${JSON.stringify(await windows().catch((e) => String(e)))}\nasked: ${asked()}\npage: ${JSON.stringify(state)}\n${log.join("\n")}`;
    };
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
    log.push(`+${Date.now() - t0}ms window hidden`);
    await expect.poll(asked, { timeout: 20_000 }).toBe(2);
    expect(await windows()).toEqual([{ visible: false }]);
    // Once that is answered too, nothing is left to wait for: the window goes.
    await expect.poll(windows, { timeout: 20_000 }).toEqual([]);
    expect(asked()).toBe(2);
  } catch (e) {
    // What the app was doing, for a failure on a machine we can't watch (a CI runner).
    console.error(`desktop-queue diagnostics:\n${await failDump()}`);
    throw e;
  } finally {
    await app.close();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});
