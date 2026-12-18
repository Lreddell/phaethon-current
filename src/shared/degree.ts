/**
 * A student's degree audit as Phaethon keeps it: what their school's degree
 * audit site (Stellic) says about their programs, requirements, courses and
 * grades. Read-only data: nothing here plans a schedule or changes anything
 * on the site.
 */

export type DegreeStatus = "done" | "inProgress" | "remaining";

/** Credits (the school's own word for them is `Degree.unitsLabel`). Each absent when the site doesn't say. */
export type DegreeUnits = { earned?: number; inProgress?: number; registered?: number; planned?: number; remaining?: number; total?: number };

/**
 * A course, where it stands. `taken`: finished, with its grade. `inProgress`:
 * being taken this term. `registered`: signed up for, in a term that hasn't
 * begun. `planned`: in the student's plan, not yet registered. `needed`: a
 * requirement names it and it is none of those.
 */
export type DegreeCourseStatus = "taken" | "inProgress" | "registered" | "planned" | "needed";

export type DegreeCourse = {
  code: string;
  title?: string;
  units?: number;
  grade?: string;
  /** "Fall 2026". */
  term?: string;
  status: DegreeCourseStatus;
  /** "no credit", "not in GPA". */
  note?: string;
};

export type DegreeRequirement = {
  name: string;
  status: DegreeStatus;
  /** The site's own wording of the rule: "Fulfill any 3 of the following". */
  rule?: string;
  units?: DegreeUnits;
  /** How many courses or choices it still needs, when the site counts them. */
  left?: number;
  /** The courses counted toward it, then the ones it names that are still needed. */
  courses: DegreeCourse[];
  parts: DegreeRequirement[];
};

export type DegreeProgram = {
  name: string;
  /** "Major", "Minor", "Certificate". */
  kind?: string;
  /** The catalog year its rules come from: "Fall 2024". */
  catalog?: string;
  /** A block every student has (general education, total credits), not a program they declared. */
  general?: true;
  status: DegreeStatus;
  units?: DegreeUnits;
  gpa?: number;
  requirements: DegreeRequirement[];
};

export type DegreeTerm = { name: string; gpa?: number; future: boolean; courses: DegreeCourse[] };

export type Degree = {
  /** When it was read from the site (ms). */
  readAt: number;
  student: { name?: string; level?: string; school?: string; department?: string; joined?: string; graduation?: string; advisors: string[] };
  programs: DegreeProgram[];
  /** Cumulative GPA. */
  gpa?: number;
  units?: DegreeUnits;
  /** "credits", "units", "hours": what the school calls them. */
  unitsLabel: string;
  /** Every term with courses, oldest first as the site lists them. */
  terms: DegreeTerm[];
  transfer: DegreeCourse[];
  tests: { title: string; score?: string }[];
  /** What couldn't be read, in plain words. */
  notes: string[];
};

export type DegreeConnection = {
  /** The site's https origin. */
  address: string;
  schoolName?: string;
  signedIn: boolean;
  readAt?: number;
};

/** What Settings shows: the connection, the saved audit, and which spaces' agents may read it. */
export type DegreeView = {
  connection: DegreeConnection | null;
  degree: Degree | null;
  /** The spaces that may see it. */
  spaces: string[];
};

/** What a sign-in or a refresh says while it runs: the hidden sign-in window was shown, for the person to finish in. */
export type DegreeEvent = { state: "needsYou" };

export const DEGREE_SIGNED_OUT = "signedOut";

/** The note on a course in `Degree.transfer` that was credit for an exam (AP, a placement test). */
export const EXAM_CREDIT = "exam credit";

/** The heading over `Degree.transfer`: credit from another school, for an exam, or both. */
export function outsideCreditTitle(courses: DegreeCourse[]): string {
  const exams = courses.filter((c) => c.note === EXAM_CREDIT).length;
  return exams === 0 ? "Transfer credit" : exams === courses.length ? "Exam credit" : "Transfer and exam credit";
}
