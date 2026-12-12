import fs from "node:fs";
import path from "node:path";
import { readJson, writeJsonAtomic } from "../core/fsx.ts";
import { vaultRoot, vaultStateDir } from "../core/vault.ts";
import { Refusal } from "../rpc/registry.ts";
import { can, courseKey, load as loadAccess, seesDue, visible, type Seen } from "./access.ts";
import { toMarkdown } from "./html.ts";
import { write } from "./names.ts";
import { markSignedIn, session as sessionFor } from "./service.ts";
import { isRenewing, renewSession } from "./renewal.ts";
import type { Session } from "./session.ts";
import { courseDir, displayTime, load as loadStore, parseTime, upcoming } from "./store.ts";
import { asArray, asNumber, asObject, asString, isLmsError, kindName, LmsError, oneLine, rustTrim, type Kind } from "./types.ts";

/**
 * Course updates read live from the course site, so an agent is never behind
 * the last sync: recent announcements and what's coming up (Canvas's planner),
 * for the courses and parts a space may see and nothing else.
 *
 * - Read-only: GET requests with the stored session, to the site's own origin.
 * - Scoped: a request names only the courses the caller may see; anything the
 *   site sends about another course is dropped. What is kept in memory is per
 *   course, and every read is filtered by the space's access again.
 * - Quick: answers are reused for a few minutes, one connection gets a few
 *   seconds, and a failure is remembered briefly so a turn never waits twice.
 * - Honest when it can't: signed out, offline or on a site without live
 *   updates, the synced copy is returned with how old it is.
 * - Fresh announcements are merged into `announcements.md` (by id, then by
 *   title and time), so the files stay current between syncs.
 */

/** How long a live answer is reused. */
export const LIVE_TTL_MS = 3 * 60_000;
/** How long a failure (signed out, unreachable, too slow) is remembered. */
export const FAILURE_TTL_MS = 60_000;
/** The most one connection may take before the synced copy is used. */
export const LIVE_TIMEOUT_MS = 8_000;
export const DEFAULT_DAYS = 14;
export const MAX_DAYS = 60;
/** How far ahead "coming up" looks. */
export const AHEAD_DAYS = 14;
const PER_PAGE = 50;
const MAX_PAGES = 3;
const MAX_BODY = 4 * 1024 * 1024;
const MAX_FILE = 2 * 1024 * 1024;
const MAX_SEEN = 500;
const DAY_MS = 86_400_000;
export const ANNOUNCEMENTS_FILE = "announcements.md";
export const STATE_FILE = "course-live.json";
const OPEN_TEXT = "Open on the course site";

export type LiveAnnouncement = {
  id: string;
  title: string;
  /** Seconds since the epoch. */
  posted: number | null;
  author?: string;
  /** The body as Markdown, links left pointing at the site. */
  text: string;
  url: string;
};

export type LiveItem = {
  id: string;
  /** "assignment", "quiz", "discussion", "event", … */
  kind: string;
  title: string;
  /** Seconds since the epoch. */
  at: number;
  points?: number;
  url?: string;
  submitted?: boolean;
  missing?: boolean;
  late?: boolean;
  /** Only shown where the space may see grades. */
  graded?: boolean;
  feedback?: boolean;
};

export type Failure = { kind: "signedOut" | "offline" | "timeout" | "unsupported" | "error"; text: string };

export type AnnouncementsView =
  | { source: "live"; checked: number; days: number; items: LiveAnnouncement[] }
  | { source: "synced"; why: Failure; asOf: number | null; text: string | null };

export type DueView =
  | { source: "live"; checked: number; days: number; items: LiveItem[] }
  | { source: "synced"; why: Failure; asOf: number | null; items: { title: string; at: number }[] };

export type CourseUpdates = {
  folder: string;
  name: string;
  code?: string;
  /** Absent when the space may not see this course's announcements. */
  announcements?: AnnouncementsView;
  /** Absent when the space may not see what's due in this course. */
  due?: DueView;
};

export type Updates = { now: number; courses: CourseUpdates[] };

// ---- What is kept in memory ------------------------------------------------------

type Cached<T> = { at: number; days: number; items: T[] };
const annCache = new Map<string, Cached<LiveAnnouncement>>();
const dueCache = new Map<string, Cached<LiveItem>>();
const failures = new Map<string, { at: number; why: Failure }>();

const cacheKey = (root: string, connection: string, course: string) => `${root}\n${connection}\n${course}`;
const connKey = (root: string, connection: string) => `${root}\n${connection}`;

/** Tests: forget every cached answer and failure. */
export function resetLiveForTests(): void {
  annCache.clear();
  dueCache.clear();
  failures.clear();
}

const fresh = <T>(c: Cached<T> | undefined, now: number, days: number): c is Cached<T> => c !== undefined && now - c.at >= 0 && now - c.at < LIVE_TTL_MS && c.days >= days;

// ---- Canvas ----------------------------------------------------------------------

const SAFE_ID = /^[A-Za-z0-9_.:~-]{1,128}$/;

function idOf(v: unknown): string | undefined {
  if (typeof v === "number" && Number.isSafeInteger(v)) return String(v);
  return typeof v === "string" && SAFE_ID.test(v) ? v : undefined;
}

/** The `rel="next"` address of a Link header. */
function nextLink(header: string): string | null {
  for (const m of header.matchAll(/<([^>]*)>([^<]*)/g)) {
    if (/;\s*rel\s*=\s*"?next"?\s*(?:[;,]|$)/i.test(m[2] ?? "")) return m[1] ?? null;
  }
  return null;
}

/** A Canvas list, a few pages at most. A sign-in page instead of JSON means the session has ended. */
async function getList(s: Session, pathAndQuery: string): Promise<unknown[]> {
  const out: unknown[] = [];
  const seen = new Set<string>();
  let next: URL | null = s.joinPath(pathAndQuery);
  for (let page = 0; next && page < MAX_PAGES; page++) {
    if (!s.site.owns(next) || seen.has(next.href)) break;
    seen.add(next.href);
    const res = await s.get(next);
    if (res.url.pathname.startsWith("/login") || (res.header("content-type") ?? "").startsWith("text/html")) {
      res.discard();
      throw LmsError.signedOut();
    }
    let following: URL | null = null;
    for (const h of res.headerAll("link")) {
      const l = nextLink(h);
      if (l === null) continue;
      try {
        following = new URL(l, res.url);
      } catch {
        following = null;
      }
      break;
    }
    let body = (await res.text(MAX_BODY)).trimStart();
    if (body.startsWith("while(1);")) body = body.slice("while(1);".length);
    let v: unknown;
    try {
      v = JSON.parse(body);
    } catch {
      throw LmsError.other("Your course site sent something unexpected.");
    }
    if (!Array.isArray(v)) throw LmsError.other("Your course site sent something unexpected.");
    out.push(...v);
    next = following;
  }
  return out;
}

const iso = (ms: number) => new Date(ms).toISOString();
const codes = (ids: string[]) => ids.map((id) => `context_codes[]=${encodeURIComponent(`course_${id}`)}`).join("&");

function topicUrl(s: Session, course: string, id: string): string {
  return s.site.join(`courses/${encodeURIComponent(course)}/discussion_topics/${encodeURIComponent(id)}`).href;
}

/** A link the site gave, when it is on the site; relative ones are joined to it. */
function onSite(s: Session, raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const u = new URL(raw, s.site.base);
    return s.site.owns(u) ? u.href : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Announcements posted in the last `days` for exactly `courses`, by course id.
 * Every asked course gets a list (possibly empty); anything else is dropped.
 */
export async function fetchAnnouncements(s: Session, courses: string[], days: number, now: number): Promise<Map<string, LiveAnnouncement[]>> {
  const out = new Map<string, LiveAnnouncement[]>(courses.map((c) => [c, []]));
  if (!courses.length) return out;
  const list = await getList(s, `/api/v1/announcements?${codes(courses)}&start_date=${encodeURIComponent(iso(now - days * DAY_MS))}&end_date=${encodeURIComponent(iso(now + DAY_MS))}&active_only=true&per_page=${PER_PAGE}`);
  for (const v of list) {
    const course = (asString(asObject(v)?.context_code) ?? "").replace(/^course_/, "");
    const into = out.get(course);
    const id = idOf(asObject(v)?.id);
    const title = asString(asObject(v)?.title);
    if (!into || id === undefined || title === undefined || into.some((a) => a.id === id)) continue;
    const o = asObject(v)!;
    let posted: number | null = null;
    for (const k of ["posted_at", "delayed_post_at", "created_at"]) {
      const p = asString(o[k]);
      if (p !== undefined) {
        posted = parseTime(p);
        break;
      }
    }
    const author = asString(o.user_name) ?? asString(asObject(o.author)?.display_name);
    into.push({ id, title: oneLine(rustTrim(title)), posted, ...(author && oneLine(author) ? { author: oneLine(author) } : {}), text: bodyMarkdown(asString(o.message) ?? "", s.site.base), url: topicUrl(s, course, id) });
  }
  for (const l of out.values()) l.sort(newestFirst);
  return out;
}

/** An announcement's body as Markdown, links left pointing at the site. */
function bodyMarkdown(html: string, base: URL): string {
  try {
    return toMarkdown(html, base, (u) => u.href).trim();
  } catch {
    return "";
  }
}

const newestFirst = (a: LiveAnnouncement, b: LiveAnnouncement) => (a.posted === null ? 1 : 0) - (b.posted === null ? 1 : 0) || (b.posted ?? 0) - (a.posted ?? 0);

const PLANNER_KIND: Record<string, string> = {
  assignment: "assignment",
  quiz: "quiz",
  discussion_topic: "discussion",
  calendar_event: "event",
  wiki_page: "page",
  assessment_request: "peer review",
};

/** What Canvas's planner has for exactly `courses` over the next `days`, soonest first, by course id. */
export async function fetchUpcoming(s: Session, courses: string[], days: number, now: number): Promise<Map<string, LiveItem[]>> {
  const out = new Map<string, LiveItem[]>(courses.map((c) => [c, []]));
  if (!courses.length) return out;
  const list = await getList(s, `/api/v1/planner/items?${codes(courses)}&start_date=${encodeURIComponent(iso(now))}&end_date=${encodeURIComponent(iso(now + days * DAY_MS))}&per_page=${PER_PAGE}`);
  for (const v of list) {
    const o = asObject(v);
    if (!o) continue;
    const course = idOf(o.course_id) ?? (asString(o.context_code) ?? "").replace(/^course_/, "");
    const into = out.get(course);
    const type = asString(o.plannable_type) ?? "";
    const kind = PLANNER_KIND[type];
    const plannable = asObject(o.plannable);
    const pid = idOf(o.plannable_id) ?? idOf(plannable?.id);
    const title = asString(plannable?.title) ?? asString(plannable?.name);
    const when = asString(o.plannable_date) ?? asString(plannable?.due_at) ?? asString(plannable?.todo_date);
    const at = when !== undefined ? parseTime(when) : null;
    if (!into || !kind || pid === undefined || title === undefined || at === null) continue;
    const id = `${type}_${pid}`;
    if (into.some((i) => i.id === id)) continue;
    const item: LiveItem = { id, kind, title: oneLine(rustTrim(title)), at };
    const points = asNumber(plannable?.points_possible);
    if (points !== undefined) item.points = points;
    const url = onSite(s, asString(o.html_url));
    if (url) item.url = url;
    const sub = asObject(o.submissions);
    if (sub) {
      for (const [from, to] of [["submitted", "submitted"], ["missing", "missing"], ["late", "late"], ["graded", "graded"], ["has_feedback", "feedback"]] as const) {
        if (sub[from] === true) item[to] = true;
      }
    }
    into.push(item);
  }
  for (const l of out.values()) l.sort((a, b) => a.at - b.at);
  return out;
}

// ---- announcements.md -------------------------------------------------------------

type Section = { text: string; title: string; when: string; id: string | null };

/** The file as its heading and one piece per `## ` entry; joined again they are the file, byte for byte. */
function sections(text: string): { head: string; list: Section[] } {
  const starts: number[] = [];
  let fence = false;
  let at = 0;
  while (at <= text.length) {
    const end = text.indexOf("\n", at);
    const line = text.slice(at, end < 0 ? text.length : end);
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    else if (!fence && line.startsWith("## ")) starts.push(at);
    if (end < 0) break;
    at = end + 1;
  }
  const head = text.slice(0, starts[0] ?? text.length);
  const list = starts.map((s, i) => describe(text.slice(s, starts[i + 1] ?? text.length)));
  return { head, list };
}

function describe(text: string): Section {
  const lines = text.split("\n");
  const title = oneLine((lines[0] ?? "").slice(3));
  const meta = lines.slice(1).find((l) => l.trim() !== "") ?? "";
  const posted = meta.startsWith("Posted ");
  const linked = meta.includes(`[${OPEN_TEXT}](`);
  const when = posted ? (meta.slice("Posted ".length).split(" · ")[0] ?? "").trim() : "";
  const id = posted || linked ? (meta.match(/\/discussion_topics\/([A-Za-z0-9_.:~-]+)\)/)?.[1] ?? null) : null;
  return { text, title, when, id };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** `displayTime`'s words back to seconds ("Tue Oct 14 2026, 11:59 PM", this computer's time zone). */
function parseDisplay(s: string): number | null {
  const m = s.match(/^\w{3} (\w{3}) (\d{1,2}) (\d{4}), (\d{1,2}):(\d{2}) (AM|PM)$/);
  if (!m) return null;
  const month = MONTHS.indexOf(m[1]!);
  if (month < 0) return null;
  const h = (Number(m[4]) % 12) + (m[6] === "PM" ? 12 : 0);
  const t = new Date(Number(m[3]), month, Number(m[2]), h, Number(m[5])).getTime();
  return Number.isFinite(t) ? Math.floor(t / 1000) : null;
}

function entry(a: LiveAnnouncement): string {
  const body = a.text.trim();
  const facts: string[] = [];
  if (a.posted !== null) facts.push(`Posted ${displayTime(a.posted)}`);
  if (a.author) facts.push(a.author.replace(/ · /g, " "));
  facts.push(`[${OPEN_TEXT}](${a.url})`);
  return `## ${a.title}\n\n${facts.join(" · ")}\n\n${body ? `${body}\n\n` : ""}`;
}

const padded = (s: string) => (s === "" || s.endsWith("\n\n") ? s : s.endsWith("\n") ? `${s}\n` : `${s}\n\n`);

/**
 * `text` (the file, or "" for none) with `items` merged in. One already there
 * under its id is replaced when it changed; one a sync wrote (same title and
 * time) is left as it is; the rest are added, newest first. Nothing else moves.
 */
export function mergeAnnouncementsText(text: string, courseName: string, items: LiveAnnouncement[]): { text: string; added: string[]; changed: boolean } {
  const start = text === "" ? `# Announcements: ${oneLine(courseName)}\n\nNewest first.\n\n` : text;
  const { head, list } = sections(start);
  const added: string[] = [];
  // Dated ones oldest first (each lands above the last), then the undated, which go to the end.
  const sorted = [...items].sort(newestFirst);
  for (const a of [...sorted.filter((x) => x.posted !== null).reverse(), ...sorted.filter((x) => x.posted === null)]) {
    const mine = entry(a);
    const byId = list.findIndex((s) => s.id === a.id);
    if (byId >= 0) {
      if (list[byId]!.text.trimEnd() !== mine.trimEnd()) list[byId] = describe(mine);
      continue;
    }
    const when = a.posted !== null ? displayTime(a.posted) : "";
    if (list.some((s) => s.id === null && s.title === a.title && s.when === when)) continue;
    // Before the first dated entry that is older; after everything when there is none.
    let at = list.length;
    if (a.posted !== null) {
      const older = list.findIndex((s) => {
        const t = parseDisplay(s.when);
        return t !== null && t <= a.posted!;
      });
      if (older >= 0) at = older;
    }
    list.splice(at, 0, describe(mine));
    added.push(a.id);
  }
  let out = head;
  for (const s of list) out = padded(out) + s.text;
  return { text: out, added, changed: out !== text };
}

function readPlain(file: string): string | null {
  try {
    const m = fs.lstatSync(file);
    if (!m.isFile() || m.size > MAX_FILE) return null;
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/** Merge `items` into the course folder's announcements.md. Never through a link; a failure leaves the file as it was. */
export function mergeAnnouncementsFile(dir: string, courseName: string, items: LiveAnnouncement[]): { wrote: boolean; added: string[] } {
  if (!items.length) return { wrote: false, added: [] };
  try {
    const root = fs.realpathSync.native(dir);
    const file = path.join(root, ANNOUNCEMENTS_FILE);
    let existing = "";
    const m = fs.lstatSync(file, { throwIfNoEntry: false });
    if (m) {
      const text = m.isFile() ? readPlain(file) : null;
      if (text === null) return { wrote: false, added: [] };
      existing = text;
    }
    const merged = mergeAnnouncementsText(existing, courseName, items);
    if (!merged.changed) return { wrote: false, added: [] };
    write(root, ANNOUNCEMENTS_FILE, merged.text);
    return { wrote: true, added: merged.added };
  } catch {
    return { wrote: false, added: [] };
  }
}

// ---- When each course was last checked, and what was seen --------------------------

type LiveState = { courses: Record<string, { checked: number; seen: string[] }> };

function stateFile(): string {
  return path.join(vaultStateDir(), STATE_FILE);
}

function readState(): LiveState {
  try {
    const raw = readJson<{ courses?: unknown }>(stateFile(), {});
    const out: LiveState = { courses: {} };
    for (const [k, v] of Object.entries(asObject(raw.courses) ?? {})) {
      const o = asObject(v);
      const checked = asNumber(o?.checked);
      if (checked === undefined) continue;
      out.courses[k] = { checked, seen: (asArray(o?.seen) ?? []).filter((s): s is string => typeof s === "string") };
    }
    return out;
  } catch {
    return { courses: {} };
  }
}

/** Records a check; returns the ids not seen before (none on a course's first check: that is the baseline). */
function recordSeen(marks: { key: string; ids: string[] }[], now: number): Map<string, string[]> {
  const unseen = new Map<string, string[]>();
  if (!marks.length) return unseen;
  const st = readState();
  for (const { key, ids } of marks) {
    const prev = st.courses[key];
    const known = new Set(prev?.seen ?? []);
    unseen.set(key, prev ? ids.filter((id) => !known.has(id)) : []);
    st.courses[key] = { checked: now, seen: [...new Set([...ids, ...(prev?.seen ?? [])])].slice(0, MAX_SEEN) };
  }
  try {
    writeJsonAtomic(stateFile(), { version: 1, courses: st.courses }, { newline: true });
  } catch {
    // Only a record of what was seen.
  }
  return unseen;
}

// ---- One connection ----------------------------------------------------------------

type CourseRef = { id: string; key: string; folder: string; name: string };
type Fresh = { course: CourseRef; added: LiveAnnouncement[] };

function failureOf(e: unknown): Failure {
  if (e instanceof Refusal && e.message === "signedOut") return { kind: "signedOut", text: "Phaethon is signed out of the course site" };
  if (isLmsError(e, "signedOut")) return { kind: "signedOut", text: "Phaethon is signed out of the course site" };
  if (isLmsError(e, "network")) return { kind: "offline", text: "the course site couldn’t be reached" };
  const text = e instanceof Error && e.message ? oneLine(e.message).replace(/[.!]+$/, "") : "the course site didn’t answer as expected";
  return { kind: "error", text: text.length > 200 ? `${text.slice(0, 199)}…` : text };
}

const lasting = (f: Failure) => f.kind === "signedOut" || f.kind === "offline" || f.kind === "timeout";

export type RefreshOptions = { days: number; now: number; refresh?: boolean; timeoutMs?: number; signal?: AbortSignal };

/**
 * Bring one Canvas connection's cached answers up to date for exactly these
 * courses: announcements for `ann`, the planner for `due`. Whatever is fresh
 * already is left alone. Returns why each part couldn't be read, when it
 * couldn't, and the announcements nobody had seen before.
 */
async function refreshConnection(root: string, connection: string, ann: CourseRef[], due: CourseRef[], o: RefreshOptions): Promise<{ ann?: Failure; due?: Failure; fresh: Fresh[] }> {
  const needAnn = ann.filter((c) => o.refresh || !fresh(annCache.get(cacheKey(root, connection, c.id)), o.now, o.days));
  const needDue = due.filter((c) => o.refresh || !fresh(dueCache.get(cacheKey(root, connection, c.id)), o.now, AHEAD_DAYS));
  if (!needAnn.length && !needDue.length) return { fresh: [] };
  const known = failures.get(connKey(root, connection));
  if (known && !o.refresh && o.now - known.at >= 0 && o.now - known.at < FAILURE_TTL_MS) return { ann: known.why, due: known.why, fresh: [] };

  let s: Session;
  try {
    s = sessionFor(connection);
  } catch (e) {
    const why = failureOf(e);
    failures.set(connKey(root, connection), { at: o.now, why });
    return { ann: why, due: why, fresh: [] };
  }
  const stop = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    // A silent sign-in takes longer than a live check waits: keep it going in the background (joined before this check lets go of it).
    if (isRenewing(connection)) void renewSession(connection);
    stop.abort();
  }, o.timeoutMs ?? LIVE_TIMEOUT_MS);
  const cancel = () => stop.abort();
  if (o.signal?.aborted) stop.abort();
  else o.signal?.addEventListener("abort", cancel, { once: true });
  s = s.withSignal(stop.signal);
  const days = Math.max(o.days, DEFAULT_DAYS);
  const out: { ann?: Failure; due?: Failure; fresh: Fresh[] } = { fresh: [] };
  const fail = (e: unknown): Failure => {
    if (o.signal?.aborted) throw e;
    const why: Failure = timedOut ? { kind: "timeout", text: "the course site took too long to answer" } : failureOf(e);
    if (why.kind === "signedOut") markSignedIn(connection, false);
    // Signed out with no sign-in under way: start one in the background, so the next check is live.
    if (why.kind === "signedOut" && !isRenewing(connection)) void renewSession(connection);
    if (lasting(why)) failures.set(connKey(root, connection), { at: o.now, why });
    return why;
  };
  try {
    await Promise.all([
      (async () => {
        if (!needAnn.length) return;
        let got: Map<string, LiveAnnouncement[]>;
        try {
          got = await fetchAnnouncements(s, needAnn.map((c) => c.id), days, o.now);
        } catch (e) {
          out.ann = fail(e);
          return;
        }
        const marks: { key: string; ids: string[] }[] = [];
        for (const c of needAnn) {
          const items = got.get(c.id) ?? [];
          annCache.set(cacheKey(root, connection, c.id), { at: o.now, days, items });
          const dir = courseDir(root, c.folder);
          if (dir) mergeAnnouncementsFile(dir, c.name, items);
          marks.push({ key: c.key, ids: items.map((a) => a.id) });
        }
        const unseen = recordSeen(marks, o.now);
        for (const c of needAnn) {
          const ids = new Set(unseen.get(c.key) ?? []);
          const added = (got.get(c.id) ?? []).filter((a) => ids.has(a.id));
          if (added.length) out.fresh.push({ course: c, added });
        }
      })(),
      (async () => {
        if (!needDue.length) return;
        try {
          const got = await fetchUpcoming(s, needDue.map((c) => c.id), AHEAD_DAYS, o.now);
          for (const c of needDue) dueCache.set(cacheKey(root, connection, c.id), { at: o.now, days: AHEAD_DAYS, items: got.get(c.id) ?? [] });
        } catch (e) {
          out.due = fail(e);
        }
      })(),
    ]);
  } finally {
    clearTimeout(timer);
    o.signal?.removeEventListener("abort", cancel);
  }
  if (!out.ann && !out.due) failures.delete(connKey(root, connection));
  return out;
}

// ---- What a space sees --------------------------------------------------------------

const norm = (s: string) => oneLine(s).toLowerCase();

/** The courses of `space` that have anything to say here: announcements or due dates it may see. */
function candidates(space: string): { root: string; courses: Seen[] } {
  const vis = visible(space);
  return { root: vis.vaultRoot, courses: vis.courses.filter((c) => can(c, "announcements") || seesDue(c)) };
}

/** Whether `space` sees any course's announcements or due dates (so the tool is worth offering). */
export function hasCourseUpdates(space: string): boolean {
  try {
    return candidates(space).courses.length > 0;
  } catch {
    return false;
  }
}

function pick(courses: Seen[], query: string | undefined): Seen[] {
  if (query === undefined || norm(query) === "") return courses;
  const q = norm(query).replace(/^courses\//, "").replace(/\/+$/, "");
  const names = (c: Seen) => [c.state.folder, c.state.name, c.state.code ?? ""].map(norm).filter((n) => n !== "");
  const exact = courses.filter((c) => names(c).includes(q));
  const found = exact.length ? exact : courses.filter((c) => names(c).some((n) => n.includes(q)));
  // The same words whether the course exists or not: a space learns nothing about what it can't see.
  if (!found.length) throw new Refusal(`no course matching “${oneLine(query).slice(0, 80)}” is among the courses this space can see announcements or due dates for`);
  return found;
}

export type UpdatesOptions = { course?: string; days?: number; refresh?: boolean; timeoutMs?: number; signal?: AbortSignal; now?: number };

/**
 * Recent announcements and what's coming up for the courses `space` may see,
 * live where possible. Each part is there only when the space has that part.
 */
export async function courseUpdates(space: string, opts: UpdatesOptions = {}): Promise<Updates> {
  const now = opts.now ?? Date.now();
  const days = Math.min(MAX_DAYS, Math.max(1, Math.round(opts.days ?? DEFAULT_DAYS)));
  const { root, courses: all } = candidates(space);
  if (!all.length) throw new Refusal("this space can’t see announcements or due dates for any course");
  const courses = pick(all, opts.course);
  const kinds = new Map<string, Kind>();
  try {
    for (const c of loadStore(root).connections) kinds.set(c.id, c.kind);
  } catch {
    // Every course then falls back to its synced copy.
  }
  const ref = (c: Seen): CourseRef => ({ id: c.courseId, key: c.key, folder: c.state.folder, name: c.state.name });
  const byConn = new Map<string, Seen[]>();
  for (const c of courses) byConn.set(c.connection, [...(byConn.get(c.connection) ?? []), c]);
  const failed = new Map<string, { ann?: Failure; due?: Failure }>();
  await Promise.all(
    [...byConn].map(async ([connection, list]) => {
      const kind = kinds.get(connection);
      if (kind !== "canvas") {
        const why: Failure = { kind: "unsupported", text: kind ? `live updates aren’t available for ${kindName(kind)} yet` : "the course site isn’t connected any more" };
        failed.set(connection, { ann: why, due: why });
        return;
      }
      const r = await refreshConnection(
        root,
        connection,
        list.filter((c) => can(c, "announcements") && SAFE_ID.test(c.courseId)).map(ref),
        list.filter((c) => seesDue(c) && SAFE_ID.test(c.courseId)).map(ref),
        { days, now, refresh: opts.refresh, timeoutMs: opts.timeoutMs, signal: opts.signal },
      );
      failed.set(connection, r);
    }),
  );
  const state = readState();
  const unknown: Failure = { kind: "error", text: "the course site didn’t answer as expected" };
  const out: CourseUpdates[] = [];
  for (const c of courses) {
    const item: CourseUpdates = { folder: c.state.folder, name: c.state.name, ...(c.state.code ? { code: c.state.code } : {}) };
    const key = cacheKey(root, c.connection, c.courseId);
    const why = failed.get(c.connection) ?? {};
    const synced = Math.max(c.state.lastSync ?? 0, state.courses[c.key]?.checked ?? 0) || null;
    if (can(c, "announcements")) {
      const hit = annCache.get(key);
      if (fresh(hit, now, days)) {
        const since = Math.floor((now - days * DAY_MS) / 1000);
        item.announcements = { source: "live", checked: hit.at, days, items: hit.items.filter((a) => a.posted === null || a.posted >= since).map((a) => ({ ...a })) };
      } else {
        const dir = courseDir(root, c.state.folder);
        const file = dir ? path.join(dir, ANNOUNCEMENTS_FILE) : null;
        const text = file ? readPlain(file) : null;
        let asOf = synced;
        if (asOf === null && file && text !== null) {
          try {
            asOf = Math.floor(fs.statSync(file).mtimeMs);
          } catch {
            asOf = null;
          }
        }
        item.announcements = { source: "synced", why: why.ann ?? unknown, asOf, text };
      }
    }
    if (seesDue(c)) {
      const hit = dueCache.get(key);
      if (fresh(hit, now, AHEAD_DAYS)) {
        const grades = can(c, "grades");
        item.due = {
          source: "live",
          checked: hit.at,
          days: AHEAD_DAYS,
          items: hit.items.map((i) => {
            if (grades) return { ...i };
            const { graded: _graded, feedback: _feedback, ...rest } = i;
            return rest;
          }),
        };
      } else {
        item.due = {
          source: "synced",
          why: why.due ?? unknown,
          asOf: c.state.lastSync ?? null,
          items: upcoming(c.state.due, Math.floor(now / 1000)).map(([t, d]) => ({ title: d.title, at: t })),
        };
      }
    }
    out.push(item);
  }
  return { now, courses: out };
}

// ---- Every connected course, in the background ----------------------------------------

export type NewAnnouncement = { key: string; folder: string; course: string; title: string; posted: number | null };
export type RefreshAll = { courses: number; fresh: NewAnnouncement[]; problems: string[] };

/**
 * Check every imported Canvas course's announcements and merge them into the
 * course folders (what a sync does, for announcements only). For the vault's
 * owner: nothing here is shown to an agent in a space. Returns the
 * announcements not seen before.
 */
export async function refreshAllAnnouncements(opts: { signal?: AbortSignal; now?: number; timeoutMs?: number } = {}): Promise<RefreshAll> {
  const now = opts.now ?? Date.now();
  const root = vaultRoot();
  const out: RefreshAll = { courses: 0, fresh: [], problems: [] };
  for (const conn of loadStore(root).connections) {
    if (conn.kind !== "canvas") continue;
    const refs: CourseRef[] = Object.entries(conn.courses)
      .filter(([id, c]) => !c.partial && SAFE_ID.test(id))
      .map(([id, c]) => ({ id, key: courseKey(conn.id, id), folder: c.folder, name: c.name }));
    if (!refs.length) continue;
    const r = await refreshConnection(root, conn.id, refs, [], { days: DEFAULT_DAYS, now, refresh: true, timeoutMs: opts.timeoutMs ?? 20_000, signal: opts.signal });
    if (r.ann) {
      out.problems.push(r.ann.text);
      continue;
    }
    out.courses += refs.length;
    for (const f of r.fresh) for (const a of f.added) out.fresh.push({ key: f.course.key, folder: f.course.folder, course: f.course.name, title: a.title, posted: a.posted });
  }
  return out;
}

/** The first space that may see `key`'s announcements, for where a notification leads. */
export function spaceSeeingAnnouncements(key: string): string | null {
  try {
    for (const [space, courses] of loadAccess().map) if (courses.get(key)?.has("announcements")) return space;
  } catch {
    // no space then
  }
  return null;
}
