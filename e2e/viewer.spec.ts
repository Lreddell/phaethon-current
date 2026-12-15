import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { expect, startCore, switchSpace, test, type Core } from "./core";

/**
 * The file viewer's continuity and live updates against the real core: a
 * space's open files stay open through other chats, pages, spaces and a
 * reload; Settings puts the panel away and brings it back as it was; and a
 * file changed, replaced or deleted on disk (as a CLI agent would) shows in
 * its tab without anyone touching it.
 */

let core: Core | undefined;
test.afterEach(async () => {
  await core?.stop();
  core = undefined;
});

const SHOTS = path.resolve(import.meta.dirname, "..", "ui-shots", "viewer");
const shot = (page: Page, name: string) => page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
const space = (home: string, ...p: string[]) => path.join(home, "Phaethon", "default", "spaces", "school", ...p);
const long = (title: string) => `# ${title}\n\n${Array.from({ length: 120 }, (_, i) => `Line ${i + 1} of the plan.`).join("\n\n")}\n`;
const svg = (colour: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80" fill="${colour}"/></svg>`;

function seed(home: string) {
  const w = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(space(home, rel)), { recursive: true });
    fs.writeFileSync(space(home, rel), text);
  };
  w("notes/plan.md", long("Study plan"));
  w("notes/week6.md", "# Week 6\n\nGraphs and trees.\n");
  w("notes/pic.svg", svg("red"));
  w(".phaethon/space.json", JSON.stringify({ name: "School", educationEnabled: true }));
}

const composer = (page: Page) => page.getByRole("textbox", { name: "Message" });
const viewer = (page: Page) => page.getByRole("complementary", { name: "Files" });
const tabs = (page: Page) => page.getByRole("tablist", { name: "Open files" });
const views = (page: Page) => page.getByRole("list", { name: "Views" });
/** The scroll area of the file on show. */
const scroller = (page: Page) => viewer(page).locator("section:not([hidden]) .page-scroll");

/** Opens the Files page and the named files from its tree, in order. */
async function openFiles(page: Page, ...names: string[]) {
  await views(page).getByRole("button", { name: /^Files/ }).click();
  const tree = page.getByRole("tree", { name: "Files in School" });
  const notes = tree.getByRole("treeitem", { name: /^notes,/ });
  if ((await notes.getAttribute("aria-expanded")) !== "true") await notes.click();
  for (const name of names) {
    await tree.getByRole("treeitem", { name: new RegExp(`^${name.replace(".", "\\.")},`) }).click();
    await expect(tabs(page).getByRole("tab", { name })).toHaveAttribute("aria-selected", "true");
  }
}

async function expectTabs(page: Page, names: string[], active: string) {
  await expect(tabs(page).getByRole("tab")).toHaveCount(names.length);
  for (const name of names) await expect(tabs(page).getByRole("tab", { name })).toBeVisible();
  await expect(tabs(page).getByRole("tab", { name: active })).toHaveAttribute("aria-selected", "true");
}

test("one file mentioned three ways opens one tab", async ({ page }) => {
  core = await startCore({ setup: seed, script: { claude: true, steps: [{ text: "See `notes/plan.md`, then `./notes/plan.md`, and `plan.md`." }] } });
  await core.open(page);
  await composer(page).fill("where is the plan");
  await page.keyboard.press("Enter");
  const reply = page.locator('[data-role="assistant"]').last();
  await expect(reply).toContainText("See");
  for (const name of ["notes/plan.md", "./notes/plan.md", "plan.md"]) {
    await reply.locator('[data-slot="file-chip"]', { hasText: new RegExp(`^${name.replace(/[./]/g, "\\$&")}$`) }).first().click();
    await expect(tabs(page).getByRole("tab", { name: "plan.md" })).toHaveAttribute("aria-selected", "true");
  }
  await expect(tabs(page).getByRole("tab")).toHaveCount(1);
});

test("file:// links, escaped names and line suffixes in a reply open the file; a link to nothing is plain words", async ({ page }) => {
  core = await startCore({
    setup: (home) => {
      seed(home);
      fs.writeFileSync(space(home, "notes", "week 7.md"), "# Week 7\n\nRecursion.\n");
      // The reply names real paths, so it is written once the home is known.
      const url = `file://${space(home, "notes", "week 7.md").split(path.sep).join("/").replace(/ /g, "%20")}`;
      const text = `Read [week seven](${url}), then [week six](${space(home, "notes", "week6.md")}:2). See [above](#top).`;
      fs.writeFileSync(path.join(home, "fake-script.json"), JSON.stringify({ claude: true, steps: [{ text }] }));
    },
    script: { claude: true, steps: [] },
  });
  await core.open(page);
  await composer(page).fill("which notes");
  await page.keyboard.press("Enter");
  const reply = page.locator('[data-role="assistant"]').last();
  await expect(reply).toContainText("See above.");
  await reply.locator('[data-slot="file-chip"]', { hasText: "week seven" }).click();
  await expect(tabs(page).getByRole("tab", { name: "week 7.md" })).toHaveAttribute("aria-selected", "true");
  await expect(viewer(page)).toContainText("Recursion.");
  await reply.locator('[data-slot="file-chip"]', { hasText: "week six" }).click();
  await expect(tabs(page).getByRole("tab", { name: "week6.md" })).toHaveAttribute("aria-selected", "true");
  await expect(viewer(page)).toContainText("Graphs and trees.");
  // Nothing in the reply looks like a link and does nothing.
  await expect(reply.locator(".md-link")).toHaveCount(0);
  await expect(reply.locator('[data-slot="file-chip"]')).toHaveCount(2);
});

test("the viewer stays away from Study and is back as it was on Files", async ({ page }) => {
  core = await startCore({ setup: seed, script: { claude: true, steps: [{ text: "Done." }] } });
  await core.open(page);
  await openFiles(page, "plan.md");
  await views(page).getByRole("button", { name: /^Study/ }).click();
  await expect(viewer(page)).toBeHidden();
  await views(page).getByRole("button", { name: /^Files/ }).click();
  await expect(viewer(page)).toBeVisible();
  await expect(tabs(page).getByRole("tab", { name: "plan.md" })).toHaveAttribute("aria-selected", "true");
});

test("open files stay open through another chat, Grades, another space and a reload", async ({ page }) => {
  core = await startCore({ setup: seed, script: { claude: true, steps: [{ text: "First answer." }, { text: "Second answer." }] } });
  await core.open(page);
  await composer(page).fill("first question");
  await page.keyboard.press("Enter");
  await expect(page.locator('[data-role="assistant"]').last()).toContainText("First answer.");

  await openFiles(page, "plan.md", "week6.md");
  await tabs(page).getByRole("tab", { name: "plan.md" }).click();
  await expect(viewer(page).getByRole("heading", { name: "Study plan" })).toBeVisible();
  await scroller(page).evaluate((el) => el.scrollTo(0, 700));
  await shot(page, "1-two-files-open");

  // Another chat in the same space.
  await page.getByRole("button", { name: "New chat", exact: true }).first().click();
  await composer(page).fill("second question");
  await page.keyboard.press("Enter");
  await expect(page.locator('[data-role="assistant"]').last()).toContainText("Second answer.");
  await expectTabs(page, ["plan.md", "week6.md"], "plan.md");

  // Grades, then back to the first chat.
  await views(page).getByRole("button", { name: /^Grades/ }).click();
  await expect(views(page).getByRole("button", { name: /^Grades/ })).toHaveAttribute("aria-current", "page");
  // Grades is its own page: the viewer is put away there, its tabs kept for the chat.
  await expect(viewer(page)).toBeHidden();
  await shot(page, "2-grades-tabs-intact");
  await page.getByRole("navigation", { name: "Spaces and conversations" }).getByRole("button", { name: /^first question/ }).click();
  await expect(page.locator('[data-role="assistant"]').last()).toContainText("First answer.");
  await expectTabs(page, ["plan.md", "week6.md"], "plan.md");
  await expect(viewer(page).getByRole("heading", { name: "Study plan" })).toBeVisible();
  expect(await scroller(page).evaluate((el) => el.scrollTop)).toBe(700);

  // Another space has its own (none); coming back restores these, where they were.
  await switchSpace(page, "Work");
  await expect(viewer(page)).toHaveCount(0);
  await switchSpace(page, "School");
  await expectTabs(page, ["plan.md", "week6.md"], "plan.md");
  await expect(viewer(page).getByRole("heading", { name: "Study plan" })).toBeVisible();
  await expect.poll(() => scroller(page).evaluate((el) => el.scrollTop)).toBe(700);
  await shot(page, "3-back-from-other-space");

  // And they are there the next time the app opens.
  await page.reload();
  await expectTabs(page, ["plan.md", "week6.md"], "plan.md");
  await expect(viewer(page).getByRole("heading", { name: "Study plan" })).toBeVisible();
  // A restored tab that wasn't on show loads when it is chosen.
  await tabs(page).getByRole("tab", { name: "week6.md" }).click();
  await expect(viewer(page).getByText("Graphs and trees.")).toBeVisible();
});

test("Settings puts the viewer away and brings it back as it was", async ({ page }) => {
  core = await startCore({ setup: seed });
  await core.open(page);
  await openFiles(page, "week6.md", "plan.md");
  await expect(viewer(page).getByRole("heading", { name: "Study plan" })).toBeVisible();
  await scroller(page).evaluate((el) => el.scrollTo(0, 900));
  await tabs(page).getByRole("tab", { name: "plan.md" }).focus();

  await page.keyboard.press("ControlOrMeta+Comma");
  await expect(page.getByRole("navigation", { name: "Settings" })).toBeVisible();
  await expect(viewer(page)).toHaveCount(0);
  await expect(page.getByText("Study plan")).toBeHidden();
  await shot(page, "4-settings-viewer-hidden");
  // F6 moves between what is on screen; the hidden viewer isn't one of the stops.
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press("F6");
    expect(await page.evaluate(() => !!document.activeElement?.closest('aside[aria-label="Files"]'))).toBe(false);
  }

  await page.locator("[data-slot=sidebar] button, nav button").first().focus();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Escape");
  await expect(page.getByRole("navigation", { name: "Settings" })).toHaveCount(0);
  await expectTabs(page, ["week6.md", "plan.md"], "plan.md");
  await expect(viewer(page).getByRole("heading", { name: "Study plan" })).toBeVisible();
  expect(await scroller(page).evaluate((el) => el.scrollTop)).toBe(900);
  await shot(page, "5-settings-closed-restored");
});

test("focus in the viewer comes back to it when Settings closes", async ({ page }) => {
  core = await startCore({ setup: seed });
  await core.open(page);
  await openFiles(page, "week6.md");
  await tabs(page).getByRole("tab", { name: "week6.md" }).focus();
  await page.keyboard.press("ControlOrMeta+Comma");
  await expect(page.getByRole("navigation", { name: "Settings" })).toBeVisible();
  await expect(viewer(page)).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+Comma");
  await expect(page.getByRole("navigation", { name: "Settings" })).toHaveCount(0);
  await expect(tabs(page).getByRole("tab", { name: "week6.md" })).toBeFocused();
});

test("a file changed on disk shows in its tab without being touched", async ({ page }) => {
  core = await startCore({ setup: seed });
  const home = core.home;
  await core.open(page);
  await openFiles(page, "pic.svg", "week6.md", "plan.md");
  await expect(viewer(page).getByRole("heading", { name: "Study plan" })).toBeVisible();
  await scroller(page).evaluate((el) => el.scrollTo(0, 800));

  // The file on show is rewritten in place: the new text is there, where the reader was.
  fs.writeFileSync(space(home, "notes/plan.md"), long("Study plan, revised").replace("Line 30 of the plan.", "Line 30, rewritten by an agent."));
  await expect(viewer(page).getByRole("heading", { name: "Study plan, revised" })).toBeAttached();
  await expect(viewer(page).getByText("Line 30, rewritten by an agent.")).toBeAttached();
  expect(await scroller(page).evaluate((el) => el.scrollTop)).toBe(800);
  await expect(viewer(page).getByRole("status")).toHaveText("plan.md updated.");
  await shot(page, "6-live-update-in-place");

  // A tab in the background is replaced the way an editor saves (a copy renamed over it): it is current when shown.
  fs.writeFileSync(space(home, "notes/week6.md.tmp"), "# Week 6\n\nNow with shortest paths.\n");
  fs.renameSync(space(home, "notes/week6.md.tmp"), space(home, "notes/week6.md"));
  await expect(viewer(page).getByText("Now with shortest paths.")).toBeAttached();
  await tabs(page).getByRole("tab", { name: "week6.md" }).click();
  await expect(viewer(page).getByText("Now with shortest paths.")).toBeVisible();
  await expect(viewer(page).getByText("Graphs and trees.")).toHaveCount(0);

  // A picture is drawn again from its new bytes.
  await tabs(page).getByRole("tab", { name: "pic.svg" }).click();
  const img = viewer(page).getByRole("img", { name: "pic.svg" });
  const before = await img.getAttribute("src");
  fs.writeFileSync(space(home, "notes/pic.svg"), svg("blue"));
  await expect.poll(() => img.getAttribute("src")).not.toBe(before);
  const pixel = () =>
    img.evaluate(async (el: HTMLImageElement) => {
      await el.decode();
      const c = document.createElement("canvas");
      c.width = c.height = 1;
      const ctx = c.getContext("2d")!;
      ctx.drawImage(el, 10, 10, 1, 1, 0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)];
    });
  await expect.poll(pixel).toEqual([0, 0, 255]);

  // Deleted: the tab says so and keeps what was last read. Put back: it is shown as it now is.
  await tabs(page).getByRole("tab", { name: "week6.md" }).click();
  fs.rmSync(space(home, "notes/week6.md"));
  await expect(viewer(page).locator('section:not([hidden]) [data-slot="file-gone"]')).toHaveText("Moved or deleted. This is the last version Phaethon read.");
  await expect(tabs(page).getByRole("tab", { name: "week6.md, moved or deleted" })).toBeVisible();
  await expect(viewer(page).getByText("Now with shortest paths.")).toBeVisible();
  await expect(viewer(page).getByRole("status")).toHaveText("week6.md was moved or deleted.");
  await shot(page, "7-deleted-file");
  fs.writeFileSync(space(home, "notes/week6.md"), "# Week 6\n\nBack again.\n");
  await expect(viewer(page).getByText("Back again.")).toBeVisible();
  await expect(viewer(page).locator('[data-slot="file-gone"]')).toHaveCount(0);
  await expect(tabs(page).getByRole("tab", { name: "week6.md, moved or deleted" })).toHaveCount(0);
});
