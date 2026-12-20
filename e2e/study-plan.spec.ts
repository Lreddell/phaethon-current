import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { expect, startCore, test, type Core } from "./core";

/**
 * A study session that keeps its place, against the real core and the
 * scripted model: the assistant's checklist is pinned above the message box
 * with its progress, an answered question moves it, what the assistant
 * noticed is kept without being asked, and Study shows where the student
 * stands. The course content is invented.
 */

let core: Core | undefined;
test.afterEach(async () => {
  await core?.stop();
  core = undefined;
});

const composer = (page: Page) => page.getByRole("textbox", { name: "Message" });
const spaceDir = (home: string) => path.join(home, "Phaethon", "default", "spaces", "school");
const shots = path.resolve(import.meta.dirname, "..", "ui-shots", "study-plan");

const item = (id: string, label: string, status: string, note?: string) => ({ id, label, status, ...(note ? { note } : {}) });

test("a cram session shows its list, moves it as questions are answered, and remembers what it found", async ({ page }) => {
  core = await startCore({
    setup: (home) => {
      fs.mkdirSync(path.join(spaceDir(home), ".phaethon"), { recursive: true });
      fs.writeFileSync(path.join(spaceDir(home), ".phaethon", "space.json"), JSON.stringify({ name: "School", educationEnabled: true, tutorMode: "cram" }));
    },
    script: {
      claude: true,
      steps: [
        { text: "", tools: [{ name: "study_plan", id: "p1", input: { title: "Exam 2 cram", items: [item("eigen", "Eigenvalues", "doing"), item("diag", "Diagonalization", "todo"), item("det", "Determinants", "todo")] } }] },
        {
          text: "That is the list. Eigenvalues first.",
          tools: [
            {
              name: "check",
              id: "q1",
              input: {
                role: "check",
                nodeId: "eigen",
                topic: "Eigenvalues",
                question: "Which are the eigenvalues of the diagonal matrix with entries 2 and 3?",
                options: [
                  { value: "a", label: "2 and 3" },
                  { value: "b", label: "5 and 6" },
                ],
                explanation: "A diagonal matrix scales each axis by its diagonal entry.",
                correctAnswer: "a",
              },
            },
          ],
        },
        {
          text: "",
          tools: [
            { name: "study_plan", id: "p2", input: { title: "Exam 2 cram", items: [item("eigen", "Eigenvalues", "done"), item("diag", "Diagonalization", "doing"), item("det", "Determinants", "skipped", "not on this exam")] } },
            { name: "note_learning", id: "n1", input: { topic: "Diagonalization", kind: "weakness", note: "Mixes up the order of P and its inverse" } },
          ],
        },
        { text: "Eigenvalues is done: 1 of 2. Next is diagonalization." },
      ],
    },
  });
  await core.open(page);
  await composer(page).fill("I have exam 2 tomorrow, help me cram");
  await page.keyboard.press("Enter");

  // The list is pinned above the message box, not buried in the reply.
  const bar = page.getByTestId("plan-bar");
  const toggle = bar.getByRole("button", { name: /Exam 2 cram/ });
  await expect(bar).toBeVisible();
  await expect(bar.getByText("Exam 2 cram")).toBeVisible();
  await expect(bar.getByTestId("plan-tally")).toHaveText("0 of 3");
  await expect(toggle).toContainText("Eigenvalues");
  await expect(bar.getByRole("progressbar", { name: "Study plan progress" })).toHaveAttribute("aria-valuenow", "0");

  // The question waits on a card; the list opens with the keyboard, and each item's state has a word for a screen reader.
  await expect(page.getByRole("radio", { name: "2 and 3" })).toBeVisible();
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(bar.locator('li[data-status="doing"]')).toContainText("Eigenvalues");
  await expect(bar.locator('li[data-status="doing"]')).toContainText("Now");
  fs.mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: path.join(shots, "question-waiting.png") });

  await page.getByRole("radio", { name: "2 and 3" }).click();
  await page.getByRole("button", { name: "Answer", exact: true }).click();
  await expect(page.getByText("Next is diagonalization.")).toBeVisible();

  // The answer moved the list; a skipped item is out of the count and says why.
  await expect(bar.getByTestId("plan-tally")).toHaveText("1 of 2");
  await expect(toggle).toContainText("Diagonalization");
  await expect(bar.locator('li[data-status="done"]')).toContainText("Eigenvalues");
  await expect(bar.locator('li[data-status="skipped"]')).toContainText("not on this exam");
  // What the assistant noticed is one quiet line, kept without being asked; the list isn't repeated in the reply.
  await expect(page.getByText("Noted: Diagonalization")).toBeVisible();
  await expect(page.getByText("Study plan:")).toHaveCount(0);
  await page.screenshot({ path: path.join(shots, "after-answer.png") });

  // The assistant was given the rules for keeping the list, and (in its second session) what the student has shown.
  const system = JSON.stringify(core.requests()[0]);
  expect(system).toContain("Keeping a study session on track");
  const record = JSON.parse(fs.readFileSync(path.join(spaceDir(core.home), ".phaethon", "study", "learner.json"), "utf8"));
  expect(record.topics.eigenvalues).toMatchObject({ label: "Eigenvalues", right: 1, wrong: 0 });
  expect(record.topics.diagonalization.notes[0]).toMatchObject({ kind: "weakness" });

  // Reloading keeps the list where it was.
  await page.reload();
  await expect(page.getByTestId("plan-bar").getByTestId("plan-tally")).toHaveText("1 of 2");

  // Study lists the topics, weakest first, each with a way to practise it or take it out.
  await page.getByRole("button", { name: /^Study\b/ }).first().click();
  const learner = page.getByTestId("learner");
  await expect(learner).toBeVisible();
  await expect(learner.getByTestId("learner-weak")).toContainText("Diagonalization");
  await expect(learner.getByTestId("learner-weak")).toContainText("Mixes up the order of P and its inverse");
  await expect(learner.getByTestId("learner-forming")).toContainText("Eigenvalues");
  await expect(learner.getByTestId("learner-forming")).toContainText("1 of 1 right");
  await expect(learner.getByRole("heading", { name: "Topics" })).toBeVisible();
  await page.screenshot({ path: path.join(shots, "topics.png") });
  await learner.getByRole("button", { name: "Forget Eigenvalues" }).click();
  await page.getByRole("button", { name: "Forget", exact: true }).click();
  await expect(learner.getByText("Eigenvalues")).toHaveCount(0);
  await expect(learner.getByTestId("learner-weak")).toContainText("Diagonalization");
});
