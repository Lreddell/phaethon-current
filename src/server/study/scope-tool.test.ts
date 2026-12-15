import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tempHome } from "../../../tests/harness.ts";
import { ensureVault, vaultRoot } from "../core/vault.ts";
import { cached } from "./scope.ts";
import { findCourse, runScopeTool, scopeTools } from "./scope-tool.ts";
import { ALL, Scripted, fixture, put } from "./testing.ts";

const env = tempHome();
afterAll(() => env.cleanup());
beforeAll(() => ensureVault());

function course() {
  const root = vaultRoot();
  fs.rmSync(path.join(root, "courses"), { recursive: true, force: true });
  fs.rmSync(path.join(root, ".phaethon", "scope"), { recursive: true, force: true });
  put("courses/GEO101/files/Exam 2 topics.pdf.md", "# Text of Exam 2 topics.pdf\n\nThe exam covers everything after Exam 1.");
  put("courses/GEO101/files/Lecture 9 Minerals.pptx.md", "# Text of Lecture 9 Minerals.pptx\n\nA mineral is a naturally occurring crystalline solid.");
  put("courses/GEO101/files/Worksheet 9- Rocks.pdf.md", "# Text of Worksheet 9- Rocks.pdf\n\nIgneous rock forms when magma cools.");
  return fixture("s", [["GEO101", ALL]], { GEO101: { name: "Intro to Geology", code: "EAS-G 101" } });
}

const MAP = JSON.stringify({
  topics: [
    { id: "v", title: "Minerals and crystals", terms: ["crystalline"], weight: 2, evidence: [{ source: "courses/GEO101/files/Lecture 9 Minerals.pptx", quote: "A mineral is a naturally occurring crystalline solid." }] },
    { id: "s", title: "Igneous rocks", terms: ["magma"], weight: 3, evidence: [{ source: "courses/GEO101/files/Worksheet 9- Rocks.pdf", quote: "Igneous rock forms when magma cools." }] },
  ],
  exams: [{ title: "Exam 2", includes: ["v", "s"], summary: "everything after Exam 1", evidence: [{ source: "courses/GEO101/files/Exam 2 topics.pdf", quote: "The exam covers everything after Exam 1." }] }],
});

describe("course_scope", () => {
  it("is offered where the space sees a course, and finds it by folder, name or code", () => {
    const vis = course();
    expect(scopeTools("s").map((t) => t.name)).toEqual(["course_scope"]);
    for (const asked of ["GEO101", "courses/GEO101/", "intro to geology", "EAS-G 101", "g101"]) expect(findCourse(vis, asked).state.folder).toBe("GEO101");
    expect(() => findCourse(vis, "Chemistry")).toThrow(/can't see a course/);
  });

  it("maps a course that wasn't mapped, then lists every topic an exam covers with the files that teach it", async () => {
    const vis = course();
    expect(cached(vis, vis.courses[0]!, null)).toBeNull();
    const model = new Scripted([MAP]);
    const text = await runScopeTool({ course: "Intro to Geology", exam: "exam 2" }, { space: "s", signal: new AbortController().signal, model });
    expect(model.calls()).toBe(1);
    expect(text).toContain("Mapped just now");
    expect(text).toContain("### Exam 2: every topic to cover, and the files that teach it");
    expect(text).toMatch(/- Minerals and crystals: courses\/GEO101\/files\/Lecture 9 Minerals\.pptx/);
    expect(text).toMatch(/- Igneous rocks: courses\/GEO101\/files\/Worksheet 9- Rocks\.pdf/);
    // Mapped once: the next call reads the saved map without asking the model.
    const again = new Scripted([]);
    const second = await runScopeTool({ course: "GEO101" }, { space: "s", signal: new AbortController().signal, model: again });
    expect(again.calls()).toBe(0);
    expect(second).not.toContain("Mapped just now");
    expect(second).toContain("Minerals and crystals");
    // A course file changing doesn't map it again (that takes minutes): the map says it is older.
    await new Promise((r) => setTimeout(r, 20));
    put("courses/GEO101/announcements.md", "# Announcements\n\nOffice hours moved.");
    const stale = await runScopeTool({ course: "GEO101" }, { space: "s", signal: new AbortController().signal, model: again });
    expect(again.calls()).toBe(0);
    expect(stale).toContain("Mapped before the course's newest files");
    // Asked to, it maps again.
    const fresh = new Scripted([MAP]);
    expect(await runScopeTool({ course: "GEO101", refresh: true }, { space: "s", signal: new AbortController().signal, model: fresh })).toContain("Mapped just now");
    expect(fresh.calls()).toBe(1);
    const missing = await runScopeTool({ course: "GEO101", exam: "Final" }, { space: "s", signal: new AbortController().signal, model: again });
    expect(missing).toContain("No exam called “Final”");
  });
});
