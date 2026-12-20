import fs from "node:fs";
import path from "node:path";
import type { Degree, DegreeCourse, DegreeProgram, DegreeRequirement, DegreeTerm, DegreeUnits } from "#shared/degree.ts";
import { write } from "../lms/names.ts";
import { prettySorted, STATE_DIR } from "../lms/store.ts";
import { Refusal } from "../rpc/registry.ts";
import { coursesMarkdown, progressMarkdown } from "./render.ts";

/**
 * Where a vault keeps its degree audit.
 *
 * `<vault>/.phaethon/degree.json`: the connection (which site, whether it is
 * signed in, a hash that tells the account apart), the spaces whose agents may
 * read the audit, and the audit as data. The sign-in itself is never here: it
 * stays in the keychain.
 *
 * `<vault>/degree/progress.md` and `courses.md`: the same audit to read, for
 * the person. They are written fresh on every read of the site.
 *
 * The audit belongs to the vault, like the courses, and no space sees it until
 * the person says so. The file can be edited by hand and travels with a synced
 * vault, so it is checked on every read.
 */

export const FILE = "degree.json";
export const DIR = "degree";
export const PROGRESS_FILE = "progress.md";
export const COURSES_FILE = "courses.md";
const MAX_BYTES = 16 * 1024 * 1024;

export type Connection = {
  kind: "stellic";
  /** The site's https origin. */
  address: string;
  schoolName?: string;
  signedIn: boolean;
  /** A hash of the site and the account signed in to it; never the username. */
  account?: string;
  readAt?: number;
};

export type State = { connection?: Connection; spaces: string[]; degree?: Degree };

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown, max = 400): string | undefined => (typeof v === "string" && v.trim() ? v.slice(0, max) : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const items = (v: unknown, max: number): unknown[] => (Array.isArray(v) ? v.slice(0, max) : []);
function compact<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}

function units(v: unknown): DegreeUnits | undefined {
  if (!isObj(v)) return undefined;
  const u = compact({ earned: num(v.earned), inProgress: num(v.inProgress), registered: num(v.registered), planned: num(v.planned), remaining: num(v.remaining), total: num(v.total) });
  return Object.keys(u).length ? u : undefined;
}

const STATUSES = ["done", "inProgress", "remaining"] as const;
const COURSE_STATUSES = ["taken", "inProgress", "registered", "planned", "needed"] as const;
const oneOf = <T extends string>(v: unknown, all: readonly T[], otherwise: T): T => (all.includes(v as T) ? (v as T) : otherwise);

function course(v: unknown): DegreeCourse[] {
  if (!isObj(v) || !str(v.code)) return [];
  return [compact({ code: str(v.code, 60)!, title: str(v.title), units: num(v.units), grade: str(v.grade, 20), term: str(v.term, 60), status: oneOf(v.status, COURSE_STATUSES, "planned"), note: str(v.note, 80) })];
}

function requirement(v: unknown, depth: number): DegreeRequirement[] {
  if (!isObj(v) || depth > 10) return [];
  return [
    compact({
      name: str(v.name) ?? "Requirement",
      status: oneOf(v.status, STATUSES, "remaining"),
      rule: str(v.rule, 500),
      units: units(v.units),
      left: num(v.left),
      courses: items(v.courses, 200).flatMap(course),
      parts: items(v.parts, 400).flatMap((p) => requirement(p, depth + 1)),
    }),
  ];
}

function program(v: unknown): DegreeProgram[] {
  if (!isObj(v)) return [];
  return [
    compact({
      name: str(v.name) ?? "Program",
      kind: str(v.kind, 60),
      catalog: str(v.catalog, 60),
      general: v.general === true ? (true as const) : undefined,
      status: oneOf(v.status, STATUSES, "remaining"),
      units: units(v.units),
      gpa: num(v.gpa),
      requirements: items(v.requirements, 400).flatMap((r) => requirement(r, 0)),
    }),
  ];
}

function term(v: unknown): DegreeTerm[] {
  if (!isObj(v)) return [];
  return [compact({ name: str(v.name, 80) ?? "Term", gpa: num(v.gpa), future: v.future === true, courses: items(v.courses, 200).flatMap(course) })];
}

/** An audit from the file, rebuilt field by field: whatever isn't what it should be is dropped. */
export function readDegree(v: unknown): Degree | undefined {
  if (!isObj(v) || num(v.readAt) === undefined) return undefined;
  const s = isObj(v.student) ? v.student : {};
  return compact({
    readAt: num(v.readAt)!,
    student: compact({
      name: str(s.name),
      level: str(s.level, 80),
      school: str(s.school),
      department: str(s.department),
      joined: str(s.joined, 60),
      graduation: str(s.graduation, 60),
      advisors: items(s.advisors, 10).flatMap((a) => str(a) ?? []),
    }),
    programs: items(v.programs, 60).flatMap(program),
    gpa: num(v.gpa),
    units: units(v.units),
    unitsLabel: str(v.unitsLabel, 20) ?? "credits",
    terms: items(v.terms, 200).flatMap(term),
    transfer: items(v.transfer, 200).flatMap(course),
    tests: items(v.tests, 60).flatMap((t) => (isObj(t) && str(t.title) ? [compact({ title: str(t.title)!, score: str(t.score, 60) })] : [])),
    notes: items(v.notes, 20).flatMap((n) => str(n, 500) ?? []),
  });
}

function readConnection(v: unknown): Connection | undefined {
  if (!isObj(v) || v.kind !== "stellic") return undefined;
  const address = str(v.address, 300);
  if (!address) return undefined;
  try {
    const u = new URL(address);
    if (u.protocol !== "https:" && u.hostname !== "127.0.0.1") return undefined;
  } catch {
    return undefined;
  }
  return compact({ kind: "stellic" as const, address, schoolName: str(v.schoolName, 120), signedIn: v.signedIn === true, account: str(v.account, 64), readAt: num(v.readAt) });
}

const file = (root: string) => path.join(root, STATE_DIR, FILE);

/** The vault's degree state. A missing file is an empty state; one that can't be read is refused, never overwritten. */
export function load(root: string): State {
  let raw: string;
  try {
    const st = fs.lstatSync(file(root));
    if (!st.isFile() || st.size > MAX_BYTES) throw new Refusal("degree.json in this vault isn’t a file Phaethon can read. Move it away and connect your degree audit again.");
    raw = fs.readFileSync(file(root), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { spaces: [] };
    if (e instanceof Refusal) throw e;
    throw new Refusal(`Your degree audit couldn’t be read from this vault: ${(e as Error).message}`);
  }
  let top: unknown;
  try {
    top = JSON.parse(raw);
  } catch {
    throw new Refusal("degree.json in this vault has a typing mistake. Fix it in a text editor, or delete it and connect your degree audit again.");
  }
  if (!isObj(top)) return { spaces: [] };
  const spaces = [...new Set(items(top.spaces, 500).flatMap((s) => str(s, 128) ?? []))];
  return compact({ connection: readConnection(top.connection), spaces, degree: readDegree(top.degree) });
}

function realRoot(root: string): string {
  try {
    return fs.realpathSync.native(root);
  } catch {
    return root;
  }
}

export function save(root: string, state: State): void {
  const doc = compact({ version: 1, connection: state.connection, spaces: [...state.spaces].sort(), degree: state.degree });
  try {
    write(realRoot(root), `${STATE_DIR}/${FILE}`, prettySorted(doc));
  } catch (e) {
    throw new Refusal(`Your degree audit couldn’t be saved: ${(e as Error).message}`);
  }
}

/** Forget the connection, the audit and who may see it. */
export function clear(root: string): void {
  fs.rmSync(file(root), { force: true });
}

/** The audit as two pages in `degree/`, written fresh. */
export function writePages(root: string, degree: Degree, from: string): void {
  const real = realRoot(root);
  write(real, `${DIR}/${PROGRESS_FILE}`, progressMarkdown(degree, from));
  write(real, `${DIR}/${COURSES_FILE}`, coursesMarkdown(degree, from));
}

/** Remove the two pages Phaethon wrote, and the folder when nothing else is in it. Anything else in there stays. */
export function removePages(root: string): void {
  const dir = path.join(root, DIR);
  try {
    if (!fs.lstatSync(dir).isDirectory()) return;
  } catch {
    return;
  }
  for (const name of [PROGRESS_FILE, COURSES_FILE]) {
    try {
      if (fs.lstatSync(path.join(dir, name)).isFile()) fs.rmSync(path.join(dir, name));
    } catch {
      // Not there.
    }
  }
  try {
    fs.rmdirSync(dir);
  } catch {
    // Something of the person's is in it.
  }
}
