import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tempHome } from "../../../tests/harness.ts";
import { ensureVault, spaceDir } from "../core/vault.ts";
import { recordNote, recordOutcomes } from "./learner.ts";
import { progressPromptSection, STUDY_CHAT_PROMPT, STUDY_FENCE, STUDY_PLAN_PROMPT, scopePromptSection, studyPromptForCli, studyPromptSection } from "./prompt.ts";
import { ALL, fixture, put } from "./testing.ts";

const env = tempHome();
afterAll(() => env.cleanup());
beforeAll(() => ensureVault());

describe("study prompt sections", () => {
  it("allow a check question in chat but route practice sets through a study block", () => {
    expect(STUDY_CHAT_PROMPT).toContain("```" + STUDY_FENCE + "\n{");
    expect(STUDY_CHAT_PROMPT).toContain("you may ask a quick check question");
    // A paper practice test is a file the assistant makes, never a refusal.
    expect(STUDY_CHAT_PROMPT).toContain("A practice test on paper is a file, and you make it.");
    expect(STUDY_CHAT_PROMPT).toContain("Never refuse a practice test");
    // Exam prep starts from the mapped scope and covers all of it.
    expect(STUDY_CHAT_PROMPT).toContain("call course_scope for that course and exam");
    expect(STUDY_CHAT_PROMPT).toContain("Cover every topic it lists for that exam");
    // Normal mode answers directly: no question tacked on the end, and "stop asking" holds.
    expect(STUDY_CHAT_PROMPT).toContain("don't end a reply with a question for them to answer");
    expect(STUDY_CHAT_PROMPT).toContain("stop for the rest of the conversation");
    expect(STUDY_CHAT_PROMPT).toContain("Don't write one into the chat yourself");
    expect(STUDY_CHAT_PROMPT).not.toContain("never write practice questions, a practice test, quiz questions or flashcards in the chat yourself, not even one or two");
  });

  it("is empty without courses or study files, and CLI backends get the same sections as Phaethon's own loop", () => {
    expect(studyPromptSection("work")).toBeNull();
    expect(scopePromptSection("work")).toBeNull();
    expect(studyPromptForCli("work")).toBe(STUDY_CHAT_PROMPT);

    fixture("school", [["CS 101", ALL]]);
    put("courses/CS 101/syllabus.md", "# Syllabus\n\nWe study logic.\n");
    fs.mkdirSync(path.join(spaceDir("school"), "study"), { recursive: true });
    fs.writeFileSync(path.join(spaceDir("school"), "study", "exams.json"), JSON.stringify([{ course: "CS 101", title: "Test 1", date: "2999-10-22" }]));

    const study = studyPromptSection("school")!;
    expect(study).toContain("study/decks/<Title>.md");
    expect(study).toContain("Upcoming exams: Test 1 (CS 101) on 2999-10-22.");
    const scope = scopePromptSection("school")!;
    expect(scope).toContain("## CS 101");
    expect(scope).toContain("Not mapped yet");

    const cli = studyPromptForCli("school");
    expect(cli.indexOf(scope)).toBe(0);
    expect(cli).toContain(study);
    expect(cli).toContain(STUDY_CHAT_PROMPT);
    // A space that studies also gets how a session is kept on its list, and what the student has shown so far.
    expect(cli.endsWith(STUDY_PLAN_PROMPT)).toBe(true);
    expect(progressPromptSection("work", false)).toBeNull();

    recordOutcomes("school", [{ topic: "Truth tables", correct: false, source: "check" }]);
    recordNote("school", { topic: "Truth tables", kind: "misconception", note: "Reads an implication as its converse" });
    const withRecord = studyPromptForCli("school");
    expect(withRecord).toContain("# What this student has shown");
    expect(withRecord).toContain("- Truth tables (0 of 1 right, last today); misconception: Reads an implication as its converse");
  });
});
