import { canSymlinkFiles, symlink } from "../../../tests/fs.ts";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { appendHistory, HISTORY_FILE, nextLine, parseLine, readHistory, trendOf } from "./history.ts";
import { gradeItem, type CourseGrades } from "./types.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
function courseDir(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "phaethon-history-"));
  dirs.push(d);
  return d;
}

const T0 = Date.parse("2026-09-01T12:00:00Z");
const DAY = 86_400_000;
const grades = (percent: number | undefined, items: CourseGrades["items"], extra: Partial<CourseGrades> = {}): CourseGrades => ({
  current: percent === undefined ? {} : { percent, letter: percent >= 90 ? "A-" : "B" },
  groups: [],
  items,
  ...extra,
});
const hw = (n: number, score?: number) => gradeItem(`Homework ${n}`, { id: `70${n}`, possible: 10, ...(score !== undefined ? { score, percent: score * 10, graded: true } : {}) });
const raw = (d: string) => fs.readFileSync(path.join(d, HISTORY_FILE), "utf8");

describe("grade history", () => {
  it("the first read records the course grade and everything graded; nothing graded records nothing", () => {
    const d = courseDir();
    expect(appendHistory(d, grades(undefined, [hw(1), hw(2)]), T0)).toBe(false);
    expect(fs.existsSync(path.join(d, HISTORY_FILE))).toBe(false);
    expect(appendHistory(d, grades(90, [hw(1, 9), hw(2)]), T0)).toBe(true);
    expect(raw(d)).toBe('{"at":"2026-09-01T12:00:00.000Z","current":{"percent":90,"letter":"A-"},"items":[{"title":"Homework 1","id":"701","score":9,"possible":10,"percent":90}]}\n');
  });

  it("only what moved is added, and a read that changed nothing adds no line", () => {
    const d = courseDir();
    appendHistory(d, grades(90, [hw(1, 9), hw(2)]), T0);
    expect(appendHistory(d, grades(90, [hw(1, 9), hw(2)]), T0 + DAY)).toBe(false);
    // A new grade moves the course grade: one line, naming only that assignment.
    expect(appendHistory(d, grades(85, [hw(1, 9), hw(2, 8)]), T0 + 2 * DAY)).toBe(true);
    // A regrade, with the course grade unchanged to two places: still a line.
    expect(appendHistory(d, grades(85, [hw(1, 9), hw(2, 8.5)]), T0 + 3 * DAY)).toBe(true);
    // The course grade alone (a weight changed): a line with no assignments.
    expect(appendHistory(d, grades(87, [hw(1, 9), hw(2, 8.5)]), T0 + 4 * DAY)).toBe(true);
    const lines = readHistory(d);
    expect(lines.map((l) => [l.at.slice(0, 10), l.current.percent, l.items.map((i) => `${i.title}=${i.score}`)])).toEqual([
      ["2026-09-01", 90, ["Homework 1=9"]],
      ["2026-09-03", 85, ["Homework 2=8"]],
      ["2026-09-04", 85, ["Homework 2=8.5"]],
      ["2026-09-05", 87, []],
    ]);
    expect(raw(d).split("\n").filter(Boolean).length).toBe(4);
  });

  it("earlier lines are never rewritten, even ones Phaethon can't read", () => {
    const d = courseDir();
    appendHistory(d, grades(90, [hw(1, 9)]), T0);
    const first = raw(d);
    fs.appendFileSync(path.join(d, HISTORY_FILE), "my own note, not JSON");
    appendHistory(d, grades(80, [hw(1, 9), hw(2, 7)]), T0 + DAY);
    const text = raw(d);
    expect(text.startsWith(`${first}my own note, not JSON\n{"at":"2026-09-02T12:00:00.000Z"`)).toBe(true);
    expect(readHistory(d).length).toBe(2);
  });

  it("a renamed assignment is the same assignment; without an id the title tells them apart", () => {
    const before = [parseLine('{"at":"2026-09-01T12:00:00Z","current":{"percent":90},"items":[{"id":"701","title":"Homework 1","score":9,"possible":10,"percent":90},{"title":"Quiz","score":5}]}')!];
    const renamed = gradeItem("HW 1 (revised)", { id: "701", score: 9, possible: 10, percent: 90, graded: true });
    expect(nextLine(before, { current: { percent: 90 }, groups: [], items: [renamed, gradeItem("Quiz", { score: 5, graded: true })] }, T0)).toBeNull();
    const line = nextLine(before, { current: { percent: 90 }, groups: [], items: [renamed, gradeItem("Quiz 2", { score: 5, graded: true })] }, T0)!;
    expect(line.items).toEqual([{ title: "Quiz 2", score: 5 }]);
  });

  it("final grades, grading periods and standing are tracked too", () => {
    const d = courseDir();
    const periods = (q1: number) => [{ title: "Quarter 1", current: { percent: q1 } }];
    appendHistory(d, grades(90, [gradeItem("Lab", { id: "1", excused: true, graded: true })], { final: { percent: 40, letter: "F" }, periods: periods(90) }), T0);
    expect(appendHistory(d, grades(90, [gradeItem("Lab", { id: "1", excused: true, graded: true })], { final: { percent: 40, letter: "F" }, periods: periods(90) }), T0 + DAY)).toBe(false);
    expect(appendHistory(d, grades(90, [gradeItem("Lab", { id: "1", score: 0, missing: true })], { final: { percent: 45, letter: "F" }, periods: periods(91) }), T0 + 2 * DAY)).toBe(true);
    const [a, b] = readHistory(d);
    expect(a).toEqual({ at: "2026-09-01T12:00:00.000Z", current: { percent: 90, letter: "A-" }, final: { percent: 40, letter: "F" }, periods: [{ title: "Quarter 1", current: { percent: 90 } }], items: [{ title: "Lab", id: "1", excused: true }] });
    expect([b.final?.percent, b.periods?.[0].current.percent, b.items]).toEqual([45, 91, [{ title: "Lab", id: "1", score: 0, missing: true }]]);
  });

  it("the trend is the course grade at each change", () => {
    const d = courseDir();
    appendHistory(d, grades(90, [hw(1, 9)]), T0);
    appendHistory(d, grades(85, [hw(1, 9), hw(2, 8)]), T0 + DAY);
    appendHistory(d, grades(85, [hw(1, 9), hw(2, 8.5)]), T0 + 2 * DAY);
    appendHistory(d, grades(92, [hw(1, 10), hw(2, 8.5)]), T0 + 3 * DAY);
    expect(trendOf(readHistory(d))).toEqual([
      { at: T0, percent: 90, letter: "A-" },
      { at: T0 + DAY, percent: 85, letter: "B" },
      { at: T0 + 3 * DAY, percent: 92, letter: "A-" },
    ]);
    expect(trendOf([])).toEqual([]);
  });

  it.skipIf(!canSymlinkFiles)("a history that is a link is neither read nor written", () => {
    const d = courseDir();
    const outside = path.join(courseDir(), "elsewhere.jsonl");
    fs.writeFileSync(outside, '{"at":"2026-09-01T12:00:00Z","current":{"percent":12},"items":[]}\n');
    symlink(outside, path.join(d, HISTORY_FILE));
    expect(readHistory(d)).toEqual([]);
    expect(appendHistory(d, grades(90, [hw(1, 9)]), T0)).toBe(false);
    expect(fs.readFileSync(outside, "utf8").split("\n").filter(Boolean).length).toBe(1);
  });
});
