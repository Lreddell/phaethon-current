import fs from "node:fs";
import path from "node:path";
import { expect, startCore, test, type Core } from "./core";

/**
 * @mentions against the real core and a scripted model: a person picked from
 * the composer's menu goes to the agent as exactly them, with their card and
 * history in its prompt (no guessing between two Morgans), shows as a chip in
 * the sent message, and the chip opens their card beside the chat.
 */

let core: Core | undefined;
test.afterEach(async () => {
  await core?.stop();
  core = undefined;
});

type Page = import("@playwright/test").Page;
const box = (page: Page) => page.locator('[data-slot="composer-input"]');

function person(vault: string, card: Record<string, unknown>) {
  fs.mkdirSync(path.join(vault, "memory", "people"), { recursive: true });
  fs.writeFileSync(
    path.join(vault, "memory", "people", `${card.id}.json`),
    JSON.stringify({ aliases: [], emails: [], phones: [], links: [], spaces: ["*"], notes: [], interactions: [], created: 1, updated: 1, source: "user", ...card }),
  );
}

function setup(home: string) {
  const vault = path.join(home, "Phaethon", "default");
  const day = 86_400_000;
  person(vault, {
    id: "morgan-lee",
    name: "Morgan Lee",
    relation: "lab partner",
    emails: ["morgan@example.edu"],
    notes: ["Prefers texts to email"],
    interactions: [
      { at: Date.now() - 40 * day, channel: "email", direction: "in", summary: "Shared the lab 3 data" },
      { at: Date.now() - 2 * day, channel: "message", direction: "out", summary: "Texted: “See you at 4”" },
    ],
  });
  person(vault, { id: "morgan-fox", name: "Morgan Fox", relation: "landlord" });
}

test("@ a person: picked from the menu, sent as exactly them, shown as a chip that opens their card", async ({ page }) => {
  core = await startCore({ setup, script: { claude: true, steps: [{ text: "Morgan Lee is your lab partner; you last texted on Sunday." }] } });
  await core.open(page);

  await box(page).fill("What did ");
  await box(page).pressSequentially("@mor");
  const menu = page.locator('[data-slot="composer-menu"]');
  await expect(menu.getByText("People", { exact: true })).toBeVisible();
  const rows = menu.locator('[data-kind="person"]');
  await expect(rows).toHaveCount(2);
  await rows.filter({ hasText: "Morgan Lee" }).click();
  await expect(box(page)).toHaveValue("What did @Morgan Lee ");
  await box(page).pressSequentially("say about lab 3?");
  await page.keyboard.press("Enter");

  await expect(page.getByText("Morgan Lee is your lab partner; you last texted on Sunday.")).toBeVisible();
  const [req] = core.requests();
  expect(JSON.stringify(req!.last)).toContain("What did @[Morgan Lee](person:morgan-lee) say about lab 3?");
  const system = String(req!.system);
  expect(system).toContain("## People the user @mentioned");
  expect(system).toContain("Morgan Lee [morgan-lee]");
  expect(system).toContain("Shared the lab 3 data");
  expect(system).not.toContain("Morgan Fox");

  // The sent message reads "@Morgan Lee", as a chip; the title has her plain name.
  const chip = page.locator('[data-role="user"] [data-slot="mention"]');
  await expect(chip).toHaveText("@Morgan Lee");
  await expect(page.getByRole("tab", { name: /What did Morgan Lee say about lab 3/ })).toBeVisible();

  await chip.click();
  const panel = page.getByRole("complementary", { name: "People" });
  await expect(panel.getByRole("tab", { name: "Morgan Lee" })).toBeVisible();
  await expect(panel.getByRole("heading", { name: "Morgan Lee" })).toBeVisible();
  await expect(panel.getByText("lab partner")).toBeVisible();
  await expect(panel.getByText("morgan@example.edu")).toBeVisible();
  await expect(panel.getByText("Prefers texts to email")).toBeVisible();
  await expect(panel.locator('[data-slot="person-history"] li')).toHaveCount(2);
  // Newest first.
  await expect(panel.locator('[data-slot="person-history"] li').first()).toContainText("Texted: “See you at 4”");

  // From the card: mention them again, or edit them in Settings.
  await panel.getByRole("button", { name: "Mention in chat" }).click();
  await expect(box(page)).toHaveValue("@Morgan Lee ");
  await panel.getByRole("button", { name: "Edit in People" }).click();
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("Morgan Lee");
});

test("a person the space may not see isn’t offered in the @ menu", async ({ page }) => {
  core = await startCore({
    setup: (home) => {
      setup(home);
      person(path.join(home, "Phaethon", "default"), { id: "sam-private", name: "Sam Private", spaces: ["work"] });
    },
  });
  await core.open(page);
  await box(page).fill("@sa");
  const menu = page.locator('[data-slot="composer-menu"]');
  await expect(menu).toBeVisible();
  await expect(menu.locator('[data-kind="person"]')).toHaveCount(0);
});
