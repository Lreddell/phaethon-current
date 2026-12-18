import { cookie, fromCookies } from "../lms/csrf.ts";
import { HttpError, request } from "../lms/http.ts";
import type { Door } from "../lms/login.ts";
import type { Session } from "../lms/session.ts";
import { asObject, asString, isLmsError, LmsError, type Credential, type LoginNav } from "../lms/types.ts";
import type { DegreeSite } from "./site.ts";

/**
 * Stellic, the degree audit many schools run (stellic.iu.edu,
 * academicaudit.andrew.cmu.edu, <school>.stellic.com…), read the way its own
 * web page reads it.
 *
 * Stellic has an API, but only for the school: its tokens go to the
 * institution and it answers listed addresses only. A student has their own
 * page, so this does what the course sites do: the person signs in through
 * their school in Phaethon's sign-in window, the session that leaves is kept
 * in the keychain, and the calls the page makes are made with it.
 *
 * How the page talks to its server (from Stellic's own script, which any
 * visitor is served, and matching several open-source readers):
 * - every call is `https://<site>/<module>/<name>/`, most of them POSTs;
 * - with `X-Requested-With: XMLHttpRequest` and, on a POST, `X-CSRFToken` set
 *   to the `csrftoken` cookie;
 * - a POST's body is a form, or JSON sent under the form content type (the
 *   page's framework does that);
 * - every answer is JSON after the line `)]}',`;
 * - an answer that isn't means the session ended: the school's sign-in page
 *   came back instead.
 *
 * Only calls that read are made. Nothing here adds a course to a plan,
 * registers, or changes a setting.
 */

const PREFIX = ")]}'";

/** The page the sign-in window opens: the school's sign-in comes back to it. */
export function loginUrl(base: URL): URL {
  return new URL("app/home", base);
}

/**
 * Signed in once the window is back inside the app on the site itself, with
 * the session and the token its calls need.
 */
export function loginResult(base: URL, nav: LoginNav): Credential | null {
  if (nav.url.origin !== base.origin || !/^\/app(\/|$)/.test(nav.url.pathname)) return null;
  if (!cookie(nav.cookies, "sessionid")) return null;
  const csrf = fromCookies(nav.cookies);
  if (csrf === null) return null;
  return { cookies: nav.cookies, csrf };
}

export function door(site: DegreeSite): Door {
  return {
    base: site.base,
    loginUrl: loginUrl(site.base),
    loginResult: (nav) => loginResult(site.base, nav),
    loadFailed: "The sign-in page for your degree audit couldn’t load. Try signing in again.",
  };
}

// ---- Is this Stellic? ---------------------------------------------------------------

type Answer = { status: number; contentType: string; body: string };

async function ask(url: URL): Promise<Answer> {
  const res = await request(url, { connectTimeoutMs: 10_000, totalTimeoutMs: 20_000 });
  let body = "";
  try {
    body = (await res.bytes(8 * 1024)).subarray(0, 8 * 1024).toString("utf8");
  } catch {
    body = "";
  }
  return { status: res.status, contentType: res.header("content-type") ?? "", body };
}

/** The school-facing API says whose it is when it turns a stranger away. */
export function looksLikeHealth(a: Answer): boolean {
  return a.contentType.includes("json") && /stellic/i.test(a.body);
}

/** Its pages' pictures are served signed out, under a name of its own. */
export function looksLikeLogo(a: Answer): boolean {
  return a.status === 200 && a.contentType.startsWith("image/");
}

/**
 * Before the sign-in window opens: two signed-out requests that tell Stellic
 * from a typo or some other site. Every Stellic checked answers both.
 */
export async function probe(site: DegreeSite): Promise<void> {
  const host = site.base.hostname || "that address";
  let first: Answer;
  try {
    first = await ask(site.join("partnerapi/v1/health/"));
  } catch (e) {
    if (e instanceof HttpError && e.timeout) throw new Error(`${host} didn’t answer. Check the address, or try again in a moment.`);
    throw new Error(`Couldn’t reach ${host}. Check the address: it’s the one in your browser’s address bar when you open your degree audit.`);
  }
  if (looksLikeHealth(first)) return;
  try {
    if (looksLikeLogo(await ask(site.join("static/images/stellic_logo_navbar.png")))) return;
  } catch {
    // The first answer decides what to say.
  }
  if (first.status >= 500) throw new Error(`${host} is having trouble right now (it answered with an error). Try again later.`);
  throw new Error(`${host} doesn’t look like a Stellic site. Check the address: it’s the one in your browser’s address bar when you open your degree audit.`);
}

// ---- Calls --------------------------------------------------------------------------

export type Raw = Record<string, unknown>;

/** The JSON after the page's guard line. Anything else is a page, so the session has ended. */
export function parseAnswer(text: string): Raw {
  const trimmed = text.trimStart();
  const json = trimmed.startsWith(PREFIX) ? trimmed.slice(PREFIX.length).replace(/^,/, "") : trimmed;
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw LmsError.signedOut();
  }
  const o = asObject(value);
  if (!o) throw LmsError.other("Your degree audit sent something unexpected.");
  if (o.success === false) {
    const message = asObject(o.message);
    const said = asString(message?.text) ?? asString(o.message) ?? "";
    const detail = said.trim() ? said.trim().slice(0, 200) : "It didn’t say why.";
    if (message?.code === 403) throw LmsError.forbidden(`Your degree audit didn’t allow this: ${detail}`);
    throw LmsError.other(`Your degree audit couldn’t answer: ${detail}`);
  }
  return o;
}

type Body = { form: Record<string, string> } | { json: Record<string, unknown> };

/** One of the page's own calls. `path` is `module/name`. */
export async function call(s: Session<DegreeSite>, path: string, body: Body = { form: {} }): Promise<Raw> {
  const base = s.site.base;
  const text = await s.post(`${path}/`, {
    body: "form" in body ? new URLSearchParams(body.form).toString() : JSON.stringify(body.json),
    // What the page sends for both kinds of body.
    contentType: "application/x-www-form-urlencoded",
    headers: (c) => ({
      accept: "application/json, text/plain, */*",
      "x-requested-with": "XMLHttpRequest",
      origin: base.origin,
      referer: new URL("app/home", base).href,
      ...(c.csrf ? { "x-csrftoken": c.csrf } : {}),
    }),
    // The token belongs to the session: once that is gone the site says 403 to the token, not 401.
    forbiddenIsSignedOut: true,
  });
  return parseAnswer(text);
}

/** Everything read for one audit. A part that couldn't be read is absent, and `notes` says so. */
export type Payloads = { init: Raw; profile?: Raw; audit: Raw; transcript?: Raw; summary?: Raw; notes: string[] };

/** A part the audit can do without: absent with a note, unless the session ended or the read was stopped. */
async function optional(what: string, notes: string[], run: () => Promise<Raw>): Promise<Raw | undefined> {
  try {
    return await run();
  } catch (e) {
    if (isLmsError(e, "signedOut") || !isLmsError(e)) throw e;
    notes.push(`${what} couldn’t be read: ${e.message}`);
    return undefined;
  }
}

const planOf = (profile: Raw | undefined): string | number | undefined => {
  const id = profile?.default_plan_id ?? asObject(Array.isArray(profile?.plans) ? profile.plans[0] : undefined)?.id;
  return typeof id === "string" || typeof id === "number" ? id : undefined;
};

/** The signed-in person's username on the site, from the call the page starts with. */
export function usernameOf(init: Raw): string | null {
  const name = init.username ?? asObject(init.user)?.username;
  return typeof name === "string" && name.trim() ? name.trim() : null;
}

/**
 * Reads the signed-in student's audit: who they are, the requirement tree with
 * its progress, their courses by term, and the credit totals. Five calls, one
 * after another.
 */
export async function read(s: Session<DegreeSite>): Promise<Payloads> {
  const notes: string[] = [];
  const init = await call(s, "planner/getinitdata");
  const username = usernameOf(init);
  const profile = await optional("Your student profile", notes, () => call(s, "planner/getstudentprofile", { form: username ? { student_username: username } : {} }));
  const plan = planOf(profile);
  const audit = await call(s, "planner/getauditinfo", {
    json: { mainaudit: true, ...(plan !== undefined ? { plan_id: plan } : {}), official: true, req_tree: true, course_plan_info: true, student_info: true, placeholders_info: true, uids: [], isTemplate: false },
  });
  const transcript = await optional("Your courses by term", notes, () => call(s, "planner/getstudenttranscript", { json: { mainaudit: true } }));
  const summary = plan === undefined ? undefined : await optional("Your credit totals", notes, () => call(s, "planner/getcourseandunitssummary", { form: { plan_id: String(plan), official: "true" } }));
  return { init, profile, audit, transcript, summary, notes };
}
