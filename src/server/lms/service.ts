import fs from "node:fs";
import path from "node:path";
import type { LmsImportEvent as ImportEvent } from "#shared/course-import.ts";
import { deleteItem } from "../files/manage.ts";
import { keychainDelete, keychainGet, keychainSet, lmsVaultAccount } from "../core/secrets.ts";
import { spaceDir, vaultRoot } from "../core/vault.ts";
import { Refusal } from "../rpc/registry.ts";
import type { Channel } from "../rpc/channel.ts";
import { allowAll, can, courseKey, forget, visible, type Visible } from "./access.ts";
import { readHistory, trendOf, type TrendPoint } from "./history.ts";
import { account, accountFingerprint, content as readContent, courses as readCourses, grades as readGrades } from "./adapters/index.ts";
import { sha256Hex } from "./hash.ts";
import { request } from "./http.ts";
import { defaultOptions, importCourse, writeGrades } from "./import.ts";
import { summarise } from "./material.ts";
import { dirIn } from "./names.ts";
import { renewerFor } from "./renewal.ts";
import { Session } from "./session.ts";
import { siteAt } from "./site-at.ts";
import {
  COURSES_DIR,
  courseDir,
  folders,
  getConn,
  load,
  loadAccounts,
  loadGrades,
  nowMs,
  putGrades,
  save,
  saveAccounts,
  saveGrades,
  update,
  type Accounts,
  type Conn,
  type GradeRec,
  type Store,
} from "./store.ts";
import { CANCELLED, isCancelled, isLmsError, kindName, oneLine, Site, type CourseGrades, type Credential, type Kind } from "./types.ts";

/**
 * The course-site operations behind the `lms_*` commands: connections, sign-in
 * bookkeeping, imports with cancel and resume, grades from disk and refreshed.
 * Sessions are read from the keychain only here and never leave the core.
 */

export const SIGNED_OUT = "signedOut";

export type ConnectionView = { id: string; kind: Kind; address: string; schoolName?: string; signedIn: boolean; lastSync?: number; courses: string[] };
export type CourseView = { id: string; name: string; code?: string; term?: string; current: boolean; imported: boolean; partial?: true };
export type School = { name: string; address: string };

export type { ImportEvent };

/** A course's grades as a space is shown them: with how the course grade moved, and submission details only where the space may see them. */
export type GradeView = GradeRec & { trend?: TrendPoint[] };

export type GradesEvent =
  | { type: "progress"; course: string; step: "grades"; done: number; total: number }
  | { type: "course"; course: string; grades: GradeView }
  | { type: "done" }
  | { type: "error"; message: string };

const ID_MAX = 100;

function msg(e: unknown): string {
  if (typeof e === "string") return e;
  if (e instanceof Error) return e.message;
  return String(e);
}

/** A connection's id: the kind and the site's host (and port), only letters, digits and `-`, at most 100 characters. */
export function connectionId(site: Site): string {
  const host = site.base.hostname || "site";
  const port = site.base.port ? `-${site.base.port}` : "";
  const raw = `${kindName(site.kind).toLowerCase()}-${host}${port}`;
  const id = [...raw].map((c) => (/^[A-Za-z0-9]$/.test(c) ? c.toLowerCase() : "-")).join("");
  return [...id].slice(0, ID_MAX).join("");
}

/** The id with `suffix`, the id cut short first so the whole stays within the keychain's 100 characters. */
function withSuffix(base: string, suffix: string): string {
  return base.slice(0, ID_MAX - suffix.length) + suffix;
}

function view(c: Conn): ConnectionView {
  const v: ConnectionView = { id: c.id, kind: c.kind, address: c.address } as ConnectionView;
  if (c.schoolName !== undefined) v.schoolName = c.schoolName;
  v.signedIn = c.signedIn;
  if (c.lastSync !== undefined) v.lastSync = c.lastSync;
  v.courses = Object.keys(c.courses).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  return v;
}

/** The vault's connections. Reads only lms.json, never the keychain. */
export function connections(): ConnectionView[] {
  return load(vaultRoot()).connections.map(view);
}

function siteAddress(site: Site): string {
  return site.address();
}

/**
 * Which connection a sign-in to `site` as `account` (a fingerprint) belongs to.
 * Only a connection on this same site is ever reused; another site's id is
 * never taken over. A new connection gets the site's id when it's free, else
 * the id plus 8 hex digits of a hash of the site and account, numbered on.
 */
export function chooseConnection(st: Store, accounts: Accounts, site: Site, acct: string | null): string {
  const base = connectionId(site);
  const addr = siteAddress(site);
  const onSite = st.connections.filter((c) => c.kind === site.kind && c.address.replace(/\/+$/, "") === addr).sort((a, b) => Number(a.id !== base) - Number(b.id !== base));
  if (acct !== null) {
    const mine = onSite.find((c) => accounts.connections[c.id] === acct);
    if (mine) return mine.id;
  }
  const unclaimed = onSite.find((c) => !(c.id in accounts.connections));
  if (unclaimed) return unclaimed.id;
  const taken = (id: string) => getConn(st, id) !== undefined || id in accounts.connections;
  if (!taken(base)) return base;
  const tag = sha256Hex(`${kindName(site.kind)}\n${addr}\n${acct ?? ""}`).slice(0, 8);
  const first = withSuffix(base, `-${tag}`);
  if (!taken(first)) return first;
  for (let n = 2; ; n++) {
    const id = withSuffix(base, `-${tag}-${n}`);
    if (!taken(id)) return id;
  }
}

function recordSignIn(st: Store, accounts: Accounts, site: Site, id: string, acct: string | null): void {
  if (acct !== null) accounts.connections[id] = acct;
  const c = getConn(st, id);
  if (c) c.signedIn = true;
  else st.connections.push({ id, kind: site.kind, address: siteAddress(site), signedIn: true, courses: {} });
}

/** Keeps the session under the connection it belongs to; lms.json first, so a failed save leaves no orphan keychain entry. */
function saveSignInAs(site: Site, credential: Credential, acct: string | null): ConnectionView {
  const root = vaultRoot();
  const st = load(root);
  const accounts = loadAccounts(root);
  const id = chooseConnection(st, accounts, site, acct);
  const account = lmsVaultAccount(id);
  recordSignIn(st, accounts, site, id, acct);
  keychainSet(account, JSON.stringify({ cookies: credential.cookies.map((c) => ({ name: c.name, value: c.value })), csrf: credential.csrf ?? null }));
  save(root, st);
  if (acct !== null) saveAccounts(root, accounts);
  return view(getConn(st, id)!);
}

/** Remember a school's name for a connection (from the school search). */
export function setSchoolName(id: string, name: string): void {
  const root = vaultRoot();
  const st = load(root);
  const c = getConn(st, id);
  if (!c) return;
  const n = [...name.trim()].slice(0, 120).join("");
  if (n && c.schoolName !== n) {
    c.schoolName = n;
    save(root, st);
  }
}

function identityFailed(e: unknown): string {
  return `Signed in, but your course site didn’t say which account it is, so nothing was saved. Try signing in again. (${msg(e)})`;
}

/**
 * After signing in: ask the site who is signed in, then keep the session under
 * that account's connection. On a site with an account call a failed call
 * fails the sign-in and nothing is saved.
 */
export async function finishSignIn(site: Site, credential: Credential, schoolName: string | null): Promise<ConnectionView> {
  const session = new Session(site, credential);
  let acct: string | null;
  try {
    const id = await account(session);
    acct = id === null ? null : accountFingerprint(site, id);
  } catch (e) {
    throw new Refusal(identityFailed(e));
  }
  const v = saveSignInAs(site, credential, acct);
  if (schoolName === null) return v;
  setSchoolName(v.id, schoolName);
  const found = connections().find((c) => c.id === v.id);
  if (!found) throw new Refusal("The connection wasn’t saved.");
  return found;
}

function siteOf(c: Conn): Site {
  return siteAt(c.kind, c.address);
}

/** Tests: lets a connection on a local http test server stand for a site. */
let siteFor: (c: Conn) => Site = siteOf;
export function setSiteResolverForTests(f: ((c: Conn) => Site) | null): void {
  siteFor = f ?? siteOf;
}

function parseCredential(s: string | null): Credential | null {
  if (s === null) return null;
  try {
    const v = JSON.parse(s) as { cookies?: unknown; csrf?: unknown };
    if (!Array.isArray(v.cookies)) return null;
    const cookies = v.cookies.map((c) => {
      const o = c as { name?: unknown; value?: unknown };
      if (typeof o.name !== "string" || typeof o.value !== "string") throw new Error("bad cookie");
      return { name: o.name, value: o.value };
    });
    if (v.csrf !== undefined && v.csrf !== null && typeof v.csrf !== "string") return null;
    if (v.csrf === undefined) return null;
    return { cookies, csrf: (v.csrf as string | null) ?? null };
  } catch {
    return null;
  }
}

/** The connection's site. */
export function siteOfConnection(id: string): Site {
  const c = getConn(load(vaultRoot()), id);
  if (!c) throw new Refusal("That course site isn’t connected.");
  return siteFor(c);
}

/** The session kept for a connection, or null. Stays in the core. */
export function storedCredential(id: string): Credential | null {
  return parseCredential(keychainGet(lmsVaultAccount(id)));
}

/**
 * The connection's session from the keychain; `signedOut` when there is none.
 * When the site says it has ended, the session signs back in by itself if the
 * school still knows the person (`renewal.ts`).
 */
export function session(id: string): Session {
  const root = vaultRoot();
  const c = getConn(load(root), id);
  if (!c) throw new Refusal("That course site isn’t connected.");
  let site: Site;
  try {
    site = siteFor(c);
  } catch (e) {
    throw new Refusal(msg(e));
  }
  const credential = parseCredential(keychainGet(lmsVaultAccount(id)));
  if (!credential) {
    markSignedIn(id, false);
    throw new Refusal(SIGNED_OUT);
  }
  return new Session(site, credential).withRenewal(renewerFor(id));
}

/** Keep the signed-in hint in lms.json in step with what was found. */
export function markSignedIn(id: string, signedIn: boolean): void {
  const root = vaultRoot();
  try {
    const st = load(root);
    const c = getConn(st, id);
    if (c && c.signedIn !== signedIn) {
      c.signedIn = signedIn;
      save(root, st);
    }
  } catch {
    // A hint only.
  }
}

function lmsError(e: unknown): string {
  if (isLmsError(e, "signedOut")) return SIGNED_OUT;
  return msg(e);
}

function ended(id: string, e: string): string {
  if (e === SIGNED_OUT) markSignedIn(id, false);
  return e;
}

export async function courses(id: string): Promise<CourseView[]> {
  const s = session(id);
  let list;
  try {
    list = await readCourses(s);
  } catch (e) {
    throw new Refusal(ended(id, lmsError(e)));
  }
  const conn = getConn(load(vaultRoot()), id);
  return list.map((c) => {
    const known = conn?.courses[c.id];
    const v: CourseView = { id: c.id, name: c.name, current: c.current, imported: known !== undefined && !known.partial };
    if (c.code !== null && c.code !== undefined) v.code = c.code;
    if (c.term !== null && c.term !== undefined) v.term = c.term;
    if (known?.partial) v.partial = true;
    return { id: v.id, name: v.name, ...(v.code !== undefined ? { code: v.code } : {}), ...(v.term !== undefined ? { term: v.term } : {}), current: v.current, imported: v.imported, ...(v.partial ? { partial: true as const } : {}) };
  });
}

// ---- Imports -------------------------------------------------------------------

type ImportRun = { connection: string; background: boolean; abort: AbortController; finished: Promise<void> };
const importing = new Map<string, ImportRun[]>();
const deleting = new Set<string>();

/** Stops the manual import for this connection, even if it is waiting for auto-sync. */
export function cancelImport(connection: string): boolean {
  const run = importing.get(vaultRoot())?.find((r) => !r.background && r.connection === connection);
  if (!run) return false;
  run.abort.abort();
  return true;
}

function raceAbort<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error(CANCELLED));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error(CANCELLED));
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}

/** Import the chosen courses. Results come as events; always ends with exactly one `done`. */
export async function importCourses(
  id: string,
  courseIds: string[],
  spaces: string[],
  emit: (e: ImportEvent) => void,
  refresh = false,
  options: { background?: boolean; signal?: AbortSignal } = {},
): Promise<void> {
  try {
    for (const s of spaces) {
      try {
        spaceDir(s);
      } catch {
        throw new Refusal(`There’s no space called “${s}”.`);
      }
    }
    const root = vaultRoot();
    const background = options.background ?? false;
    const queue = importing.get(root) ?? [];
    if (deleting.has(root) || (!background && queue.some((r) => !r.background))) {
      throw new Refusal("Courses are already being imported. Wait for that to finish.");
    }
    const abort = new AbortController();
    const signal = options.signal ? AbortSignal.any([abort.signal, options.signal]) : abort.signal;
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => { finish = resolve; });
    const run = { connection: id, background, abort, finished };
    queue.push(run);
    importing.set(root, queue);
    try {
      // Manual updates and Canvas sync take turns writing the same course folders.
      while (queue[0] !== run) await raceAbort(queue[0].finished, signal);
      if (signal.aborted) throw new Error(CANCELLED);
      const s = session(id).withSignal(signal);
      await importWith(id, s, courseIds, refresh ? [] : spaces, signal, emit, refresh);
    } finally {
      queue.splice(queue.indexOf(run), 1);
      if (queue.length === 0) importing.delete(root);
      finish();
    }
  } catch (e) {
    const m = isCancelled(e) ? CANCELLED : msg(e);
    if (m === CANCELLED) emit({ type: "cancelled" });
    else emit({ type: "error", message: m });
  }
  emit({ type: "done" });
}

function gradesSkipped(e: unknown): string {
  if (isLmsError(e, "signedOut")) return "Grades: couldn’t be read (sign in again if this keeps happening)";
  return `Grades: couldn’t be read (${msg(e)})`;
}

function gradeRec(connection: string, courseId: string, course: string, folder: string, grades: CourseGrades): GradeRec {
  // The download addresses are for the import alone: they never reach grades.json or the window.
  const { downloads: _downloads, ...kept } = grades;
  return { connection, courseId, course, folder: `${COURSES_DIR}/${folder}`, updated: nowMs(), ...kept };
}

/**
 * One course's grades for a space: the grade's history from the course folder,
 * and each assignment's attempts, feedback and rubric only when `detail` (the
 * space sees the course's "submissions" part).
 */
function gradeView(rec: GradeRec, folder: string, detail: boolean): GradeView {
  const { downloads: _downloads, ...kept } = rec;
  const out: GradeView = detail ? kept : { ...kept, items: kept.items.map(({ submission: _submission, ...i }) => i) };
  const dir = courseDir(vaultRoot(), folder);
  const trend = dir ? trendOf(readHistory(dir)) : [];
  if (trend.length) out.trend = trend;
  return out;
}

async function importWith(id: string, s: Session, courseIds: string[], spaces: string[], signal: AbortSignal, emit: (e: ImportEvent) => void, refresh: boolean): Promise<void> {
  const root = vaultRoot();
  const wanted = new Set(courseIds);
  let list;
  try {
    if (refresh) {
      // An imported course can disappear from the enrollment list while its
      // content is still accessible. Refresh only IDs already in the vault.
      const saved = getConn(load(root), id)?.courses ?? {};
      list = [...wanted].filter((cid) => Object.hasOwn(saved, cid)).map((cid) => {
        const { name, code, term } = saved[cid];
        return { id: cid, name, code, term, current: false };
      });
    } else {
      list = await raceAbort(readCourses(s), signal);
    }
  } catch (e) {
    if (isCancelled(e) || signal.aborted) throw new Error(CANCELLED);
    throw new Error(ended(id, lmsError(e)));
  }
  const chosen = list.filter((c) => wanted.has(c.id));
  if (chosen.length < wanted.size) emit({ type: "error", message: refresh ? "Some of the chosen courses are no longer imported." : "Some of the chosen courses aren’t on the course site any more." });
  let coursesRoot: string;
  try {
    coursesRoot = dirIn(realRoot(root), COURSES_DIR);
  } catch (e) {
    throw new Error(`The courses folder couldn’t be made: ${msg(e)}`);
  }
  for (const course of chosen) {
    if (signal.aborted) throw new Error(CANCELLED);
    emit({ type: "progress", course: course.id, step: "reading", done: 0, total: 1 });
    let content;
    try {
      content = await raceAbort(readContent(s, course.id), signal);
    } catch (e) {
      if (isCancelled(e) || signal.aborted) throw new Error(CANCELLED);
      if (isLmsError(e, "signedOut")) throw new Error(ended(id, SIGNED_OUT));
      emit({ type: "error", message: `${course.name}: ${msg(e)}` });
      continue;
    }
    let grades: CourseGrades | null = null;
    try {
      grades = await raceAbort(readGrades(s, course.id), signal);
    } catch (e) {
      if (isCancelled(e) || signal.aborted) throw new Error(CANCELLED);
      content.skipped.push(gradesSkipped(e));
    }
    emit({ type: "progress", course: course.id, step: "reading", done: 1, total: 1 });
    const st = load(root);
    const prev = getConn(st, id)?.courses[course.id];
    const others = st.connections.flatMap((c) => Object.entries(c.courses).flatMap(([cid, cs]) => (c.id === id && cid === course.id ? [] : [cs.folder])));
    const opts = { ...defaultOptions(signal), grades };
    let out;
    try {
      out = await importCourse(s, coursesRoot, course, content, prev ? structuredClone(prev) : undefined, others, opts, (step, done, total) =>
        emit({ type: "progress", course: course.id, step, done, total }),
      );
    } catch (e) {
      emit({ type: "error", message: `${course.name}: ${msg(e)}` });
      continue;
    }
    const folder = out.state.folder;
    const material = out.state.material ? summarise(out.state.material, () => true) : undefined;
    const firstComplete = !out.state.partial && (!prev || prev.partial === true);
    // Load, change and save with nothing in between, so a refresh or sign-in running alongside isn't lost.
    update(root, (store) => {
      const conn = getConn(store, id);
      if (!conn) throw new Refusal("This course site was disconnected while importing.");
      conn.courses[course.id] = out.skipped.length ? { ...out.state, skipped: out.skipped.slice(0, 500) } : out.state;
      if (out.written) conn.lastSync = nowMs();
    });
    if (!out.written) throw new Error(CANCELLED);
    const skipped = [...out.skipped];
    if (firstComplete) {
      try {
        allowAll(spaces, [courseKey(id, course.id)]);
      } catch (e) {
        skipped.push(`Who can see it: ${msg(e)}`);
      }
    }
    if (grades) {
      try {
        putGrades(root, gradeRec(id, course.id, course.name, folder, grades));
      } catch (e) {
        skipped.push(`Grades: ${msg(e)}`);
      }
    }
    const ev: ImportEvent = { type: "course", course: course.id, folder: `${COURSES_DIR}/${folder}`, files: out.files, readings: out.readings, links: out.links, skipped };
    if (material) ev.material = material;
    emit(ev);
    if (out.cancelled) throw new Error(CANCELLED);
  }
}

function realRoot(root: string): string {
  try {
    return fs.realpathSync.native(root);
  } catch {
    return root;
  }
}

// ---- Grades ----------------------------------------------------------------------

/** The grades the space may see, from disk only. */
export function grades(vis: Visible): GradeView[] {
  const seenOf = (key: string) => vis.courses.find((c) => c.key === key && can(c, "grades"));
  const list = Object.entries(loadGrades(vaultRoot()).courses).flatMap(([k, v]) => {
    const seen = seenOf(k);
    return seen ? [gradeView(v, seen.state.folder, can(seen, "submissions"))] : [];
  });
  list.sort((a, b) => {
    const x = a.course.toLowerCase();
    const y = b.course.toLowerCase();
    return x < y ? -1 : x > y ? 1 : Buffer.compare(Buffer.from(a.connection), Buffer.from(b.connection));
  });
  return list;
}

/** Read the grades of the courses the space may see on one connection. Always ends with `done`. */
export async function gradesRefresh(vis: Visible, id: string, emit: (e: GradesEvent) => void): Promise<void> {
  try {
    await gradesRefreshInner(vis, id, emit);
  } catch (e) {
    emit({ type: "error", message: msg(e) });
  }
  emit({ type: "done" });
}

async function gradesRefreshInner(vis: Visible, id: string, emit: (e: GradesEvent) => void): Promise<void> {
  if (!vis.courses.some((c) => c.connection === id && can(c, "grades"))) return;
  const allowed = (cid: string) => vis.courses.some((c) => c.connection === id && c.courseId === cid && can(c, "grades"));
  const detail = (cid: string) => vis.courses.some((c) => c.connection === id && c.courseId === cid && can(c, "submissions"));
  const s = session(id);
  await refreshGradesWith(s, id, allowed, emit, detail);
}

/** `detail`: whether the space asking may see a course's submission details (they are always saved; this is what's sent back). */
export async function refreshGradesWith(s: Session, id: string, allowed: (cid: string) => boolean, emit: (e: GradesEvent) => void, detail: (cid: string) => boolean = () => true): Promise<void> {
  const root = vaultRoot();
  const conn = getConn(load(root), id);
  const list = conn
    ? Object.entries(conn.courses)
        .filter(([k]) => allowed(k))
        .sort(([a], [b]) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
    : [];
  const total = list.length;
  for (let n = 0; n < list.length; n++) {
    const [cid, cs] = list[n];
    emit({ type: "progress", course: cid, step: "grades", done: n, total });
    let g: CourseGrades;
    try {
      g = await readGrades(s, cid);
    } catch (e) {
      if (isLmsError(e, "signedOut")) throw new Refusal(ended(id, SIGNED_OUT));
      emit({ type: "error", message: `${cs.name}: ${msg(e)}` });
      continue;
    }
    const course = getConn(load(root), id)?.courses[cid];
    if (!course || course.lastSync !== cs.lastSync || course.folder !== cs.folder) continue;
    const dir = courseDir(root, cs.folder);
    if (dir) {
      try {
        writeGrades(dir, cs.name, g, course.submitted ?? {});
      } catch (e) {
        emit({ type: "error", message: `${cs.name}: ${msg(e)}` });
      }
    }
    const rec = gradeRec(id, cid, cs.name, cs.folder, g);
    putGrades(root, rec);
    emit({ type: "course", course: cid, grades: gradeView(rec, cs.folder, detail(cid)) });
  }
}

/** Remove an imported course from the vault and from every space that sees it. */
export async function deleteCourse(connection: string, courseId: string): Promise<void> {
  const root = vaultRoot();
  if (importing.has(root) || deleting.has(root)) throw new Refusal("Wait for the course import or update to finish.");
  deleting.add(root);
  try {
    const store = load(root);
    const conn = getConn(store, connection);
    if (!conn || !Object.hasOwn(conn.courses, courseId)) return;
    const { folder } = conn.courses[courseId]!;
    const key = courseKey(connection, courseId);
    const dir = courseDir(root, folder);
    // A migrated vault can have two records for one folder. Keep files still
    // used by the other course. Missing folders can still be removed from the list.
    if (dir && folders(store).filter((f) => f.toLowerCase() === folder.toLowerCase()).length === 1) {
      await deleteItem(root, path.relative(root, dir));
    }
    const book = loadGrades(root);
    if (Object.hasOwn(book.courses, key)) {
      delete book.courses[key];
      saveGrades(root, book);
    }
    forget([key]);
    update(root, (s) => {
      const current = getConn(s, connection);
      if (!current) return;
      delete current.courses[courseId];
      const times = Object.values(current.courses).flatMap((c) => c.lastSync === undefined ? [] : [c.lastSync]);
      current.lastSync = times.length ? Math.max(...times) : undefined;
    });
  } finally {
    deleting.delete(root);
  }
}

export function disconnect(id: string): void {
  const root = vaultRoot();
  if (!getConn(load(root), id)) throw new Refusal("That course site isn’t connected.");
  keychainDelete(lmsVaultAccount(id), "could not remove the sign-in from the keychain");
  for (const run of importing.get(root) ?? []) {
    if (run.connection === id) run.abort.abort();
  }
  markSignedIn(id, false);
}

// ---- School search ------------------------------------------------------------------

export const CANVAS_SEARCH = "https://canvas.instructure.com/api/v1/accounts/search";

export async function schools(kind: Kind, query: string): Promise<School[]> {
  if (kind !== "canvas") return [];
  return canvasSchools(new URL(CANVAS_SEARCH), query);
}

export async function canvasSchools(endpoint: URL, query: string): Promise<School[]> {
  const q0 = query.trim();
  if ([...q0].length < 2) return [];
  const q = [...q0].slice(0, 100).join("");
  const url = new URL(endpoint.href);
  url.searchParams.append("search_term", q);
  url.searchParams.append("per_page", "50");
  let res;
  let at = url;
  try {
    // Default redirect following (up to 10 hops), no credential.
    for (let hop = 0; ; hop++) {
      res = await request(at, { totalTimeoutMs: 20_000, connectTimeoutMs: 20_000 });
      const loc = res.header("location");
      if (res.status >= 300 && res.status <= 399 && loc !== undefined && hop < 10) {
        res.discard();
        at = new URL(loc, at);
        continue;
      }
      break;
    }
  } catch (e) {
    throw new Refusal(`Couldn’t search for schools: ${msg(e)}`);
  }
  if (!res.ok) {
    res.discard();
    throw new Refusal(`Couldn’t search for schools (the search answered ${res.status}).`);
  }
  let accounts: unknown;
  try {
    accounts = JSON.parse(await res.text());
  } catch (e) {
    throw new Refusal(`Couldn’t search for schools: ${msg(e)}`);
  }
  if (!Array.isArray(accounts)) throw new Refusal("Couldn’t search for schools: invalid type: expected a sequence");
  const seen = new Set<string>();
  const found: School[] = [];
  for (const a of accounts as { name?: unknown; domain?: unknown }[]) {
    if (typeof a?.name !== "string" || typeof a?.domain !== "string") continue;
    const name = oneLine(a.name);
    let site: Site;
    try {
      site = Site.create("canvas", a.domain.trim());
    } catch {
      continue;
    }
    const address = site.address();
    const key = `${name}\0${address}`;
    if (!name || seen.has(key)) continue;
    seen.add(key);
    found.push({ name, address });
  }
  return rankSchools(found, q);
}

export function rankSchools(found: School[], query: string): School[] {
  const q = oneLine(query).toLowerCase();
  const first = q.split(" ")[0] ?? "";
  const score = (s: School) => {
    const n = s.name.toLowerCase();
    if (n === q) return 0;
    if (n.startsWith(q)) return 1;
    if (n.split(/[^\p{Alphabetic}\p{N}]/u).some((w) => w !== "" && w.startsWith(first))) return 2;
    return 3;
  };
  return [...found].sort((a, b) => score(a) - score(b) || Buffer.byteLength(a.name) - Buffer.byteLength(b.name) || Buffer.compare(Buffer.from(a.name), Buffer.from(b.name)));
}

// ---- Commands' helpers -------------------------------------------------------------------

export function visibleFor(space: string): Visible {
  spaceDir(space);
  return visible(space);
}

export function eventSender<T>(ch: Channel<T> | undefined): (e: T) => void {
  return (e) => ch?.send(e);
}

