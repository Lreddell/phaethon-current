import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { expect, startCore, test, type Core } from "./core";

/**
 * Chat folders in the sidebar: every folder, a searchable shortcut in the
 * heading, and three conversations each, then a "Show all" row (every
 * conversation on the folder's page); a folder opens its page, laid out as a
 * new chat, where a new chat files into it; folders fold away again when you
 * go elsewhere, and the list holds still when you choose one.
 */

let core: Core | undefined;
test.afterEach(async () => {
  await core?.stop();
  core = undefined;
});

const f = (n: number) => `f-${String(n).repeat(16)}`;
const id = (i: number) => String(1_600_000_000_000 + i);
const titles = ["Cell respiration notes", "Essay feedback", "Midterm review plan", "Reading summary", "Group project roles", "Flashcards for exam", "Weekly schedule", "Lab report draft", "Thesis outline", "Sources to check", "Interview questions", "Budget for trip"];
const stateDir = (home: string) => path.join(home, "Phaethon", "default", "spaces", "school", ".phaethon");

/** Twelve conversations seven hours apart; five folders, three of them holding some. */
function seed(home: string) {
  const dir = path.join(stateDir(home), "threads");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(stateDir(home), "space.json"), JSON.stringify({ name: "School" }));
  const now = Date.now();
  titles.forEach((title, i) => {
    const file = path.join(dir, `${id(i)}.json`);
    fs.writeFileSync(file, JSON.stringify([{ role: "user", content: [{ type: "text", text: `${title} ${i}` }] }]));
    const t = new Date(now - i * 7 * 3_600_000);
    fs.utimesSync(file, t, t);
  });
  const chats: Record<string, string> = {};
  for (const i of [0, 3, 6, 9]) chats[id(i)] = f(1);
  for (const i of [1, 4]) chats[id(i)] = f(2);
  chats[id(7)] = f(3);
  fs.writeFileSync(
    path.join(stateDir(home), "folders.json"),
    JSON.stringify({
      items: [
        { id: f(1), name: "Biology lab", hue: 150, icon: "study" },
        { id: f(2), name: "Essays", hue: 262, icon: "fileText" },
        { id: f(3), name: "Meetings", hue: 50, icon: "mic" },
        { id: f(4), name: "Trips", hue: 20, icon: "research" },
        { id: f(5), name: "Archive", hue: 330, icon: "folder" },
      ],
      chats,
    }),
  );
}

const nav = (page: Page) => page.getByRole("navigation", { name: "Spaces and conversations" });
const folder = (page: Page, name: string) => nav(page).getByRole("button", { name, exact: true });
const chat = (page: Page, i: number) => nav(page).getByRole("button", { name: new RegExp(`^${titles[i]} ${i}\\b`) });
const findFolder = (page: Page) => nav(page).getByRole("combobox", { name: "Find a folder" });
/** A folder's chevron shows on hover; this is the one to fold or unfold it with the pointer. */
async function toggle(page: Page, name: string) {
  await folder(page, name).hover();
  await nav(page).getByRole("button", { name: new RegExp(`^(Expand|Collapse) ${name}$`) }).click();
}

async function boot(page: Page, script?: object) {
  core = await startCore({ setup: seed, script });
  await core.open(page);
  await expect(folder(page, "Biology lab")).toBeVisible();
}

test("the sidebar shows all folders and three conversations each; a folder opens its home, where a new chat files into it", async ({ page }) => {
  await boot(page, { steps: [{ text: "Here is a plan." }] });
  const n = nav(page);

  // All five folders are directly available, including the two empty ones.
  await expect(folder(page, "Biology lab")).toBeVisible();
  await expect(folder(page, "Essays")).toBeVisible();
  await expect(folder(page, "Meetings")).toBeVisible();
  await expect(folder(page, "Trips")).toBeVisible();
  await expect(folder(page, "Archive")).toBeVisible();
  await expect(findFolder(page)).toBeVisible();

  // The open conversation's folder is open, three conversations in it, the open one included.
  await expect(folder(page, "Biology lab")).toHaveAttribute("aria-expanded", "true");
  await expect(chat(page, 0)).toBeVisible();
  await expect(chat(page, 3)).toBeVisible();
  await expect(chat(page, 6)).toBeVisible();
  await expect(chat(page, 9)).toHaveCount(0);
  await expect(n.getByRole("button", { name: "Show all 4 conversations" })).toBeVisible();

  // The folder's name opens its page: the folder as the heading, the composer, its three newest conversations.
  await folder(page, "Biology lab").click();
  await expect(page.getByRole("heading", { level: 1, name: "Biology lab" })).toBeVisible();
  await expect(folder(page, "Biology lab")).toHaveAttribute("aria-current", "page");
  // Its composer has the model picker, not a placeholder that never resolves (the page loads the new chat's model itself).
  await expect(page.getByTestId("model-picker")).toBeVisible();
  // The folder's row is what is selected, not New chat, and its tab is a page, not an italic preview.
  await expect(n.getByRole("button", { name: "New chat" })).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator("[data-tab] .italic")).toHaveCount(0);
  const list = page.getByRole("region", { name: "Conversations in Biology lab" });
  await expect(list.getByRole("button", { name: /^Cell respiration notes 0/ })).toBeVisible();
  await expect(list.getByRole("button", { name: /^Sources to check 9/ })).toHaveCount(0);
  await list.getByRole("button", { name: "Show all 4 conversations" }).click();
  await expect(list.getByRole("button", { name: /^Sources to check 9/ })).toBeVisible();

  // A chat started here is filed into the folder.
  await page.getByRole("textbox", { name: "Message" }).fill("plan the next lab");
  await page.getByRole("textbox", { name: "Message" }).press("Enter");
  await expect(page.locator('[data-role="assistant"]').last()).toContainText("Here is a plan.");
  await expect
    .poll(() => {
      const saved = JSON.parse(fs.readFileSync(path.join(stateDir(core!.home), "folders.json"), "utf8")) as { chats: Record<string, string> };
      return Object.entries(saved.chats).filter(([, to]) => to === f(1)).length;
    })
    .toBe(5);
  await expect(n.getByRole("button", { name: /^plan the next lab/ })).toBeVisible();
  await expect(n.getByRole("button", { name: "Show all 5 conversations" })).toBeVisible();
});

test("folder search opens any folder, and Show all opens its page with every conversation", async ({ page }) => {
  await boot(page);
  const n = nav(page);
  const heading = n.getByRole("button", { name: "Folders", exact: true });
  await heading.click();
  await expect(heading).toHaveAttribute("aria-expanded", "false");
  await findFolder(page).click();
  const search = page.getByRole("combobox", { name: "Search folders" });
  await expect(search).toBeFocused();
  await expect(page.getByRole("option", { name: "Archive" })).toBeVisible();
  await search.fill("tri");
  await expect(page.getByRole("option", { name: "Trips" })).toBeVisible();
  await expect(page.getByRole("option", { name: "Essays" })).toHaveCount(0);
  await search.press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: "Trips" })).toBeVisible();
  // Search unfolds the block and reveals the result.
  await expect(heading).toHaveAttribute("aria-expanded", "true");
  await expect(folder(page, "Trips")).toHaveAttribute("aria-current", "page");

  // Arrows traverse the folders. Tab from the heading reaches search and Enter opens it.
  await folder(page, "Meetings").focus();
  await page.keyboard.press("ArrowDown");
  await expect(folder(page, "Trips")).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(folder(page, "Meetings")).toBeFocused();
  await heading.focus();
  await page.keyboard.press("Tab");
  await expect(findFolder(page)).toBeFocused();
  await expect(page.getByRole("option")).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("option", { name: "Archive" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("option", { name: "Archive" })).toHaveCount(0);

  // Escape puts the list away and leaves focus on the trigger.
  await findFolder(page).click();
  await expect(page.getByRole("combobox", { name: "Search folders" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("option", { name: "Archive" })).toHaveCount(0);
  await expect(findFolder(page)).toBeFocused();

  // A folder's own "Show all" lists every conversation on its page, the page already open or not.
  await folder(page, "Biology lab").click();
  const list = page.getByRole("region", { name: "Conversations in Biology lab" });
  await expect(list.getByRole("button", { name: /^Sources to check 9/ })).toHaveCount(0);
  await n.getByRole("button", { name: "Show all 4 conversations" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Biology lab" })).toBeVisible();
  await expect(list.getByRole("button", { name: /^Sources to check 9/ })).toBeVisible();
  await list.getByRole("button", { name: /^Sources to check 9/ }).click();
  await expect(page.locator("[data-slot=app-header]")).toContainText("Sources to check 9");
});

test("folders fold away when you go elsewhere, the top folder holds still, and the block folds", async ({ page }) => {
  await boot(page);
  const n = nav(page);
  const expanded = (name: string) => expect(folder(page, name)).toHaveAttribute("aria-expanded", "true");
  const folded = (name: string) => expect(folder(page, name)).toHaveAttribute("aria-expanded", "false");
  // The newest conversation is open, so its folder is open.
  await expanded("Biology lab");

  // Somewhere outside it: it folds.
  await chat(page, 2).click();
  await folded("Biology lab");

  // Opened by hand, a folder stays open while you work inside it.
  await toggle(page, "Essays");
  await chat(page, 1).click();
  await expanded("Essays");
  await chat(page, 5).click();
  await folded("Essays");

  // With the second folder open, choosing the top one leaves it where it was.
  await toggle(page, "Essays");
  const top = folder(page, "Biology lab");
  const before = await top.boundingBox();
  await top.click();
  await expect(page.getByRole("heading", { level: 1, name: "Biology lab" })).toBeVisible();
  await expect(top).toBeInViewport();
  expect((await top.boundingBox())!.y).toBe(before!.y);

  // The whole block folds under its label, and stays folded.
  const label = n.getByRole("button", { name: "Folders", exact: true });
  await expect(label).toHaveAttribute("aria-expanded", "true");
  await label.click();
  await expect(label).toHaveAttribute("aria-expanded", "false");
  await expect(folder(page, "Essays")).toHaveCount(0);
  await page.reload();
  await expect(n.getByRole("button", { name: "Folders", exact: true })).toHaveAttribute("aria-expanded", "false");
  await expect(folder(page, "Essays")).toHaveCount(0);
});

test("a space without folders shows no folders block", async ({ page }) => {
  core = await startCore({
    setup: (home) => {
      fs.mkdirSync(path.join(stateDir(home), "threads"), { recursive: true });
      fs.writeFileSync(path.join(stateDir(home), "space.json"), JSON.stringify({ name: "School" }));
      fs.writeFileSync(path.join(stateDir(home), "threads", `${id(0)}.json`), JSON.stringify([{ role: "user", content: [{ type: "text", text: "Hello there" }] }]));
    },
  });
  await core.open(page);
  await expect(nav(page).getByRole("button", { name: /^Hello there/ })).toBeVisible();
  await expect(nav(page).getByRole("button", { name: "Folders", exact: true })).toHaveCount(0);
  await expect(nav(page).getByText("Folders", { exact: true })).toHaveCount(0);
});
