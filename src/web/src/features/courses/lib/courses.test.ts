import { describe, expect, test } from "vitest";

import { applyImportEvent, endText, finishRun, newRun, SIGNED_OUT_DURING_IMPORT, stepText, type Run } from "#shared/course-import.ts";
import { coursesWithout, hiddenCourses, reachOf } from "./reach";
import { busyText, nextSyncRun, scopeRun, selectCourseRun } from "./runs";
import { courseFolder, courseMatches, folderKey, GENERAL, reconcile, resolveChoice, sameFolder } from "./selection";
import { checkAddress, connectionName, formatBytes, hostOf, isCancelled, isSignedOut, typeLabel } from "./sites";
import { untilTerminal } from "./stream";
import type { CourseInfo, LmsImportEvent } from "./types";

describe("addresses", () => {
  const ex = "canvas.yourschool.edu";
  test("an https origin, or what is wrong in plain words", () => {
    expect(checkAddress("  school.instructure.com/courses/1 ", ex)).toEqual({ ok: true, address: "https://school.instructure.com" });
    expect(checkAddress("https://canvas.example.edu", ex)).toEqual({ ok: true, address: "https://canvas.example.edu" });
    expect(checkAddress("", ex)).toEqual({ ok: false, problem: `Type your course site’s address, for example ${ex}.` });
    expect(checkAddress("canvas example.edu", ex)).toMatchObject({ ok: false, problem: expect.stringMatching(/no spaces/) });
    expect(checkAddress("http://canvas.example.edu", ex)).toMatchObject({ ok: false, problem: expect.stringMatching(/secure addresses/) });
    expect(checkAddress("https://me:pw@canvas.example.edu", ex)).toMatchObject({ ok: false, problem: expect.stringMatching(/name and password/) });
    expect(checkAddress("localhost", ex)).toMatchObject({ ok: false, problem: expect.stringMatching(/missing its ending/) });
    expect(checkAddress("canvas.example.edu.", ex)).toMatchObject({ ok: false, problem: expect.stringMatching(/missing its ending/) });
  });

  test("names, errors and sizes", () => {
    expect(hostOf("school.instructure.com")).toBe("school.instructure.com");
    expect(connectionName({ address: "https://school.instructure.com" })).toBe("school.instructure.com");
    expect(connectionName({ address: "https://school.instructure.com", schoolName: "School" })).toBe("School");
    expect(isSignedOut("signedOut")).toBe(true);
    expect(isSignedOut("You’ve been signed out of Canvas")).toBe(true);
    expect(isCancelled(" Cancelled ")).toBe(true);
    expect(formatBytes(2048)).toBe("2 KB");
    expect(formatBytes(1.5 * 1024 * 1024)).toBe("1.5 MB");
    expect(typeLabel("files/syllabus.pdf")).toBe("PDF");
    expect(typeLabel("x.weird")).toBe("WEIRD");
  });
});

describe("course selection", () => {
  const calc: CourseInfo = { key: "c1/102", connection: "c1", courseId: "102", name: "Calculus II", folder: "courses/Calculus II" };

  test("folders with and without the courses/ prefix are the same course", () => {
    expect(folderKey("courses/Calculus II")).toBe("Calculus II");
    expect(courseFolder("Calculus II")).toBe("courses/Calculus II");
    expect(sameFolder("Calculus II", "courses/calculus ii")).toBe(true);
    // Plan's folder (no prefix) selects the imported course.
    expect(resolveChoice([calc], { folder: "Calculus II", name: "Calculus II" })).toEqual({ key: "c1/102", folder: "courses/Calculus II", name: "Calculus II" });
    // Before access loads: the folder-only selection still has the prefixed folder, so Study finds the course.
    expect(resolveChoice([], { folder: "Calculus II", name: "Calculus II" })).toEqual({ key: "folder:Calculus II", folder: "courses/Calculus II", name: "Calculus II" });
    expect(resolveChoice([], { connection: "c1", courseId: "102", folder: "courses/Calculus II", name: "x" })!.key).toBe("c1/102");
  });

  test("reconciling keeps imported, folder-only and general choices, and drops courses no longer seen", () => {
    expect(reconcile([calc], { key: "folder:Calculus II", folder: "courses/Calculus II", name: "Calc" })).toEqual({ key: "c1/102", folder: "courses/Calculus II", name: "Calculus II" });
    expect(reconcile([], { key: "folder:Old", folder: "courses/Old", name: "Old" })).toEqual({ key: "folder:Old", folder: "courses/Old", name: "Old" });
    expect(reconcile([], { key: GENERAL, folder: GENERAL, name: "General" })?.key).toBe(GENERAL);
    expect(reconcile([], { key: "c1/102", folder: "courses/Calculus II", name: "Calculus II" })).toBeNull();
  });

  test("matching saved course names and folders", () => {
    expect(courseMatches("Calculus II", "courses/Calculus II", "Calculus II")).toBe(true);
    expect(courseMatches("courses/calculus ii", "Calculus II", "x")).toBe(true);
    expect(courseMatches(undefined, GENERAL, "General")).toBe(true);
    expect(courseMatches("Calc", GENERAL, "General")).toBe(false);
    expect(courseMatches(undefined, "courses/Calculus II", "Calculus II")).toBe(false);
  });
});

describe("course reach", () => {
  const view = {
    spaces: ["school", "work"],
    courses: [
      { key: "c1/1", connection: "c1", courseId: "1", name: "A", folder: "courses/A" },
      { key: "c1/2", connection: "c1", courseId: "2", name: "B", folder: "courses/B" },
    ],
    access: { school: { "c1/1": ["files" as const], "c1/2": ["grades" as const, "files" as const], gone: ["files" as const] }, work: {} },
    problems: [],
  };
  test("none, part, or nothing to say", () => {
    expect(hiddenCourses(reachOf(view, "work"))).toBe("none");
    expect(hiddenCourses(reachOf(view, "school"), "assignments")).toBe("part");
    expect(hiddenCourses(reachOf(view, "school"), "grades")).toBeNull();
    expect(hiddenCourses(reachOf({ ...view, courses: [] }, "work"))).toBeNull();
    expect(coursesWithout(reachOf(view, "school"), "grades")).toBe(1);
  });
});

describe("import run", () => {
  const start = () => newRun(1, "school", ["school"], "c1", "School", [
    { id: "101", name: "Discrete" },
    { id: "102", name: "Calculus II" },
  ]);
  const apply = (r: Run, ...events: LmsImportEvent[]) => events.reduce((x, e) => applyImportEvent(x, e).run, r);
  const imported = { type: "course" as const, folder: "courses/Discrete", files: 12, readings: 1, links: 5, skipped: [] as string[] };

  test("progress, then each course, then done", () => {
    let r = apply(start(), { type: "progress", course: "101", step: "files", done: 2, total: 4 });
    expect(stepText(r.courses[0]!)).toBe("Downloading files: 2 of 4");
    r = apply(r, { ...imported, course: "101" }, { type: "progress", course: "102", step: "reading", done: 0, total: 1 });
    expect(r.courses[0]!.result?.files).toBe(12);
    r = apply(r, { type: "error", message: "Calculus II: the site said you don’t have access" });
    expect(r.courses[1]!.failed).toBe("The site said you don’t have access");
    r = apply(r, { type: "done" });
    expect(r.status).toBe("done");
    expect(endText(r)).toBe("1 of 2 courses imported.");
  });

  test("a course event arriving late, after the command returned, still counts: only done ends the run", () => {
    // The command resolved; the store doesn't finish on that. The big course event lands, then done.
    let r = apply(start(), { type: "progress", course: "101", step: "writing", done: 0, total: 1 });
    r = apply(r, { ...imported, course: "101" }, { ...imported, course: "102", folder: "courses/Calculus II" }, { type: "done" });
    expect(r.courses.map((c) => c.failed)).toEqual([undefined, undefined]);
    expect(endText(r)).toBe("2 courses imported.");
    // Anything after the end is ignored.
    expect(apply(r, { type: "error", message: "late" })).toBe(r);
  });

  test("signed out partway stops the run; cancelled marks the rest stopped; notes without a course", () => {
    let r = apply(start(), { type: "progress", course: "101", step: "files", done: 1, total: 4 }, { type: "error", message: "signedOut" });
    expect(r.status).toBe("failed");
    expect(r.error).toBe(SIGNED_OUT_DURING_IMPORT);
    expect(r.courses[1]!.failed).toBe("You were signed out before this one.");
    r = apply(start(), { type: "error", message: "Some courses aren’t on the site any more." });
    expect(r.notes).toEqual(["Some courses aren’t on the site any more."]);
    r = apply(r, { ...imported, course: "101" }, { type: "cancelled" });
    expect(r.status).toBe("cancelled");
    expect(r.courses[1]!.failed).toBe("Stopped");
    expect(endText(r)).toBe("Import stopped · 1 course saved.");
    expect(finishRun(r, "done")).toBe(r);
  });
});

describe("the user's run and the Canvas sync", () => {
  const rows = [
    { id: "c1/101", name: "Discrete" },
    { id: "c1/102", name: "Calculus II" },
    { id: "c2/201", name: "World History" },
  ];
  const mine = (key: number, status: Run["status"] = "running"): Run => ({ ...newRun(key, "school", [], "c1", "School", rows.slice(0, 2)), update: true, status });
  const sync = (key: number, status: Run["status"] = "running"): Run => ({ ...newRun(key, "", [], "c1", "", rows), update: true, autoSync: true, status });

  test("a running run comes first, the user's before the sync's; else the newer one", () => {
    expect(selectCourseRun({ run: mine(1), syncRun: sync(2) })?.key).toBe(1);
    expect(selectCourseRun({ run: mine(3, "done"), syncRun: sync(2) })?.key).toBe(2);
    expect(selectCourseRun({ run: mine(3, "done"), syncRun: sync(2, "done") })?.key).toBe(3);
    expect(selectCourseRun({ run: mine(1, "done"), syncRun: sync(2, "failed") })?.key).toBe(2);
    expect(selectCourseRun({ run: null, syncRun: null })).toBeNull();
  });

  test("what holds the one import at a time, in words", () => {
    expect(busyText(sync(1))).toBe("Canvas is syncing");
    expect(busyText(mine(1))).toBe("An update is running");
    expect(busyText({ ...mine(1), update: undefined })).toBe("An import is running");
    expect(busyText(mine(1, "done"))).toBeNull();
    expect(busyText(null)).toBeNull();
  });

  test("the core's sync messages: older and dismissed runs are ignored, and a running one keeps its Stop", () => {
    const shown = { ...sync(5), cancelling: true };
    expect(nextSyncRun(shown, sync(4), 0)).toBeNull();
    expect(nextSyncRun(null, sync(5), 5)).toBeNull();
    expect(nextSyncRun(null, sync(6), 5)?.key).toBe(6);
    expect(nextSyncRun(shown, sync(5), 0)?.cancelling).toBe(true);
    expect(nextSyncRun(shown, sync(5, "cancelled"), 0)?.cancelling).toBeUndefined();
    expect(nextSyncRun(shown, sync(7), 0)?.cancelling).toBeUndefined();
  });

  test("a chat shows the sync's rows for its own courses, ending as they did", () => {
    const visible = new Set(["c1/101", "c1/102"]);
    expect(scopeRun(sync(1), "school", visible)?.courses.map((c) => c.id)).toEqual(["c1/101", "c1/102"]);
    expect(scopeRun(sync(1), "school", new Set(["c3/1"]))).toBeNull();
    const ended: Run = { ...sync(1, "failed"), notes: ["a note"], school: "School", courses: [
      { ...sync(1).courses[0]!, result: { folder: "f", files: 1, readings: 0, links: 0, skipped: [] } },
      { ...sync(1).courses[1]!, result: { folder: "g", files: 1, readings: 0, links: 0, skipped: [] } },
      { ...sync(1).courses[2]!, failed: "You were signed out before this one." },
    ], signInConnection: "c2", error: "signed out" };
    const scoped = scopeRun(ended, "school", visible)!;
    expect(scoped).toMatchObject({ status: "done", error: undefined, signInConnection: undefined, notes: [], school: "" });
    const withHistory = scopeRun(ended, "school", new Set(["c1/101", "c2/201"]))!;
    expect(withHistory).toMatchObject({ status: "failed", error: "You were signed out before this one.", signInConnection: "c2" });
    expect(scopeRun({ ...sync(1), status: "cancelled" }, "school", visible)?.status).toBe("cancelled");
  });

  test("the user's own update shows only in its space, and only when this space sees all of it", () => {
    const visible = new Set(["c1/101", "c1/102"]);
    expect(scopeRun(mine(1), "school", visible)).toEqual(mine(1));
    expect(scopeRun(mine(1), "work", visible)).toBeNull();
    expect(scopeRun(mine(1), "school", new Set(["c1/101"]))).toBeNull();
    expect(scopeRun({ ...mine(1), update: undefined }, "school", visible)).toBeNull();
  });
});

describe("waiting for a stream's end", () => {
  const fakeTimers = () => {
    const pending: (() => void)[] = [];
    return { pending, timers: { set: (f: () => void) => pending.push(f), clear: () => void pending.splice(0) } };
  };

  test("a terminal event after the command resolved still ends the stream as terminal", async () => {
    const { pending, timers } = fakeTimers();
    const seen: string[] = [];
    let send!: (e: string) => void;
    const done = untilTerminal<string>((on) => ((send = on), Promise.resolve()), (e) => seen.push(e), (e) => e === "done", 15_000, timers);
    await Promise.resolve();
    await Promise.resolve();
    expect(pending).toHaveLength(1);
    send("course");
    send("done");
    expect(await done).toEqual({ kind: "terminal" });
    expect(seen).toEqual(["course", "done"]);
  });

  test("no terminal event: ends after the grace period; a rejection ends it with the error", async () => {
    const { pending, timers } = fakeTimers();
    const p = untilTerminal<string>(() => Promise.resolve(), () => {}, () => false, 15_000, timers);
    await Promise.resolve();
    await Promise.resolve();
    pending[0]!();
    expect(await p).toEqual({ kind: "timedOut" });
    expect(await untilTerminal<string>(() => Promise.reject("cancelled"), () => {}, () => false)).toEqual({ kind: "rejected", error: "cancelled" });
  });
});
