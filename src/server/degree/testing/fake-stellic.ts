import { randomBytes } from "node:crypto";
import { bytes, html, redirect, serve, type FakeSite, type Reply, type Seen } from "../../lms/testing/fake-site.ts";
import { AUDIT, DENIED, INIT, PROFILE, SUMMARY, TRANSCRIPT } from "./sample.ts";

/**
 * Tests only: a fake Stellic that signs people in through a fake school login,
 * both plain http on this computer. It answers the page's own calls the way
 * Stellic does: only to its session cookie and the token that goes with it,
 * as JSON after the guard line.
 *
 * The school remembers the browser (`idp_session`), so a Stellic session that
 * ended comes back without the person until `expireSchool`.
 */

type Raw = Record<string, unknown>;

export type FakeStellic = {
  site: FakeSite;
  idp: FakeSite;
  /** End every Stellic session: its calls answer with the school's sign-in. */
  expire(): void;
  /** End the school's session too: its page asks for the password again. */
  expireSchool(): void;
  /** What each call answers; change one to change what the next read sees. */
  answers: { init: Raw; profile: Raw; audit: Raw; transcript: Raw; summary: Raw };
  /** Calls that answer "Permission Denied." */
  denied: Set<string>;
  /** Who the next sign-in is for. */
  username: string;
  /** How many times Stellic handed out a session. */
  signIns: number;
  /** The page calls made, as `name` and the body sent. */
  calls: { name: string; body: string; contentType: string }[];
  close(): Promise<void>;
};

const cookieOf = (req: Seen, name: string): string | undefined =>
  (req.cookie ?? "")
    .split(";")
    .map((p) => p.trim())
    .find((p) => p.startsWith(`${name}=`))
    ?.slice(name.length + 1);

const page = (title: string, body: string): Reply => html(`<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`);
const guarded = (body: unknown): Reply => ({ status: 200, ctype: "application/json", body: `)]}',\n${JSON.stringify(body)}` });

/**
 * A school may put its own single sign-on in front of the whole site: the
 * session is then the school's cookie, and the person lands where the school
 * sends them.
 */
export type FakeSchool = { sessionCookie?: string; landing?: string };

export async function serveStellic(school: FakeSchool = {}): Promise<FakeStellic> {
  const sessionCookie = school.sessionCookie ?? "sessionid";
  const landing = school.landing ?? "/app/home";
  const token = () => randomBytes(8).toString("hex");
  /** Stellic session → its token and whose it is. */
  const sessions = new Map<string, { csrf: string; username: string }>();
  const schoolSessions = new Set<string>();
  const tickets = new Map<string, string>();

  const fake: FakeStellic = {
    site: undefined as unknown as FakeSite,
    idp: undefined as unknown as FakeSite,
    expire: () => sessions.clear(),
    expireSchool: () => schoolSessions.clear(),
    answers: structuredClone({ init: INIT, profile: PROFILE, audit: AUDIT, transcript: TRANSCRIPT, summary: SUMMARY }),
    denied: new Set(),
    username: "jstudent",
    signIns: 0,
    calls: [],
    close: async () => {
      await fake.site.close();
      await fake.idp.close();
    },
  };

  fake.idp = await serve((target, req) => {
    const u = new URL(target, "http://idp");
    if (u.pathname !== "/login") return { status: 404, ctype: "text/plain", body: "no" };
    const back = (session?: string): Reply => {
      const ticket = token();
      tickets.set(ticket, fake.username);
      const to = `${fake.site.base}/sso/return?ticket=${ticket}`;
      return { ...redirect(to), headers: { location: to, ...(session ? { "set-cookie": `idp_session=${session}; Path=/; HttpOnly` } : {}) } };
    };
    const known = cookieOf(req, "idp_session");
    if (req.method === "POST") {
      const form = new URLSearchParams(req.body);
      if (form.get("password") !== "correct horse") return page("Sign in", `<form action="/login" method="post"><input name="username"><input name="password" type="password"><button id="login-button">Log in</button><p>Wrong password</p></form>`);
      const session = token();
      schoolSessions.add(session);
      return back(session);
    }
    if (known && schoolSessions.has(known)) return back();
    return page("Sign in", `<form action="/login" method="post"><input name="username"><input name="password" type="password"><button id="login-button">Log in</button></form>`);
  });

  const signedIn = (req: Seen) => {
    const id = cookieOf(req, sessionCookie);
    return id ? sessions.get(id) : undefined;
  };

  fake.site = await serve((target, req) => {
    const u = new URL(target, "http://stellic");
    if (u.pathname === "/partnerapi/v1/health/") return { status: 403, ctype: "application/json", body: JSON.stringify({ detail: "Authentication credentials were not provided. Contact your Stellic representative." }) };
    if (u.pathname === "/static/images/stellic_logo_navbar.png") return bytes("image/png", Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    if (u.pathname === "/sso/return") {
      const username = tickets.get(u.searchParams.get("ticket") ?? "");
      if (!username) return { status: 403, ctype: "text/plain", body: "bad ticket" };
      tickets.delete(u.searchParams.get("ticket")!);
      const id = token();
      const csrf = token();
      sessions.set(id, { csrf, username });
      fake.signIns++;
      return { ...redirect(landing), headers: { location: landing, "set-cookie": [`${sessionCookie}=${id}; Path=/; HttpOnly`, `csrftoken=${csrf}; Path=/`] } };
    }
    if (u.pathname.startsWith("/app") || u.pathname === landing) {
      if (!signedIn(req)) return redirect(`${fake.idp.base}/login`);
      return page("Stellic", `<div id="app">Degree audit</div>`);
    }
    const called = /^\/planner\/([a-z]+)\/$/.exec(u.pathname)?.[1];
    if (called) {
      // Only reads are known here: anything else a test would see as a 404.
      const session = signedIn(req);
      // A session that ended: the school's sign-in, as a redirect.
      if (!session) return redirect(`${fake.idp.base}/login`);
      if (req.method !== "POST") return { status: 405, ctype: "text/plain", body: "POST only" };
      if (req.headers["x-csrftoken"] !== session.csrf || req.headers["x-requested-with"] !== "XMLHttpRequest") return { status: 403, ctype: "text/html", body: "<h1>403 Forbidden</h1><p>CSRF verification failed.</p>" };
      fake.calls.push({ name: called, body: req.body, contentType: String(req.headers["content-type"] ?? "") });
      if (fake.denied.has(called)) return guarded(DENIED);
      switch (called) {
        case "getinitdata":
          return guarded({ ...fake.answers.init, username: session.username });
        case "getstudentprofile":
          return guarded(fake.answers.profile);
        case "getauditinfo":
          return guarded(fake.answers.audit);
        case "getstudenttranscript":
          return guarded(fake.answers.transcript);
        case "getcourseandunitssummary":
          return guarded(fake.answers.summary);
      }
    }
    return { status: 404, ctype: "text/html", body: "<h1>Not Found</h1>" };
  });

  return fake;
}
