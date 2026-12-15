import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { allowLoopbackForTests, Session } from "../session.ts";
import { assertReadOnlyWithSession, html, json, redirect, serve, status, type FakeSite, type Reply, type Route } from "../testing/fake-site.ts";
import { GRADES_HIDDEN, LmsError, Site, summaryIsEmpty, type Cookie } from "../types.ts";
import { canvas, canvasInternals, setForbiddenRetryDelaysForTests } from "./canvas.ts";

const FIX = path.join(import.meta.dirname, "fixtures", "canvas");
const fixture = (name: string, base: string) => fs.readFileSync(path.join(FIX, `${name}.json`), "utf8").replaceAll("{BASE}", base);

const UNAUTHORIZED = '{"status":"unauthorized","errors":[{"message":"user not authorized to perform that action"}]}';
const UNAUTHENTICATED = '{"status":"unauthenticated","errors":[{"message":"user authorization required"}]}';
const reply = (code: number, body: string): Reply => ({ status: code, ctype: "application/json; charset=utf-8", body });

const sites: FakeSite[] = [];
async function fake(route: (u: URL, base: string, target: string) => Reply): Promise<FakeSite> {
  let base = "";
  const r: Route = (target) => route(new URL(base + target), base, target);
  const f = await serve(r);
  base = f.base;
  sites.push(f);
  return f;
}
afterEach(async () => {
  for (const f of sites.splice(0)) await f.close();
  allowLoopbackForTests(false);
});
beforeAll(() => setForbiddenRetryDelaysForTests([1, 1, 1]));

function session(base: string, cookies: Cookie[] = [{ name: "_normandy_session", value: "sess123" }, { name: "log_session_id", value: "abc" }]): Session {
  return new Session(Site.forTest("canvas", base), { cookies, csrf: "tok+en==" });
}
const q = (u: URL, k: string) => u.searchParams.getAll(k);
const errKind = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e instanceof LmsError ? e.kind : String(e);
  }
  return "ok";
};

describe("canvas sign-in", () => {
  it("login url is the site's login page", () => {
    expect(canvas.loginUrl(new URL("https://school.instructure.com")).href).toBe("https://school.instructure.com/login");
  });

  it("signed in only back on the site past login with a session", () => {
    const base = new URL("https://school.instructure.com");
    const cookies = [
      { name: "_normandy_session", value: "s3ss" },
      { name: "log_session_id", value: "f00" },
      { name: "_csrf_token", value: "abc%2Bdef%2F%3D%3D" },
    ];
    const at = (u: string, c: Cookie[]) => canvas.loginResult(base, { url: new URL(u), cookies: c });
    expect(at("https://school.instructure.com/login/canvas", cookies)).toBeNull();
    expect(at("https://school.instructure.com/login/saml", cookies)).toBeNull();
    expect(at("https://idp.example.edu/idp/profile/SAML2/Redirect/SSO", cookies)).toBeNull();
    expect(at("http://school.instructure.com/", cookies)).toBeNull();
    expect(at("https://school.instructure.com:8443/", cookies)).toBeNull();
    expect(at("https://school.instructure.com/", cookies.slice(1))).toBeNull();
    const cred = at("https://school.instructure.com/?login_success=1", cookies)!;
    expect(cred.cookies).toEqual(cookies);
    expect(cred.csrf).toBe("abc+def/==");
    const old = at("https://school.instructure.com/courses", [{ name: "canvas_session", value: "x" }])!;
    expect(old.csrf).toBeNull();
  });
});

describe("canvas courses and content", () => {
  it("courses across pages with the json guard", async () => {
    const f = await fake((u, b) => {
      if (u.pathname !== "/api/v1/courses") return reply(404, "{}");
      if (q(u, "enrollment_state")[0] === "completed") return json(fixture("courses_completed", b));
      if (q(u, "page")[0] === "2") return json(fixture("courses_active_2", b));
      const r = json(`while(1);${fixture("courses_active_1", b)}`);
      r.headers = {
        Link: `<${b}/api/v1/courses?enrollment_state=active&include%5B%5D=term&page=1&per_page=100>; rel="current",<${b}/api/v1/courses?enrollment_state=active&include%5B%5D=term&page=2&per_page=100>; rel="next",<${b}/api/v1/courses?enrollment_state=active&include%5B%5D=term&page=1&per_page=100>; rel="first"`,
      };
      return r;
    });
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-15T12:00:00Z"));
    const list = await canvas.courses(session(f.base)).finally(() => clock.mockRestore());
    expect(list.map((c) => [c.id, c.name, c.code ?? null, c.term ?? null, c.current])).toEqual([
      ["1001", "Data Structures", "C343", "Fall 2026", true],
      ["1002", "Calculus II", "MATH201", "Fall 2026", true],
      ["1003", "Intro to Ethics", "P100", "Spring 2020", false],
      ["1005", "Research Seminar", null, null, false],
      ["900", "Introduction to Programming", "CS101", "Spring 2026", false],
    ]);
    expect(f.log.length).toBe(3);
    for (const s of f.log) {
      expect(s.method).toBe("GET");
      expect(s.cookie).toBe("_normandy_session=sess123; log_session_id=abc");
      expect(s.headers.authorization).toBeUndefined();
    }
  });

  it("an ended session is signed out", async () => {
    let f = await fake(() => reply(401, UNAUTHENTICATED));
    expect(await errKind(canvas.courses(session(f.base)))).toBe("signedOut");
    f = await fake((u) => (u.pathname.startsWith("/login") ? html("<form>Sign in</form>") : redirect("/login")));
    expect(await errKind(canvas.courses(session(f.base)))).toBe("signedOut");
    expect(await errKind(canvas.content(session(f.base), "1001"))).toBe("signedOut");
    f = await fake((u, b) => (u.pathname === "/api/v1/courses/1001" ? json(fixture("course", b)) : reply(401, UNAUTHENTICATED)));
    expect(await errKind(canvas.content(session(f.base), "1001"))).toBe("signedOut");
  });

  it("a course with its files, pages and modules", async () => {
    const f = await fake((u, b) => {
      switch (u.pathname) {
        case "/api/v1/users/self":
          return json('{"id":42,"name":"Sam Student"}');
        case "/api/v1/courses/1001":
          return json(fixture("course", b));
        case "/api/v1/courses/1001/tabs":
          return json(`while(1);${fixture("tabs", b)}`);
        case "/api/v1/courses/1001/folders":
          return json(fixture("folders", b));
        case "/api/v1/courses/1001/files":
          return json(fixture("files", b));
        case "/api/v1/courses/1001/files/5009":
          return json(fixture("file_5009", b));
        case "/files/5009/download":
          return { status: 200, ctype: "application/pdf", body: "%PDF-1.4" };
        case "/api/v1/courses/1001/pages/reading-guide":
          return json(fixture("page_reading_guide", b));
        case "/api/v1/courses/1001/assignments":
          return json(fixture("assignments", b));
        case "/api/v1/courses/1001/assignments/7003":
          return reply(401, UNAUTHORIZED);
        case "/api/v1/courses/1001/discussion_topics":
          return q(u, "only_announcements")[0] === "true" ? json(fixture("announcements", b)) : reply(404, "{}");
        case "/api/v1/courses/1001/modules":
          return json(fixture("modules", b));
        case "/api/v1/courses/1001/modules/2/items":
          return json(fixture("module_2_items", b));
        default:
          return reply(404, '{"errors":[{"message":"The specified resource does not exist."}]}');
      }
    });
    const base = f.base;
    const c = await canvas.content(session(base), "1001");
    const at = (p: string) => new URL(base + p).href;

    expect(c.syllabus).toContain('href="https://open.example.org/books/ods-java.pdf"');
    expect(c.syllabus).toContain(`href="${base}/courses/1001/files/5003?verifier=Zx9&amp;wrap=1"`);

    expect(c.files.map((x) => [x.name, x.folder, x.mime])).toEqual([
      ["Lecture 1 - Arrays.pdf", "Lectures/Week 1", "application/pdf"],
      ["schedule.pdf", null, "application/pdf"],
      ["Chapter 1 notes.pdf", "Lectures", "application/pdf"],
    ]);
    const schedule = c.files[1];
    expect(schedule.url.href).toBe(at("/files/5003/download?download_frd=1&verifier=Sc3"));
    expect(schedule.size).toBe(48213);
    const aliases = schedule.aliases.map((a) => a.href);
    for (const alias of ["/courses/1001/files/5003", "/courses/1001/files/5003/download", "/files/5003", "/api/v1/courses/1001/files/5003", "/courses/1001/files/5003/file_preview?annotate=0"]) {
      expect(aliases).toContain(at(alias));
    }
    expect(c.files.every((x) => x.url.href.startsWith(base))).toBe(true);
    // Hidden from the Files browser (`hidden_for_user`) but not locked: imported
    // through the syllabus link, downloaded with exactly the verifier Canvas gave.
    const notes = c.files[2];
    expect(notes.url.href).toBe(at("/files/5009/download?download_frd=1&verifier=Ch1"));
    const got = await session(base).get(notes.url);
    got.discard();
    expect(f.log.at(-1)?.target).toBe("/files/5009/download?download_frd=1&verifier=Ch1");

    expect(c.pages.length).toBe(1);
    expect(c.pages[0].title).toBe("Reading guide");
    expect(c.pages[0].url?.href).toBe(at("/courses/1001/pages/reading-guide"));
    expect(c.pages[0].html).toContain("Read chapter 1");

    expect(c.assignments.map((a) => [a.title, a.due, a.points])).toEqual([
      ["Homework 1", "2026-10-20T03:59:00Z", 10],
      ["Homework 2", null, 10],
    ]);
    expect(c.assignments[0].html).toContain("dynamic array");
    expect(c.assignments[0].url?.href).toBe(at("/courses/1001/assignments/7001"));

    expect(c.announcements.length).toBe(1);
    expect(c.announcements[0].title).toBe("Office hours moved");
    expect(c.announcements[0].posted).toBe("2026-09-02T15:00:00Z");

    expect(c.modules.map((m) => [m.name, m.items])).toEqual([
      ["Week 1: Arrays", ["Lecture 1 - Arrays.pdf", "Reading guide", "Homework 1", "Visualgo", "Connect homework"]],
      ["Week 2: Lists", ["Homework 2", "Quiz 1", "Bonus project"]],
    ]);
    expect(c.links.map((l) => [l.title, l.url.href])).toEqual([
      ["Visualgo", "https://visualgo.net/en/list"],
      ["Connect homework", "https://connect.mheducation.com/lti"],
    ]);
    expect(c.skipped).toEqual([
      "McGraw Hill Connect: an outside tool, open it on the course site",
      "File “Midterm key.pdf”: locked for now",
      "Pages: hidden in this course",
      "Assignment “Bonus project”: not open to you in this course",
    ]);
    expect(f.log.some((s) => s.target.startsWith("/api/v1/courses/1001/pages?"))).toBe(false);
    expect(f.log.every((s) => s.method === "GET" && s.cookie?.includes("_normandy_session=sess123"))).toBe(true);
  });

  it("imports link-only files from published module pages without treating hidden as locked", async () => {
    const f = await fake((u, b) => {
      switch (u.pathname) {
        case "/api/v1/courses/1001": return json({ syllabus_body: "" });
        case "/api/v1/courses/1001/tabs": return json([{ id: "modules" }, { id: "files", hidden: true }, { id: "pages", hidden: true }]);
        case "/api/v1/courses/1001/folders": return json([]);
        case "/api/v1/courses/1001/modules": return json([{ name: "Week 1", items: [{ type: "Page", page_url: "readings", title: "Readings" }] }]);
        case "/api/v1/courses/1001/pages/readings": return json({
          title: "Readings", body: [1, 2, 3].map((id) => `<a href="/courses/1001/files/${id}">Reading ${id}</a>`).join(""),
        });
        default: {
          const id = Number(u.pathname.match(/^\/api\/v1\/courses\/1001\/files\/(\d+)$/)?.[1]);
          if (!id) return status(404);
          return json({
            id, display_name: `reading${id}.pdf`, hidden: true, hidden_for_user: true,
            locked_for_user: id === 2, url: id === 3 ? "" : `${b}/files/${id}/download?download_frd=1&verifier=link-access`,
          });
        }
      }
    });
    const c = await canvas.content(session(f.base), "1001");
    expect(c.files.map((x) => x.name)).toEqual(["reading1.pdf"]);
    expect(c.files[0].url.searchParams.get("verifier")).toBe("link-access");
    expect(c.skipped).toContain("File “reading2.pdf”: locked for now");
    expect(c.skipped).toContain("File “reading3.pdf”: locked for now");
    expect(c.skipped).not.toContain("File “reading1.pdf”: locked for now");
    expect(f.log.every((r) => r.method === "GET")).toBe(true);
  });

  it("never leaves the site", async () => {
    const other = await fake(() => json("[]"));
    const f = await fake((u) => {
      if (u.pathname === "/api/v1/courses") {
        const r = json("[]");
        r.headers = { Link: `<${other.base}/api/v1/courses?page=2>; rel="next"` };
        return r;
      }
      return { status: 302, ctype: "text/plain", headers: { location: `${other.base}/stolen` }, body: "" };
    });
    const s = session(f.base);
    const e = await canvas.courses(s).catch((x) => x);
    expect(e).toBeInstanceOf(LmsError);
    expect((e as LmsError).kind).toBe("other");
    expect(other.log.length).toBe(0);
    allowLoopbackForTests(true);
    const res = await s.get(new URL(`${f.base}/files/1/download`)).catch(() => null);
    res?.discard();
    expect(other.log.length).toBe(1);
    expect(other.log.every((h) => h.cookie === undefined)).toBe(true);
  });

  it("discovers files through the home page and nested published pages when Pages is hidden", async () => {
    const f = await fake((u, b) => {
      switch (u.pathname) {
        case "/api/v1/users/self": return json({ id: 42 });
        case "/api/v1/courses/1001": return json({});
        case "/api/v1/courses/1001/tabs": return json([{ id: "pages", hidden: true }]);
        case "/api/v1/courses/1001/folders": return json([]);
        case "/api/v1/courses/1001/front_page": return json({ url: "home", title: "Home", body: `<A HREF = "/courses/1001/pages/week-1">Week 1</A><a href="${b}/courses/2002/pages/private">Other course</a><a href="https://other.example/courses/1001/pages/private">Other site</a>` });
        case "/api/v1/courses/1001/pages/week-1": return json({ title: "Week 1", body: '<a href="week-2">Week 2</a><a href="/courses/1001/pages/locked">Locked</a>' });
        case "/api/v1/courses/1001/pages/week-2": return json({ title: "Week 2", body: '<a href="/courses/1001/pages/home">Home</a><a href="/courses/1001/pages/locked">Locked again</a><a HREF = /courses/1001/files/7/download>Notes</a><img SRC="/files/8/preview">' });
        case "/api/v1/courses/1001/pages/locked": return reply(403, UNAUTHORIZED);
        case "/api/v1/courses/1001/files/7": return json({ id: 7, display_name: "notes.pdf", hidden_for_user: true, locked_for_user: false, url: `${b}/files/7/download` });
        case "/api/v1/files/8": return json({ id: 8, display_name: "diagram.png", url: `${b}/files/8/download` });
        default: return status(404);
      }
    });
    const c = await canvas.content(session(f.base), "1001");
    expect(c.pages.map((p) => p.title)).toEqual(["Home", "Week 1", "Week 2"]);
    expect(c.files.map((x) => x.name)).toEqual(["notes.pdf", "diagram.png"]);
    expect(c.skipped).toContain("Page “locked”: not open to you in this course");
    expect(f.log.filter((r) => r.target === "/api/v1/courses/1001/pages/locked")).toHaveLength(1);
    expect(f.log.some((r) => r.target.includes("/pages/home") || r.target.includes("private"))).toBe(false);
    expect(f.log.every((r) => r.method === "GET")).toBe(true);
  });

  it("course ids are numbers", async () => {
    const s = session("http://127.0.0.1:9");
    expect(await errKind(canvas.content(s, "../users/self"))).toBe("notFound");
    expect(await errKind(canvas.content(s, ""))).toBe("notFound");
  });

  it("imports a reachable home page even when the visible Pages list is refused", async () => {
    const f = await fake((u, b) => {
      switch (u.pathname) {
        case "/api/v1/courses/1001": return json({});
        case "/api/v1/courses/1001/tabs": return json([{ id: "pages" }]);
        case "/api/v1/courses/1001/folders": return json([]);
        case "/api/v1/courses/1001/pages": return reply(403, UNAUTHORIZED);
        case "/api/v1/courses/1001/front_page": return json({ url: "home", title: "Home", body: '<a href="/courses/1001/files/7">Slides</a>' });
        case "/api/v1/courses/1001/files/7": return json({ id: 7, display_name: "slides.pdf", url: `${b}/files/7/download` });
        default: return status(404);
      }
    });
    const c = await canvas.content(session(f.base), "1001");
    expect(c.pages.map((p) => p.title)).toEqual(["Home"]);
    expect(c.files.map((f) => f.name)).toEqual(["slides.pdf"]);
  });

  it("discovers same-course files and pages added to modules as URL links", async () => {
    const f = await fake((u, b) => {
      switch (u.pathname) {
        case "/api/v1/courses/1001": return json({});
        case "/api/v1/courses/1001/tabs": return json([{ id: "modules" }]);
        case "/api/v1/courses/1001/folders": return json([]);
        case "/api/v1/courses/1001/modules": return json([{ name: "Week 1", items: [
          { type: "ExternalUrl", title: "Slides", external_url: `${b}/courses/1001/files/7` },
          { type: "ExternalUrl", title: "Readings", external_url: `${b}/courses/1001/pages/week-1` },
          { type: "ExternalUrl", title: "Other course", external_url: `${b}/courses/2002/pages/private` },
          { type: "ExternalUrl", title: "Publisher", external_url: "https://publisher.example/files/9" },
        ] }]);
        case "/api/v1/courses/1001/pages/week-1": return json({ title: "Readings", body: '<a href="/courses/1001/files/8">Notes</a>' });
        case "/api/v1/courses/1001/files/7": return json({ id: 7, display_name: "slides.pdf", url: `${b}/files/7/download` });
        case "/api/v1/courses/1001/files/8": return json({ id: 8, display_name: "notes.pdf", url: `${b}/files/8/download` });
        default: return status(404);
      }
    });
    const c = await canvas.content(session(f.base), "1001");
    expect(c.pages.map((p) => p.title)).toEqual(["Readings"]);
    expect(c.files.map((f) => f.name).sort()).toEqual(["notes.pdf", "slides.pdf"]);
    expect(c.links.some((l) => l.title === "Publisher")).toBe(true);
    expect(f.log.some((r) => r.target.includes("private"))).toBe(false);
  });

  it("imports files attached to announcements and discussions, and linked from quizzes and module items", async () => {
    const fileApi = (id: number, name: string, extra: Record<string, unknown> = {}) => (b: string) =>
      json({ id, display_name: name, "content-type": "application/pdf", url: `${b}/files/${id}/download?download_frd=1&verifier=api${id}`, ...extra });
    const fileRoutes: Record<string, (b: string) => Reply> = {
      "/api/v1/courses/1001/files/40": fileApi(40, "Unit3_Review_Problems.pdf", { hidden: true, hidden_for_user: true, locked_for_user: false }),
      "/api/v1/courses/1001/files/43": fileApi(43, "seating chart.pdf"),
      "/api/v1/courses/1001/files/50": fileApi(50, "Problem_set_9.pdf", { hidden_for_user: true, locked_for_user: false }),
      "/api/v1/files/52": fileApi(52, "z-table.pdf"),
    };
    const f = await fake((u, b) => {
      if (fileRoutes[u.pathname]) return fileRoutes[u.pathname](b);
      switch (u.pathname) {
        case "/api/v1/users/self": return json({ id: 42 });
        case "/api/v1/courses/1001": return json({});
        case "/api/v1/courses/1001/tabs": return json([{ id: "announcements" }, { id: "discussions" }, { id: "quizzes" }, { id: "modules" }, { id: "files", hidden: true }, { id: "pages", hidden: true }, { id: "assignments", hidden: true }]);
        case "/api/v1/courses/1001/folders": return json([]);
        case "/api/v1/courses/1001/discussion_topics":
          return json(fixture(q(u, "only_announcements")[0] === "true" ? "announcements_attachments" : "discussion_topics", b));
        case "/api/v1/courses/1001/discussion_topics/61": return json(fixture("discussion_topic_61", b));
        case "/api/v1/courses/1001/quizzes": return json(fixture("quizzes", b));
        case "/api/v1/courses/1001/quizzes/10": return reply(403, UNAUTHORIZED);
        case "/api/v1/courses/1001/modules": return json([{ name: "Unit 3 test", items: [
          { type: "Discussion", content_id: 61, title: "Study group" },
          { type: "Discussion", content_id: 60, title: "Unit 3 test questions" },
          { type: "Quiz", content_id: 9, title: "Unit 3 test practice" },
          { type: "Quiz", content_id: 10, title: "Closed quiz" },
          { type: "File", content_id: 41, title: "Problem set 10" },
        ] }]);
        default: return status(404);
      }
    });
    const base = f.base;
    const c = await canvas.content(session(base), "1001");
    const byName = new Map(c.files.map((x) => [x.name, x.url.href]));
    expect([...byName.keys()].sort()).toEqual([
      "Problem set 10.pdf", // announcement attachment, hidden_for_user but downloadable
      "Problem set 8.pdf", // discussion attachment
      "Problem_set_9.pdf", // discussion body link
      "Unit3_Review_Problems.pdf", // announcement body link
      "Unit3_formula_sheet.pdf", // attachment on a discussion reached through a module item
      "seating chart.pdf", // attachment without its own url, fetched by id
      "z-table.pdf", // quiz description link
    ]);
    // Attachment urls are used exactly as Canvas gave them, verifier included.
    expect(byName.get("Problem set 10.pdf")).toBe(`${base}/files/41/download?download_frd=1&verifier=att41`);
    expect(byName.get("Problem set 8.pdf")).toBe(`${base}/files/51/download?download_frd=1&verifier=att51`);
    expect(byName.get("Unit3_formula_sheet.pdf")).toBe(`${base}/files/53/download?download_frd=1&verifier=att53`);
    expect(byName.get("Unit3_Review_Problems.pdf")).toBe(`${base}/files/40/download?download_frd=1&verifier=api40`);
    expect(c.modules[0].items).toContain("Problem set 10.pdf");
    // A locked attachment is skipped once, even though a discussion links it again.
    const locked = c.skipped.filter((x) => x.includes("Unit 3 test answers.pdf"));
    expect(locked).toHaveLength(1);
    expect(locked[0]).toMatch(/^File “Unit 3 test answers\.pdf” \(from (announcement|discussion)[^)]*\): locked for now$/);
    // Attachments say where they were found, so the course's files can show it.
    expect(c.files.find((x) => x.name === "Problem set 10.pdf")?.from).toMatch(/^Announcement/);
    expect(c.files.find((x) => x.name === "Problem set 8.pdf")?.from).toMatch(/^Discussion/);
    expect(c.files.find((x) => x.name === "z-table.pdf")?.from).toBeUndefined();
    // Discussions and quizzes are read only for their files: a closed one isn't reported.
    expect(c.skipped.some((x) => x.includes("Closed quiz") || x.includes("Quiz"))).toBe(false);
    const hits = (p: string) => f.log.filter((r) => r.target.split("?")[0] === p).length;
    for (const known of ["/api/v1/courses/1001/files/41", "/api/v1/courses/1001/files/42", "/api/v1/courses/1001/files/51", "/api/v1/courses/1001/files/53"]) expect(hits(known)).toBe(0);
    expect(hits("/api/v1/courses/1001/discussion_topics/60")).toBe(0);
    expect(hits("/api/v1/courses/1001/quizzes/9")).toBe(0);
    expect(hits("/api/v1/courses/1001/quizzes/10")).toBe(1);
    expect(hits("/api/v1/courses/1001/files/43")).toBe(1);
    expect(f.log.every((r) => r.method === "GET")).toBe(true);
  });

  it("reads discussions and quizzes linked from modules even when their tabs are hidden", async () => {
    const f = await fake((u, b) => {
      switch (u.pathname) {
        case "/api/v1/courses/1001": return json({});
        case "/api/v1/courses/1001/tabs": return json([{ id: "modules" }, { id: "discussions", hidden: true }]);
        case "/api/v1/courses/1001/folders": return json([]);
        case "/api/v1/courses/1001/modules": return json([{ name: "Week 1", items: [
          { type: "Discussion", content_id: 61, title: "Study group" },
          { type: "Quiz", content_id: 9, title: "Practice" },
        ] }]);
        case "/api/v1/courses/1001/discussion_topics/61": return json(fixture("discussion_topic_61", b));
        case "/api/v1/courses/1001/quizzes/9": return json(JSON.parse(fixture("quizzes", b))[0]);
        case "/api/v1/files/52": return json({ id: 52, display_name: "z-table.pdf", url: `${b}/files/52/download?verifier=z` });
        default: return status(404);
      }
    });
    const c = await canvas.content(session(f.base), "1001");
    expect(c.files.map((x) => x.name).sort()).toEqual(["Unit3_formula_sheet.pdf", "z-table.pdf"]);
    expect(f.log.some((r) => /^\/api\/v1\/courses\/1001\/(discussion_topics|quizzes)(\?|$)/.test(r.target))).toBe(false);
    expect(c.modules[0].items).toEqual(["Study group", "Practice"]);
  });

  it("link headers, times and folders", () => {
    const { nextLink, unix, folderPaths } = canvasInternals;
    expect(nextLink('<https://x/a?page=1>; rel="current", <https://x/a?page=2&per_page=100>; rel="next", <https://x/a?page=9>; rel="last"')).toBe("https://x/a?page=2&per_page=100");
    expect(nextLink('<https://x/a?page=1>; rel="first"')).toBeNull();
    expect(unix("1970-01-01T00:00:00Z")).toBe(0);
    expect(unix("2026-10-10T12:00:00Z")).toBe(1_791_633_600);
    expect(unix("2026-10-10T08:00:00.123-04:00")).toBe(1_791_633_600);
    expect(unix("soon")).toBeNull();
    const p = folderPaths(JSON.parse(fixture("folders", "")));
    expect(p.get("10")).toBeNull();
    expect(p.get("12")).toBe("Lectures/Week 1");
  });

  it("pagination never silently returns a cycle or a capped list", async () => {
    for (const cycle of [true, false]) {
      const f = await serve((target) => {
        const n = Number(target.split("=").pop()) || 0;
        const r = json("[]");
        r.headers = { Link: `</pages?n=${cycle ? n : n + 1}>; rel="next"` };
        return r;
      });
      sites.push(f);
      const s = new Session(Site.forTest("canvas", f.base), { cookies: [], csrf: null });
      expect(await errKind(canvasInternals.getAll(s, new URL(`${f.base}/pages?n=0`)))).toBe("incomplete");
      expect(f.log.length).toBe(cycle ? 1 : canvasInternals.MAX_PAGES);
    }
  });

  it("module and html references beyond three hundred are all discovered", async () => {
    for (const linked of [false, true]) {
      const f = await serve((target) => {
        const p = target.split("?")[0];
        if (p === "/api/v1/courses/1001") {
          const body = linked
            ? Array.from({ length: 350 }, (_, i) => `<a href='/courses/1001/files/${i + 1}/download'>File${i + 1}</a>`).join("")
            : "";
          return json({ syllabus_body: body });
        }
        if (p === "/api/v1/courses/1001/tabs") return json('[{"id":"modules"},{"id":"syllabus"}]');
        if (p === "/api/v1/courses/1001/folders") return json("[]");
        if (p === "/api/v1/courses/1001/modules") {
          const ids = linked ? [] : [...Array.from({ length: 350 }, (_, i) => i + 1), ...Array.from({ length: 10 }, (_, i) => i + 1)];
          return json([{ name: "All readings", items: ids.map((id) => ({ type: "File", content_id: id, title: `File${id}` })) }]);
        }
        if (p.startsWith("/api/v1/courses/1001/files/")) {
          const id = Number(p.split("/").pop());
          return json({ id, display_name: `file${id}.txt`, size: 10, updated_at: "2026-11-01T00:00:00Z" });
        }
        return status(404);
      });
      sites.push(f);
      const s = new Session(Site.forTest("canvas", f.base), { cookies: [], csrf: null });
      const c = await canvas.content(s, "1001");
      expect(c.files.length).toBe(350);
      expect(c.files.some((x) => x.name === "file350.txt")).toBe(true);
      expect(f.log.filter((r) => r.target.startsWith("/api/v1/courses/1001/files/")).length).toBe(350);
      expect(c.skipped.some((x) => x.includes("too many") || x.includes("incomplete"))).toBe(false);
      expect(c.files[0].version).toBe("2026-11-01T00:00:00Z/10");
    }
  });

  it("the reference budget is explicit and counts unique requests only", () => {
    const files = new canvasInternals.Files();
    for (let id = 0; id < canvasInternals.MAX_REFERENCED; id++) expect(files.request(String(id))).toBe(true);
    expect(files.request("0")).toBe(false);
    expect(() => files.request("one-too-many")).toThrow(LmsError);
    expect(files.requested.size).toBe(canvasInternals.MAX_REFERENCED);
  });

  it("an incomplete file listing is not downgraded to a skipped course section", async () => {
    const f = await serve((target) => {
      const p = target.split("?")[0];
      if (p === "/api/v1/courses/1001") return json("{}");
      if (p === "/api/v1/courses/1001/tabs") return json('[{"id":"files"}]');
      if (p === "/api/v1/courses/1001/folders") return json("[]");
      if (p === "/api/v1/courses/1001/files") {
        const r = json("[]");
        r.headers = { Link: `<${target}>; rel="next"` };
        return r;
      }
      return status(404);
    });
    sites.push(f);
    const s = new Session(Site.forTest("canvas", f.base), { cookies: [], csrf: null });
    expect(await errKind(canvas.content(s, "1001"))).toBe("incomplete");
  });

  it("a part that is rate limited is asked again instead of counting as closed", async () => {
    let tries = 0;
    const f = await serve((target) => {
      const p = target.split("?")[0];
      if (p === "/api/v1/courses/1001") return json("{}");
      if (p === "/api/v1/courses/1001/tabs") return json('[{"id":"assignments"}]');
      if (p === "/api/v1/courses/1001/folders") return json("[]");
      if (p === "/api/v1/courses/1001/assignments") {
        tries++;
        if (tries < 3) return { status: 403, ctype: "text/plain", headers: { "x-rate-limit-remaining": "0" }, body: "403 Forbidden (Rate Limit Exceeded)" };
        return json([{ id: 1, name: "Homework 1", points_possible: 5 }]);
      }
      return status(404);
    });
    sites.push(f);
    const s = new Session(Site.forTest("canvas", f.base), { cookies: [], csrf: null });
    const c = await canvas.content(s, "1001");
    expect(c.assignments.map((a) => a.title)).toEqual(["Homework 1"]);
    expect(c.skipped.some((x) => x.startsWith("Assignments"))).toBe(false);
  });
});

describe("canvas grades", () => {
  const fx = (name: string) => fixture(`grades_${name}`, "");
  const gradeSite =
    (weighted: boolean): Route =>
    (t) => {
      const p = t.split("?")[0];
      if (p === "/api/v1/courses/1001/enrollments" && t.includes("user_id=self")) return json(fx("enrollments"));
      if (p === "/api/v1/courses/1001") return json(`{"id":1001,"name":"Discrete","apply_assignment_group_weights":${weighted}}`);
      if (p === "/api/v1/courses/1001/assignment_groups") return json(fx("groups"));
      if (p === "/api/v1/courses/1001/students/submissions" && t.includes("student_ids%5B%5D=self")) return json(`while(1);${fx("submissions")}`);
      if (p === "/api/v1/users/self") return json('{"id":42}');
      return status(404);
    };
  const gsession = (base: string) => new Session(Site.forTest("canvas", base), { cookies: [{ name: "_normandy_session", value: "sess123" }], csrf: "tok" });

  it("current and final, weights and flags", async () => {
    const f = await serve(gradeSite(true));
    sites.push(f);
    const g = await canvas.grades(gsession(f.base), "1001");
    expect(g.current.percent).toBe(88.42);
    expect(g.current.letter).toBe("B+");
    expect(g.current.points).toBe(168);
    expect(g.current.possible).toBeUndefined();
    expect([g.final?.percent, g.final?.letter]).toEqual([74.1, "C"]);
    expect(g.groups).toEqual([
      { name: "Homework", weight: 40 },
      { name: "Exams", weight: 60 },
    ]);
    expect(g.note).toBeUndefined();
    const by = (t: string) => g.items.find((i) => i.title === t)!;
    const h1 = by("Homework 1");
    expect([h1.score, h1.possible, h1.percent]).toEqual([9, 10, 90]);
    expect(h1.graded && h1.submitted && !h1.late && !h1.missing).toBe(true);
    expect(h1.group).toBe("Homework");
    expect(h1.comments).toEqual(["Nice proof. Watch the base case."]);
    expect(by("Homework 2").late).toBe(true);
    const h3 = by("Homework 3");
    expect(h3.missing && !h3.submitted && h3.score === 0).toBe(true);
    const h4 = by("Homework 4");
    expect(h4.excused && h4.score === undefined && h4.graded).toBe(true);
    const mid = by("Midterm");
    expect(mid.score === undefined && mid.percent === undefined && !mid.graded && mid.submitted).toBe(true);
    const quiz = by("Quiz week 3 (paper)");
    expect([quiz.grade, quiz.percent]).toEqual(["A-", 95]);
    expect(quiz.comments).toEqual(["Strong work on graphs."]);
    const fe = by("Final exam");
    expect(!fe.graded && !fe.excused && fe.score === undefined).toBe(true);
    expect(g.items[0].title).toBe("Homework 1");
    expect(g.items[g.items.length - 1].title).toBe("Quiz week 3 (paper)");
    assertReadOnlyWithSession(f.log, "_normandy_session=sess123");
  });

  it("an unweighted course has points out of what's graded and no weights", async () => {
    const f = await serve(gradeSite(false));
    sites.push(f);
    const g = await canvas.grades(gsession(f.base), "1001");
    expect(g.groups.every((gr) => gr.weight === undefined)).toBe(true);
    expect(g.current.possible).toBe(190);
  });

  it("a refused grade book is empty with a note", async () => {
    let f = await serve((t) => (t.split("?")[0] === "/api/v1/users/self" ? json('{"id":42}') : { status: 401, ctype: "application/json", body: '{"status":"unauthorized"}' }));
    sites.push(f);
    let g = await canvas.grades(gsession(f.base), "1001");
    expect(g.items.length === 0 && summaryIsEmpty(g.current)).toBe(true);
    expect(g.note).toBe(GRADES_HIDDEN);
    f = await serve(() => status(403));
    sites.push(f);
    g = await canvas.grades(gsession(f.base), "1001");
    expect(g.note).toBe(GRADES_HIDDEN);
  });

  it("signed out is an error", async () => {
    let f = await serve(() => status(401));
    sites.push(f);
    expect(await errKind(canvas.grades(gsession(f.base), "1001"))).toBe("signedOut");
    f = await serve((t) => (t.startsWith("/login") ? html("<form>Sign in</form>") : redirect("/login")));
    sites.push(f);
    expect(await errKind(canvas.grades(gsession(f.base), "1001"))).toBe("signedOut");
    expect(await errKind(canvas.grades(gsession(f.base), "../users"))).toBe("notFound");
  });
});

describe("canvas submissions, feedback and grading periods", () => {
  const gsession = (base: string) => new Session(Site.forTest("canvas", base), { cookies: [{ name: "_normandy_session", value: "sess123" }], csrf: "tok" });
  const enrollment = (current: number, letter: string, extra = "") =>
    `[{"id":88001,"type":"StudentEnrollment","user_id":42${extra},"grades":{"current_score":${current},"current_grade":"${letter}","final_score":${current},"final_grade":"${letter}"}}]`;
  const richSite = (periods: boolean) =>
    fake((u, base) => {
      switch (u.pathname) {
        case "/api/v1/courses/1001/enrollments": {
          const period = u.searchParams.get("grading_period_id");
          if (period === "51") return json(enrollment(92.5, "A-"));
          if (period === "52") return json(enrollment(81, "B-"));
          return json(enrollment(86.75, "B", periods ? ',"current_grading_period_id":52,"current_grading_period_title":"Quarter 2"' : ""));
        }
        case "/api/v1/courses/1001":
          return json('{"id":1001,"name":"Writing","apply_assignment_group_weights":false}');
        case "/api/v1/courses/1001/assignment_groups":
          return json('[{"id":301,"name":"Essays"},{"id":302,"name":"Other"}]');
        case "/api/v1/courses/1001/students/submissions":
          return json(fixture("submissions_rich", base));
        case "/api/v1/courses/1001/grading_periods":
          return periods ? json(fixture("grading_periods", base)) : json('{"grading_periods":[]}');
        case "/api/v1/users/self":
          return json('{"id":42}');
        default:
          return status(404);
      }
    });

  it("asks for the history, the comments and the rubric, for the person alone", async () => {
    const f = await richSite(false);
    await canvas.grades(gsession(f.base), "1001");
    const asked = new URL(f.base + f.log.find((r) => r.target.startsWith("/api/v1/courses/1001/students/submissions"))!.target);
    expect(q(asked, "student_ids[]")).toEqual(["self"]);
    expect(q(asked, "include[]")).toEqual(["assignment", "submission_comments", "submission_history", "rubric_assessment"]);
    assertReadOnlyWithSession(f.log, "_normandy_session=sess123");
  });

  it("every attempt with its score, flags and files; the latest attempt is the grade", async () => {
    const f = await richSite(false);
    const g = await canvas.grades(gsession(f.base), "1001");
    const essay = g.items.find((i) => i.id === "7101")!;
    expect([essay.title, essay.score, essay.late, essay.url]).toEqual(["Essay 1", 18, true, `${f.base}/courses/1001/assignments/7101`]);
    const sub = essay.submission!;
    expect(sub).toMatchObject({ state: "graded", attempt: 2, type: "online_upload", secondsLate: 5460, pointsDeducted: 2, latePolicy: "late", submittedAt: "2026-09-11T05:30:00Z", gradedAt: "2026-09-13T15:00:00Z", postedAt: "2026-09-13T15:05:00Z" });
    expect(sub.attempts.map((a) => [a.attempt, a.score, a.submittedAt, a.late ?? false, a.state])).toEqual([
      [1, 14, "2026-09-09T22:00:00Z", false, "graded"],
      [2, 18, "2026-09-11T05:30:00Z", true, "graded"],
    ]);
    expect(sub.attempts[0].files).toEqual([
      { id: "6001", name: "essay-draft.pdf", size: 1200, mime: "application/pdf" },
      { id: "6003", name: "../../notes.txt", size: 12, mime: "text/plain" },
    ]);
    expect(sub.attempts[1].files).toEqual([{ id: "6002", name: "essay-final.pdf", size: 1400, mime: "application/pdf" }]);

    // Each handed-in file once, to its attempt, downloadable with the session at the address Canvas gave.
    expect(g.downloads!.map((d) => [d.item, d.title, d.attempt, d.id, d.file.name, d.file.size, d.file.version])).toEqual([
      ["7101", "Essay 1", 1, "6001", "essay-draft.pdf", 1200, "2026-09-09T21:59:00Z/1200"],
      ["7101", "Essay 1", 1, "6003", "../../notes.txt", 12, "2026-09-09T21:59:30Z/12"],
      ["7101", "Essay 1", 2, "6002", "essay-final.pdf", 1400, "2026-09-11T05:29:00Z/1400"],
    ]);
    expect(g.downloads![0].file.url.href).toBe(`${f.base}/files/6001/download?download_frd=1&verifier=SECRETVERIFIER1`);
    // The token on a file's address stays in memory: nothing that is saved or shown carries it.
    const { downloads: _downloads, ...kept } = g;
    expect(JSON.stringify(kept)).not.toContain("SECRETVERIFIER");
  });

  it("comments with who wrote them, when, on which attempt, and what was attached", async () => {
    const f = await richSite(false);
    const g = await canvas.grades(gsession(f.base), "1001");
    const essay = g.items.find((i) => i.id === "7101")!;
    expect(essay.submission!.comments).toEqual([
      {
        author: "Prof. Ada",
        at: "2026-09-13T15:00:00Z",
        attempt: 2,
        text: "Much stronger thesis this time.\n\nSee my marked-up copy.",
        links: [{ name: "essay-final-marked.pdf", url: `${f.base}/files/6500/download?download_frd=1` }],
      },
      { author: "Sam Student", mine: true, at: "2026-09-13T18:00:00Z", attempt: 2, text: "Thanks, I fixed the citations.", links: [] },
      { author: "TA Grace", at: "2026-09-14T09:00:00Z", text: "", links: [{ name: "Recorded comment", url: `${f.base}/users/8/media_download?entryId=m-1&type=mp4&redirect=1` }] },
    ]);
    // The flat list the grade book already had stays, one line each.
    expect(essay.comments).toEqual(["Much stronger thesis this time. See my marked-up copy.", "Thanks, I fixed the citations."]);
  });

  it("the rubric with each criterion's ratings, as marked or still to be marked", async () => {
    const f = await richSite(false);
    const g = await canvas.grades(gsession(f.base), "1001");
    expect(g.items.find((i) => i.id === "7101")!.submission!.rubric).toEqual([
      {
        criterion: "Argument",
        description: "States a claim and supports it.",
        possible: 10,
        points: 8,
        rating: "Good",
        comment: "Clear claim, one weak paragraph.",
        ratings: [{ label: "Excellent", points: 10 }, { label: "Good", points: 8, description: "Mostly supported." }, { label: "Missing", points: 0 }],
      },
      { criterion: "Sources", possible: 10, points: 10, rating: "Full marks", ratings: [{ label: "Full marks", points: 10 }, { label: "No marks", points: 0 }] },
    ]);
    const reflection = g.items.find((i) => i.id === "7102")!.submission!;
    expect(reflection.rubric).toEqual([{ criterion: "Thoughtfulness", possible: 5, ratings: [{ label: "Complete", points: 5 }, { label: "Incomplete", points: 0 }] }]);
  });

  it("a text entry is kept as Markdown and a web address as handed in", async () => {
    const f = await richSite(false);
    const g = await canvas.grades(gsession(f.base), "1001");
    const reflection = g.items.find((i) => i.id === "7102")!;
    expect([reflection.submitted, reflection.graded]).toEqual([true, false]);
    expect(reflection.submission!.attempts).toEqual([
      { attempt: 1, submittedAt: "2026-09-20T01:00:00Z", state: "submitted", type: "online_text_entry", text: "My reflection: **induction** finally makes sense.\n\nSee [my notes](https://example.org/notes).", files: [] },
    ]);
    const link = g.items.find((i) => i.id === "7103")!;
    expect(link.submission!.attempts[0]).toMatchObject({ attempt: 1, type: "online_url", url: "https://github.com/sam/project?tab=readme", score: 3, grade: "complete" });
  });

  it("a grade with nothing handed in has no attempt, and missing work keeps its late-policy status", async () => {
    const f = await richSite(false);
    const g = await canvas.grades(gsession(f.base), "1001");
    const paper = g.items.find((i) => i.id === "7104")!;
    expect([paper.score, paper.graded, paper.submission]).toEqual([45, true, undefined]);
    const missing = g.items.find((i) => i.id === "7105")!;
    expect([missing.title, missing.missing]).toEqual(["Essay 1", true]);
    expect(missing.submission).toEqual({ state: "unsubmitted", latePolicy: "missing", attempts: [], comments: [], rubric: [] });
    expect(g.periods).toBeUndefined();
  });

  it("grading periods each get their own grade, from the enrollment read per period", async () => {
    const f = await richSite(true);
    const g = await canvas.grades(gsession(f.base), "1001");
    expect(g.current).toEqual({ percent: 86.75, letter: "B" });
    expect(g.periods).toEqual([
      { title: "Quarter 1", start: "2026-08-20T06:00:00Z", end: "2026-10-16T05:59:59Z", weight: 50, current: { percent: 92.5, letter: "A-" } },
      { title: "Quarter 2", start: "2026-10-16T06:00:00Z", end: "2026-12-19T05:59:59Z", weight: 50, current: { percent: 81, letter: "B-" }, now: true },
    ]);
    const asked = f.log.filter((r) => r.target.startsWith("/api/v1/courses/1001/enrollments")).map((r) => new URL(f.base + r.target).searchParams.get("grading_period_id"));
    expect(asked).toEqual([null, "51", "52"]);
    for (const r of f.log.filter((x) => x.target.startsWith("/api/v1/courses/1001/enrollments"))) expect(q(new URL(f.base + r.target), "user_id")).toEqual(["self"]);
  });

  it("a throttled read (429) is asked again", async () => {
    let n = 0;
    const f = await fake((u) => {
      if (u.pathname === "/api/v1/courses/1001/enrollments" && n++ === 0) return reply(429, '{"errors":[{"message":"Rate Limit Exceeded"}]}');
      if (u.pathname === "/api/v1/courses/1001/enrollments") return json(enrollment(90, "A-"));
      if (u.pathname === "/api/v1/users/self") return json('{"id":42}');
      return status(404);
    });
    const g = await canvas.grades(gsession(f.base), "1001");
    expect(g.current.percent).toBe(90);
  });
});

describe("canvas connected apps", () => {
  const appSite = (tools: Reply) =>
    fake((u, base) => {
      switch (u.pathname) {
        case "/api/v1/courses/1001":
          return json('{"id":1001,"name":"Algorithms","syllabus_body":"<p>Welcome.</p>"}');
        case "/api/v1/courses/1001/tabs":
          return json(fixture("tabs_apps", base));
        case "/api/v1/courses/1001/assignments":
          return json(fixture("assignments_apps", base));
        case "/api/v1/courses/1001/modules":
          return json(fixture("modules_apps", base));
        case "/api/v1/courses/1001/external_tools":
          return tools;
        case "/api/v1/users/self":
          return json('{"id":42}');
        default:
          return status(404);
      }
    });
  const launch = (base: string, query: string) => `${base}/api/v1/courses/1001/external_tools/sessionless_launch?${query}`;

  it("lists the tools in the menu, in modules and behind assignments, with how each opens", async () => {
    const f = await appSite(json(fixture("external_tools", "")));
    const c = await canvas.content(session(f.base), "1001");
    const apps = c.apps!.map((a) => ({ ...a, url: a.url?.href, launch: a.launch?.href }));
    expect(apps).toEqual([
      { name: "Gradescope", where: "menu", url: `${f.base}/courses/1001/external_tools/77`, launch: launch(f.base, "id=77&launch_type=course_navigation"), target: "www.gradescope.com", description: "Submit and view graded work." },
      { name: "Class Q&A", where: "menu", url: `${f.base}/courses/1001/external_tools/78`, launch: launch(f.base, "id=78&launch_type=course_navigation"), target: "piazza.com", description: "Class discussion." },
      { name: "Lecture Capture", where: "menu", url: `${f.base}/courses/1001/external_tools/79`, launch: launch(f.base, "id=79&launch_type=course_navigation"), target: "school.hosted.panopto.com" },
      { name: "Problem Set 1", where: "assignment", url: `${f.base}/courses/1001/assignments/7201`, target: "www.gradescope.com", launch: launch(f.base, "launch_type=assessment&assignment_id=7201") },
      { name: "Problem Set 2", where: "assignment", url: `${f.base}/courses/1001/assignments/7202`, target: "www.gradescope.com", launch: launch(f.base, "launch_type=assessment&assignment_id=7202") },
      { name: "Chapter 1 homework (Connect)", where: "module", url: `${f.base}/courses/1001/modules/items/901`, target: "connect.mheducation.com", from: "Module “Week 1”", launch: launch(f.base, "launch_type=module_item&module_item_id=901") },
    ]);
    // A tool hidden from students, a plain menu link and a plain web link are not apps.
    expect(JSON.stringify(apps)).not.toMatch(/Instructor Analytics|Tutoring|Course wiki/);
    // Nothing of a tool's own key is kept, and the launch call is written down, never made.
    expect(JSON.stringify(apps)).not.toContain("SHOULD-NEVER-BE-KEPT");
    expect(f.log.some((r) => r.target.includes("sessionless_launch"))).toBe(false);
    expect(f.log.every((r) => r.method === "GET")).toBe(true);
    // The menu's tools are still said under what wasn't imported.
    expect(c.skipped).toContain("Gradescope: an outside tool, open it on the course site");
  });

  it("a student refused the tool list still gets the tools the course names", async () => {
    const f = await appSite(reply(401, UNAUTHORIZED));
    const c = await canvas.content(session(f.base), "1001");
    expect(c.apps!.map((a) => [a.name, a.target])).toEqual([
      ["Gradescope", undefined],
      ["Class Q&A", undefined],
      ["Lecture Capture", undefined],
      ["Problem Set 1", "www.gradescope.com"],
      ["Problem Set 2", "www.gradescope.com"],
      ["Chapter 1 homework (Connect)", "connect.mheducation.com"],
    ]);
    expect(c.skipped.some((x) => /external|tool list/i.test(x) && !x.endsWith("open it on the course site"))).toBe(false);
  });

  it("a course without outside tools has none and doesn't ask for the list", async () => {
    const f = await fake((u, base) => {
      if (u.pathname === "/api/v1/courses/1001") return json('{"id":1001,"name":"Plain"}');
      if (u.pathname === "/api/v1/courses/1001/tabs") return json(fixture("tabs", base).replace(/,\s*\{[^{}]*context_external_tool_77[^{}]*\}/, ""));
      if (u.pathname === "/api/v1/users/self") return json('{"id":42}');
      return status(404);
    });
    const c = await canvas.content(session(f.base), "1001");
    expect(c.apps).toEqual([]);
    expect(f.log.some((r) => r.target.includes("external_tools"))).toBe(false);
  });
});
