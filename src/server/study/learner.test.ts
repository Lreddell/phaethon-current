import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, tempHome } from "../../../tests/harness.ts";
import { planTally, planView } from "../../shared/study-plan.ts";
import type { UiRecord } from "../../shared/agent.ts";
import { recordBlock, save, type Message } from "../core/thread.ts";
import { ensureVault, spaceDir } from "../core/vault.ts";
import "./commands.ts";
import { forgetLearner, LEARNER, learnerView, promptSection, readLearner, recordNote, recordOutcomes, topicKey } from "./learner.ts";
import { parsePlan, runNoteLearning, runStudyPlan } from "./plan-tool.ts";

const env = tempHome("phaethon-learner-");
afterAll(() => env.cleanup());
beforeAll(() => ensureVault());

const DAY = 86_400_000;

describe("the learner record", () => {
  it("treats a topic as the same however it is written", () => {
    expect(topicKey("The Chain-Rule")).toBe("chain rule");
    expect(topicKey("chain rule")).toBe("chain rule");
    expect(topicKey("  ")).toBe("");
  });

  it("is kept from answers: one right answer is forming, two in a row are solid, a miss is weak", () => {
    const now = Date.now();
    recordOutcomes("school", [{ topic: "Chain rule", correct: true, source: "check", at: now - 3000 }]);
    expect(learnerView("school")[0]).toMatchObject({ label: "Chain rule", standing: "forming", right: 1, wrong: 0 });
    recordOutcomes("school", [{ topic: "the chain rule", correct: true, source: "quiz", at: now - 2000 }]);
    expect(learnerView("school")).toHaveLength(1);
    expect(learnerView("school")[0]).toMatchObject({ standing: "solid", right: 2 });
    recordOutcomes("school", [{ topic: "Chain rule", correct: false, source: "check", confidence: 90, at: now - 1000 }]);
    expect(learnerView("school")[0]).toMatchObject({ standing: "weak", right: 2, wrong: 1, miscalibrated: true });
    // Right but unsure is not yet held.
    recordOutcomes("school", [
      { topic: "Limits", correct: true, source: "check", confidence: 30, at: now - 500 },
      { topic: "Limits", correct: true, source: "check", confidence: 40, at: now - 400 },
    ]);
    expect(learnerView("school").find((t) => t.label === "Limits")).toMatchObject({ standing: "forming" });
    // The file is one a person can read.
    const file = JSON.parse(fs.readFileSync(path.join(spaceDir("school"), LEARNER), "utf8"));
    expect(file.topics["chain rule"]).toMatchObject({ label: "Chain rule", right: 2, wrong: 1 });
  });

  it("keeps what the assistant noticed, and two right answers settle an open weakness", () => {
    const now = Date.now();
    const v = recordNote("school", { topic: "Eigenvectors", kind: "misconception", note: "Thinks every vector on the line is a different eigenvector", at: now - 5000 });
    expect(v).toMatchObject({ standing: "weak", notes: [{ kind: "misconception" }] });
    recordOutcomes("school", [{ topic: "Eigenvectors", correct: true, source: "check", at: now - 4000 }]);
    expect(learnerView("school").find((t) => t.label === "Eigenvectors")).toMatchObject({ standing: "weak" });
    recordOutcomes("school", [{ topic: "Eigenvectors", correct: true, source: "check", at: now - 3000 }]);
    expect(learnerView("school").find((t) => t.label === "Eigenvectors")).toMatchObject({ standing: "solid", notes: [] });
    // "resolved" closes what is open and can say what is now reliable.
    recordNote("school", { topic: "Row reduction", kind: "weakness", note: "Drops a sign when subtracting rows" });
    expect(recordNote("school", { topic: "Row reduction", kind: "resolved", note: "Carries signs through reliably now" })).toMatchObject({ standing: "solid", notes: [{ kind: "strength" }] });
    expect(() => recordNote("school", { topic: "", kind: "weakness", note: "x" })).toThrow("topic is required");
  });

  it("gives the assistant the picture: what needs work first, what is solid, and what hasn't been seen lately", () => {
    const now = Date.now();
    recordOutcomes("school", [
      { topic: "Basis", correct: true, source: "quiz", at: now - 30 * DAY },
      { topic: "Basis", correct: true, source: "quiz", at: now - 29 * DAY },
    ]);
    const text = promptSection("school", now)!;
    expect(text.startsWith("# What this student has shown")).toBe(true);
    expect(text).toContain("Needs work:\n- Chain rule (2 of 3 right, last today, confidence doesn't match results)");
    expect(text).toContain("Still forming (right, but not yet reliably): Limits (2 of 2 right)");
    expect(text).toMatch(/Solid: .*Eigenvectors/);
    expect(text).toContain("Solid but not seen lately (one question each keeps them): Basis (4 weeks ago).");
    // Nothing recorded: nothing said, unless a tutor mode needs the instructions anyway.
    expect(promptSection("work", now)).toBeNull();
    expect(promptSection("work", now, true)).toContain("Nothing is recorded yet.");
  });

  it("a damaged file reads as empty, and the student can clear a topic or everything", async () => {
    expect((await call<{ label: string }[]>("study_learner", { space: "school" })).map((t) => t.label)).toContain("Basis");
    const left = await call<{ label: string }[]>("study_learner_forget", { space: "school", topic: "Basis" });
    expect(left.map((t) => t.label)).not.toContain("Basis");
    forgetLearner("school");
    expect(learnerView("school")).toEqual([]);
    fs.writeFileSync(path.join(spaceDir("school"), LEARNER), "{not json");
    expect(readLearner("school")).toEqual({ v: 1, topics: {} });
    recordOutcomes("school", [{ topic: "Sets", correct: true, source: "check" }]);
    expect(learnerView("school")).toHaveLength(1);
  });
});

describe("the study plan", () => {
  const T = "3000";
  const ctx = { space: "school", thread: T };
  const items = [
    { id: "eigen", label: "Eigenvalues", status: "doing" },
    { id: "diag", label: "Diagonalization", status: "todo" },
    { id: "det", label: "Determinants", status: "done" },
  ];
  const answered = (nodeId: string, correct: boolean, id: string): UiRecord => ({ kind: "check", id, question: "q", nodeId, answered: true, correct });

  it("checks the list and says what to fix", () => {
    expect(parsePlan({ title: "Final", items })).toMatchObject({ title: "Final", items: [{ id: "eigen" }, { id: "diag" }, { id: "det" }] });
    // An id that isn't one still becomes a stable one.
    expect(parsePlan({ title: "Final", items: [{ id: "Row Reduction!", label: "Row reduction", status: "todo" }] }).items[0]!.id).toBe("row-reduction");
    expect(() => parsePlan({ title: "Final", items: [] })).toThrow(/"items" is empty/);
    expect(() => parsePlan({ title: "Final", items: [{ id: "a", label: "A", status: "doing" }, { id: "a", label: "B", status: "todo" }] })).toThrow(/two items have the id "a"/);
    expect(() => parsePlan({ title: "Final", items: [{ id: "a", label: "A", status: "doing" }, { id: "b", label: "B", status: "doing" }] })).toThrow(/more than one item is marked doing/);
    expect(() => parsePlan({ title: "Final", items: [{ id: "a", label: "A", status: "finished" }] })).toThrow(/needs a status/);
  });

  it("is a record the app pins, with the answers since counted on top of it", () => {
    save("school", T, [{ role: "user", content: [{ type: "text", text: "cram" }] }]);
    const out = runStudyPlan({ title: "Final", items }, ctx);
    const plan = out.records[0] as UiRecord;
    expect(plan).toMatchObject({ kind: "studyPlan", title: "Final" });
    expect(out.text).toContain("1 of 3 done");
    expect(out.text).toContain("Now: Eigenvalues");

    const view = planView([plan, answered("eigen", true, "q1"), answered("diag", false, "q2")])!;
    expect(view).toMatchObject({ kind: "checklist", title: "Final", total: 3, done: 1, weak: 1, current: { id: "eigen" } });
    expect(view.items.map((i) => [i.id, i.status, i.right, i.wrong])).toEqual([
      ["eigen", "doing", 1, 0],
      ["diag", "weak", 0, 1],
      ["det", "done", 0, 0],
    ]);
    expect(planTally(view)).toBe("1 of 3 done · 1 to come back to");
    // A prediction has no wrong answer, and a skipped item is out of the count.
    const predicted: UiRecord = { kind: "check", id: "q3", question: "q", nodeId: "eigen", role: "predict", answered: true, correct: false };
    expect(planView([plan, predicted])!.items[0]).toMatchObject({ status: "doing", wrong: 0 });
    // A newer list replaces the older one, and only answers after it are laid over it.
    const newer: UiRecord = { kind: "studyPlan", id: "plan_2", title: "Final", items: [{ id: "eigen", label: "Eigenvalues", status: "done" }, { id: "diag", label: "Diagonalization", status: "doing" }, { id: "det", label: "Determinants", status: "skipped", note: "not on the exam" }] };
    const second = planView([plan, answered("diag", false, "q2"), newer])!;
    expect(second.items.map((i) => [i.id, i.status])).toEqual([["eigen", "done"], ["diag", "doing"], ["det", "skipped"]]);
    // The tally still counts what was answered before the list was sent again.
    expect(second.items[1]).toMatchObject({ right: 0, wrong: 1 });
    expect(second).toMatchObject({ total: 2, done: 1, weak: 0 });
    expect(planView([])).toBeNull();
  });

  it("a lesson map shows progress too: right is done, a miss is weak, the open question's node is the current one", () => {
    const map: UiRecord = { kind: "lessonPlan", id: "p1", goal: "Understand eigenvalues", map: "", nodes: [{ id: "a", label: "Linear maps" }, { id: "b", label: "Eigenvectors" }, { id: "c", label: "Characteristic polynomial" }] } as UiRecord;
    const open: UiRecord = { kind: "check", id: "q9", question: "q", nodeId: "c" };
    const view = planView([map, answered("a", true, "q1"), answered("b", false, "q2"), open])!;
    expect(view).toMatchObject({ kind: "lesson", title: "Understand eigenvalues", total: 3, done: 1, weak: 1, current: { id: "c" } });
    expect(view.items.map((i) => i.status)).toEqual(["done", "weak", "doing"]);
  });

  it("marking done with no right answer on record is allowed, with a reminder of what done means", () => {
    const msgs: Message[] = [{ role: "user", content: [{ type: "text", text: "cram" }] }, { role: "assistant", content: [recordBlock({ kind: "studyPlan", id: "plan_1", title: "Final", items: items as never })] }];
    save("school", T, msgs);
    const done = [{ id: "eigen", label: "Eigenvalues", status: "done" }, { id: "diag", label: "Diagonalization", status: "doing" }, { id: "det", label: "Determinants", status: "done" }];
    expect(runStudyPlan({ title: "Final", items: done }, ctx).text).toContain('No right answer from the student is recorded for "Eigenvalues"');
    // With one on record, nothing is said.
    msgs.push({ role: "assistant", content: [recordBlock({ kind: "check", id: "q1", question: "q", nodeId: "eigen", answered: true, correct: true })] });
    save("school", T, msgs);
    expect(runStudyPlan({ title: "Final", items: done }, ctx).text).not.toContain("No right answer");
  });

  it("note_learning writes the record and leaves a quiet line in the conversation", () => {
    const out = runNoteLearning({ topic: "Determinants", kind: "weakness", note: "Expands along a row but forgets the alternating signs" }, ctx);
    expect(out.records[0]).toMatchObject({ kind: "learning", topic: "Determinants", noteKind: "weakness" });
    expect(out.text).toContain('"Determinants" now stands as needs work');
    expect(learnerView("school").find((t) => t.label === "Determinants")).toMatchObject({ standing: "weak" });
    expect(() => runNoteLearning({ topic: "Determinants", kind: "bad", note: "x" }, ctx)).toThrow(/"kind" must be/);
  });
});
