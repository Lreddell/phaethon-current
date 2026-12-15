import fs from "node:fs";
import path from "node:path";
import { dirIn } from "./names.ts";
import type { CourseGrades, GradeItem, GradeSummary } from "./types.ts";

/**
 * A course's grades over time: `grades-history.jsonl` in the course folder,
 * one JSON object per line, only ever added to. Each read of the grades adds a
 * line when something moved: the course grade (so far, final, per grading
 * period) and the assignments whose grade changed since the line before.
 *
 *   {"at":"2026-10-02T15:04:05.000Z","current":{"percent":88.4,"letter":"B+"},"items":[{"id":"7001","title":"Homework 1","score":9,"possible":10,"percent":90}]}
 *
 * A read that changed nothing adds nothing, so the file grows with the grades
 * and not with how often they're checked.
 */

export const HISTORY_FILE = "grades-history.jsonl";
/** Past this the file is left alone (a term of grades is a few hundred lines). */
const MAX_BYTES = 8 * 1024 * 1024;

export type HistoryItem = { id?: string; title: string; score?: number; possible?: number; percent?: number; grade?: string; excused?: true; missing?: true; late?: true };
export type HistoryPeriod = { title: string; current: GradeSummary; final?: GradeSummary };
export type HistoryLine = { at: string; current: GradeSummary; final?: GradeSummary; periods?: HistoryPeriod[]; items: HistoryItem[] };

/** What the Grades page draws: the course grade at each moment it was read and had changed. */
export type TrendPoint = { at: number; percent?: number; letter?: string; points?: number; possible?: number };

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const numOf = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const strOf = (v: unknown) => (typeof v === "string" && v !== "" ? v : undefined);

function summary(v: unknown): GradeSummary {
  const o = isObj(v) ? v : {};
  const out: GradeSummary = {};
  const percent = numOf(o.percent);
  const letter = strOf(o.letter);
  const points = numOf(o.points);
  const possible = numOf(o.possible);
  if (percent !== undefined) out.percent = percent;
  if (letter !== undefined) out.letter = letter;
  if (points !== undefined) out.points = points;
  if (possible !== undefined) out.possible = possible;
  return out;
}

const summaryEmpty = (s: GradeSummary | undefined) => !s || Object.keys(s).length === 0;

function itemOf(v: unknown): HistoryItem | null {
  if (!isObj(v)) return null;
  const title = strOf(v.title);
  if (title === undefined) return null;
  const out: HistoryItem = { title };
  const id = strOf(v.id);
  if (id !== undefined) out.id = id;
  for (const k of ["score", "possible", "percent"] as const) {
    const n = numOf(v[k]);
    if (n !== undefined) out[k] = n;
  }
  const grade = strOf(v.grade);
  if (grade !== undefined) out.grade = grade;
  for (const k of ["excused", "missing", "late"] as const) if (v[k] === true) out[k] = true;
  return out;
}

/** One line of the file, or null when it isn't one (the file is the person's to edit). */
export function parseLine(text: string): HistoryLine | null {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObj(v)) return null;
  const at = strOf(v.at);
  if (at === undefined || Number.isNaN(Date.parse(at))) return null;
  const line: HistoryLine = { at, current: summary(v.current), items: (Array.isArray(v.items) ? v.items : []).map(itemOf).filter((i): i is HistoryItem => i !== null) };
  const fin = summary(v.final);
  if (!summaryEmpty(fin)) line.final = fin;
  if (Array.isArray(v.periods)) {
    const periods: HistoryPeriod[] = [];
    for (const p of v.periods) {
      const title = isObj(p) ? strOf(p.title) : undefined;
      if (title === undefined) continue;
      const one: HistoryPeriod = { title, current: summary((p as Record<string, unknown>).current) };
      const pf = summary((p as Record<string, unknown>).final);
      if (!summaryEmpty(pf)) one.final = pf;
      periods.push(one);
    }
    if (periods.length) line.periods = periods;
  }
  return line;
}

/** The file's text when it's a plain file of a sane size (never through a link); null otherwise. */
function readRaw(courseDir: string): string | null {
  const p = path.join(courseDir, HISTORY_FILE);
  try {
    const m = fs.lstatSync(p);
    if (!m.isFile() || m.size > MAX_BYTES) return null;
    return fs.readFileSync(p, "utf8");
  } catch {
    return null;
  }
}

/** Every readable line, oldest first as written. */
export function readHistory(courseDir: string): HistoryLine[] {
  const raw = readRaw(courseDir);
  if (raw === null) return [];
  return raw
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "")
    .map(parseLine)
    .filter((l): l is HistoryLine => l !== null);
}

const itemKey = (i: { id?: string; title: string }) => (i.id !== undefined ? `id:${i.id}` : `title:${i.title}`);

function snapshot(i: GradeItem): HistoryItem | null {
  // Only what has a grade to remember: a score, a letter, or a standing that replaces one.
  if (i.score === undefined && i.grade === undefined && !i.excused && !i.missing) return null;
  const out: HistoryItem = { title: i.title };
  if (i.id !== undefined) out.id = i.id;
  if (i.score !== undefined) out.score = i.score;
  if (i.possible !== undefined) out.possible = i.possible;
  if (i.percent !== undefined) out.percent = i.percent;
  if (i.grade !== undefined) out.grade = i.grade;
  if (i.excused) out.excused = true;
  if (i.missing) out.missing = true;
  if (i.late) out.late = true;
  return out;
}

const same = (a: unknown, b: unknown) => stable(a) === stable(b);

/** JSON with object keys sorted, so two equal values always compare equal. */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (isObj(v)) {
    return `{${Object.keys(v)
      .filter((k) => v[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable(v[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v ?? null);
}

/**
 * The line this read of the grades adds to `before`, or null when nothing
 * moved (or there is no grade at all yet).
 */
export function nextLine(before: HistoryLine[], g: CourseGrades, nowMs: number): HistoryLine | null {
  const last = before[before.length - 1];
  const known = new Map<string, HistoryItem>();
  for (const l of before) for (const i of l.items) known.set(itemKey(i), i);
  const changed: HistoryItem[] = [];
  for (const it of g.items) {
    const snap = snapshot(it);
    if (!snap) continue;
    const prev = known.get(itemKey(snap));
    // The title can change on the site; the grade is what's tracked.
    if (!prev || !same({ ...prev, title: "" }, { ...snap, title: "" })) changed.push(snap);
  }
  const line: HistoryLine = { at: new Date(nowMs).toISOString(), current: summary(g.current), items: changed };
  const fin = summary(g.final);
  if (!summaryEmpty(fin)) line.final = fin;
  const periods = (g.periods ?? []).map((p) => {
    const one: HistoryPeriod = { title: p.title, current: summary(p.current) };
    const pf = summary(p.final);
    if (!summaryEmpty(pf)) one.final = pf;
    return one;
  });
  if (periods.length) line.periods = periods;
  const courseSame = last !== undefined && same(last.current, line.current) && same(last.final ?? {}, line.final ?? {}) && same(last.periods ?? [], line.periods ?? []);
  if (!changed.length && (courseSame || (last === undefined && summaryEmpty(line.current) && !periods.length))) return null;
  return line;
}

/** Write one line in the declared order: when, the course grade, then the assignments. */
function serialize(l: HistoryLine): string {
  const o: Record<string, unknown> = { at: l.at, current: l.current };
  if (l.final) o.final = l.final;
  if (l.periods) o.periods = l.periods;
  o.items = l.items;
  return JSON.stringify(o);
}

/**
 * Add this read of the grades to the course's history when something moved.
 * True when a line was added. Appends only: earlier lines are never rewritten,
 * and a history file that is a link, a folder or too big is left alone.
 */
export function appendHistory(courseDir: string, g: CourseGrades, nowMs: number = Date.now()): boolean {
  const p = path.join(dirIn(courseDir, ""), HISTORY_FILE);
  let exists = false;
  try {
    const m = fs.lstatSync(p);
    if (!m.isFile() || m.size > MAX_BYTES) return false;
    exists = true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") return false;
  }
  const raw = exists ? (readRaw(courseDir) ?? "") : "";
  const before = exists ? readHistory(courseDir) : [];
  const line = nextLine(before, g, nowMs);
  if (!line) return false;
  // O_NOFOLLOW where the platform has it: never through a link put there since the check.
  const flags = fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | (fs.constants.O_NOFOLLOW ?? 0);
  const fd = fs.openSync(p, flags, 0o644);
  try {
    fs.writeSync(fd, `${raw !== "" && !raw.endsWith("\n") ? "\n" : ""}${serialize(line)}\n`);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  return true;
}

/** The course grade over time, one point per line that says it. */
export function trendOf(lines: HistoryLine[]): TrendPoint[] {
  const out: TrendPoint[] = [];
  for (const l of lines) {
    const at = Date.parse(l.at);
    if (Number.isNaN(at) || summaryEmpty(l.current)) continue;
    const prev = out[out.length - 1];
    const point: TrendPoint = { at, ...l.current };
    if (prev && same({ ...prev, at: 0 }, { ...point, at: 0 })) continue;
    out.push(point);
  }
  return out;
}
