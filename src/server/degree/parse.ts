import { EXAM_CREDIT, type Degree, type DegreeCourse, type DegreeCourseStatus, type DegreeProgram, type DegreeRequirement, type DegreeStatus, type DegreeTerm, type DegreeUnits } from "#shared/degree.ts";
import { decodeEntities } from "../lms/html.ts";
import { asObject } from "../lms/types.ts";
import type { Payloads, Raw } from "./stellic.ts";

/**
 * Stellic's answers, as the audit Phaethon keeps (`#shared/degree.ts`).
 *
 * What Stellic sends is its page's working data, not a published format: the
 * requirement tree (`req_tree`) is separate from its progress (`audit_data`,
 * by requirement id), terms are numbers each school names differently, and
 * names carry HTML entities. So everything is read as "use it if it is there
 * and is what it should be": a field that is missing or odd leaves a gap, never
 * a wrong claim, and nothing here throws on a shape it doesn't know.
 *
 * Field names follow Stellic's own script and the open-source readers of it
 * (see stellic.ts); the tests hold the shapes this was written against.
 */

const MAX_DEPTH = 8;
const MAX_REQUIREMENTS = 800;
const MAX_COURSES = 80;
const MAX_TERMS = 120;

const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const objects = (v: unknown): Raw[] =>
  list(v).flatMap((x) => {
    const o = asObject(x);
    return o ? [o] : [];
  });

/** Text from the site as plain words: entities decoded, tags and extra spaces gone, cut at `max`. */
function words(v: unknown, max = 200): string | undefined {
  if (typeof v !== "string" && typeof v !== "number") return undefined;
  const plain = decodeEntities(String(v))
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!plain) return undefined;
  return plain.length > max ? `${plain.slice(0, max - 1).trimEnd()}…` : plain;
}

/** A number, or a string that is one ("3.00"). */
function number(v: unknown): number | undefined {
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v === "string" && /^\s*-?\d+(\.\d+)?\s*$/.test(v)) return Number(v);
  return undefined;
}

const key = (v: unknown): string | undefined => (typeof v === "string" || typeof v === "number" ? String(v) : undefined);

/** "fall" → "Fall", "summer header" → "Summer header". */
const titled = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function sum(...values: (number | undefined)[]): number | undefined {
  const given = values.filter((v): v is number => v !== undefined);
  return given.length ? given.reduce((a, b) => a + b, 0) : undefined;
}

/** Only the fields that say something. */
function compact<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}

type Context = {
  /** Term id → the school's name for it. */
  semesters: Map<string, string>;
  /** Term id → where it falls in a calendar year (spring before summer before fall). */
  order: Map<string, number>;
  /** The term under way now, when the site said. */
  now?: { year: number; order: number };
  /** Requirement id → its progress. */
  data: Raw;
  /** Course code → the student's attempts at it. */
  attempts: Raw;
  /** Requirement id → the GPA of the courses counted for it. */
  requirementGpa: Raw;
  count: { requirements: number };
};

function termName(ctx: Context, semester: unknown, year: unknown): string | undefined {
  const name = ctx.semesters.get(key(semester) ?? "");
  const y = number(year);
  if (!name) return undefined;
  return y !== undefined ? `${name} ${y}` : name;
}

/**
 * The calendar year of something in a term. Where both are given, `year` counts
 * the student's years at the school (0, 1, 2…) and `physical_year` is the date.
 */
const yearOf = (o: Raw): unknown => o.physical_year ?? o.year;

function termOf(ctx: Context, o: Raw | undefined): string | undefined {
  if (!o) return undefined;
  return words(o.sem_name) ?? termName(ctx, o.semester ?? o.sem, yearOf(o));
}

/** Whether a term is still to come. Undefined when the site didn't say which term is under way. */
function isFuture(ctx: Context, semester: unknown, year: unknown): boolean | undefined {
  const y = number(year);
  const order = ctx.order.get(key(semester) ?? "");
  if (!ctx.now || y === undefined || order === undefined) return undefined;
  return y > ctx.now.year || (y === ctx.now.year && order > ctx.now.order);
}

/** "A-", from a grade that is a word or an object naming one. */
function gradeOf(v: unknown): { letter?: string; failed: boolean } {
  if (typeof v === "string") return { letter: words(v, 20), failed: false };
  const g = asObject(v);
  // A grade that is still open isn't one yet.
  if (!g || g.in_progress === true) return { failed: false };
  return { letter: words(g.display_letter, 20) ?? words(g.letter, 20), failed: g.is_fail === true };
}

/** Enrolled in it, by either way the site says so: a flag, or a status that is a word or names its type. */
function enrolled(c: Raw): boolean {
  if (c.is_registered === true) return true;
  const r = c.registration_status;
  return /^enrol/i.test(typeof r === "string" ? r : String(asObject(r)?.type ?? ""));
}

function statusOf(ctx: Context, c: Raw, graded: boolean, future?: boolean): DegreeCourseStatus {
  const said = String(c.progress_status ?? c.status ?? "")
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  if (said === "taken" || said === "completed" || said === "graded") return "taken";
  if (said === "taking" || said === "in_progress" || said === "inprogress") return "inProgress";
  // Signed up for a term that hasn't begun: more than a plan, not yet under way.
  if (said === "registered" || said === "pre_registered") return "registered";
  if (c.is_planned === true || said === "planned" || said === "cart" || said === "waitlisted") return "planned";
  if (graded) return "taken";
  const ahead = future ?? isFuture(ctx, c.semester ?? c.sem, yearOf(c));
  if (enrolled(c)) return ahead === true ? "registered" : "inProgress";
  // Listed under a term that has begun, it is being taken; where nothing says it was started, the weaker claim.
  return ahead === false ? "inProgress" : "planned";
}

/** The attempt at `code` that says most: the one in this term when it's known, else a passed one, else the latest. */
function attemptFor(ctx: Context, code: string, like: Raw): Raw | undefined {
  const all = objects(ctx.attempts[code]);
  if (!all.length) return undefined;
  const sem = key(like.semester ?? like.sem);
  const year = key(yearOf(like));
  if (sem !== undefined) {
    const same = all.find((a) => key(a.semester ?? a.sem) === sem && (year === undefined || key(yearOf(a)) === year));
    if (same) return same;
  }
  return all.find((a) => gradeOf(a.grade).letter && !gradeOf(a.grade).failed) ?? all.at(-1);
}

/** A course as it counts somewhere in the audit, filled in from the student's own record of it. */
function course(ctx: Context, c: Raw, defaults: { status?: DegreeCourseStatus; future?: boolean } = {}): DegreeCourse | null {
  const code = words(c.code ?? c.course_code, 40);
  if (!code) return null;
  const attempt = attemptFor(ctx, code, c);
  const grade = gradeOf(c.grade ?? attempt?.grade);
  const facts: Raw = { ...(attempt ?? {}), ...c };
  const status = defaults.status ?? statusOf(ctx, facts, grade.letter !== undefined, defaults.future);
  const notes: string[] = [];
  if (status === "taken" && (grade.failed || c.is_credit_earned === false)) notes.push("no credit");
  if (c.is_excluded_from_gpa === true || c.EXCLUDED_FROM_GPA === true) notes.push("not in GPA");
  return compact({
    code,
    title: words(c.name ?? c.title ?? attempt?.name),
    units: number(c.units ?? attempt?.units),
    grade: status === "needed" || status === "planned" || status === "registered" ? undefined : grade.letter,
    term: termOf(ctx, c) ?? termOf(ctx, attempt),
    status,
    note: notes.length ? notes.join(", ") : undefined,
  });
}

/** The one course a leaf of the requirement tree stands for, when it is one. */
function namedCourse(node: Raw): Raw | undefined {
  const dig = (constraint: Raw, depth: number): Raw | undefined => {
    const named = asObject(asObject(constraint.data)?.course);
    if (constraint.type === "course" && named && key(named.code)) return named;
    if (depth > 4) return undefined;
    for (const nested of objects(constraint.constraints)) {
      const found = dig(nested, depth + 1);
      if (found) return found;
    }
    return undefined;
  };
  for (const constraint of objects(node.constraints)) {
    const found = dig(constraint, 0);
    if (found) return found;
  }
  return undefined;
}

const isLeafCourse = (node: Raw) => list(node.choices).length === 0 && namedCourse(node) !== undefined;

/** Rules that tell Stellic's page how to draw or count a requirement, not the student what to do. */
const PLUMBING = new Set(["alwayshide", "dc", "hidegpa", "checkfromreference", "cancountungraded", "satisfyifxtags", "programdependentanyxof", "contextdependentrequirement"]);

/**
 * One rule in the site's words. A rule over courses comes as a heading and a
 * line per set of courses, and a set the student isn't shown is marked so:
 * those lines are left out, as the page leaves them out.
 */
function ruleText(c: Raw): string | undefined {
  if (typeof c.type_string !== "string") return undefined;
  const [head, ...sets] = c.type_string
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !/\(hidden from the student unless taken\)$/i.test(line));
  if (!head || (/:$/.test(head) && !sets.length)) return undefined;
  // "1.0 course" is a count, "3.0 units" an amount: neither needs the ".0".
  return words([head, sets.join("; ")].filter(Boolean).join(" ").replace(/\b(\d+)\.0+\b/g, "$1"), 200);
}

/** The rule in the site's words: "Fulfill any 3 of the following". Hidden constraints stay hidden. */
function ruleOf(node: Raw): string | undefined {
  const out: string[] = [];
  for (const c of objects(node.constraints)) {
    if (c.is_hidden === true || c.type === "course" || PLUMBING.has(String(c.type))) continue;
    for (const text of [ruleText(c), words(c.comment, 240)]) if (text && !out.includes(text)) out.push(text);
  }
  const text = out.join(" · ");
  return text ? (text.length > 400 ? `${text.slice(0, 399)}…` : text) : undefined;
}

/** A requirement the page shows only once a course counts for it (an alternative route, a catch-all). */
const shownOnlyOnceStarted = (node: Raw) => objects(node.constraints).some((c) => c.type === "alwayshide" && asObject(c.data)?.hide_unless_attempted === true);

/** The credits a requirement asks for, when its rule is an amount of them. */
function unitTarget(node: Raw | undefined): number | undefined {
  for (const c of objects(node?.constraints)) {
    const d = asObject(c.data);
    const asked = c.type === "minxunits" && d?.is_each !== true ? number(d?.units) : c.type === "xfromcourseset" && d?.is_units === true && d.is_atmost !== true && d.inverse !== true ? number(d.x) : undefined;
    if (asked) return asked;
  }
  return undefined;
}

function unitsOf(entry: Raw | undefined, node?: Raw): DegreeUnits | undefined {
  // The finer count, where the site sends it: what is under way apart from what is signed up for.
  const fine = asObject(asObject(entry?.progress_data)?.units_summary);
  if (fine) {
    const earned = number(fine.taken);
    const inProgress = number(fine.in_progress);
    const registered = sum(number(fine.registered), number(fine.pre_registered));
    const planned = sum(number(fine.planned), number(fine.cart), number(fine.waitlisted));
    const remaining = number(fine.remaining);
    // The summary's own "total" is only what has been counted so far; the whole is that and what is left,
    // or what the rule asks for where the site leaves "left" out (a check across the whole program).
    const counted = sum(earned, inProgress, registered, planned) ?? 0;
    const total = Math.max(counted + (remaining ?? 0), unitTarget(node) ?? 0);
    if (total) return compact({ earned, inProgress, registered: registered || undefined, planned, remaining: remaining === undefined && total === counted ? undefined : total - counted, total });
  }
  const s = asObject(entry?.units_summary);
  const total = number(s?.total) ?? number(node?.min_units);
  const earned = number(s?.taken);
  const inProgress = sum(number(s?.taking), number(s?.registered), number(s?.in_progress));
  const planned = number(s?.planned);
  const counted = sum(earned, inProgress, planned);
  const remaining = number(s?.unplanned) ?? (total !== undefined && counted !== undefined ? Math.max(0, total - counted) : undefined);
  if (!total && !counted) return undefined;
  return compact({ earned, inProgress, planned, remaining, total });
}

function statusFrom(entry: Raw | undefined, units: DegreeUnits | undefined, counted: DegreeCourse[]): DegreeStatus {
  const ahead = (units?.inProgress ?? 0) + (units?.registered ?? 0) + (units?.planned ?? 0);
  if (entry?.satisfied === true) {
    // Satisfied by what is under way or planned isn't finished yet.
    if (typeof entry.satisfied_status === "string") return entry.satisfied_status === "taken" ? "done" : "inProgress";
    return ahead > 0 || counted.some((c) => c.status !== "taken") ? "inProgress" : "done";
  }
  const moving = (units?.earned ?? 0) + ahead > 0 || counted.length > 0 || (number(entry?.num_taken) ?? 0) > 0 || (number(entry?.num_planned) ?? 0) > 0;
  return moving ? "inProgress" : "remaining";
}

const entryOf = (ctx: Context, node: Raw): Raw | undefined => asObject(ctx.data[key(node.id) ?? ""]) ?? asObject(ctx.data[key(node.uid) ?? ""]);

/** What a requirement counts and still names, from its progress and its own leaves. */
function coursesOf(ctx: Context, node: Raw, entry: Raw | undefined): DegreeCourse[] {
  const out: DegreeCourse[] = [];
  const seen = new Set<string>();
  const add = (c: DegreeCourse | null) => {
    if (!c || seen.has(c.code) || out.length >= MAX_COURSES) return;
    seen.add(c.code);
    out.push(c);
  };
  for (const c of objects(asObject(entry?.chosen)?.courses)) add(course(ctx, c));
  if (entry?.satisfied === true) return out;
  // A card still open on one exact course names it; a card on a free choice names nothing.
  const open = new Set(objects(entry?.cards_remaining).flatMap((card) => key(card.requirement_id) ?? []));
  for (const leaf of objects(node.choices)) {
    const parent = key(leaf.course_parent_id);
    if (!parent || !open.has(parent) || !isLeafCourse(leaf)) continue;
    add(course(ctx, namedCourse(leaf)!, { status: "needed" }));
  }
  return out;
}

/** Not started by its own count, but something under it is under way. */
const withParts = (own: DegreeStatus, parts: { status: DegreeStatus }[]): DegreeStatus => (own === "remaining" && parts.some((p) => p.status !== "remaining") ? "inProgress" : own);

function requirement(ctx: Context, node: Raw, depth: number): DegreeRequirement | null {
  if (depth > MAX_DEPTH || ctx.count.requirements >= MAX_REQUIREMENTS) return null;
  const entry = entryOf(ctx, node);
  // The tree lists every alternative; the audit only weighs this student's branches.
  if (!entry && Object.keys(ctx.data).length > 0) return null;
  const courses = coursesOf(ctx, node, entry);
  if (shownOnlyOnceStarted(node) && !courses.some((c) => c.status !== "needed") && !(number(entry?.num_taken) || number(entry?.num_planned))) return null;
  ctx.count.requirements++;
  const units = unitsOf(entry, node);
  const left = number(entry?.num_remaining);
  const parts = objects(node.choices)
    .filter((child) => !isLeafCourse(child))
    .flatMap((child) => requirement(ctx, child, depth + 1) ?? []);
  return compact({
    name: words(node.screen_name ?? node.name) ?? "Requirement",
    status: withParts(statusFrom(entry, units, courses.filter((c) => c.status !== "needed")), parts),
    rule: ruleOf(node),
    units,
    left: entry?.satisfied !== true && left !== undefined && left > 0 ? left : undefined,
    courses,
    parts,
  });
}

function programs(ctx: Context, p: Payloads): DegreeProgram[] {
  const audit = p.audit;
  const kinds = new Map(objects(p.init.program_types).flatMap((t) => (key(t.id) && words(t.name) ? [[key(t.id)!, titled(words(t.name)!)] as const] : [])));
  /** Requirement id → what the student declared about that program. */
  const declared = new Map<string, Raw>();
  for (const program of objects(audit.programs)) {
    const context = asObject(program.student_context);
    const id = key(context?.req_id);
    if (id) declared.set(id, { ...program, ...context });
  }
  const out: DegreeProgram[] = [];
  for (const node of objects(asObject(audit.req_tree)?.programs)) {
    const entry = entryOf(ctx, node);
    const mine = declared.get(key(node.id) ?? "");
    const units = unitsOf(entry, node);
    const requirements = objects(node.choices)
      .filter((child) => !isLeafCourse(child))
      .flatMap((child) => requirement(ctx, child, 1) ?? []);
    const counted = coursesOf(ctx, node, entry).filter((c) => c.status !== "needed");
    const catalog = asObject(mine?.catalog_term);
    out.push(
      compact({
        name: words(node.screen_name ?? node.name) ?? "Program",
        // The program's own type (major, minor); older answers carried it as the plan's.
        kind: node.is_uni_req === true ? undefined : kinds.get(key(mine?.type) ?? "") ?? kinds.get(key(mine?.plan_program_type) ?? ""),
        catalog: catalog ? termOf(ctx, catalog) : undefined,
        general: node.is_uni_req === true ? (true as const) : undefined,
        // A program whose own progress is missing stands where its requirements stand.
        status: entry ? withParts(statusFrom(entry, units, counted), requirements) : requirements.length && requirements.every((r) => r.status === "done") ? "done" : requirements.some((r) => r.status !== "remaining") ? "inProgress" : "remaining",
        units,
        gpa: number(ctx.requirementGpa[key(node.id) ?? ""]),
        requirements,
      }),
    );
  }
  return out;
}

/** Courses by term from the transcript; `fallback` when the site wouldn't send one. */
function terms(ctx: Context, transcript: Raw | undefined): { terms: DegreeTerm[]; transfer: DegreeCourse[]; tests: Degree["tests"] } {
  const t = asObject(transcript?.student_transcript) ?? transcript;
  if (!t) return { terms: fromAttempts(ctx), transfer: [], tests: [] };
  const out: DegreeTerm[] = [];
  for (const s of objects(t.semesters).slice(0, MAX_TERMS)) {
    const future = s.is_in_future === true || isFuture(ctx, s.sem ?? s.semester, yearOf(s)) === true;
    const courses = objects(s.courses)
      .slice(0, MAX_COURSES)
      .flatMap((c) => course(ctx, { ...c, semester: c.semester ?? s.sem, physical_year: c.physical_year ?? s.physical_year }, { future }) ?? []);
    if (!courses.length) continue;
    const name = words(s.title) ?? termName(ctx, s.sem, s.physical_year) ?? "Term";
    // The term a course is listed under is its term.
    out.push(compact({ name, gpa: number(s.term_gpa), future, courses: courses.map((c) => ({ ...c, term: undefined })).map(compact) }));
  }
  const transfer = objects(asObject(t.tr_credit)?.courses)
    .slice(0, MAX_COURSES)
    .flatMap((c) => course(ctx, c, { status: "taken" }) ?? [])
    .map((c) => compact({ ...c, note: c.note ? `transfer, ${c.note}` : "transfer" }));
  // Credit for an exam (AP, a placement test) is kept with the rest of what came from outside the school's terms.
  const exams = objects(asObject(t.exam_credits)?.courses)
    .slice(0, MAX_COURSES)
    .flatMap((c) => course(ctx, c, { status: "taken" }) ?? [])
    .map((c) => compact({ ...c, term: undefined, note: EXAM_CREDIT }));
  const tests = objects(t.test_scores)
    .slice(0, 40)
    .flatMap((x) => {
      const title = words(x.title) ?? words(asObject(x.academic_test)?.title);
      return title ? [compact({ title, score: words(x.score_display ?? x.score, 40) })] : [];
    });
  return { terms: out, transfer: [...transfer, ...exams], tests };
}

/** The student's attempts grouped by term, in the order the terms first appear. */
function fromAttempts(ctx: Context): DegreeTerm[] {
  const byTerm = new Map<string, DegreeCourse[]>();
  for (const [code, attempts] of Object.entries(ctx.attempts)) {
    for (const a of objects(attempts)) {
      const c = course(ctx, { ...a, code });
      if (!c) continue;
      const name = c.term ?? "No term given";
      if (!byTerm.has(name)) byTerm.set(name, []);
      if (byTerm.get(name)!.length < MAX_COURSES) byTerm.get(name)!.push(compact({ ...c, term: undefined }));
    }
  }
  return [...byTerm]
    .slice(0, MAX_TERMS)
    .map(([name, courses]) => ({ name, future: courses.every((c) => c.status === "planned"), courses }));
}

function person(o: Raw | undefined): string | undefined {
  if (!o) return undefined;
  return words([words(o.first_name), words(o.last_name)].filter(Boolean).join(" ")) ?? words(o.name) ?? words(o.full_name);
}

function student(ctx: Context, p: Payloads): Degree["student"] {
  const profile = p.profile ?? {};
  const levels = asObject(p.init.class_levels) ?? {};
  const advisors = [asObject(profile.primary_advisor), ...objects(profile.secondary_advisors)].flatMap((a) => person(a) ?? []);
  return compact({
    name: person(p.profile) ?? person(p.init),
    level: words(profile.level_name) ?? words(levels[key(profile.level) ?? ""]),
    school: words(profile.school),
    department: words(profile.department),
    joined: termOf(ctx, asObject(profile.term_joined)),
    graduation: termOf(ctx, asObject(profile.expected_graduation_usem)) ?? words(profile.expected_graduation_usem, 40),
    advisors: [...new Set(advisors)].slice(0, 6),
  });
}

/** "credits": what the school calls them, in the plural. */
function unitsLabel(init: Raw): string {
  const said = words(asObject(init.university_settings)?.unit_text, 20)?.toLowerCase();
  if (!said || !/^[a-z]+$/.test(said)) return "credits";
  return said.endsWith("s") ? said : `${said}s`;
}

/** The school's name as its Stellic shows it. */
export function schoolName(init: Raw): string | undefined {
  return words(asObject(init.university_settings)?.screen_name, 120);
}

export function parseDegree(p: Payloads, readAt: number): Degree {
  const semesters = new Map<string, string>();
  const order = new Map<string, number>();
  for (const [id, s] of Object.entries(asObject(p.init.all_semesters) ?? {})) {
    const name = words(asObject(s)?.name ?? s, 40);
    if (name) semesters.set(id, titled(name));
    const place = number(asObject(s)?.physical_order);
    if (place !== undefined) order.set(id, place);
  }
  const year = number(p.init.current_year);
  const place = order.get(key(p.init.current_semester) ?? "");
  const grades = asObject(asObject(p.audit.student_audit)?.grades_summary);
  const ctx: Context = {
    semesters,
    order,
    now: year !== undefined && place !== undefined ? { year, order: place } : undefined,
    data: asObject(p.audit.audit_data) ?? {},
    attempts: asObject(p.audit.course_plan_info) ?? {},
    requirementGpa: asObject(grades?.requirement_gpa) ?? {},
    count: { requirements: 0 },
  };
  const notes = [...p.notes];
  const found = programs(ctx, p);
  if (!found.length) notes.push("Stellic didn’t list any programs or requirements for you.");
  else if (!Object.keys(ctx.data).length) notes.push("Stellic sent your requirements without their progress, so each one shows as not started.");
  if (ctx.count.requirements >= MAX_REQUIREMENTS) notes.push("Your audit has more requirements than Phaethon keeps; the rest are on Stellic.");
  const totals = asObject(p.summary?.units_summary);
  // The audit carries the whole degree's count itself on the Stellic sites that have dropped the separate call for it.
  const units = totals
    ? compact({ earned: number(totals.taken), inProgress: sum(number(totals.taking), number(totals.registered)), planned: number(totals.planned), remaining: number(totals.unplanned) })
    : unitsOf(asObject(asObject(p.audit.student_audit)?.breakdown));
  return compact({
    readAt,
    student: student(ctx, p),
    programs: found,
    gpa: number(grades?.c_gpa),
    units: units && Object.keys(units).length ? units : undefined,
    unitsLabel: unitsLabel(p.init),
    ...terms(ctx, p.transcript),
    notes,
  });
}

/**
 * The outline of a value with nothing in it: key names and kinds, three
 * levels down. For the log when an audit reads as empty, so the shape Stellic
 * sent can be looked at without anyone's record being written down.
 */
export function shapeOf(value: unknown, depth = 3): unknown {
  if (Array.isArray(value)) return value.length ? [shapeOf(value[0], depth - 1), `×${value.length}`] : [];
  const o = asObject(value);
  if (!o) return value === null ? "null" : typeof value;
  if (depth <= 0) return "{…}";
  return Object.fromEntries(
    Object.keys(o)
      .slice(0, 60)
      // A key that is an id or a course code is somebody's data; its kind is enough.
      .map((k, i) => [/\d/.test(k) ? `#${i}` : k, shapeOf(o[k], depth - 1)]),
  );
}
