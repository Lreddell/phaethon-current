import { describe, expect, it } from "vitest";
import { attemptScore, feedbackCount, hasDetails, lateWords, rubricTotal, submissionFacts, typeWords } from "./submission";
import type { GradeItem, Submission } from "./types";

const item = (extra: Partial<GradeItem> = {}): GradeItem => ({ title: "Essay", submitted: false, graded: false, late: false, missing: false, excused: false, comments: [], ...extra });
const sub = (extra: Partial<Submission> = {}): Submission => ({ attempts: [], comments: [], rubric: [], ...extra });

describe("submission words", () => {
  it("how it was handed in and how late", () => {
    expect([typeWords("online_upload"), typeWords("online_text_entry"), typeWords("some_new_kind"), typeWords("none"), typeWords(undefined)]).toEqual(["Files", "Text entry", "Some new kind", null, null]);
    expect([lateWords(20), lateWords(45 * 60), lateWords(5460), lateWords(7200), lateWords(3 * 86400)]).toEqual(["1 min", "45 min", "1 h 31 min", "2 h", "3 days"]);
  });

  it("an attempt's result", () => {
    expect(attemptScore({ attempt: 1, score: 18, files: [] }, 20)).toBe("18 / 20");
    expect(attemptScore({ attempt: 1, score: 3, grade: "complete", files: [] }, undefined)).toBe("3 · complete");
    expect(attemptScore({ attempt: 1, grade: "A-", files: [] }, 20)).toBe("A-");
    expect(attemptScore({ attempt: 1, excused: true, score: 4, files: [] }, 20)).toBe("Excused");
    expect(attemptScore({ attempt: 1, files: [] }, 20)).toBe("Not graded");
  });

  it("a row opens only when there is something in it", () => {
    expect(hasDetails(item())).toBe(false);
    expect(hasDetails(item({ comments: ["Good."] }))).toBe(true);
    expect(hasDetails(item({ submission: sub() }))).toBe(false);
    expect(hasDetails(item({ submission: sub({ attempts: [{ attempt: 1, files: [] }] }) }))).toBe(true);
    expect(hasDetails(item({ submission: sub({ rubric: [{ criterion: "Argument", ratings: [] }] }) }))).toBe(true);
    expect(hasDetails(item({ submission: sub({ pointsDeducted: 2 }) }))).toBe(true);
  });

  it("the facts above the details", () => {
    expect(submissionFacts(item({ late: true, graded: true, submission: sub({ secondsLate: 5460, pointsDeducted: 2, attempts: [{ attempt: 1, files: [] }, { attempt: 2, files: [] }] }) }))).toEqual([
      { text: "1 h 31 min late", tone: "warning" },
      { text: "2 points off for lateness", tone: "warning" },
      { text: "2 attempts" },
    ]);
    expect(submissionFacts(item({ late: true, submission: sub({ attempts: [{ attempt: 1, files: [] }] }) }))).toEqual([{ text: "Late", tone: "warning" }, { text: "1 attempt" }, { text: "Waiting to be graded" }]);
    expect(submissionFacts(item({ missing: true, submission: sub({ latePolicy: "missing" }) }))).toEqual([{ text: "Missing", tone: "error" }]);
    expect(submissionFacts(item({ excused: true }))).toEqual([{ text: "Excused" }]);
    expect(submissionFacts(item({ submission: sub({ latePolicy: "extended", pointsDeducted: 1 }) }))).toEqual([{ text: "1 point off for lateness", tone: "warning" }, { text: "Deadline extended" }]);
  });

  it("rubric totals and the comment count", () => {
    expect(rubricTotal([{ criterion: "A", possible: 10, ratings: [] }])).toBeNull();
    expect(rubricTotal([{ criterion: "A", possible: 10, points: 8, ratings: [] }, { criterion: "B", possible: 10, points: 10, ratings: [] }])).toEqual({ points: 18, possible: 20 });
    expect(feedbackCount(item({ comments: ["a", "b"] }))).toBe(2);
    expect(feedbackCount(item({ comments: ["a", "b"], submission: sub({ comments: [{ text: "a", links: [] }, { text: "b", mine: true, links: [] }] }) }))).toBe(1);
  });
});
