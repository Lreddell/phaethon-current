import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { expect, startCore, test, type Core } from "./core";

/**
 * Chat folders in the sidebar: at most three folders and three conversations
 * each, the rest in the folder panel with search; a folder opens its home page,
 * where a new chat files into it; folders fold away again when you go
 * elsewhere, and the list holds still when you choose one.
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

async function boot(page: Page, script?: object) {
  core = await startCore({ setup: seed, script });
  await core.open(page);
  await expect(folder(page, "Biology lab")).toBeVisible();
}

test("the sidebar shows three folders and three conversations each; a folder opens its home, where a new chat files into it", async ({ page }) => {
  await boot(page, { steps: [{ text: "Here is a plan." }] });
  const n = nav(page);

  // Three folders, chosen by use; the rest are a row away.
  await expect(folder(page, "Biology lab")).toBeVisible();
  await expect(folder(page, "Essays")).toBeVisible();
  await expect(folder(page, "Meetings")).toBeVisible();
  await expect(folder(page, "Trips")).toHaveCount(0);
  await expect(n.getByRole("button", { name: "All folders (5)" })).toBeVisible();

  // The open conversation's folder is open, three conversations in it, the open one included.
  await expect(n.getByRole("button", { name: "Collapse Biology lab" })).toBeVisible();
  await expect(chat(page, 0)).toBeVisible();
  await expect(chat(page, 3)).toBeVisible();
  await expect(chat(page, 6)).toBeVisible();
  await expect(chat(page, 9)).toHaveCount(0);
  await expect(n.getByRole("button", { name: "All 4 conversations" })).toBeVisible();

  // The folder's name opens its home page; the chevron alone folds it.
  await folder(page, "Biology lab").click();
  await expect(page.getByRole("heading", { level: 1, name: "Biology lab" })).toBeVisible();
  await expect(folder(page, "Biology lab")).toHaveAttribute("aria-current", "page");
  const list = page.getByRole("region", { name: "Conversations" });
  await expect(list.getByRole("button")).toHaveCount(4);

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
  await expect(n.getByRole("button", { name: "All 5 conversations" })).toBeVisible();
});

test("the folder panel searches folders and conversations, and closes back to where it opened", async ({ page }) => {
  await boot(page);
  const n = nav(page);
  const opener = n.getByRole("button", { name: "All folders (5)" });
  await opener.click();
  const panel = page.getByRole("region", { name: "All folders" });
  await expect(panel).toBeVisible();
  await expect(panel.getByRole("button", { name: /^Archive/ })).toBeVisible();

  const search = panel.getByRole("searchbox", { name: "Search folders and conversations" });
  await search.fill("weekly");
  await expect(panel.getByRole("button", { name: /^Weekly schedule 6/ })).toBeVisible();
  await expect(panel.getByRole("button", { name: /^Essay feedback 1/ })).toHaveCount(0);
  await search.fill("essays");
  await expect(panel.getByRole("button", { name: /^Essay feedback 1/ })).toBeVisible();
  await expect(panel.getByRole("button", { name: /^Weekly schedule 6/ })).toHaveCount(0);

  // Escape clears the search first, then closes the panel.
  await page.keyboard.press("Escape");
  await expect(search).toHaveValue("");
  await expect(panel).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(opener).toBeFocused();

  // A folder's own "All" row opens the panel on that folder; choosing a conversation closes it.
  await n.getByRole("button", { name: "All 4 conversations" }).click();
  await expect(panel).toBeVisible();
  await panel.getByRole("button", { name: /^Sources to check 9/ }).click();
  await expect(panel).toHaveCount(0);
  await expect(page.locator("[data-slot=app-header]")).toContainText("Sources to check 9");
});

test("folders fold away when you go elsewhere, the top folder holds still, and the block folds", async ({ page }) => {
  await boot(page);
  const n = nav(page);
  // The newest conversation is open, so its folder is open.
  await expect(n.getByRole("button", { name: "Collapse Biology lab" })).toBeVisible();

  // Somewhere outside it: it folds.
  await chat(page, 2).click();
  await expect(n.getByRole("button", { name: "Expand Biology lab" })).toBeVisible();

  // Opened by hand, a folder stays open while you work inside it.
  await n.getByRole("button", { name: "Expand Essays" }).click();
  await chat(page, 1).click();
  await expect(n.getByRole("button", { name: "Collapse Essays" })).toBeVisible();
  await chat(page, 5).click();
  await expect(n.getByRole("button", { name: "Expand Essays" })).toBeVisible();

  // With the second folder open, choosing the top one leaves it where it was.
  await n.getByRole("button", { name: "Expand Essays" }).click();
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
