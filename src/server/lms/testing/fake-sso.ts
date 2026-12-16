import { randomBytes } from "node:crypto";
import { html, json, redirect, serve, type FakeSite, type Reply, type Seen } from "./fake-site.ts";

/**
 * Tests only: a fake Canvas that signs people in through a fake school login
 * (CAS-shaped: Canvas sends the browser to the school, the school sends it
 * back with a ticket). Both are plain http on this computer; nothing here
 * talks to a real school.
 *
 * The school remembers the browser with a cookie that has no expiry
 * (`idp_session`), as real ones do, and a device with `duo_remember`. Tests
 * end either side's session, turn on a Duo step, a consent page, or a page
 * that never answers, and count how often each side was asked.
 */

export type FakeSso = {
  canvas: FakeSite;
  idp: FakeSite;
  /** The Canvas sessions that still work. */
  canvasSessions: Set<string>;
  /** End every Canvas session: the next request is answered as signed out. */
  expireCanvas(): void;
  /** End the school's session too: its login page asks for the password again. */
  expireIdp(): void;
  /** After the password the school shows a Duo prompt, unless the device is remembered. */
  duo: boolean;
  /** The school shows a page with a button before sending the browser back. */
  consent: boolean;
  /** The school's login page never answers. */
  hang: boolean;
  /** Hold a remembered login until the UI has shown its pending state. */
  beforeReturn?: Promise<void>;
  /** Canvas says who is signed in, then answers every other API request as signed out. */
  alwaysSignedOut: boolean;
  /** Who Canvas says is signed in. */
  userId: number;
  /** How many times Canvas handed out a new session. */
  signIns: number;
  /** How many times the school's password form was posted. */
  passwords: number;
  close(): Promise<void>;
};

const cookieOf = (req: Seen, name: string): string | undefined =>
  (req.cookie ?? "")
    .split(";")
    .map((p) => p.trim())
    .find((p) => p.startsWith(`${name}=`))
    ?.slice(name.length + 1);

const page = (title: string, body: string): Reply => html(`<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`);

export async function serveSso(): Promise<FakeSso> {
  const idpSessions = new Set<string>();
  const remembered = new Set<string>();
  const tickets = new Set<string>();
  const canvasSessions = new Set<string>();
  const token = () => randomBytes(8).toString("hex");
  const never = new Promise<Reply>(() => {});

  let canvas!: FakeSite;
  const sso: FakeSso = {
    canvas: undefined as unknown as FakeSite,
    idp: undefined as unknown as FakeSite,
    canvasSessions,
    expireCanvas: () => canvasSessions.clear(),
    expireIdp: () => {
      idpSessions.clear();
      remembered.clear();
    },
    duo: false,
    consent: false,
    hang: false,
    alwaysSignedOut: false,
    userId: 42,
    signIns: 0,
    passwords: 0,
    close: async () => {
      await sso.canvas.close();
      await sso.idp.close();
    },
  };

  const back = (service: string): Reply => {
    const t = token();
    tickets.add(t);
    return redirect(`${service}?ticket=${t}`);
  };

  const idp = await serve((target, req) => {
    const url = new URL(target, "http://idp");
    const service = url.searchParams.get("service") ?? `${canvas.base}/login/cas`;
    const signedIn = idpSessions.has(cookieOf(req, "idp_session") ?? "");
    const deviceKnown = remembered.has(cookieOf(req, "duo_remember") ?? "");
    const q = `service=${encodeURIComponent(service)}`;
    switch (url.pathname) {
      case "/cas/login": {
        if (sso.hang) return never;
        if (req.method === "POST") {
          sso.passwords++;
          const form = new URLSearchParams(req.body);
          if (form.get("password") !== "correct horse") return page("School login", `<p>Wrong password.</p>`);
          const s = token();
          idpSessions.add(s);
          // No Expires or Max-Age: a cookie for this browser session, as schools set it.
          return { ...redirect(`/cas/login?${q}`), headers: { location: `/cas/login?${q}`, "set-cookie": `idp_session=${s}; Path=/; HttpOnly` } };
        }
        if (!signedIn) {
          return page(
            "School login",
            `<form method="post" action="/cas/login?${q}"><input name="username" id="username"><input type="password" name="password" id="password"><button type="submit" id="login-button">Log in</button></form>`,
          );
        }
        if (sso.duo && !deviceKnown) {
          return page(
            "Duo",
            `<iframe id="duo_iframe" src="about:blank"></iframe><form method="post" action="/duo/approve?${q}"><label><input type="checkbox" name="remember" value="1" id="remember" checked>Remember me</label><button type="submit" id="approve">Approve</button></form>`,
          );
        }
        if (sso.consent) return page("Before you continue", `<p>Canvas wants to know who you are.</p><a id="continue" href="/cas/continue?${q}">Continue</a>`);
        if (sso.beforeReturn) return sso.beforeReturn.then(() => back(service));
        return back(service);
      }
      case "/duo/approve": {
        if (!signedIn) return redirect(`/cas/login?${q}`);
        const d = token();
        remembered.add(d);
        const b = back(service);
        return { ...b, headers: { ...b.headers, "set-cookie": `duo_remember=${d}; Path=/; HttpOnly; Max-Age=2592000` } };
      }
      case "/cas/continue":
        return signedIn ? back(service) : redirect(`/cas/login?${q}`);
      default:
        return { status: 404, ctype: "text/plain", body: "no" };
    }
  });
  // The school is on another host than Canvas ("localhost", not 127.0.0.1), so each keeps its own cookies.
  idp.base = idp.base.replace("127.0.0.1", "localhost");

  canvas = await serve((target, req): Reply => {
    const url = new URL(target, "http://canvas");
    const session = cookieOf(req, "_normandy_session") ?? "";
    const signedIn = canvasSessions.has(session);
    const meta = { "x-canvas-meta": "o=users;" };
    if (url.pathname.startsWith("/api/")) {
      if (!signedIn || (sso.alwaysSignedOut && url.pathname !== "/api/v1/users/self")) return { status: 401, ctype: "application/json", headers: meta, body: '{"status":"unauthenticated","errors":[{"message":"user authorization required"}]}' };
      switch (url.pathname) {
        case "/api/v1/users/self":
          return { ...json({ id: sso.userId, name: "Test Student" }), headers: meta };
        case "/api/v1/courses":
          return json([{ id: 101, name: "Algorithms", course_code: "CSCI-B 403", enrollments: [{ type: "student" }] }]);
        case "/api/v1/courses/101":
          return json({ id: 101, name: "Algorithms", syllabus_body: "<p>Syllabus</p>" });
        case "/api/v1/courses/101/modules":
        case "/api/v1/courses/101/pages":
        case "/api/v1/courses/101/assignments":
        case "/api/v1/courses/101/discussion_topics":
        case "/api/v1/courses/101/files":
          return json([]);
        default:
          return { status: 404, ctype: "application/json", body: '{"errors":[{"message":"not found"}]}' };
      }
    }
    switch (url.pathname) {
      case "/login":
        return redirect(`${idp.base}/cas/login?service=${encodeURIComponent(`${canvas.base}/login/cas`)}`);
      case "/login/cas": {
        const t = url.searchParams.get("ticket") ?? "";
        if (!tickets.delete(t)) return redirect("/login");
        const s = token();
        canvasSessions.add(s);
        sso.signIns++;
        return { ...redirect("/"), headers: { location: "/", "set-cookie": [`_normandy_session=${s}; Path=/; HttpOnly`, `_csrf_token=${token()}; Path=/`] } };
      }
      case "/":
        return signedIn ? page("Dashboard", "<h1>Dashboard</h1>") : redirect("/login");
      default:
        return { status: 404, ctype: "text/plain", body: "no" };
    }
  });

  sso.canvas = canvas;
  sso.idp = idp;
  return sso;
}
