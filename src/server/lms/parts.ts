/**
 * The parts of an imported course a space can be shown, and which part each
 * path inside a course folder belongs to. Pure, so everything that decides
 * what a space may see (lms/access.ts, study/visible.ts) shares one answer.
 *
 *   README.md                              overview
 *   syllabus.md                            syllabus
 *   assignments.md                         assignments
 *   announcements.md                       announcements
 *   grades.md, grades-history.jsonl        grades
 *   feedback.md, submissions/              submissions (the person's own handed-in work and what graders said)
 *   apps.md                                apps (outside tools the course uses)
 *   everything else                        files
 */

export type Part = "overview" | "syllabus" | "assignments" | "announcements" | "files" | "grades" | "submissions" | "apps";
export const ALL_PARTS: readonly Part[] = ["overview", "syllabus", "assignments", "announcements", "files", "grades", "submissions", "apps"];

export function parsePart(s: unknown): Part | null {
  return typeof s === "string" && (ALL_PARTS as readonly string[]).includes(s) ? (s as Part) : null;
}

/**
 * The part a path inside a course folder belongs to, by its first component,
 * compared without case and without trailing dots and spaces. Anything not
 * named here is "files".
 */
export function partOf(sub: string): Part {
  const parts = sub.split(/[\\/]+/).filter((c, i) => c !== "" && !(c === "." && i > 0));
  if (!parts.length) return "overview";
  const name = parts[0].toLowerCase().replace(/[. ]+$/, "");
  const only = parts.length === 1;
  if (name === "readme.md" && only) return "overview";
  if (name === "syllabus.md") return "syllabus";
  if (name === "assignments.md") return "assignments";
  if (name === "announcements.md") return "announcements";
  if (name === "grades.md" || name === "grades-history.jsonl") return "grades";
  if (name === "feedback.md" || name === "submissions") return "submissions";
  if (name === "apps.md") return "apps";
  return "files";
}

/**
 * course-access.json's layout version, kept beside the spaces under a key no
 * space can have (space names start with a letter or digit). Version 2 added
 * "submissions" and "apps".
 */
export const VERSION_KEY = "_version";
export const VERSION = 2;

/** The layout version a course-access.json document was written in (1 when it doesn't say). */
export function versionOf(doc: Record<string, unknown>): number {
  const v = doc[VERSION_KEY];
  return typeof v === "number" && Number.isInteger(v) && v >= 1 ? v : 1;
}

/**
 * The parts an entry written before version 2 stands for now. Those files
 * couldn't name the newer parts, so each follows the older part it grew out
 * of: a space that saw the grades (which already carried the teacher's
 * comments) sees the submissions and feedback, and one that saw the overview
 * (which already named the outside tools) sees the apps. A space that saw
 * everything still sees everything.
 */
export function upgradeParts(parts: Set<Part>, version: number): Set<Part> {
  if (version >= VERSION) return parts;
  const out = new Set(parts);
  if (out.has("grades")) out.add("submissions");
  if (out.has("overview")) out.add("apps");
  return out;
}
