import { expect, startCore, test, type Core } from "./core";

/**
 * Queued messages, against the real core and a scripted model that takes its
 * time: messages written while a reply runs wait their turn and go in order;
 * one can be edited in the message box (what was being written comes back),
 * taken back (with Undo) and moved; Stop holds the queue until Resume, and
 * Send now stops the reply and sends that one.
 */

let core: Core | undefined;
test.afterEach(async () => {
  await core?.stop();
  core = undefined;
});

type Page = import("@playwright/test").Page;
const box = (page: Page) => page.getByRole("textbox", { name: "Message" });
const queued = (page: Page) => page.locator('[data-slot="queued-message"]');
/** What each model call was asked, as its last message's text. */
const asked = () =>
  core!.requests().map((r) => {
    const last = r.last as { content?: unknown };
    const blocks = Array.isArray(last?.content) ? (last.content as { type?: string; text?: string }[]) : [];
    return blocks.filter((b) => b.type === "text").map((b) => b.text).join(" ") || String(last?.content ?? "");
  });

async function say(page: Page, text: string) {
  await box(page).fill(text);
  await page.keyboard.press("Enter");
}

test("messages written during a reply queue up, can be edited, taken back and moved, then go out in order", async ({ page }) => {
  core = await startCore({
    script: {
      claude: true,
      steps: [
        { delayMs: 8000, text: "Answer one." },
        { text: "Answer two." },
        { text: "Answer three." },
      ],
    },
  });
  await core.open(page);
  await say(page, "first question");
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();

  // While it replies, Enter queues.
  await expect(box(page)).toHaveAttribute("placeholder", "Queue a message for when this reply finishes");
  await say(page, "second question");
  await say(page, "third question");
  await say(page, "oops, never mind");
  await expect(queued(page)).toHaveCount(3);
  await expect(page.getByRole("region", { name: "3 queued messages" })).toBeVisible();
  await expect(box(page)).toHaveValue("");

  // Taking one back, with Undo, then for good.
  const oops = queued(page).filter({ hasText: "oops, never mind" });
  await oops.getByRole("button", { name: "Remove from queue" }).click();
  await expect(queued(page)).toHaveCount(2);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(queued(page)).toHaveCount(3);
  await expect(queued(page).nth(2)).toContainText("oops, never mind");
  await queued(page).filter({ hasText: "oops, never mind" }).getByRole("button", { name: "Remove from queue" }).click();
  await expect(queued(page)).toHaveCount(2);

  // Up in an empty box opens the last one; Esc puts back what was there.
  await box(page).click();
  await page.keyboard.press("ArrowUp");
  await expect(box(page)).toHaveValue("third question");
  await expect(page.locator('[data-slot="queue-edit-bar"]')).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(box(page)).toHaveValue("");

  // Editing keeps what was being written and gives it back after Save.
  await box(page).fill("a half-written thought");
  await queued(page).filter({ hasText: "second question" }).getByRole("button", { name: "Edit queued message" }).click();
  await expect(box(page)).toHaveValue("second question");
  await expect(queued(page).filter({ hasText: "second question" })).toContainText("Editing in the message box");
  await box(page).fill("second question, said better");
  await page.keyboard.press("Enter");
  await expect(box(page)).toHaveValue("a half-written thought");
  await expect(queued(page).nth(0)).toContainText("second question, said better");
  await box(page).fill("");

  // Third goes first.
  await queued(page).nth(1).hover();
  await queued(page).nth(1).getByRole("button", { name: "Move up" }).click();
  await expect(queued(page).nth(0)).toContainText("third question");
  expect(asked()).toEqual(["first question"]);

  // The reply ends; the queue goes out one by one, in its order.
  await expect(page.getByText("Answer three.")).toBeVisible({ timeout: 20_000 });
  await expect(queued(page)).toHaveCount(0);
  expect(asked()).toEqual(["first question", "third question", "second question, said better"]);
  // Each went into the timeline as a sent message.
  await expect(page.locator('[data-role="user"]')).toHaveCount(3);
});

test("Stop holds the queue until Resume; Send now stops the reply and sends that one", async ({ page }) => {
  core = await startCore({
    script: {
      claude: true,
      steps: [
        { delayMs: 8000, text: "Answer A." },
        { delayMs: 8000, text: "Answer B." },
        { text: "Answer C." },
      ],
    },
  });
  await core.open(page);
  await say(page, "one");
  await say(page, "two");
  await expect(queued(page)).toHaveCount(1);

  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(page.locator('[data-slot="queue-held"]')).toContainText("Paused because you stopped the reply.");
  await page.waitForTimeout(1000);
  expect(asked()).toEqual(["one"]);
  await expect(queued(page)).toHaveCount(1);

  await page.locator('[data-slot="queue-held"]').getByRole("button", { name: "Resume" }).click();
  await expect(queued(page)).toHaveCount(0);
  await expect.poll(() => asked()).toEqual(["one", "two"]);

  // During that reply, Send now on a queued message stops it and sends this one.
  await say(page, "three");
  await expect(queued(page)).toHaveCount(1);
  await queued(page).getByRole("button", { name: "Send now" }).click();
  await expect(page.getByText("Answer C.")).toBeVisible({ timeout: 15_000 });
  expect(asked()).toEqual(["one", "two", "three"]);
  await expect(page.locator('[data-slot="queue-held"]')).toHaveCount(0);
});
