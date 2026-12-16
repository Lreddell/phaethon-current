import { expect, openNewSpace, startCore, switchSpace, test, type Core } from "./core";

/** The frame around everything: spaces and conversations in the sidebar, search, new spaces, the theme. */

let core: Core | undefined;
test.afterEach(async () => {
  await core?.stop();
  core = undefined;
});

test("the sidebar shows one space at a time, chosen from the switcher", async ({ page }) => {
  core = await startCore();
  await core.open(page);
  const nav = page.getByRole("navigation", { name: "Spaces and conversations" });
  await expect(nav.getByRole("button", { name: "Space: School" })).toBeVisible();
  await expect(nav.getByRole("list", { name: "School conversations" })).toBeAttached();
  await nav.getByRole("button", { name: "Space: School" }).click();
  // The menu lists every space, the one on show ticked.
  await expect(page.getByRole("menuitem", { name: /^School/ })).toHaveAttribute("aria-current", "true");
  await expect(page.getByRole("menuitem", { name: /^Work/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await switchSpace(page, "Work");
  // Only the space on show is listed, and a space without study tools lists Files and Record.
  await expect(nav.getByRole("list", { name: "School conversations" })).toHaveCount(0);
  const views = page.getByRole("list", { name: "Views" }).getByRole("button");
  await expect(views).toHaveCount(2);
  await expect(views).toContainText(["Files", "Record"]);
  await switchSpace(page, "School");
  await expect(page.getByRole("tablist", { name: "Open pages" }).getByRole("tab", { selected: true })).toBeVisible();
});

test("a new space appears, selected, with a field error for an empty name", async ({ page }) => {
  core = await startCore();
  await core.open(page);
  await openNewSpace(page);
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Create space" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Give the space a name.");
  await dialog.getByLabel("Name").fill("A very long space name that will certainly not fit in the sidebar row");
  await dialog.getByRole("button", { name: "Create space" }).click();
  await expect(dialog).toHaveCount(0);
  const switcher = page.getByRole("navigation").getByRole("button", { name: /^Space: A very long space name/ });
  await expect(switcher).toBeVisible();
  expect(await switcher.evaluate((b) => b.getBoundingClientRect().width)).toBeLessThan(250);
});

test("search finds a conversation in any space", async ({ page }) => {
  core = await startCore({ script: { claude: true, steps: [{ text: "Sure." }] } });
  await core.open(page);
  await page.getByRole("textbox", { name: "Message" }).fill("tangent lines and derivatives");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Sure.")).toBeVisible();
  await page.getByRole("button", { name: "New chat", exact: true }).first().click();
  await page.keyboard.press("ControlOrMeta+K");
  await page.getByPlaceholder("Search conversations, spaces and actions").fill("derivatives");
  const hit = page.getByRole("option", { name: /tangent lines and derivatives/ });
  await expect(hit).toBeVisible();
  await hit.click();
  await expect(page.getByText("Sure.")).toBeVisible();
});

test("first run walks through to the app, keeping the vault's spaces", async ({ page }) => {
  core = await startCore({ consent: "unset" });
  await core.open(page, { onboarding: true });
  await expect(page.getByRole("heading", { level: 1, name: "Welcome to Phaethon" })).toBeVisible();
  // Telemetry disclosure sits calmly under Get started, with privacy choices in a dialog.
  await page.getByRole("button", { name: /privacy choices/i }).click();
  await expect(page.getByRole("heading", { name: "Privacy choices", exact: true })).toBeVisible();
  for (const choice of ["Anonymous usage", "Diagnostics", "Testing reports", "Chat traces"]) await page.getByRole("switch", { name: choice, exact: true }).uncheck();
  await page.getByRole("button", { name: "Save choices" }).click();
  await page.getByRole("button", { name: "Get started" }).click();
  // Spaces come first so Phaethon knows whether the person is studying before offering classes & AI.
  await expect(page.getByRole("heading", { level: 1, name: "Your spaces" })).toBeVisible();
  await page.getByRole("button", { name: "Continue" }).click();
  // Because School has Study tools enabled, the classes step follows (with LMS logos and IU quick setup).
  await expect(page.getByRole("heading", { level: 1, name: "Connect your classes" })).toBeVisible();
  // Peeking at the IU shortcut and backing out must not lock a non-IU user into IU mode.
  await page.getByRole("button", { name: /At Indiana University/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Connect IU Canvas" })).toBeVisible();
  await page.getByRole("button", { name: "Back" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Connect your classes" })).toBeVisible();
  await page.getByRole("button", { name: "Skip for now" }).click();
  // Non-IU user reaches universal AI setup with zero IU / REALLMS clutter.
  await expect(page.getByRole("heading", { level: 1, name: "Connect your AI" })).toBeVisible();
  await expect(page.getByText("IU Campus AI")).toHaveCount(0);
  await page.getByRole("button", { name: "Skip for now" }).click();
  // The finish step sums up what was set up, then Explore opens the app.
  await expect(page.getByRole("heading", { level: 1, name: "You’re all set" })).toBeVisible();
  await expect(page.getByText("Answers with", { exact: false })).toHaveCount(0);
  await page.getByRole("button", { name: "Explore" }).click();
  await expect(page.getByRole("navigation", { name: "Spaces and conversations" })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("phaethon.onboarded"))).toBe("1");
});

test("IU onboarding branch leads smoothly to IU Canvas and free IU AI without Codex jargon", async ({ page }) => {
  core = await startCore();
  await core.open(page, { onboarding: true });
  await page.getByRole("button", { name: "Get started" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Your spaces" })).toBeVisible();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Connect your classes" })).toBeVisible();
  await page.getByRole("button", { name: /At Indiana University/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Connect IU Canvas" })).toBeVisible();
  await page.getByRole("button", { name: "Skip Canvas for now" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Free AI with your IU account" })).toBeVisible();
  const mainStep = page.locator("section");
  await expect(mainStep.getByText("ChatGPT Edu")).toBeVisible();
  await expect(mainStep.getByText("IU Campus AI")).toBeVisible();
  await expect(page.getByText("A coding agent")).toHaveCount(0);
});

test("conversations can be renamed, pinned to the top and deleted after a confirm", async ({ page }) => {
  core = await startCore({ script: { claude: true, repeatLast: true, steps: [{ text: "Okay." }] } });
  await core.open(page);
  const nav = page.getByRole("navigation", { name: "Spaces and conversations" });
  const send = async (text: string) => {
    await page.getByRole("textbox", { name: "Message" }).fill(text);
    // Straight from the keyboard: the composer keeps focus when the empty chat turns into a conversation.
    await page.keyboard.press("Enter");
    await expect(nav.getByRole("button", { name: text })).toBeVisible();
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();
  };
  await send("older question");
  await page.getByRole("button", { name: "New chat", exact: true }).first().click();
  await send("newer question");
  const rows = nav.getByRole("button", { name: /question|Exam prep/ });
  await expect(rows).toHaveText([/newer question/, /older question/]);

  // Rename the older one from its menu; the title survives a reload.
  await nav.getByRole("button", { name: "older question" }).hover();
  await nav.getByRole("button", { name: "Conversation actions" }).click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  await nav.getByRole("textbox", { name: "Conversation title" }).fill("Exam prep");
  await page.keyboard.press("Enter");
  await expect(nav.getByRole("button", { name: "Exam prep" })).toBeVisible();

  // Pin it: it moves above the newer one.
  await nav.getByRole("button", { name: "Exam prep" }).hover();
  await nav.getByRole("button", { name: "Conversation actions" }).click();
  await page.getByRole("menuitem", { name: "Pin to top" }).click();
  await expect(rows).toHaveText([/Exam prep/, /newer question/]);
  await page.reload();
  await expect(rows).toHaveText([/Exam prep/, /newer question/]);
  await expect(nav.getByRole("button", { name: "Exam prep, pinned" })).toBeVisible();

  // Delete asks first; cancelling keeps it.
  await nav.getByRole("button", { name: "Exam prep" }).hover();
  await nav.getByRole("button", { name: "Conversation actions" }).click();
  await page.getByRole("menuitem", { name: "Delete…" }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText("Delete “Exam prep”?");
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(nav.getByRole("button", { name: "Exam prep" })).toBeVisible();
  await nav.getByRole("button", { name: "Exam prep" }).hover();
  await nav.getByRole("button", { name: "Conversation actions" }).click();
  await page.getByRole("menuitem", { name: "Delete…" }).click();
  await confirm.getByRole("button", { name: "Delete" }).click();
  await expect(rows).toHaveText([/newer question/]);
});

test("the sidebar resizes from its edge and keeps the width", async ({ page }) => {
  core = await startCore();
  await core.open(page);
  const panel = page.locator("[data-slot=sidebar-container]");
  const before = (await panel.boundingBox())!.width;
  const rail = (await page.locator("[data-slot=sidebar-rail]").boundingBox())!;
  await page.mouse.move(rail.x + rail.width / 2, 300);
  await page.mouse.down();
  await page.mouse.move(rail.x + 100, 300, { steps: 4 });
  await page.mouse.up();
  await expect.poll(async () => Math.round((await panel.boundingBox())!.width)).toBe(Math.round(before + 100 - rail.width / 2));
  await page.reload();
  await expect.poll(async () => Math.round((await panel.boundingBox())!.width)).toBeGreaterThan(before + 50);
  await page.locator("[data-slot=sidebar-rail]").dblclick();
  await expect.poll(async () => Math.round((await panel.boundingBox())!.width)).toBe(Math.round(before));
});
