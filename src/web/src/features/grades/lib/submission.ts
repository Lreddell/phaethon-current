/**
 * An assignment's submission in words: how it was handed in, how late, and
 * the short facts shown above its attempts, feedback and rubric. Pure
 * (submission.test.ts).
 */
import type { Attempt, GradeItem, RubricRow } from "./types";

const TYPES: Record<string, string> = {
  online_upload: "Files",
  online_text_entry: "Text entry",
  online_url: "Web address",
  media_recording: "Recording",
  online_quiz: "Quiz",
  discussion_topic: "Discussion post",
  external_tool: "Outside tool",
  basic_lti_launch: "Outside tool",
  student_annotation: "Annotated document",
  on_paper: "On paper",
};

/** "Files", "Text entry": how something was handed in, or null when the site doesn't say. */
export function typeWords(type: string | undefined): string | null {
  if (!type || type === "none") return null;
  return TYPES[type] ?? type.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
}

/** "45 min", "1 h 31 min", "3 days". */
export function lateWords(seconds: number): string {
  const m = Math.max(1, Math.round(seconds / 60));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
  return `${Math.round(h / 24)} days`;
}

const n2 = (x: number) => String(Math.round(x * 100) / 100);

/** One attempt's result: "18 / 20", "complete", "Excused", "Not graded". */
export function attemptScore(a: Attempt, possible: number | undefined): string {
  if (a.excused) return "Excused";
  if (a.score != null) return `${n2(a.score)}${possible ? ` / ${n2(possible)}` : ""}${a.grade ? ` · ${a.grade}` : ""}`;
  return a.grade ?? "Not graded";
}

/** Whether a row has anything to open: attempts, comments, a rubric or a late penalty. */
export function hasDetails(item: GradeItem): boolean {
  const s = item.submission;
  if (!s) return item.comments.length > 0;
  return s.attempts.length > 0 || s.comments.length > 0 || s.rubric.length > 0 || s.pointsDeducted != null || s.secondsLate != null || item.comments.length > 0;
}

export type Fact = { text: string; tone?: "warning" | "error" };

/** The short facts above an assignment's details, most telling first. */
export function submissionFacts(item: GradeItem): Fact[] {
  const s = item.submission;
  const out: Fact[] = [];
  if (item.missing) out.push({ text: "Missing", tone: "error" });
  if (item.excused) out.push({ text: "Excused" });
  if (!s) return out;
  if (s.secondsLate != null) out.push({ text: `${lateWords(s.secondsLate)} late`, tone: "warning" });
  else if (item.late) out.push({ text: "Late", tone: "warning" });
  if (s.pointsDeducted != null) out.push({ text: `${n2(s.pointsDeducted)} ${s.pointsDeducted === 1 ? "point" : "points"} off for lateness`, tone: "warning" });
  if (s.latePolicy === "extended") out.push({ text: "Deadline extended" });
  if (s.attempts.length) out.push({ text: `${s.attempts.length} ${s.attempts.length === 1 ? "attempt" : "attempts"}` });
  if (s.attempts.length && !item.graded && !item.excused) out.push({ text: "Waiting to be graded" });
  return out;
}

/** A rubric's total as marked, or null when nothing is marked yet. */
export function rubricTotal(rows: readonly RubricRow[]): { points: number; possible: number } | null {
  if (!rows.some((r) => r.points != null)) return null;
  return { points: rows.reduce((n, r) => n + (r.points ?? 0), 0), possible: rows.reduce((n, r) => n + (r.possible ?? 0), 0) };
}

/** How many comments a row's button counts: the graders', not the person's own. */
export function feedbackCount(item: GradeItem): number {
  const s = item.submission;
  return s ? s.comments.filter((c) => !c.mine).length : item.comments.length;
}
