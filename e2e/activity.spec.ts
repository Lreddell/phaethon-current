import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { Page } from "@playwright/test";
import { nodeCli } from "../tests/cli";
import { expect, startCore, test, type Core } from "./core";

/**
 * What a person sees while an agent works through many tools, and when a
 * coding agent's plan is running out: against the real core, with the
 * scripted provider (Phaethon's own loop) and the fake Claude Code and Codex
 * (never the real ones). Screenshots go to test-results/activity/.
 */

let core: Core | undefined;
test.afterEach(async () => {
  await core?.stop();
  core = undefined;
});

const win = process.platform === "win32";
const fakes = path.resolve(import.meta.dirname, "../src/server/cli/__tests__/fakes");
const shots = path.resolve(import.meta.dirname, "../test-results/activity");
const composer = (page: Page) => page.getByRole("textbox", { name: "Message" });
const school = (home: string) => path.join(home, "Phaethon", "default", "spaces", "school");

async function shot(page: Page, name: string): Promise<void> {
  fs.mkdirSync(shots, { recursive: true });
  // Let an opening list or a card that is fading in settle.
  await page.waitForTimeout(450);
  await page.screenshot({ path: path.join(shots, `${name}.png`) });
}

/** The contrast ratio between an element's text and what is painted behind it (WCAG 2.x). */
async function contrast(target: import("@playwright/test").Locator): Promise<number> {
  return target.first().evaluate((el) => {
    const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    const rgba = (color: string) => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data];
    };
    // What is behind the text: every background up the tree, painted over the theme's page colour.
    const layers: number[][] = [];
    for (let n: Element | null = el; n; n = n.parentElement) layers.unshift(rgba(getComputedStyle(n).backgroundColor));
    let bg = rgba(getComputedStyle(document.documentElement).getPropertyValue("--background").trim() || "white").slice(0, 3);
    for (const [r, g, b, a] of layers) bg = [r!, g!, b!].map((c, i) => (c * a! + bg[i]! * (255 - a!)) / 255);
    const [r, g, b, a] = rgba(getComputedStyle(el).color);
    const fg = [r!, g!, b!].map((c, i) => (c * a! + bg[i]! * (255 - a!)) / 255);
    const lum = (c: number[]) => c.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i]!, 0);
    const [hi, lo] = [lum(fg), lum(bg)].sort((x, y) => y - x);
    return (hi! + 0.05) / (lo! + 0.05);
  });
}

/** Everything twice the size, as the largest interface scale draws it. */
async function scale2(page: Page): Promise<void> {
  await page.evaluate(() => {
    document.documentElement.style.setProperty("--ph-ui-scale", "2");
    document.documentElement.style.zoom = "2";
  });
}

function notes(home: string): void {
  const dir = path.join(school(home), "notes");
  fs.mkdirSync(dir, { recursive: true });
  for (let i = 1; i <= 6; i++) fs.writeFileSync(path.join(dir, `week-${i}.md`), `# Week ${i}\n\n- strong induction\n`);
}

/** The fake coding agents on this core's own PATH-less paths, and which one answers. */
function agents(home: string, options: { codex?: boolean; settings?: Record<string, unknown> } = {}): void {
  notes(home);
  nodeCli(path.join(home, "bin"), "claude", `import ${JSON.stringify(pathToFileURL(path.join(fakes, "fake-claude.mjs")).href)};\n`);
  if (options.codex) nodeCli(path.join(home, "bin"), "codex", `import ${JSON.stringify(pathToFileURL(path.join(fakes, "fake-codex.mjs")).href)};\n`);
  fs.mkdirSync(path.join(home, "fake"), { recursive: true });
  const state = path.join(home, "Phaethon", "default", ".phaethon");
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(state, "settings.json"), JSON.stringify({ backend: "claude-cli", ...options.settings }));
}

function agentEnv(extra: Record<string, string> = {}): Record<string, string> {
  const bin = (name: string) => (win ? `__HOME__\\bin\\${name}.cmd` : `__HOME__/bin/${name}`);
  return { PHAETHON_CLAUDE_BIN: bin("claude"), PHAETHON_CODEX_BIN: bin("codex"), FAKE_DIR: win ? "__HOME__\\fake" : "__HOME__/fake", ...extra };
}

/** Claude's plan windows as the fake reports them: the 5-hour one `used` percent full, resetting in a little over two hours. */
// The 5-hour window resets about two hours from now, which near midnight is tomorrow: "resets Tuesday at 12:03 AM".
const usage = (used: number) => JSON.stringify({ five_hour: { utilization: used, resets_at: new Date(Date.now() + 2.2 * 3_600_000).toISOString() }, seven_day: { utilization: 41, resets_at: new Date(Date.now() + 4 * 86_400_000).toISOString() } });

/** Records everything the work group's live region says, so a test can count the announcements. */
async function recordAnnouncements(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const said: string[] = [];
    (window as unknown as { __said: string[] }).__said = said;
    new MutationObserver(() => {
      for (const el of document.querySelectorAll('[data-slot="activity-status"]')) {
        const text = el.textContent ?? "";
        if (text && said[said.length - 1] !== text) said.push(text);
      }
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
}
const announcements = (page: Page) => page.evaluate(() => (window as unknown as { __said: string[] }).__said);

test("a coding agent's burst of tools reads as a few plain steps, live and after", async ({ page }) => {
  core = await startCore({ setup: (home) => agents(home), env: agentEnv({ FAKE_STEP_MS: "350", FAKE_USAGE: usage(12) }) });
  await recordAnnouncements(page);
  await core.open(page);
  await composer(page).fill("manytools please");
  await page.keyboard.press("Enter");

  const work = page.locator('[data-slot="work-group"]').first();
  const line = work.locator('[data-slot="activity-line"]:not([data-motion-pop-id])');
  // The files being read count up on one line instead of six.
  await expect(line).toHaveText(/^Reading \d files in School…$/);
  await expect(work).toHaveAttribute("data-live", "");
  // What is done gathers above the live line, one row per kind of step.
  const trail = work.locator('[data-slot="activity-trail"]');
  await expect(trail.getByText("Read 6 files in School")).toBeVisible();
  await expect(work.locator('[data-slot="activity-meta"]')).toContainText(/\d+ steps/);
  expect(await contrast(trail.locator('[data-slot="activity-step"]'))).toBeGreaterThanOrEqual(4.5);
  expect(await contrast(work.locator('[data-slot="activity-meta"]'))).toBeGreaterThanOrEqual(4.5);
  await shot(page, "progress");
  await expect(line).toHaveText("Checking your Canvas announcements…");
  await expect(trail.getByText("Searched your School files twice")).toBeVisible();
  // A tool Phaethon has no name for still reads as a step.
  await expect(line).toHaveText("Using frobnicate widget…");

  await expect(page.getByText("Reply 1.")).toBeVisible();
  const summary = work.getByRole("button", { name: /Read 7 files in School, searched your School files twice, ran 1 command, and 2 more/ });
  await expect(summary).toBeVisible();
  await expect(summary).toHaveAttribute("aria-expanded", "false");
  await expect(work.locator('[data-slot="activity-meta"]')).toContainText("13 steps");
  await expect(work).not.toHaveAttribute("data-live", "");
  await expect(trail).toHaveCount(0);
  expect(await contrast(line)).toBeGreaterThanOrEqual(4.5);
  await shot(page, "finished");
  await page.emulateMedia({ colorScheme: "dark" });
  // The theme's colours cross-fade; the check is of where they land.
  await expect.poll(() => contrast(line)).toBeGreaterThanOrEqual(4.5);
  await expect.poll(() => contrast(work.locator('[data-slot="activity-meta"]'))).toBeGreaterThanOrEqual(4.5);
  await shot(page, "finished-dark");
  await page.emulateMedia({ colorScheme: "light" });

  // Thirteen tools, two announcements: the first step and the summary.
  const said = await announcements(page);
  expect(said[0]).toMatch(/^Reading /);
  expect(said.at(-1)).toBe("Finished. Read 7 files in School, searched your School files twice, ran 1 command, and 2 more.");
  expect(said.length).toBeLessThanOrEqual(3);

  // The detail opens from the keyboard: each kind of step, then every call under it.
  await summary.focus();
  await page.keyboard.press("Enter");
  await expect(summary).toHaveAttribute("aria-expanded", "true");
  const reads = work.getByRole("button", { name: "Read 6 files in School" });
  await expect(reads).toHaveAttribute("aria-expanded", "false");
  await reads.focus();
  await page.keyboard.press("Enter");
  await expect(work.locator('[data-slot="file-chip"][data-path="notes/week-3.md"]')).toBeVisible();
  await expect(work.getByRole("button", { name: "Checked your Canvas announcements" })).toBeVisible();
  await expect(work.getByText("Used frobnicate widget")).toBeVisible();
  await expect(work.getByRole("button", { name: "Ran wc -l notes/week-6.md" })).toBeVisible();
  await expect(work.getByText("didn’t work, carried on without it")).toBeVisible();
  await shot(page, "expanded");

  await scale2(page);
  await work.scrollIntoViewIfNeeded();
  await shot(page, "expanded-scale-2");
  // Twice the size, nothing runs off the side.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
  await page.evaluate(() => (document.documentElement.style.zoom = ""));
  await page.emulateMedia({ forcedColors: "active" });
  await shot(page, "expanded-forced-colors");
});

test("Phaethon's own agent shows the same steps, and keeps going between them", async ({ page }) => {
  const reads = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => ({ name: "read_file", input: { path: `notes/week-${from + i}.md` }, id: `r${from + i}` }));
  core = await startCore({
    setup: notes,
    script: {
      claude: true,
      steps: [
        { text: "", tools: reads(1, 3) },
        { delayMs: 2500, tools: [...reads(4, 6), { name: "search_files", input: { query: "induction" }, id: "s1" }] },
        { delayMs: 1500, text: "Weeks 1 to 6 all use strong induction." },
      ],
    },
  });
  await core.open(page);
  await composer(page).fill("What do my notes cover?");
  await page.keyboard.press("Enter");
  const work = page.locator('[data-slot="work-group"]').first();
  // Between two steps the line doesn't flash "done": it says the reply is still working, with what is done above it.
  await expect(work.locator('[data-slot="activity-line"]:not([data-motion-pop-id])')).toHaveText("Thinking…");
  await expect(work.locator('[data-slot="activity-trail"]').getByText("Read 3 files in School")).toBeVisible();
  await expect(work).toHaveAttribute("data-live", "");
  await page.emulateMedia({ forcedColors: "active" });
  await shot(page, "progress-forced-colors");
  await page.emulateMedia({ forcedColors: "none" });
  await expect(work.locator('[data-slot="activity-trail"]').getByText("Read 6 files in School")).toBeVisible();
  await scale2(page);
  await shot(page, "progress-scale-2");
  await page.evaluate(() => (document.documentElement.style.zoom = ""));
  await expect(page.getByText("Weeks 1 to 6 all use strong induction.")).toBeVisible();
  await expect(work.getByRole("button", { name: /Read 6 files in School, searched your School files/ })).toBeVisible();
  await expect(work.locator('[data-slot="activity-meta"]')).toContainText("7 steps");
});

test("with reduced motion the steps still update, without sliding", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  core = await startCore({ setup: (home) => agents(home), env: agentEnv({ FAKE_STEP_MS: "150", FAKE_USAGE: usage(12) }) });
  await core.open(page);
  await composer(page).fill("manytools please");
  await page.keyboard.press("Enter");
  const work = page.locator('[data-slot="work-group"]').first();
  await expect(work.locator('[data-slot="activity-trail"]').getByText("Read 6 files in School")).toBeVisible();
  // Rows are in place as soon as they exist: no transform is ever applied.
  const moved = await work.locator('[data-slot="activity-step"]').first().evaluate((el) => getComputedStyle(el).transform);
  expect(moved === "none" || moved === "matrix(1, 0, 0, 1, 0, 0)").toBe(true);
  await expect(page.getByText("Reply 1.")).toBeVisible();
  await expect(work.getByRole("button", { name: /Read 7 files in School/ })).toBeVisible();
});

test("at 80% of a plan window a quiet line says so, with when it resets and a switch", async ({ page }) => {
  core = await startCore({ setup: (home) => agents(home, { codex: true }), env: agentEnv({ FAKE_USAGE: usage(82) }) });
  await core.open(page);
  const notice = page.locator('[data-slot="usage-notice"]');
  await expect(notice).toContainText(/Claude has used 82% of its 5-hour limit · resets (?:[A-Z][a-z]+ )?at \d/);
  await expect(notice).toHaveAttribute("data-level", "near");
  expect(await contrast(notice)).toBeGreaterThanOrEqual(4.5);
  await shot(page, "warning-80");
  await scale2(page);
  // Twice the size, the line wraps: which limit and when it resets are never cut off.
  await expect(notice).toContainText(/5-hour limit · resets (?:[A-Z][a-z]+ )?at \d/);
  expect(await notice.locator("span").first().evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await shot(page, "warning-80-scale-2");
  await page.evaluate(() => (document.documentElement.style.zoom = ""));
  await page.emulateMedia({ forcedColors: "active" });
  await shot(page, "warning-80-forced-colors");
  await page.emulateMedia({ forcedColors: "none" });

  // It never gets in the way of a message.
  await composer(page).fill("hello");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Reply 1.")).toBeVisible();
  await expect(page.locator('[data-slot="usage-ask"]')).toHaveCount(0);

  // Opening conversations and finishing replies read the plan once, not once each.
  await page.getByRole("button", { name: "New chat", exact: true }).first().click();
  await expect(notice).toBeVisible();
  await page.getByRole("navigation").getByRole("button", { name: "hello" }).click();
  await expect(page.getByText("Reply 1.")).toBeVisible();
  const asked = fs.readFileSync(path.join(core.home, "fake", "usage.log"), "utf8").trim().split("\n").length;
  expect(asked).toBe(1);

  // One click moves the conversation to another assistant that is ready, and the warning goes with the old one.
  await notice.getByRole("button", { name: "Switch to ChatGPT" }).click();
  await expect(notice).toHaveCount(0);
  await expect(page.getByRole("button", { name: /ChatGPT default/ })).toBeVisible();
});

test("the warning can be hidden, and stays hidden", async ({ page }) => {
  core = await startCore({ setup: (home) => agents(home), env: agentEnv({ FAKE_USAGE: usage(88) }) });
  await core.open(page);
  const notice = page.locator('[data-slot="usage-notice"]');
  await expect(notice).toBeVisible();
  // With nothing else set up, the action leads to adding an assistant.
  await expect(notice.getByRole("button", { name: "Add another AI" })).toBeVisible();
  await notice.getByRole("button", { name: "Hide this warning" }).click();
  await expect(notice).toHaveCount(0);
  await composer(page).fill("hello");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Reply 1.")).toBeVisible();
  await expect(notice).toHaveCount(0);
});

test("at 95% sending asks once first, and Enter again sends", async ({ page }) => {
  core = await startCore({ setup: (home) => agents(home, { codex: true }), env: agentEnv({ FAKE_USAGE: usage(96) }) });
  await core.open(page);
  const notice = page.locator('[data-slot="usage-notice"]');
  await expect(notice).toContainText("Claude has almost reached its 5-hour limit (96%)");
  await expect(notice).toHaveAttribute("data-level", "critical");
  await shot(page, "warning-95");

  await composer(page).fill("hello");
  await page.keyboard.press("Enter");
  const ask = page.getByRole("alert").filter({ hasText: "Claude has almost reached its 5-hour limit" });
  await expect(ask).toBeVisible();
  await expect(ask).toContainText("Press Enter again to send anyway.");
  await expect(ask.getByRole("button", { name: "Switch to ChatGPT" })).toBeVisible();
  expect(await contrast(ask.locator("p span").first())).toBeGreaterThanOrEqual(4.5);
  expect(await contrast(ask.locator("p span").last())).toBeGreaterThanOrEqual(4.5);
  // Nothing was sent, and the message is still in the box with focus.
  await expect(page.locator('[data-role="user"]')).toHaveCount(0);
  await expect(composer(page)).toHaveValue("hello");
  await expect(composer(page)).toBeFocused();
  await shot(page, "warning-95-before-sending");
  await scale2(page);
  await shot(page, "warning-95-before-sending-scale-2");
  await page.evaluate(() => (document.documentElement.style.zoom = ""));
  await page.emulateMedia({ forcedColors: "active" });
  await shot(page, "warning-95-before-sending-forced-colors");
  await page.emulateMedia({ forcedColors: "none" });
  // In the dark theme the card's words are as readable.
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.waitForTimeout(400);
  expect(await contrast(ask.locator("p span").first())).toBeGreaterThanOrEqual(4.5);
  expect(await contrast(ask.locator("p span").last())).toBeGreaterThanOrEqual(4.5);
  await shot(page, "warning-95-before-sending-dark");
  await page.emulateMedia({ colorScheme: "light" });

  await page.keyboard.press("Enter");
  await expect(page.getByText("Reply 1.")).toBeVisible();
  await expect(ask).toHaveCount(0);
  // The reply shows before its turn ends, and Enter sends nothing while a turn runs.
  await expect(page.getByRole("button", { name: "Stop" })).toHaveCount(0);
  // Asked once: the next message goes straight out.
  await composer(page).fill("again");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Reply 2.")).toBeVisible();
});

test("a reply that stops at the plan's limit says when it resets and retries with another assistant in one click", async ({ page }) => {
  core = await startCore({
    setup: (home) => agents(home, { codex: true, settings: { autoFallback: false } }),
    env: agentEnv({ FAKE_USAGE: usage(100) }),
  });
  await core.open(page);
  await expect(page.locator('[data-slot="usage-notice"]')).toContainText("Claude has reached its 5-hour limit");
  await composer(page).fill("planlimit");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Send anyway" }).click();

  const card = page.locator('[data-slot="limit-card"]');
  await expect(card).toContainText("Claude has reached its 5-hour limit");
  await expect(card.locator('[data-slot="limit-detail"]')).toHaveText(/^It resets (?:[A-Z][a-z]+ )?at \d{1,2}:\d{2}/);
  // The card says it; the line under the composer doesn't say it again.
  await expect(page.locator('[data-slot="usage-notice"]')).toHaveCount(0);
  await shot(page, "limit-reached");
  await scale2(page);
  await shot(page, "limit-reached-scale-2");
  await page.evaluate(() => (document.documentElement.style.zoom = ""));
  await page.emulateMedia({ forcedColors: "active" });
  await shot(page, "limit-reached-forced-colors");
  await page.emulateMedia({ forcedColors: "none" });

  await card.getByRole("button", { name: "Retry with ChatGPT" }).click();
  await expect(card).toHaveCount(0);
  await expect(page.locator('[data-role="assistant"]').last()).toHaveAttribute("data-status", "done");
  await expect(page.locator('[data-role="user"]')).toHaveCount(1);
  await expect(page.getByRole("button", { name: /ChatGPT default/ })).toBeVisible();
});
