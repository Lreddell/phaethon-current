/** Course sites' wire types, as the Tauri commands had them (research F-ui §1b). */

import type { MaterialSummary } from "#shared/course-import.ts";
export type { LmsImportEvent, LmsImportStep, MaterialSummary } from "#shared/course-import.ts";

export type LmsKind = "canvas" | "brightspace" | "moodle" | "blackboard";
export type LmsSchool = { name: string; address: string };
export type LmsConnection = { id: string; kind: LmsKind; address: string; schoolName?: string; signedIn: boolean; lastSync?: number; courses: string[] };
export type LmsCourse = { id: string; name: string; code?: string; term?: string; current: boolean; imported: boolean; partial?: boolean };
export type CoursePart = "overview" | "syllabus" | "assignments" | "announcements" | "files" | "grades" | "submissions" | "apps";

/** Every part, in the order the access editor shows them. */
export const COURSE_PARTS: readonly { part: CoursePart; label: string }[] = [
  { part: "overview", label: "Overview" },
  { part: "syllabus", label: "Syllabus" },
  { part: "assignments", label: "Assignments" },
  { part: "announcements", label: "Announcements" },
  { part: "files", label: "Files" },
  { part: "grades", label: "Grades" },
  { part: "submissions", label: "Submissions and feedback" },
  { part: "apps", label: "Connected apps" },
];

export type CourseInfo = {
  /** "<connection>/<courseId>" */
  key: string;
  connection: string;
  courseId: string;
  name: string;
  code?: string;
  term?: string;
  /** As spaces see it: "courses/Calculus II". */
  folder: string;
  updated?: number;
  partial?: boolean;
  material?: MaterialSummary;
};

export type CourseAccessView = {
  spaces: string[];
  courses: CourseInfo[];
  /** Space → course key → the parts it may see. */
  access: Record<string, Record<string, CoursePart[]>>;
  problems: string[];
};

export type CourseContentEntry = {
  path: string;
  title: string;
  kind: "file" | "page" | "module" | "assignment" | "overview";
  anchor?: string;
  headingIndex?: number;
  text?: string;
  bytes?: number;
  /** Where it was found when not in the file list: "Announcement “Exam 2”". */
  from?: string;
};
/** `skipped`: what the last import couldn't bring in, and why. */
export type CourseContent = { entries: CourseContentEntry[]; updated?: number; truncated?: boolean; skipped?: string[] };

/** A space as the vault lists it (spaces_list). */
export type SpaceSummary = { id: string; name: string; description?: string; hue?: number; educationEnabled?: boolean; lastUsed?: number | null };
