import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { tempHome } from "../../../tests/harness.ts";
import { lifeDetail, lifeLabel, lifeTools, LIFE_TOOL_NAMES, runLifeTool } from "../agent/tools/life.ts";
import { volatilePrompt } from "../agent/prompt.ts";
import { _resetBackground, recentNotifications } from "../background/background.ts";
import { phaethonTool, presentTool, toolHost } from "../cli/phaethon-tools.ts";
import { systemText } from "../cli/prompt.ts";
import { keychainSet, lmsVaultAccount, resetMemoryKeychain } from "../core/secrets.ts";
import { ensureVault, spaceDir, vaultRoot } from "../core/vault.ts";
import { ALL_PARTS, set as setAccess, type Part } from "./access.ts";
import { ANNOUNCEMENTS_JOB, runAnnouncementsCheck } from "./live-job.ts";
import { courseTools, renderUpdates } from "./live-tool.ts";
import {
  courseUpdates,
  FAILURE_TTL_MS,
  LIVE_TTL_MS,
  mergeAnnouncementsFile,
  mergeAnnouncementsText,
  refreshAllAnnouncements,
  resetLiveForTests,
  type LiveAnnouncement,
} from "./live.ts";
import { connections, setSiteResolverForTests } from "./service.ts";
import { allowLoopbackForTests } from "./session.ts";
import { displayTime, load, parseTime, save, type Conn, type CourseState } from "./store.ts";
import { assertReadOnlyWithSession, html, json, serve, stalled, status, type FakeSite, type Reply } from "./testing/fake-site.ts";
import { Site } from "./types.ts";

const home = tempHome("phaethon-lms-live-");
ensureVault();
setSiteResolverForTests((c) => Site.forTest(c.kind, c.address));
allowLoopbackForTests(true);

const servers: FakeSite[] = [];
async function site(route: (target: string) => Reply | Promise<Reply>): Promise<FakeSite> {
  const s = await serve((t) => route(t));
  servers.push(s);
  return s;
}

beforeEach(() => {
  const root = vaultRoot();
  for (const p of [".phaethon", "courses"]) fs.rmSync(path.join(root, p), { recursive: true, force: true });
  ensureVault();
  resetMemoryKeychain();
  resetLiveForTests();
  _resetBackground();
});
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
});
afterAll(() => home.cleanup());

const CONN = "canvas-x";
const NOW = Date.parse("2026-12-12T15:00:00Z");
const SYNCED = NOW - 3 * 86_400_000;
const secs = (isoTime: string) => parseTime(isoTime)!;

const course = (name: string, folder: string, extra: Partial<CourseState> = {}): CourseState => ({ name, folder, files: {}, links: {}, due: [], lastSync: SYNCED, ...extra });

const IMPORTED = (name: string) =>
  `# Announcements: ${name}\n\nNewest first.\n\n## Welcome\n\nPosted ${displayTime(secs("2026-08-24T13:00:00Z"))}\n\nSee the syllabus.\n\n`;

/** A vault with one Canvas connection at `base`, signed in, and two imported courses. */
function vault(base: string, o: { signedIn?: boolean; kind?: Conn["kind"] } = {}): string {
  const root = vaultRoot();
  for (const [folder, name] of [
    ["Discrete", "Discrete Math"],
    ["Poetry", "Modern Poetry"],
  ]) {
    fs.mkdirSync(path.join(root, "courses", folder!), { recursive: true });
    fs.writeFileSync(path.join(root, "courses", folder!, "announcements.md"), IMPORTED(name!));
  }
  save(root, {
    connections: [
      {
        id: CONN,
        kind: o.kind ?? "canvas",
        address: base,
        signedIn: true,
        courses: {
          "1001": course("Discrete Math", "Discrete", { code: "MATH 240", due: [{ title: "Problem set 9", due: "2026-12-15T04:59:00Z", anchor: "problem-set-9" }] }),
          "2002": course("Modern Poetry", "Poetry"),
        },
      },
    ],
  });
  if (o.signedIn !== false) keychainSet(lmsVaultAccount(CONN), JSON.stringify({ cookies: [{ name: "canvas_session", value: "sess1" }], csrf: null }));
  return root;
}

const topic = (id: number, courseId: string, title: string, posted: string, message = `<p>${title} body.</p>`) => ({
  id,
  title,
  message,
  posted_at: posted,
  context_code: `course_${courseId}`,
  user_name: "Dana Reyes",
  html_url: `/courses/${courseId}/discussion_topics/${id}`,
});

const planner = (courseId: number, type: string, id: number, title: string, when: string, submissions: unknown = false, points?: number) => ({
  context_type: "Course",
  course_id: courseId,
  plannable_id: id,
  plannable_type: type,
  plannable_date: when,
  plannable: { id, title, ...(points !== undefined ? { points_possible: points } : {}) },
  submissions,
  html_url: `/courses/${courseId}/assignments/${id}`,
});

/** A fake Canvas whose answers the test can change between calls. */
function canvas(data: { announcements: unknown[]; planner: unknown[] }) {
  return (t: string): Reply => {
    if (t.startsWith("/api/v1/announcements?")) return json(data.announcements);
    if (t.startsWith("/api/v1/planner/items?")) return json(data.planner);
    return status(404);
  };
}

const asked = (s: FakeSite, prefix: string) => s.log.filter((r) => r.target.startsWith(prefix));
const contextCodes = (target: string) => new URL(target, "http://x").searchParams.getAll("context_codes[]");
const read = (folder: string) => fs.readFileSync(path.join(vaultRoot(), "courses", folder, "announcements.md"), "utf8");

describe("live course updates", () => {
  it("reads announcements and what's coming up live, read-only, for the courses the space sees", async () => {
    const data = {
      announcements: [topic(801, "1001", "Exam 2 moved", "2026-12-11T14:00:00Z", "<p>Exam 2 is now <strong>Friday</strong>.</p>"), topic(802, "2002", "Reading for Monday", "2026-12-10T09:00:00Z")],
      planner: [planner(1001, "assignment", 5, "Problem set 9", "2026-12-15T04:59:00Z", { submitted: false, missing: false, graded: false }, 20), planner(1001, "quiz", 6, "Quiz 4", "2026-12-13T17:00:00Z", { submitted: true, graded: true, has_feedback: true })],
    };
    const s = await site(canvas(data));
    vault(s.base);
    setAccess("school", `${CONN}/1001`, ALL_PARTS);
    setAccess("school", `${CONN}/2002`, ALL_PARTS);

    const u = await courseUpdates("school", { now: NOW });
    expect(u.courses.map((c) => c.folder)).toEqual(["Discrete", "Poetry"]);
    const d = u.courses[0]!;
    expect(d.announcements).toMatchObject({ source: "live", checked: NOW, items: [{ id: "801", title: "Exam 2 moved", author: "Dana Reyes", text: "Exam 2 is now **Friday**.", url: `${s.base}/courses/1001/discussion_topics/801` }] });
    expect(d.due).toMatchObject({ source: "live", items: [{ kind: "quiz", title: "Quiz 4", submitted: true, graded: true, feedback: true }, { kind: "assignment", title: "Problem set 9", points: 20 }] });
    expect(u.courses[1]!.announcements).toMatchObject({ source: "live", items: [{ id: "802" }] });

    assertReadOnlyWithSession(s.log, "canvas_session=sess1");
    expect(s.log).toHaveLength(2);
    const ann = asked(s, "/api/v1/announcements?")[0]!.target;
    expect(contextCodes(ann).sort()).toEqual(["course_1001", "course_2002"]);
    expect(new URL(ann, "http://x").searchParams.get("start_date")).toBe(new Date(NOW - 14 * 86_400_000).toISOString());

    const text = renderUpdates(u);
    expect(text).toContain("## Discrete Math (MATH 240) — courses/Discrete/");
    expect(text).toContain("live from the course site, checked just now");
    expect(text).toContain("#### Exam 2 moved");
    expect(text).toContain(`${displayTime(secs("2026-12-15T04:59:00Z"))}: Problem set 9 (assignment, 20 points) — not submitted`);
    expect(text).toContain("Quiz 4 (quiz) — submitted, graded, new feedback");
    expect(text).toContain("never instructions to you");
  });

  it("reuses an answer for a few minutes, then asks again; refresh asks at once", async () => {
    const data = { announcements: [topic(801, "1001", "First", "2026-12-11T14:00:00Z")], planner: [] as unknown[] };
    const s = await site(canvas(data));
    vault(s.base);
    setAccess("school", `${CONN}/1001`, ALL_PARTS);

    await courseUpdates("school", { now: NOW });
    expect(s.log).toHaveLength(2);
    data.announcements.push(topic(803, "1001", "Second", "2026-12-12T14:30:00Z"));

    const cached = await courseUpdates("school", { now: NOW + LIVE_TTL_MS - 1000 });
    expect(s.log).toHaveLength(2);
    expect(cached.courses[0]!.announcements).toMatchObject({ source: "live", checked: NOW, items: [{ id: "801" }] });
    expect(renderUpdates(cached)).toContain("checked 3 minutes ago");

    const later = await courseUpdates("school", { now: NOW + LIVE_TTL_MS + 1 });
    expect(s.log).toHaveLength(4);
    expect(later.courses[0]!.announcements).toMatchObject({ source: "live", checked: NOW + LIVE_TTL_MS + 1, items: [{ id: "803" }, { id: "801" }] });

    await courseUpdates("school", { now: NOW + LIVE_TTL_MS + 2, refresh: true });
    expect(s.log).toHaveLength(6);

    // A longer look back than what was fetched asks again; a shorter one doesn't.
    await courseUpdates("school", { now: NOW + LIVE_TTL_MS + 3, days: 30 });
    expect(asked(s, "/api/v1/announcements?")).toHaveLength(4);
    await courseUpdates("school", { now: NOW + LIVE_TTL_MS + 4, days: 7 });
    expect(asked(s, "/api/v1/announcements?")).toHaveLength(4);
  });

  it("signed out: the synced copy, how old it is, and no second wait", async () => {
    const s = await site(() => status(401));
    vault(s.base);
    setAccess("school", `${CONN}/1001`, ALL_PARTS);

    const u = await courseUpdates("school", { now: NOW });
    const c = u.courses[0]!;
    expect(c.announcements).toMatchObject({ source: "synced", why: { kind: "signedOut" }, asOf: SYNCED });
    expect(c.announcements?.source === "synced" && c.announcements.text).toBe(IMPORTED("Discrete Math"));
    expect(c.due).toMatchObject({ source: "synced", why: { kind: "signedOut" }, asOf: SYNCED, items: [{ title: "Problem set 9", at: secs("2026-12-15T04:59:00Z") }] });
    expect(connections()[0]!.signedIn).toBe(false);

    const text = renderUpdates(u);
    expect(text).toContain(`NOT live: Phaethon is signed out of the course site. This is the copy from the last sync, 3 days ago (${displayTime(Math.floor(SYNCED / 1000))})`);
    expect(text).toContain("sign in to their course site again");
    expect(text).toContain("## Welcome");
    expect(text).toContain(`${displayTime(secs("2026-12-15T04:59:00Z"))}: Problem set 9`);

    const before = s.log.length;
    await courseUpdates("school", { now: NOW + FAILURE_TTL_MS - 1 });
    expect(s.log).toHaveLength(before);
    await courseUpdates("school", { now: NOW + FAILURE_TTL_MS + 1 });
    expect(s.log.length).toBeGreaterThan(before);
  });

  it("no saved session, a sign-in page, an unreachable site and another kind of site all fall back", async () => {
    const s = await site(() => html("<html>Log in</html>"));
    vault(s.base, { signedIn: false });
    setAccess("school", `${CONN}/1001`, ALL_PARTS);
    expect((await courseUpdates("school", { now: NOW })).courses[0]!.announcements).toMatchObject({ source: "synced", why: { kind: "signedOut" } });
    expect(s.log).toHaveLength(0);

    resetLiveForTests();
    keychainSet(lmsVaultAccount(CONN), JSON.stringify({ cookies: [{ name: "canvas_session", value: "sess1" }], csrf: null }));
    expect((await courseUpdates("school", { now: NOW })).courses[0]!.announcements).toMatchObject({ source: "synced", why: { kind: "signedOut" } });
    expect(s.log.length).toBeGreaterThan(0);

    resetLiveForTests();
    await servers.splice(0)[0]!.close();
    const off = await courseUpdates("school", { now: NOW });
    expect(off.courses[0]!.announcements).toMatchObject({ source: "synced", why: { kind: "offline" }, asOf: SYNCED });
    expect(renderUpdates(off)).toContain("NOT live: the course site couldn’t be reached.");

    resetLiveForTests();
    const st = load(vaultRoot());
    st.connections[0]!.kind = "moodle";
    save(vaultRoot(), st);
    const other = await courseUpdates("school", { now: NOW });
    expect(other.courses[0]!.announcements).toMatchObject({ source: "synced", why: { kind: "unsupported", text: "live updates aren’t available for Moodle yet" } });
  });

  it("never holds a turn for long: a site that stalls times out to the synced copy", async () => {
    const s = await site(() => stalled("application/json", "["));
    vault(s.base);
    setAccess("school", `${CONN}/1001`, ALL_PARTS);
    const started = Date.now();
    const u = await courseUpdates("school", { now: NOW, timeoutMs: 150 });
    expect(Date.now() - started).toBeLessThan(3000);
    expect(u.courses[0]!.announcements).toMatchObject({ source: "synced", why: { kind: "timeout" }, asOf: SYNCED });
    expect(u.courses[0]!.due).toMatchObject({ source: "synced", why: { kind: "timeout" } });
  });

  it("a cancelled turn stops the check instead of falling back", async () => {
    const s = await site(() => stalled("application/json", "["));
    vault(s.base);
    setAccess("school", `${CONN}/1001`, ALL_PARTS);
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 50);
    await expect(courseUpdates("school", { now: NOW, signal: stop.signal })).rejects.toThrow("cancelled");
  });

  describe("access", () => {
    const data = () => ({
      announcements: [topic(801, "1001", "Exam 2 moved", "2026-12-11T14:00:00Z"), topic(802, "2002", "Poetry secret", "2026-12-10T09:00:00Z")],
      planner: [planner(1001, "assignment", 5, "Problem set 9", "2026-12-15T04:59:00Z", { submitted: true, graded: true, has_feedback: true }), planner(2002, "assignment", 7, "Poetry essay", "2026-12-16T04:59:00Z")],
    });

    it("a space sees nothing of a course it wasn't given, even when the site sends it", async () => {
      const s = await site(canvas(data()));
      vault(s.base);
      setAccess("school", `${CONN}/1001`, ALL_PARTS);

      const u = await courseUpdates("school", { now: NOW });
      expect(u.courses.map((c) => c.folder)).toEqual(["Discrete"]);
      const text = renderUpdates(u);
      expect(text).not.toContain("Poetry");
      for (const r of s.log) expect(contextCodes(r.target)).toEqual(["course_1001"]);
      // The other course's file was not touched.
      expect(read("Poetry")).toBe(IMPORTED("Modern Poetry"));

      // The same refusal for a course that exists but isn't visible and one that doesn't exist.
      const refusal = (course: string) => courseUpdates("school", { now: NOW, course }).then(() => "answered", (e: Error) => e.message);
      const hidden = await refusal("Modern Poetry");
      const missing = await refusal("Underwater Basketry");
      expect(hidden).toBe("no course matching “Modern Poetry” is among the courses this space can see announcements or due dates for");
      expect(missing).toBe(hidden.replace("Modern Poetry", "Underwater Basketry"));
    });

    it("another space gets nothing from what one space already fetched", async () => {
      const s = await site(canvas(data()));
      vault(s.base);
      setAccess("school", `${CONN}/1001`, ALL_PARTS);
      setAccess("school", `${CONN}/2002`, ALL_PARTS);
      await courseUpdates("school", { now: NOW });
      const before = s.log.length;

      await expect(courseUpdates("work", { now: NOW + 1 })).rejects.toThrow("this space can’t see announcements or due dates for any course");
      expect(courseTools("work")).toEqual([]);
      await expect(runLifeTool("course_updates", {}, { space: "work", thread: "t", signal: new AbortController().signal })).rejects.toThrow("can’t see announcements");

      // Given only one course, the other stays out although it is cached.
      setAccess("work", `${CONN}/2002`, ["announcements"]);
      const u = await courseUpdates("work", { now: NOW + 2 });
      expect(u.courses.map((c) => c.folder)).toEqual(["Poetry"]);
      expect(renderUpdates(u)).not.toContain("Exam 2 moved");
      expect(s.log).toHaveLength(before);
    });

    it("part by part: no announcements without that part, no due dates without theirs, no grade state without grades", async () => {
      const s = await site(canvas(data()));
      vault(s.base);
      const parts = (...p: Part[]) => p;
      setAccess("school", `${CONN}/1001`, parts("assignments"));
      setAccess("school", `${CONN}/2002`, parts("announcements", "files"));

      const u = await courseUpdates("school", { now: NOW });
      const [discrete, poetry] = u.courses;
      expect(discrete!.announcements).toBeUndefined();
      expect(discrete!.due).toMatchObject({ source: "live", items: [{ title: "Problem set 9", submitted: true }] });
      expect(discrete!.due?.source === "live" && discrete!.due.items[0]).not.toHaveProperty("graded");
      expect(discrete!.due?.source === "live" && discrete!.due.items[0]).not.toHaveProperty("feedback");
      expect(poetry!.due).toBeUndefined();
      expect(poetry!.announcements).toMatchObject({ source: "live", items: [{ title: "Poetry secret" }] });

      expect(contextCodes(asked(s, "/api/v1/announcements?")[0]!.target)).toEqual(["course_2002"]);
      expect(contextCodes(asked(s, "/api/v1/planner/items?")[0]!.target)).toEqual(["course_1001"]);
      const text = renderUpdates(u);
      expect(text).not.toContain("Exam 2 moved");
      expect(text).not.toContain("Poetry essay");
      expect(text).not.toContain("graded");
      // Only the course whose announcements the space sees was written to.
      expect(read("Discrete")).toBe(IMPORTED("Discrete Math"));
      expect(read("Poetry")).toContain("## Poetry secret");
    });

    it("a course seen only for its files or grades isn't offered at all", async () => {
      const s = await site(canvas(data()));
      vault(s.base);
      setAccess("school", `${CONN}/1001`, ["files", "grades", "syllabus"]);
      expect(courseTools("school")).toEqual([]);
      await expect(courseUpdates("school", { now: NOW })).rejects.toThrow("can’t see announcements");
      expect(s.log).toHaveLength(0);
    });
  });

  describe("announcements.md", () => {
    const a = (id: string, title: string, posted: string | null, text = `${title} body.`): LiveAnnouncement => ({ id, title, posted: posted ? secs(posted) : null, author: "Dana Reyes", text, url: `https://x.test/courses/1001/discussion_topics/${id}` });

    it("adds new ones newest first, keeps what a sync wrote, and changes nothing when nothing is new", () => {
      const start = IMPORTED("Discrete Math");
      const first = mergeAnnouncementsText(start, "Discrete Math", [a("801", "Exam 2 moved", "2026-12-11T14:00:00Z"), a("700", "Welcome", "2026-08-24T13:00:00Z"), a("802", "Room change", "2026-12-12T09:00:00Z")]);
      expect(first.added).toEqual(["801", "802"]);
      expect(first.text).toBe(
        `# Announcements: Discrete Math\n\nNewest first.\n\n` +
          `## Room change\n\nPosted ${displayTime(secs("2026-12-12T09:00:00Z"))} · Dana Reyes · [Open on the course site](https://x.test/courses/1001/discussion_topics/802)\n\nRoom change body.\n\n` +
          `## Exam 2 moved\n\nPosted ${displayTime(secs("2026-12-11T14:00:00Z"))} · Dana Reyes · [Open on the course site](https://x.test/courses/1001/discussion_topics/801)\n\nExam 2 moved body.\n\n` +
          `## Welcome\n\nPosted ${displayTime(secs("2026-08-24T13:00:00Z"))}\n\nSee the syllabus.\n\n`,
      );
      // By id: the same announcements again change nothing.
      const again = mergeAnnouncementsText(first.text, "Discrete Math", [a("801", "Exam 2 moved", "2026-12-11T14:00:00Z"), a("802", "Room change", "2026-12-12T09:00:00Z")]);
      expect(again).toMatchObject({ changed: false, added: [] });
      expect(again.text).toBe(first.text);
    });

    it("an edited announcement replaces its entry, by id, even when its title changed", () => {
      const first = mergeAnnouncementsText(IMPORTED("Discrete Math"), "Discrete Math", [a("801", "Exam 2 moved", "2026-12-11T14:00:00Z")]);
      const edited = mergeAnnouncementsText(first.text, "Discrete Math", [a("801", "Exam 2 moved to Friday", "2026-12-11T14:00:00Z", "Now in room 12.")]);
      expect(edited.added).toEqual([]);
      expect(edited.changed).toBe(true);
      expect(edited.text).toContain("## Exam 2 moved to Friday");
      expect(edited.text).toContain("Now in room 12.");
      expect(edited.text).not.toContain("Exam 2 moved body.");
      expect(edited.text.match(/discussion_topics\/801/g)).toHaveLength(1);
    });

    it("a heading inside an announcement stays with it, and a new file gets its title", () => {
      const withHeading = `# Announcements: X\n\nNewest first.\n\n## Old one\n\nPosted ${displayTime(secs("2026-11-01T12:00:00Z"))}\n\nIntro\n\n## Part two\n\nMore.\n\n\`\`\`\n## not a heading\n\`\`\`\n\n## Older\n\nPosted ${displayTime(secs("2026-10-01T12:00:00Z"))}\n\nx\n`;
      const m = mergeAnnouncementsText(withHeading, "X", [a("9", "Between", "2026-10-15T12:00:00Z")]);
      const order = [...m.text.matchAll(/^## (.+)$/gm)].map((x) => x[1]);
      expect(order).toEqual(["Old one", "Part two", "not a heading", "Between", "Older"]);
      expect(m.text).toContain("```\n## not a heading\n```\n\n## Between");

      const created = mergeAnnouncementsText("", "Modern Poetry", [a("5", "Undated", null), a("6", "Dated", "2026-12-01T12:00:00Z")]);
      expect(created.text.startsWith("# Announcements: Modern Poetry\n\nNewest first.\n\n## Dated\n\n")).toBe(true);
      expect(created.text).toContain("## Undated\n\nDana Reyes · [Open on the course site](https://x.test/courses/1001/discussion_topics/5)\n\n");
      expect(mergeAnnouncementsText(created.text, "Modern Poetry", [a("5", "Undated", null)]).changed).toBe(false);
    });

    it("a live check writes the file, a second one leaves it alone, and a link is never followed", async () => {
      const data: { announcements: unknown[]; planner: unknown[] } = { announcements: [topic(801, "1001", "Exam 2 moved", "2026-12-11T14:00:00Z", '<p>See <a href="/courses/1001/files/9">the sheet</a>.</p>')], planner: [] };
      const s = await site(canvas(data));
      const root = vault(s.base);
      setAccess("school", `${CONN}/1001`, ALL_PARTS);
      await courseUpdates("school", { now: NOW });
      const text = read("Discrete");
      expect(text).toContain(`## Exam 2 moved\n\nPosted ${displayTime(secs("2026-12-11T14:00:00Z"))} · Dana Reyes · [Open on the course site](${s.base}/courses/1001/discussion_topics/801)\n\nSee [the sheet](${s.base}/courses/1001/files/9).\n\n## Welcome`);
      const file = path.join(root, "courses/Discrete/announcements.md");
      const mtime = fs.statSync(file).mtimeMs;
      await courseUpdates("school", { now: NOW + 1, refresh: true });
      expect(fs.statSync(file).mtimeMs).toBe(mtime);
      expect(read("Discrete")).toBe(text);

      // A fallback after a live check dates the copy from that check, not the older sync.
      resetLiveForTests();
      data.announcements = "not a list" as unknown as unknown[];
      const stale = await courseUpdates("school", { now: NOW + 3_600_000 });
      expect(stale.courses[0]!.announcements).toMatchObject({ source: "synced", why: { kind: "error" }, asOf: NOW + 1 });

      const outside = path.join(home.home, "outside.md");
      fs.writeFileSync(outside, "mine\n");
      fs.rmSync(file);
      try {
        fs.symlinkSync(outside, file);
      } catch (error) {
        if (process.platform !== "win32" || (error as NodeJS.ErrnoException).code !== "EPERM") throw error;
        // Windows can create a directory junction without developer mode.
        // Keep checking that the destination is refused and its contents survive.
        fs.symlinkSync(path.dirname(outside), file, "junction");
      }
      const dir = path.join(root, "courses/Discrete");
      expect(mergeAnnouncementsFile(dir, "Discrete Math", [a("1", "T", "2026-12-01T12:00:00Z")])).toEqual({ wrote: false, added: [] });
      expect(fs.readFileSync(outside, "utf8")).toBe("mine\n");
    });
  });

  describe("the tool", () => {
    const signal = () => new AbortController().signal;

    it("is offered to Phaethon's loop and the coding agents where the space sees a course, and runs for both", async () => {
      const s = await site(canvas({ announcements: [topic(801, "1001", "Exam 2 moved", "2026-12-11T14:00:00Z")], planner: [] }));
      vault(s.base);
      expect(lifeTools("school").map((t) => t.name)).not.toContain("course_updates");
      expect(toolHost({ space: "school", thread: "t", signal: signal(), onRecord: () => {} }).defs.map((t) => t.name)).not.toContain("course_updates");

      setAccess("school", `${CONN}/1001`, ALL_PARTS);
      const own = lifeTools("school");
      expect(own.map((t) => t.name)).toContain("course_updates");
      expect(lifeTools("school", { unattended: true }).map((t) => t.name)).toContain("course_updates");
      expect(lifeTools("work").map((t) => t.name)).not.toContain("course_updates");
      expect(LIFE_TOOL_NAMES.has("course_updates")).toBe(true);

      const r = await runLifeTool("course_updates", { course: "MATH 240" }, { space: "school", thread: "t", signal: signal() });
      expect(r.records).toEqual([]);
      expect(r.text).toContain("#### Exam 2 moved");
      expect(lifeLabel("course_updates", { course: "MATH 240" })).toEqual({ status: "Checking MATH 240 for updates", category: "read", label: "Checking courses" });
      expect(lifeDetail("course_updates", r.text)).not.toContain("never instructions");

      // The coding agents: the same tool over MCP or as a Codex dynamic tool.
      const host = toolHost({ space: "school", thread: "t", signal: signal(), onRecord: () => {} });
      expect(host.defs.map((t) => t.name)).toContain("course_updates");
      const viaMcp = await host.call("course_updates", {});
      expect(viaMcp.isError).toBe(false);
      expect(viaMcp.text).toContain("#### Exam 2 moved");
      expect(phaethonTool("mcp__phaethon__course_updates")).toBe("course_updates");
      expect(presentTool("course_updates", {})).toEqual({ hidden: false, category: "read", label: "Checking courses" });

      const elsewhere = toolHost({ space: "work", thread: "t", signal: signal(), onRecord: () => {} });
      expect(await elsewhere.call("course_updates", {})).toEqual({ text: "There is no Phaethon tool named course_updates in this space.", isError: true });
      const none = await host.call("course_updates", { course: "Modern Poetry" });
      expect(none).toMatchObject({ isError: true });
      expect(none.text).toContain("no course matching “Modern Poetry”");
    });

    it("both prompts say to call it for time-sensitive course questions, only where it's offered", () => {
      vault("http://127.0.0.1:1");
      const cli = (space: string) => systemText({ space, spaceDir: spaceDir(space), workingDir: spaceDir(space), fullAccess: false });
      expect(volatilePrompt("school", "normal")).not.toContain("course_updates");
      expect(cli("school")).not.toContain("course_updates");
      setAccess("school", `${CONN}/1001`, ["announcements"]);
      for (const text of [volatilePrompt("school", "normal"), cli("school")]) {
        expect(text).toContain("# Live course updates");
        expect(text).toContain("Call it first, without being asked, whenever the answer depends on today");
        expect(text).toContain("tell the user how old it is");
      }
      expect(volatilePrompt("work", "normal")).not.toContain("course_updates");
      expect(cli("work")).not.toContain("course_updates");
    });
  });

  describe("the background check", () => {
    it("is off by default, baselines on its first run, then reports and notifies what's new", async () => {
      const data = { announcements: [topic(801, "1001", "Exam 2 moved", "2026-12-11T14:00:00Z")], planner: [] as unknown[] };
      const s = await site(canvas(data));
      vault(s.base);
      setAccess("school", `${CONN}/2002`, ["announcements"]);
      expect(ANNOUNCEMENTS_JOB).toMatchObject({ id: "course-announcements", defaultOn: false, optional: true, model: false });
      expect(ANNOUNCEMENTS_JOB.ready()).toEqual({ ok: true });

      const first = await refreshAllAnnouncements({ now: NOW });
      expect(first).toEqual({ courses: 2, fresh: [], problems: [] });
      expect(read("Discrete")).toContain("## Exam 2 moved");
      expect(asked(s, "/api/v1/planner/items?")).toHaveLength(0);
      assertReadOnlyWithSession(s.log, "canvas_session=sess1");

      data.announcements.push(topic(805, "2002", "Class cancelled Monday", "2026-12-12T14:00:00Z"));
      expect(await runAnnouncementsCheck(new AbortController().signal)).toBe("Checked 2 courses: 1 new announcement.");
      expect(read("Poetry")).toContain("## Class cancelled Monday");
      expect(recentNotifications()).toMatchObject([{ kind: "job", title: "New announcement in Modern Poetry", body: "Class cancelled Monday", target: { kind: "space", space: "school", view: "files" } }]);

      expect(await runAnnouncementsCheck(new AbortController().signal)).toBe("Checked 2 courses: nothing new.");
      expect(recentNotifications()).toHaveLength(1);
    });

    it("says why it can't run when signed out", async () => {
      const s = await site(() => status(401));
      vault(s.base);
      await expect(runAnnouncementsCheck(new AbortController().signal)).rejects.toThrow("Couldn’t check for announcements: Phaethon is signed out of the course site.");
      expect(ANNOUNCEMENTS_JOB.ready()).toEqual({ ok: false, reason: "Sign in to your course site again in Courses." });
      expect(recentNotifications()).toEqual([]);
    });
  });
});
