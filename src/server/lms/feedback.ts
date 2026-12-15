import { linkTarget } from "./names.ts";
import { displayTime, nowSecs, num, parseTime } from "./store.ts";
import { oneLine, type Attempt, type CourseGrades, type GradeItem, type RubricRow, type SubmissionComment } from "./types.ts";

/**
 * feedback.md: for each assignment the person handed in or got feedback on,
 * what the graders wrote, the rubric as marked, and every attempt with what
 * was handed in. Written for an agent to read: plain Markdown, one heading
 * per assignment, links to the handed-in files under submissions/.
 */

export const FEEDBACK_MD = "feedback.md";
export const SUBMISSIONS_DIR = "submissions";

const TYPES: Record<string, string> = {
  online_upload: "files",
  online_text_entry: "a text entry",
  online_url: "a web address",
  media_recording: "a recording",
  online_quiz: "a quiz",
  discussion_topic: "a discussion post",
  external_tool: "an outside tool",
  basic_lti_launch: "an outside tool",
  student_annotation: "an annotated document",
  on_paper: "on paper",
};

/** "files", "a text entry": how something was handed in, in words. */
export function typeWords(type: string | undefined): string | null {
  if (!type || type === "none") return null;
  return TYPES[type] ?? type.replace(/_/g, " ");
}

/** "1 h 30 min", "2 days": how late, in words. */
export function lateWords(seconds: number): string {
  const m = Math.max(1, Math.round(seconds / 60));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
  const d = Math.round(h / 24);
  return `${d} days`;
}

const time = (s: string | undefined): string | null => {
  const t = s !== undefined ? parseTime(s) : null;
  return t !== null ? displayTime(t) : null;
};

/** Text that may run over several lines, as the body of a list item indented by `pad`. */
function hang(text: string, pad: string): string {
  return text
    .split("\n")
    .map((l, i) => (i === 0 ? l : l === "" ? "" : pad + l))
    .join("\n");
}

const label = (s: string) => oneLine(s).replace(/[[\]]/g, "");

function commentLines(c: SubmissionComment): string {
  const who = c.mine ? "You" : c.author !== undefined ? oneLine(c.author) : "A grader";
  const facts = [time(c.at), c.attempt !== undefined ? `on attempt ${c.attempt}` : null].filter((x): x is string => x !== null);
  let s = `- **${who.replace(/\*/g, "\\*")}**${facts.length ? ` (${facts.join(", ")})` : ""}: ${hang(c.text || "(no text)", "  ")}\n`;
  for (const l of c.links) s += `  - Attached: [${label(l.name)}](${l.url})\n`;
  return s;
}

function rubricLines(rows: RubricRow[]): string {
  let s = "";
  const earned = rows.reduce((n, r) => n + (r.points ?? 0), 0);
  const possible = rows.reduce((n, r) => n + (r.possible ?? 0), 0);
  const marked = rows.some((r) => r.points !== undefined || r.rating !== undefined || r.comment !== undefined);
  if (marked && possible > 0) s += `Rubric total: ${num(earned)} of ${num(possible)}.\n\n`;
  else if (!marked) s += "Not marked yet; these are the criteria it will be graded on.\n\n";
  for (const r of rows) {
    const parts: string[] = [];
    if (r.points !== undefined) parts.push(r.possible !== undefined ? `${num(r.points)} / ${num(r.possible)}` : `${num(r.points)} points`);
    else if (r.possible !== undefined) parts.push(`out of ${num(r.possible)}`);
    if (r.rating !== undefined) parts.push(`rated “${oneLine(r.rating)}”`);
    s += `- **${oneLine(r.criterion).replace(/\*/g, "\\*")}**${parts.length ? `: ${parts.join(", ")}` : ""}\n`;
    if (r.description !== undefined) s += `  - What it asks: ${hang(r.description, "    ")}\n`;
    if (r.comment !== undefined) s += `  - Grader’s comment: ${hang(r.comment, "    ")}\n`;
    if (r.ratings.length) s += `  - Ratings: ${r.ratings.map((x) => `${oneLine(x.label)}${x.points !== undefined ? ` (${num(x.points)})` : ""}`).join("; ")}\n`;
  }
  return s;
}

function attemptLines(a: Attempt, possible: number | undefined): string {
  const facts: string[] = [];
  const at = time(a.submittedAt);
  if (at) facts.push(`handed in ${at}`);
  const how = typeWords(a.type);
  if (how) facts.push(`as ${how}`);
  if (a.excused) facts.push("excused");
  else if (a.score !== undefined) facts.push(possible !== undefined ? `${num(a.score)} / ${num(possible)}` : `${num(a.score)} points`);
  else if (a.grade !== undefined) facts.push(a.grade);
  else facts.push("not graded");
  if (a.score !== undefined && a.grade !== undefined) facts.push(a.grade);
  if (a.late) facts.push("late");
  let s = `- **Attempt ${a.attempt}**${facts.length ? `: ${facts.join(" · ")}` : ""}\n`;
  for (const f of a.files) {
    s += f.path !== undefined ? `  - File: [${label(f.name)}](${linkTarget(f.path)})\n` : `  - File: ${oneLine(f.name)} (not downloaded)\n`;
  }
  if (a.url !== undefined) s += `  - Web address handed in: <${a.url}>\n`;
  if (a.text !== undefined) {
    s += "  - Text handed in:\n\n";
    s += a.text
      .split("\n")
      .map((l) => (l === "" ? "    >" : `    > ${l}`))
      .join("\n");
    s += "\n\n";
  }
  return s;
}

/** Whether an item has anything for feedback.md. */
export function hasFeedback(it: GradeItem): boolean {
  const sub = it.submission;
  return !!sub && (sub.attempts.length > 0 || sub.comments.length > 0 || sub.rubric.length > 0 || sub.pointsDeducted !== undefined || sub.secondsLate !== undefined);
}

/** feedback.md, or null when no assignment has an attempt, a comment or a rubric. `words`: an item's grade in a few words. */
export function feedbackMarkdown(course: string, g: CourseGrades, words: (it: GradeItem) => string): string | null {
  const items = g.items.filter(hasFeedback);
  if (!items.length) return null;
  let s = `# Feedback and submissions: ${oneLine(course)}\n\n`;
  s += `Read from the course site on ${displayTime(nowSecs())}. For each assignment: what your graders wrote, the rubric as they marked it, and each time you handed it in. `;
  s += `Files you handed in are copied under ${SUBMISSIONS_DIR}/. Grades alone are in [grades.md](grades.md).\n\n`;
  for (const it of items) {
    const sub = it.submission!;
    s += `## ${oneLine(it.title)}\n\n`;
    const facts = [words(it)];
    if (sub.attempts.length > 1) facts.push(`${sub.attempts.length} attempts`);
    if (sub.secondsLate !== undefined) facts.push(`${lateWords(sub.secondsLate)} late`);
    if (sub.pointsDeducted !== undefined) facts.push(`${num(sub.pointsDeducted)} ${sub.pointsDeducted === 1 ? "point" : "points"} taken off by the late policy`);
    if (sub.latePolicy === "extended") facts.push("deadline extended");
    const graded = time(sub.gradedAt);
    if (graded) facts.push(`graded ${graded}`);
    s += facts.join(" · ") + "\n\n";
    if (it.url !== undefined) s += `On the course site: <${it.url}>\n\n`;
    if (sub.comments.length) {
      s += "### Comments\n\n";
      for (const c of sub.comments) s += commentLines(c);
      s += "\n";
    }
    if (sub.rubric.length) {
      s += "### Rubric\n\n";
      s += rubricLines(sub.rubric) + "\n";
    }
    if (sub.attempts.length) {
      s += "### Attempts\n\n";
      // Newest first: the latest attempt is the one the grade is for.
      for (const a of [...sub.attempts].reverse()) s += attemptLines(a, it.possible);
      s += "\n";
    }
  }
  return s.trimEnd() + "\n";
}
