/** Grades' wire types (research F-ui §1b). */
export type GradeSummary = { percent?: number; letter?: string; points?: number; possible?: number };
export type GradeGroup = { name: string; weight?: number };
/** A file the person handed in. `path` is its copy inside the course folder, when it was downloaded. */
export type SubmittedFile = { id: string; name: string; size?: number; mime?: string; path?: string };
/** `mine`: the person's own comment. `links`: what was attached, on the course site. */
export type SubmissionComment = { author?: string; mine?: boolean; at?: string; attempt?: number; text: string; links: { name: string; url: string }[] };
export type RubricRating = { label: string; points?: number; description?: string };
export type RubricRow = { criterion: string; description?: string; possible?: number; points?: number; rating?: string; comment?: string; ratings: RubricRating[] };
export type Attempt = {
  attempt: number;
  submittedAt?: string;
  state?: string;
  /** "online_upload", "online_text_entry", "online_url"… */
  type?: string;
  score?: number;
  grade?: string;
  gradedAt?: string;
  late?: boolean;
  missing?: boolean;
  excused?: boolean;
  /** A text entry, as Markdown. */
  text?: string;
  url?: string;
  files: SubmittedFile[];
};
/** The person's work on one assignment. Present only where the space may see the course's submissions. */
export type Submission = {
  state?: string;
  submittedAt?: string;
  gradedAt?: string;
  postedAt?: string;
  attempt?: number;
  type?: string;
  secondsLate?: number;
  pointsDeducted?: number;
  latePolicy?: string;
  /** Oldest first. */
  attempts: Attempt[];
  comments: SubmissionComment[];
  rubric: RubricRow[];
};
export type GradePeriod = { title: string; start?: string; end?: string; weight?: number; current: GradeSummary; final?: GradeSummary; now?: boolean };
/** The course grade as it was read at `at` (ms): one point each time it had changed. */
export type TrendPoint = { at: number; percent?: number; letter?: string; points?: number; possible?: number };
export type GradeItem = {
  id?: string;
  title: string;
  /** The assignment's page on the course site. */
  url?: string;
  group?: string;
  score?: number;
  possible?: number;
  percent?: number;
  /** The grade as the site shows it when it isn't just the score ("A-", "complete"). */
  grade?: string;
  /** RFC 3339 */
  due?: string;
  submitted: boolean;
  graded: boolean;
  late: boolean;
  missing: boolean;
  excused: boolean;
  comments: string[];
  submission?: Submission;
};
export type CourseGradeView = {
  connection: string;
  courseId: string;
  course: string;
  folder: string;
  updated: number;
  current: GradeSummary;
  final?: GradeSummary;
  groups: GradeGroup[];
  items: GradeItem[];
  note?: string;
  periods?: GradePeriod[];
  /** How the course grade moved, as recorded on each read (grades-history.jsonl). */
  trend?: TrendPoint[];
};
export type GradesEvent =
  | { type: "progress"; course: string; step: "grades"; done: number; total: number }
  | { type: "course"; course: string; grades: CourseGradeView }
  | { type: "done" }
  | { type: "error"; message: string };
