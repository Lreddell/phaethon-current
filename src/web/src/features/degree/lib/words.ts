/** Words for a degree audit's figures. Pure. */
import type { DegreeCourse, DegreeStatus, DegreeUnits } from "#shared/degree.ts";

export const STATUS_LABEL: Record<DegreeStatus, string> = { done: "Done", inProgress: "In progress", remaining: "Not started" };

/** A count of credits without a trailing ".0": 3, 1.5. */
export function num(n: number): string {
  return String(Math.round(n * 100) / 100);
}

/** A GPA to two places, as schools print it: 3.4 reads "3.40". */
export function gpaText(n: number): string {
  return n.toFixed(2);
}

/** "78 of 120 credits earned, 15 in progress"; undefined when the site gave no figures. */
export function unitsText(u: DegreeUnits | undefined, label: string): string | undefined {
  if (!u) return undefined;
  if (u.total !== undefined && u.total > 0) {
    const parts = [`${num(u.earned ?? 0)} of ${num(u.total)} ${label} earned`];
    if (u.inProgress) parts.push(`${num(u.inProgress)} in progress`);
    if (u.planned) parts.push(`${num(u.planned)} planned`);
    return parts.join(", ");
  }
  const parts = [u.earned !== undefined ? `${num(u.earned)} ${label} earned` : "", u.inProgress ? `${num(u.inProgress)} in progress` : "", u.planned ? `${num(u.planned)} planned` : ""].filter(Boolean);
  return parts.length && ((u.earned ?? 0) > 0 || u.inProgress || u.planned) ? parts.join(", ") : undefined;
}

const COURSE_STATUS: Record<DegreeCourse["status"], string> = { taken: "", inProgress: "In progress", planned: "Planned", needed: "Still needed" };

/** What stands in a course's grade column: its grade, or where it stands without one. */
export function gradeText(c: DegreeCourse): string {
  return [c.grade || COURSE_STATUS[c.status], c.note ?? ""].filter(Boolean).join(", ");
}

/** "stellic.yourschool.edu" from an origin. */
export function hostOf(address: string): string {
  try {
    return new URL(/^[a-z]+:\/\//i.test(address) ? address : `https://${address}`).host;
  } catch {
    return address;
  }
}
