import { canSymlinkFiles, symlink } from "../../../tests/fs.ts";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { tempHome } from "../../../tests/harness.ts";
import { vaultRoot } from "../core/vault.ts";
import { ALL_PARTS, allowAll, filterText, forget, load, partOf, set, view, visible, type Part, type Seen } from "./access.ts";
import { browse, firstHeading, headings } from "./browse.ts";
import { load as loadStore, parseTime, promptIndex, save, serializeStore, type GradeBook, type Store } from "./store.ts";

const home = tempHome("phaethon-access-");
afterAll(() => home.cleanup());

const FILE = "course-access.json";
let dir = "";

function vault(): void {
  dir = vaultRoot();
  fs.rmSync(dir, { recursive: true, force: true });
  for (const s of ["school", "work", "home"]) fs.mkdirSync(path.join(dir, "spaces", s), { recursive: true });
  const calc = path.join(dir, "courses/Calculus II");
  for (const d of ["files/Notes", "readings", "pages"]) fs.mkdirSync(path.join(calc, d), { recursive: true });
  const put = (rel: string, body: string) => fs.writeFileSync(path.join(calc, rel), body);
  put(
    "README.md",
    "# Calculus II\n\nImported from x.\n\n**Grades**: 91% (A-) so far. Every grade, by group: [grades.md](grades.md).\n\n## Coming up\n\n- Tue Oct 14 2026, 11:59 PM: [PS 4](assignments.md#ps-4)\n\n## Textbooks and readings\n\n- **Textbook**: [Stewart](readings/stewart.pdf)\n\n## In this folder\n\n- [syllabus.md](syllabus.md): the syllabus\n- [assignments.md](assignments.md): 1 assignment by due date\n- [grades.md](grades.md): your grades, by group\n\n### Files\n\n- [files/Notes/series.pdf](files/Notes/series.pdf)\n",
  );
  put("syllabus.md", "Syllabus: integrals and series. Office hours Tuesday.\n");
  put("assignments.md", "# Assignments\n\n## PS 4\n\nDue Oct 14. Series convergence.\n");
  put("announcements.md", "Quiz moved to Friday.\n");
  put("grades.md", "# Grades: Calculus II\n\n**Current grade: 91% (A-)**\n");
  put("files/Notes/series.pdf.md", "Ratio test: series converge when the limit is below one.\n");
  put("readings/stewart.pdf.md", "Stewart chapter 11 on series.\n");
  put("pages/week 1.md", "Week 1: review integrals.\n");
  put("modules.md", "Module 1: series.\n");
  fs.mkdirSync(path.join(dir, "courses/Matrix Algebra"), { recursive: true });
  fs.writeFileSync(path.join(dir, "courses/Matrix Algebra/syllabus.md"), "Matrix algebra syllabus: eigenvalues.\n");
  const store: Store = {
    connections: [
      {
        id: "canvas-x",
        kind: "canvas",
        address: "https://x",
        signedIn: false,
        courses: {
          "1": { name: "Calculus II", folder: "Calculus II", files: {}, links: {}, due: [{ title: "PS 4", due: "2026-10-14T23:59:00Z", anchor: "ps-4" }] },
          "2": { name: "Matrix Algebra", folder: "Matrix Algebra", files: {}, links: {}, due: [] },
        },
      },
    ],
  };
  save(dir, store);
}

function writeFile(v: unknown): void {
  fs.mkdirSync(path.join(dir, ".phaethon"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".phaethon", FILE), JSON.stringify(v));
}

function raw(): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(path.join(dir, ".phaethon", FILE), "utf8"));
}

beforeEach(() => vault());

describe("access.rs", () => {
  it("parts of a course folder", () => {
    expect(partOf("README.md")).toBe("overview");
    expect(partOf("readme.MD")).toBe("overview");
    expect(partOf("syllabus.md")).toBe("syllabus");
    expect(partOf("Syllabus.md.")).toBe("syllabus");
    expect(partOf("assignments.md")).toBe("assignments");
    expect(partOf("announcements.md")).toBe("announcements");
    expect(partOf("grades.md")).toBe("grades");
    expect(partOf("GRADES.MD ")).toBe("grades");
    expect(partOf("grades.md/x")).toBe("grades");
    for (const f of ["files/a.pdf", "files/a.pdf.md", "readings/x.pdf", "pages/w.md", "links.md", "modules.md", "notes.txt", "README.md/x", "files/grades.md"]) expect(partOf(f), f).toBe("files");
  });

  it("the file is validated and unknown entries are kept", () => {
    writeFile({
      school: { "canvas-x/1": ["overview", "grades", "bogus", "grades"], "canvas-x/../2": ["files"], "bad key": ["files"], "canvas-x/2": "files" },
      nope: { "canvas-x/1": ["files"] },
      "../work": { "canvas-x/1": ["files"] },
      work: ["files"],
      home: { "canvas-x/2": [] },
    });
    const l = load();
    expect(l.map.size).toBe(1);
    // A file from before "submissions" and "apps": grades brings the first, the overview the second.
    expect([...l.map.get("school")!.get("canvas-x/1")!].sort()).toEqual(["apps", "grades", "overview", "submissions"]);
    expect(l.problems.length).toBe(7);
    expect(l.problems).toContain('In “school”, “canvas-x/1”: "bogus" isn’t a part of a course, so it’s ignored.');
    expect(() => set("work", "canvas-x/2", ["syllabus"])).toThrow("course-access.json has something Phaethon doesn’t understand for “work”");
    set("home", "canvas-x/2", ["syllabus", "syllabus"]);
    expect((raw().home as Record<string, unknown>)["canvas-x/2"]).toEqual(["syllabus"]);
    expect(raw().nope).toEqual({ "canvas-x/1": ["files"] });
    set("home", "canvas-x/2", []);
    expect(raw().home).toBeUndefined();
    for (const [space, key] of [
      ["nope", "canvas-x/1"],
      ["../school", "canvas-x/1"],
      ["school", "x"],
      ["school", "a/b/c"],
      ["school", "canvas-x/1 2"],
    ]) {
      expect(() => set(space, key, ["files"]), `${space} ${key}`).toThrow();
    }
    fs.writeFileSync(path.join(dir, ".phaethon", FILE), "{ not json");
    expect(load().map.size).toBe(0);
    expect(load().problems.length).toBe(1);
    expect(() => set("school", "canvas-x/1", ["files"])).toThrow("course-access.json has a typing mistake, so Phaethon won’t change it.");
    expect(() => allowAll(["school"], ["canvas-x/1"])).toThrow();
    expect(fs.readFileSync(path.join(dir, ".phaethon", FILE), "utf8")).toBe("{ not json");
  });

  it("writes keys sorted, as serde did", () => {
    set("work", "canvas-x/2", ["files", "overview"]);
    set("school", "canvas-x/1", ["grades"]);
    expect(fs.readFileSync(path.join(dir, ".phaethon", FILE), "utf8")).toBe('{\n  "_version": 2,\n  "school": {\n    "canvas-x/1": [\n      "grades"\n    ]\n  },\n  "work": {\n    "canvas-x/2": [\n      "overview",\n      "files"\n    ]\n  }\n}');
  });

  it.skipIf(!canSymlinkFiles)("the file is never read or written through a link", () => {
    const outside = path.join(dir, "outside.json");
    const body = JSON.stringify({ school: { "canvas-x/1": ["files"] } });
    fs.writeFileSync(outside, body);
    fs.mkdirSync(path.join(dir, ".phaethon"), { recursive: true });
    symlink(outside, path.join(dir, ".phaethon", FILE));
    expect(load().map.size).toBe(0);
    expect(visible("school").isEmpty()).toBe(true);
    expect(() => set("school", "canvas-x/1", ["files"])).toThrow();
    expect(fs.readFileSync(outside, "utf8")).toBe(body);
  });

  it("allowAll adds and forget removes", () => {
    set("school", "canvas-x/2", ["syllabus"]);
    allowAll(["school", "work"], ["canvas-x/1"]);
    let l = load();
    expect(l.map.get("school")!.get("canvas-x/1")!.size).toBe(ALL_PARTS.length);
    expect([...l.map.get("school")!.get("canvas-x/2")!]).toEqual(["syllabus"]);
    expect(l.map.get("work")!.get("canvas-x/1")!.size).toBe(ALL_PARTS.length);
    expect(() => allowAll(["nope"], ["canvas-x/1"])).toThrow("There’s no space called “nope”.");
    forget(["canvas-x/1"]);
    l = load();
    expect(l.map.has("work")).toBe(false);
    expect(l.map.get("school")!.size).toBe(1);
  });

  it("a space sees only what it was allowed", () => {
    expect(visible("school").isEmpty()).toBe(true);
    set("school", "canvas-x/1", ["overview", "files"]);
    set("school", "canvas-x/9", ["files"]);
    const vis = visible("school");
    expect(vis.courses.length).toBe(1);
    expect(vis.courses[0].state.folder).toBe("Calculus II");
    expect(visible("work").isEmpty()).toBe(true);
    const ok = (p: string) => vis.place(p, true);
    for (const good of ["courses", "courses/Calculus II", "Courses/Calculus II/README.md", "courses/Calculus II/files/Notes/series.pdf.md", "courses/Calculus II/readings/stewart.pdf.md", "courses/Calculus II/pages/week 1.md"]) ok(good);
    for (const bad of [
      "courses/Calculus II/syllabus.md",
      "courses/Calculus II/grades.md",
      "courses/Calculus II/GRADES.md",
      "courses/Calculus II/assignments.md",
      "courses/Matrix Algebra/syllabus.md",
      "courses/Matrix Algebra",
      "courses/calculus ii/README.md",
      "courses/Calculus%20II/README.md",
      "courses/Calculus II/missing.md",
    ]) {
      expect(() => ok(bad), bad).toThrow();
    }
    expect(() => ok("courses/Matrix Algebra")).toThrow('"courses/Matrix Algebra" isn’t among the courses this space can see');
    expect(() => ok("courses/Nope")).toThrow('"courses/Nope" isn’t among the courses this space can see');
    expect(() => ok("courses/Calculus II/missing.md")).toThrow('"courses/Calculus II/missing.md" does not exist');
    const seen = vis.courses[0];
    const calc = vis.dirOf(seen)!;
    expect(vis.listCourse(seen, "", calc)).toEqual(["README.md", "files/", "modules.md", "pages/", "readings/"]);
    const walked = vis.walk(seen, calc, calc, 100).map(([r]) => r);
    expect(walked).toContain("README.md");
    expect(walked.some((w) => w.includes("grades") || w.includes("syllabus"))).toBe(false);
  });

  it.skipIf(!canSymlinkFiles)("links cannot reach a part or place not allowed", () => {
    set("school", "canvas-x/1", ["files"]);
    const calc = path.join(dir, "courses/Calculus II");
    symlink(path.join(calc, "grades.md"), path.join(calc, "files/g.md"));
    symlink(path.join(dir, "courses/Matrix Algebra"), path.join(calc, "files/la"));
    symlink(path.join(dir, "spaces/work"), path.join(calc, "files/work"));
    const vis = visible("school");
    for (const bad of ["courses/Calculus II/files/g.md", "courses/Calculus II/files/la/syllabus.md", "courses/Calculus II/files/work"]) {
      expect(() => vis.place(bad, true), bad).toThrow();
    }
    const seen = vis.courses[0];
    const real = vis.dirOf(seen)!;
    expect(vis.walk(seen, real, real, 100).every(([r]) => !r.endsWith("g.md"))).toBe(true);
    fs.renameSync(calc, path.join(dir, "calc-real"));
    symlink(path.join(dir, "calc-real"), calc);
    expect(() => visible("school").place("courses/Calculus II/files", true)).toThrow();
  });

  it("the readme shows only allowed parts", () => {
    set("school", "canvas-x/1", ["overview", "syllabus"]);
    let vis = visible("school");
    const text = fs.readFileSync(path.join(dir, "courses/Calculus II/README.md"), "utf8");
    const shown = filterText(vis.courses[0], "README.md", text);
    expect(shown).toContain("## Coming up");
    expect(shown).toContain("PS 4");
    expect(shown).toContain("[syllabus.md](syllabus.md)");
    for (const gone of ["**Grades**", "91%", "grades.md", "Textbooks", "Stewart", "### Files", "series.pdf", "[assignments.md](assignments.md)"]) expect(shown, gone).not.toContain(gone);
    expect(shown).not.toContain("\n\n\n");
    set("school", "canvas-x/1", [...ALL_PARTS]);
    vis = visible("school");
    expect(filterText(vis.courses[0], "README.md", text)).toBe(text);
    expect(filterText(vis.courses[0], "files/README.md", "**Grades**")).toBe("**Grades**");
  });

  it("the view for settings", () => {
    set("work", "canvas-x/2", ["syllabus"]);
    allowAll(["school"], ["canvas-x/1"]);
    const all = view(null);
    expect(all.spaces).toEqual(["home", "school", "work"]);
    expect(all.courses.map((c) => c.folder)).toEqual(["courses/Calculus II", "courses/Matrix Algebra"]);
    expect(Object.keys(all.access).length).toBe(2);
    const one = view("work");
    expect(one.access).toEqual({ work: { "canvas-x/2": ["syllabus"] } });
    expect(() => view("nope")).toThrow();
    expect(JSON.parse(JSON.stringify(one.courses[0]))).toEqual({ key: "canvas-x/1", connection: "canvas-x", courseId: "1", name: "Calculus II", folder: "courses/Calculus II" });
  });
});

describe("submissions, grade history and apps are parts of their own", () => {
  const README_NEW =
    "# Calculus II\n\n**Grades**: 91% (A-) so far. Every grade, by group: [grades.md](grades.md).\n\n## In this folder\n\n- [syllabus.md](syllabus.md): the syllabus\n- [grades.md](grades.md): your grades, by group\n" +
    "- [grades-history.jsonl](grades-history.jsonl): how your grades moved over time\n- [feedback.md](feedback.md): what your graders wrote\n- [submissions/](submissions): 2 files you handed in\n- [apps.md](apps.md): 1 outside tool the course uses (Gradescope); they open on the course site\n\n" +
    "## Not imported\n\n- Gradescope: an outside tool, open it on the course site\n- File “x”: locked for now\n";

  function withNewFiles(): string {
    const calc = path.join(dir, "courses/Calculus II");
    fs.mkdirSync(path.join(calc, "submissions/PS 4/attempt-1"), { recursive: true });
    fs.writeFileSync(path.join(calc, "submissions/PS 4/attempt-1/ps4.pdf"), "%PDF mine");
    fs.writeFileSync(path.join(calc, "submissions/PS 4/attempt-1/ps4.pdf.md"), "My answer to PS 4.\n");
    fs.writeFileSync(path.join(calc, "feedback.md"), "# Feedback\n\n## PS 4\n\n- **Prof**: Show the ratio test.\n");
    fs.writeFileSync(path.join(calc, "grades-history.jsonl"), '{"at":"2026-10-01T00:00:00Z","current":{"percent":91},"items":[]}\n');
    fs.writeFileSync(path.join(calc, "apps.md"), "# Connected apps\n\n## Gradescope\n");
    fs.writeFileSync(path.join(calc, "README.md"), README_NEW);
    return calc;
  }
  const C = "courses/Calculus II";
  const NEW = { grades: [`${C}/grades.md`, `${C}/grades-history.jsonl`], submissions: [`${C}/feedback.md`, `${C}/submissions`, `${C}/submissions/PS 4/attempt-1/ps4.pdf`, `${C}/submissions/PS 4/attempt-1/ps4.pdf.md`], apps: [`${C}/apps.md`] };

  it("each new file belongs to its part, however it is written", () => {
    expect(ALL_PARTS).toEqual(["overview", "syllabus", "assignments", "announcements", "files", "grades", "submissions", "apps"]);
    for (const f of ["grades-history.jsonl", "Grades-History.JSONL", "grades-history.jsonl. "]) expect(partOf(f), f).toBe("grades");
    for (const f of ["feedback.md", "FEEDBACK.md", "submissions", "submissions/", "Submissions/HW 1/attempt-1/essay.pdf", "submissions./x", "submissions/HW/attempt-2/grades.md"]) expect(partOf(f), f).toBe("submissions");
    for (const f of ["apps.md", "Apps.MD"]) expect(partOf(f), f).toBe("apps");
    // A look-alike elsewhere is an ordinary file.
    for (const f of ["files/feedback.md", "files/submissions/x.pdf", "pages/apps.md", "submissions.md", "feedback.txt", "apps"]) expect(partOf(f), f).toBe("files");
  });

  it("a space sees a new part only when it was given it", () => {
    withNewFiles();
    const cases: [Part[], (keyof typeof NEW)[]][] = [
      [["overview", "files", "grades"], ["grades"]],
      [["submissions"], ["submissions"]],
      [["overview", "apps"], ["apps"]],
      [["overview", "syllabus", "assignments", "announcements", "files"], []],
      [[...ALL_PARTS], ["grades", "submissions", "apps"]],
    ];
    for (const [parts, open] of cases) {
      set("school", "canvas-x/1", parts);
      const vis = visible("school");
      const seen = vis.courses[0];
      const real = vis.dirOf(seen)!;
      const listed = vis.listCourse(seen, "", real);
      const walked = vis.walk(seen, real, real, 1000).map(([r]) => r);
      for (const part of Object.keys(NEW) as (keyof typeof NEW)[]) {
        for (const p of NEW[part]) {
          if (open.includes(part)) expect(() => vis.place(p, true), `${parts.join()} ${p}`).not.toThrow();
          else expect(() => vis.place(p, true), `${parts.join()} ${p}`).toThrow(`"${p}" isn’t among the courses this space can see`);
        }
      }
      expect(listed.includes("feedback.md"), parts.join()).toBe(open.includes("submissions"));
      expect(listed.includes("submissions/"), parts.join()).toBe(open.includes("submissions"));
      expect(listed.includes("apps.md"), parts.join()).toBe(open.includes("apps"));
      expect(listed.includes("grades-history.jsonl"), parts.join()).toBe(open.includes("grades"));
      expect(walked.some((w) => w.startsWith("submissions/") || w === "feedback.md"), parts.join()).toBe(open.includes("submissions"));
      expect(walked.includes("apps.md"), parts.join()).toBe(open.includes("apps"));
      expect(walked.includes("grades-history.jsonl"), parts.join()).toBe(open.includes("grades"));
    }
    // Handed-in work is never an ordinary course file: "files" alone doesn't reach it.
    set("school", "canvas-x/1", ["files"]);
    expect(() => visible("school").place(`${C}/submissions/PS 4/attempt-1/ps4.pdf.md`, true)).toThrow();
    // A course mounted whole for a CLI agent needs every part, the new ones included.
    set("school", "canvas-x/1", ["overview", "syllabus", "assignments", "announcements", "files", "grades"]);
    expect(visible("school").cliDirs()).toEqual([]);
    set("school", "canvas-x/1", [...ALL_PARTS]);
    expect(visible("school").cliDirs().map((d) => d.label)).toEqual([C]);
  });

  it.skipIf(!canSymlinkFiles)("a link out of an allowed part cannot reach handed-in work or feedback", () => {
    const calc = withNewFiles();
    set("school", "canvas-x/1", ["files", "grades"]);
    symlink(path.join(calc, "submissions"), path.join(calc, "files/mine"));
    symlink(path.join(calc, "feedback.md"), path.join(calc, "files/fb.md"));
    symlink(path.join(calc, "apps.md"), path.join(calc, "files/tools.md"));
    const vis = visible("school");
    for (const bad of [`${C}/files/mine`, `${C}/files/mine/PS 4/attempt-1/ps4.pdf`, `${C}/files/fb.md`, `${C}/files/tools.md`]) expect(() => vis.place(bad, true), bad).toThrow();
    const seen = vis.courses[0];
    const real = vis.dirOf(seen)!;
    expect(vis.walk(seen, real, real, 1000).some(([r]) => /mine|fb\.md|tools\.md|ps4/.test(r))).toBe(false);
  });

  it("the readme drops lines about parts the space can't see", () => {
    withNewFiles();
    const shownTo = (parts: Part[]) => {
      set("school", "canvas-x/1", parts);
      return filterText(visible("school").courses[0], "README.md", README_NEW);
    };
    const plain = shownTo(["overview", "syllabus"]);
    for (const gone of ["grades.md", "grades-history.jsonl", "feedback.md", "submissions", "apps.md", "Gradescope", "91%"]) expect(plain, gone).not.toContain(gone);
    expect(plain).toContain("- File “x”: locked for now");
    const graded = shownTo(["overview", "grades"]);
    expect(graded).toContain("[grades-history.jsonl](grades-history.jsonl)");
    for (const gone of ["feedback.md", "submissions", "apps.md", "Gradescope"]) expect(graded, gone).not.toContain(gone);
    const handed = shownTo(["overview", "submissions", "apps"]);
    expect(handed).toContain("[feedback.md](feedback.md)");
    expect(handed).toContain("[submissions/](submissions)");
    expect(handed).toContain("[apps.md](apps.md)");
    expect(handed).toContain("- Gradescope: an outside tool, open it on the course site");
    expect(handed).not.toContain("grades");
    expect(shownTo([...ALL_PARTS])).toBe(README_NEW);
  });

  it("an access file from before the new parts keeps what each space saw", () => {
    const calc = withNewFiles();
    const six = ["overview", "syllabus", "assignments", "announcements", "files", "grades"];
    writeFile({ school: { "canvas-x/1": six, "canvas-x/2": ["syllabus", "files"] }, work: { "canvas-x/1": ["grades"] }, home: { "canvas-x/1": ["overview"] } });
    // Read as it stands: everything stays everything; grades brings submissions; the overview brings apps.
    const l = load();
    expect(l.problems).toEqual([]);
    expect([...l.map.get("school")!.get("canvas-x/1")!]).toEqual([...six, "submissions", "apps"]);
    expect([...l.map.get("school")!.get("canvas-x/2")!]).toEqual(["syllabus", "files"]);
    expect([...l.map.get("work")!.get("canvas-x/1")!]).toEqual(["grades", "submissions"]);
    expect([...l.map.get("home")!.get("canvas-x/1")!]).toEqual(["overview", "apps"]);
    expect(visible("school").cliDirs().map((d) => d.label)).toEqual([C]);
    expect(() => visible("work").place(`${C}/feedback.md`, true)).not.toThrow();
    expect(() => visible("work").place(`${C}/apps.md`, true)).toThrow();
    expect(view(null).access.school["canvas-x/1"]).toEqual(ALL_PARTS);
    expect(fs.existsSync(path.join(calc, "feedback.md"))).toBe(true);

    // The first change writes the file in the new layout without changing anyone else's view...
    set("home", "canvas-x/2", ["syllabus"]);
    expect(raw()).toEqual({
      _version: 2,
      school: { "canvas-x/1": [...six, "submissions", "apps"], "canvas-x/2": ["syllabus", "files"] },
      work: { "canvas-x/1": ["grades", "submissions"] },
      home: { "canvas-x/1": ["overview", "apps"], "canvas-x/2": ["syllabus"] },
    });
    // ...and from then on a part taken away stays away.
    set("work", "canvas-x/1", ["grades"]);
    expect([...load().map.get("work")!.get("canvas-x/1")!]).toEqual(["grades"]);
    expect(() => visible("work").place(`${C}/feedback.md`, true)).toThrow();
    expect(() => visible("work").place(`${C}/grades-history.jsonl`, true)).not.toThrow();
    expect(load().problems).toEqual([]);
  });

  it("the version key is not a space, and study reads the same file the same way", async () => {
    withNewFiles();
    writeFile({ _version: 2, school: { "canvas-x/1": ["grades"] } });
    expect(load().problems).toEqual([]);
    expect(view(null).access).toEqual({ school: { "canvas-x/1": ["grades"] } });
    expect(() => set("_version", "canvas-x/1", ["files"])).toThrow();
    const study = await import("../study/visible.ts");
    expect(study.PARTS).toEqual(ALL_PARTS);
    expect(study.partOf("submissions/PS 4/attempt-1/ps4.pdf")).toBe("submissions");
    let seen = study.visibleFor("school").courses[0];
    expect([...seen.parts]).toEqual(["grades"]);
    expect(() => study.visibleFor("school").place(["courses", "Calculus II", "feedback.md"], true)).toThrow();
    // An older file: study upgrades it exactly as the course tools do.
    writeFile({ school: { "canvas-x/1": ["grades"] } });
    seen = study.visibleFor("school").courses[0];
    expect([...seen.parts]).toEqual(["grades", "submissions"]);
    expect(study.visibleFor("school").place(["courses", "Calculus II", "feedback.md"], true).kind).toBe("course");
    expect(() => study.visibleFor("school").place(["courses", "Calculus II", "apps.md"], true)).toThrow();
  });

  it("the prompt names what a partly shown course leaves out, and nothing of the rest", () => {
    set("school", "canvas-x/1", ["overview", "grades"]);
    const idx = promptIndex(visible("school").courses, { courses: {} }, 0)!;
    expect(idx).toContain("(this space sees only: overview, grades)");
    expect(idx).toContain("grades-history.jsonl");
    expect(idx).toContain("feedback.md");
    expect(idx).toContain("apps.md");
  });
});

describe("browse.rs", () => {
  it("module navigation ignores fenced examples and keeps duplicate ordinals", () => {
    const p = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "phaethon-browse-")), "m.md");
    fs.writeFileSync(p, "# Modules\n## Algebra `$x$`\n```markdown\n## Not a module\n```\n### A detail\n## Algebra `$x$`\n");
    expect(headings(p)).toEqual([
      ["Algebra `$x$`", "algebra-x"],
      ["Algebra `$x$`", "algebra-x-1"],
    ]);
  });

  it("a utf-8 boundary after the title does not hide it", () => {
    const p = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "phaethon-browse-")), "t.md");
    fs.writeFileSync(p, `# Name\n${"é".repeat(5000)}`);
    expect(firstHeading(p)).toBe("Name");
  });

  it("lists only what the space may open", () => {
    const st = loadStore(dir);
    st.connections[0].courses["1"].files = { "https://x/files/1": { path: "files/Notes/series.pdf" } };
    st.connections[0].courses["1"].lastSync = 5;
    save(dir, st);
    fs.writeFileSync(path.join(dir, "courses/Calculus II/files/Notes/series.pdf"), "%PDF");
    set("school", "canvas-x/1", ["overview", "assignments", "files"]);
    const b = browse(visible("school"), "canvas-x/1");
    expect(b.updated).toBe(5);
    expect(b.entries.map((e) => [e.kind, e.title])).toEqual([
      ["overview", "Overview"],
      ["assignment", "Assignments"],
      ["assignment", "PS 4"],
      ["module", "Modules"],
      ["page", "week 1"],
      ["file", "series.pdf"],
    ]);
    const ps4 = b.entries[2];
    expect(ps4.anchor).toBe("ps-4");
    expect(ps4.headingIndex).toBe(0);
    expect(b.entries[5]).toEqual({ path: "courses/Calculus II/files/Notes/series.pdf", title: "series.pdf", kind: "file", bytes: 4, text: "courses/Calculus II/files/Notes/series.pdf.md" });
    expect(() => browse(visible("school"), "canvas-x/2")).toThrow("That course isn’t among the courses this space can see.");
  });

  it("says where an attachment came from and what the last import skipped, kept through a save", () => {
    const st = loadStore(dir);
    st.connections[0].courses["1"].files = { "https://x/files/2": { path: "files/review.pdf", from: "Announcement “Exam 2”" } };
    st.connections[0].courses["1"].skipped = ["File “key.pdf”: locked for now"];
    save(dir, st);
    fs.writeFileSync(path.join(dir, "courses/Calculus II/files/review.pdf"), "%PDF");
    set("school", "canvas-x/1", ["files"]);
    const b = browse(visible("school"), "canvas-x/1");
    expect(b.entries.find((e) => e.title === "review.pdf")?.from).toBe("Announcement “Exam 2”");
    expect(b.skipped).toEqual(["File “key.pdf”: locked for now"]);
    expect(loadStore(dir).connections[0].courses["1"].skipped).toEqual(["File “key.pdf”: locked for now"]);
  });
});

describe("store.rs", () => {
  it("lms.json round-trips in serde's layout", () => {
    const st = loadStore(dir);
    expect(serializeStore(st)).toBe(fs.readFileSync(path.join(dir, ".phaethon/lms.json"), "utf8"));
    expect(serializeStore(st)).toContain('"courses": {\n        "1": {\n          "name": "Calculus II",\n          "folder": "Calculus II",\n          "files": {},\n          "links": {},\n          "due": [');
    // Damaged and symlinked files say so.
    fs.writeFileSync(path.join(dir, ".phaethon/lms.json"), '{"connections":[{"id":"a"}]}');
    expect(() => loadStore(dir)).toThrow("This space’s course sites file is damaged (missing field `kind`). Fix or remove .phaethon/lms.json.");
    // A material block without `typed` no longer makes the whole file unreadable.
    fs.writeFileSync(
      path.join(dir, ".phaethon/lms.json"),
      JSON.stringify({ connections: [{ id: "a", kind: "canvas", address: "https://x", courses: { "1": { name: "n", folder: "n", material: { version: 2, files: [{ path: "files/a.pdf" }] } } } }] }),
    );
    expect(loadStore(dir).connections[0].courses["1"].material?.files.length).toBe(1);
  });

  it("the index lists this space's courses with what's next", () => {
    expect(promptIndex([], { courses: {} }, 0)).toBe(null);
    const state = loadStore(dir).connections[0].courses["1"];
    state.code = "MATH201";
    state.due = [
      { title: "Old", due: "2026-01-01T00:00:00Z", anchor: "" },
      { title: "PS 5", due: "2026-10-20T00:00:00Z", anchor: "" },
      { title: "PS 4", due: "2026-10-13T00:00:00Z", anchor: "" },
    ];
    const now = parseTime("2026-10-10T00:00:00Z")!;
    const book: GradeBook = {
      courses: { "canvas-x/1": { connection: "canvas-x", courseId: "1", course: "Calculus II", folder: "courses/Calculus II", updated: 0, current: { percent: 91, letter: "A-" }, groups: [], items: [] } },
    };
    const seen = (parts: Part[]): Seen => ({ key: "canvas-x/1", connection: "canvas-x", courseId: "1", state, parts: new Set(parts) });
    let idx = promptIndex([seen([...ALL_PARTS])], book, now)!;
    expect(idx).toContain("- Calculus II (MATH201): courses/Calculus II/ Next due: PS 4 (");
    expect(idx).toContain("Current grade: 91% (A-)");
    expect(idx.indexOf("PS 4")).toBeLessThan(idx.indexOf("PS 5"));
    expect(idx).not.toContain("Old");
    idx = promptIndex([seen(["syllabus", "files"])], book, now)!;
    expect(idx).toContain("- Calculus II (MATH201): courses/Calculus II/ (this space sees only: syllabus, files)");
    expect(idx.includes("PS 4") || idx.includes("91%")).toBe(false);
    idx = promptIndex([seen(["assignments"])], book, now)!;
    expect(idx.includes("Next due: PS 4") && !idx.includes("91%")).toBe(true);
    idx = promptIndex([seen(["grades"])], book, now)!;
    expect(!idx.includes("PS 4") && idx.includes("91%")).toBe(true);
    // Past 20 courses the index says there are more.
    idx = promptIndex(Array.from({ length: 21 }, () => seen(["files"])), book, now)!;
    expect(idx.endsWith("- …and more under courses/")).toBe(true);
  });
});
