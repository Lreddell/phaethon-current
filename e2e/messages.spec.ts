import fs from "node:fs";
import path from "node:path";
import { writeFakeContacts, writeFakeMessages } from "../src/server/messages/fake.ts";
import { expect, openSettings, startCore, test, type Core } from "./core";

/**
 * Messages against the real core, a scripted model and a fake chat.db: the
 * settings page lists conversations with who is who and verifies one for a
 * space, and a text the agent was asked to send counts down on its card
 * (Stop stops it, Send sends it) before it goes through Messages.
 */

let core: Core | undefined;
test.afterEach(async () => {
  await core?.stop();
  core = undefined;
});

const composer = (page: import("@playwright/test").Page) => page.getByRole("textbox", { name: "Message" });

const DANA = "+18125550100";
const SAM = "+18125550111";
const STRANGER = "+15550001111";
const DANA_CHAT = `any;-;${DANA}`;
const SAM_CHAT = `any;-;${SAM}`;
const GROUP = "any;+;chat123456";
const ENV = { PHAETHON_MESSAGES_DB: "__HOME__/chat.db", PHAETHON_CONTACTS_DIR: "__HOME__/AddressBook", PHAETHON_FAKE_MESSAGES_SENT: "__HOME__/texts.jsonl" };

function setupMessages(home: string, settings?: object): void {
  const at = Date.now();
  writeFakeMessages(
    path.join(home, "chat.db"),
    [
      { guid: DANA_CHAT, members: [DANA] },
      { guid: SAM_CHAT, members: [SAM] },
      { guid: GROUP, group: true, members: [DANA, SAM, STRANGER] },
    ],
    [
      { chat: DANA_CHAT, from: DANA, text: "Are you coming in today?", at: at - 90 * 60_000 },
      { chat: SAM_CHAT, from: SAM, text: "Notes from lecture", at: at - 200 * 60_000 },
      { chat: GROUP, from: STRANGER, text: "Who's bringing snacks?", at: at - 30 * 60_000, read: false },
    ],
  );
  writeFakeContacts(path.join(home, "AddressBook"), [{ first: "Sam", last: "Okafor", phones: ["(812) 555-0111"] }]);
  const vault = path.join(home, "Phaethon", "default");
  fs.mkdirSync(path.join(vault, "memory", "people"), { recursive: true });
  fs.writeFileSync(
    path.join(vault, "memory", "people", "dana-reyes.json"),
    JSON.stringify({ id: "dana-reyes", name: "Dana Reyes", aliases: [], relation: "manager", emails: [], phones: ["(812) 555-0100"], links: [], spaces: ["*"], notes: [], interactions: [], created: 1, updated: 1, source: "user" }),
  );
  if (settings) {
    fs.mkdirSync(path.join(vault, ".phaethon"), { recursive: true });
    fs.writeFileSync(path.join(vault, ".phaethon", "messages.json"), JSON.stringify(settings));
  }
}

const texts = (home: string) => {
  const f = path.join(home, "texts.jsonl");
  return fs.existsSync(f) ? fs.readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
};
const json = (f: string) => JSON.parse(fs.readFileSync(f, "utf8"));

test("Settings › Messages: off until turned on, then each conversation shows who is who and is verified for a space", async ({ page }) => {
  core = await startCore({ setup: (home) => setupMessages(home), env: ENV });
  await core.open(page);
  await openSettings(page, "Messages");
  const vault = path.join(core.home, "Phaethon", "default");

  const toggle = page.getByRole("switch", { name: "Read Messages on this Mac" });
  await expect(toggle).not.toBeChecked();
  await expect(page.locator('[data-slot="messages-conversation"]')).toHaveCount(0);
  await toggle.click();
  await expect(toggle).toBeChecked();

  const rows = page.locator('[data-slot="messages-conversation"]');
  await expect(rows).toHaveCount(3);
  // Newest first: the group, then Dana, then Sam.
  const group = rows.nth(0);
  await expect(group.getByText("Dana, Sam & +1 (555) 000-1111")).toBeVisible();
  await expect(group.getByText("1 unread")).toBeVisible();
  await expect(group.getByText(/1 not in your contacts/)).toBeVisible();
  const dana = rows.nth(1);
  await expect(dana.getByLabel("In People")).toBeVisible();
  await expect(dana.getByText("Dana Reyes")).toBeVisible();
  const sam = rows.nth(2);
  await expect(sam.getByLabel("In Contacts")).toBeVisible();
  await expect(sam.getByText(/\(812\) 555-0111 · In Contacts/)).toBeVisible();

  // Nothing is verified yet: no space can use any of them.
  expect(json(path.join(vault, ".phaethon/messages.json"))).toMatchObject({ enabled: true, access: {} });

  // Verify Sam's conversation for School.
  await page.getByLabel("Spaces that may use the conversation with Sam Okafor").click();
  await page.getByRole("option", { name: /School/ }).click();
  await page.keyboard.press("Escape");
  await expect.poll(() => json(path.join(vault, ".phaethon/messages.json")).access).toEqual({ [SAM_CHAT]: ["school"] });
  await expect(page.getByText("1 verified")).toBeVisible();
  // Verified ones come first.
  await expect(rows.nth(0)).toHaveAttribute("data-chat", /^c_/);
  await expect(rows.nth(0).getByText("Sam Okafor")).toBeVisible();

  // A Contacts person can be added to People from their conversation.
  await page.getByRole("button", { name: "Add Sam Okafor to People" }).click();
  await expect(page.getByText("Added Sam Okafor to People")).toBeVisible();
  await expect(rows.nth(0).getByLabel("In People")).toBeVisible();
  const people = fs.readdirSync(path.join(vault, "memory", "people"));
  expect(people.some((f) => json(path.join(vault, "memory", "people", f)).name === "Sam Okafor")).toBe(true);

  // Sending: on by default with a one-minute countdown; turning it off disables the countdown.
  await page.getByRole("switch", { name: "Let agents send texts" }).click();
  await expect.poll(() => json(path.join(vault, ".phaethon/messages.json")).allowSend).toBe(false);
  await expect(page.getByText("Agents can only write drafts.")).toBeVisible();
});

test("where Messages can't be read, Settings leaves Messages out instead of showing it as unavailable", async ({ page }) => {
  test.skip(process.platform === "darwin", "a Mac has the Messages app");
  core = await startCore();
  await core.open(page);
  await openSettings(page, "Mail & connectors");
  const nav = page.getByRole("navigation", { name: "Settings" }).first();
  await expect(nav.getByRole("button", { name: /^People( |$)/ })).toBeVisible();
  await expect(nav.getByRole("button", { name: /^Messages( |$)/ })).toHaveCount(0);
  await expect(page.getByText("Messages can only be read on a Mac.")).toHaveCount(0);
});

test("a text the agent was asked to send counts down; Stop stops it and Send sends it, logged on the person's card", async ({ page }) => {
  core = await startCore({
    setup: (home) => setupMessages(home, { enabled: true, access: { [DANA_CHAT]: ["school"], [GROUP]: ["school"] }, allowSend: true, sendDelaySeconds: 60 }),
    env: ENV,
    script: {
      claude: true,
      steps: [
        { tools: [{ name: "draft_message", id: "t1", input: { to: "my boss", text: "Running 10 min late, sorry!", intent: "send" } }] },
        { text: "It'll go to Dana unless you stop it." },
      ],
    },
  });
  await core.open(page);
  await composer(page).fill("Text my boss I'm running late");
  await page.keyboard.press("Enter");

  const card = page.locator('[data-slot="text-draft"]');
  await expect(card).toBeVisible();
  await expect(card.locator('[data-slot="text-status"]')).toHaveText(/Sending in 0:5\d|Sending in 1:00/);
  await expect(card.getByText("Dana Reyes", { exact: true })).toBeVisible();
  await expect(card.getByLabel("In People")).toBeVisible();
  await expect(card.locator('[data-slot="text-body"]')).toContainText("Running 10 min late, sorry!");
  await expect(page.getByText("It'll go to Dana unless you stop it.")).toBeVisible();

  await card.getByRole("button", { name: "Stop" }).click();
  await expect(card.locator('[data-slot="text-status"]')).toHaveText("Ready to send");
  expect(texts(core.home)).toEqual([]);

  // Edit, then Send: a short undo window, then it goes with the edit.
  await card.getByRole("textbox", { name: "Message" }).fill("Running 15 min late, sorry!");
  await card.getByRole("button", { name: "Send to Dana Reyes" }).click();
  await expect(card.locator('[data-slot="text-status"]')).toHaveText(/Sending in 0:0\d/);
  await expect(card.locator('[data-slot="text-status"]')).toHaveText(/^Sent/, { timeout: 15_000 });
  const sent = texts(core.home);
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ chat: DANA_CHAT, text: "Running 15 min late, sorry!" });
  const dana = json(path.join(core.home, "Phaethon/default/memory/people/dana-reyes.json"));
  expect(dana.interactions.at(-1)).toMatchObject({ channel: "message", direction: "out", summary: "Texted: “Running 15 min late, sorry!”" });

  // Her name opens her card beside the chat: the conversation verified here, and the text just sent.
  await card.getByRole("button", { name: "Show Dana Reyes" }).click();
  const panel = page.getByRole("complementary", { name: "People" });
  await expect(panel.getByRole("heading", { name: "Dana Reyes" })).toBeVisible();
  await expect(panel.locator('[data-slot="person-conversation"]')).toHaveCount(2);
  await expect(panel.locator('[data-slot="person-history"]')).toContainText("Texted: “Running 15 min late, sorry!”");
});

test("a group draft shows each member as Phaethon knows them, never sends by itself, and can be discarded", async ({ page }) => {
  core = await startCore({
    setup: (home) => setupMessages(home, { enabled: true, access: { [GROUP]: ["school"] }, allowSend: true, sendDelaySeconds: 60 }),
    env: ENV,
    script: {
      claude: true,
      steps: [
        { tools: [{ name: "draft_message", id: "t2", input: { to: "Dana, Sam & +1 (555) 000-1111", text: "I'll bring snacks", intent: "draft" } }] },
        { text: "Here's a draft for the group." },
      ],
    },
  });
  await core.open(page);
  await composer(page).fill("Draft a reply to the group that I'll bring snacks");
  await page.keyboard.press("Enter");

  const card = page.locator('[data-slot="text-draft"]');
  await expect(card.locator('[data-slot="text-status"]')).toHaveText("Draft");
  // Everyone in the group, each marked: Dana from People, Sam from Contacts, a number nobody knows.
  const members = card.locator('[data-slot="text-member"]');
  await expect(members).toHaveCount(3);
  await expect(members.filter({ hasText: "Dana Reyes" })).toHaveAttribute("data-source", "people");
  await expect(members.filter({ hasText: "Sam Okafor" })).toHaveAttribute("data-source", "contacts");
  await expect(members.filter({ hasText: "+1 (555) 000-1111" })).toHaveAttribute("data-source", "unknown");
  await expect(card.getByLabel("Not in your contacts")).toBeVisible();
  // Only someone from People opens a card.
  await expect(card.locator('[data-slot="person-link"]')).toHaveCount(1);
  await members.filter({ hasText: "Dana Reyes" }).getByRole("button", { name: "Show Dana Reyes" }).click();
  await expect(page.getByRole("complementary", { name: "People" }).getByRole("heading", { name: "Dana Reyes" })).toBeVisible();
  await page.waitForTimeout(1500);
  expect(texts(core.home)).toEqual([]);
  await card.getByRole("button", { name: "Discard this text" }).click();
  await expect(page.getByText(/Discarded text to/)).toBeVisible();
  expect(texts(core.home)).toEqual([]);
});

test("files go with a text: one the agent attached and one added on the card, sent before the words", async ({ page }) => {
  core = await startCore({
    setup: (home) => {
      setupMessages(home, { enabled: true, access: { [DANA_CHAT]: ["school"] }, allowSend: true, sendDelaySeconds: 60 });
      const files = path.join(home, "Phaethon", "default", "spaces", "school", "files");
      fs.mkdirSync(files, { recursive: true });
      fs.writeFileSync(path.join(files, "schedule.pdf"), "%PDF-1.4 schedule");
    },
    env: ENV,
    script: {
      claude: true,
      steps: [{ tools: [{ name: "draft_message", id: "t3", input: { to: "Dana", text: "Here's the schedule", attachments: ["files/schedule.pdf"], intent: "draft" } }] }, { text: "It's ready to send." }],
    },
  });
  await core.open(page);
  await composer(page).fill("Send Dana the schedule");
  await page.keyboard.press("Enter");

  const card = page.locator('[data-slot="text-draft"]');
  const files = card.locator('[data-slot="draft-attachments"]');
  await expect(files.getByRole("button", { name: /^schedule\.pdf/ })).toBeVisible();
  // Add one more from the computer with the paperclip.
  const chooser = page.waitForEvent("filechooser");
  await card.getByRole("button", { name: "Attach files" }).click();
  await (await chooser).setFiles({ name: "map.png", mimeType: "image/png", buffer: Buffer.from("\x89PNG fake") });
  await expect(files.getByRole("button", { name: /^map\.png/ })).toBeVisible();
  // Its × takes it off again.
  await files.getByRole("button", { name: "Remove map.png" }).click();
  await expect(files.getByRole("button", { name: /^map\.png/ })).toHaveCount(0);
  // A file bigger than an email takes still goes in a text.
  const big = page.waitForEvent("filechooser");
  await card.getByRole("button", { name: "Attach files" }).click();
  await (await big).setFiles({ name: "clip.mov", mimeType: "video/quicktime", buffer: Buffer.alloc(35 * 1024 * 1024, 1) });
  await expect(files.getByRole("button", { name: /^clip\.mov/ })).toBeVisible({ timeout: 15_000 });
  await files.getByRole("button", { name: "Remove clip.mov" }).click();
  await expect(files.getByRole("button", { name: /^clip\.mov/ })).toHaveCount(0);

  await card.getByRole("button", { name: "Send to Dana Reyes" }).click();
  await expect(card.locator('[data-slot="text-status"]')).toHaveText(/^Sent/, { timeout: 15_000 });
  expect(texts(core.home)).toEqual([expect.objectContaining({ chat: DANA_CHAT, text: "Here's the schedule", files: ["schedule.pdf"] })]);
  // The files added on the card were saved in the space's attachments.
  const saved = path.join(core.home, "Phaethon", "default", "spaces", "school", "attachments");
  expect(fs.readdirSync(saved).flatMap((d) => fs.readdirSync(path.join(saved, d))).sort()).toEqual(["clip.mov", "map.png"]);
});
