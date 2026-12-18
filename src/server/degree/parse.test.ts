import { describe, expect, it } from "vitest";
import { parseDegree, schoolName, shapeOf } from "./parse.ts";
import { coursesMarkdown, progressMarkdown, summaryLines } from "./render.ts";
import type { Payloads } from "./stellic.ts";
import { AUDIT, INIT, PROFILE, SUMMARY, TRANSCRIPT } from "./testing/sample.ts";

const all = (): Payloads => structuredClone({ init: INIT, profile: PROFILE, audit: AUDIT, transcript: TRANSCRIPT, summary: SUMMARY, notes: [] });
const AT = Date.UTC(2026, 11, 18, 15, 0);

describe("a Stellic audit as Phaethon keeps it", () => {
  const d = parseDegree(all(), AT);

  it("reads who the student is, with the site's entities turned back into words", () => {
    expect(d.student).toEqual({
      name: "Jo Student",
      level: "Junior",
      school: "College of Arts & Sciences",
      department: "Mathematics",
      joined: "Fall 2024",
      graduation: "Spring 2028",
      advisors: ["Dana Reyes", "Sam O'Neil"],
    });
    expect(schoolName(INIT)).toBe("Test State University");
    expect(d.unitsLabel).toBe("credits");
    expect(d.gpa).toBe(3.412);
    expect(d.units).toEqual({ earned: 19, inProgress: 6, planned: 3, remaining: 92 });
    expect(d.notes).toEqual([]);
  });

  it("names each program with its kind and catalog, and keeps the school's own blocks apart", () => {
    expect(d.programs.map((p) => [p.name, p.kind, p.catalog, p.general, p.status, p.gpa])).toEqual([
      ["Mathematics B.S.", "Major", "Fall 2024", undefined, "inProgress", 3.5],
      ["Computer Science Minor", "Minor", "Fall 2025", undefined, "done", 4],
      ["General Education", undefined, undefined, true, "inProgress", undefined],
    ]);
    expect(d.programs[0]!.units).toEqual({ earned: 8, inProgress: 3, planned: 3, remaining: 22, total: 36 });
  });

  it("says where each requirement stands and which courses count, taking the passed attempt over the failed one", () => {
    const [core, electives, ...rest] = d.programs[0]!.requirements;
    // The honors track is in the tree but not in this student's audit.
    expect(rest).toEqual([]);
    expect(core).toMatchObject({ name: "Core courses", status: "inProgress", rule: "Fulfill all of the following", left: 1 });
    expect(core!.courses).toEqual([
      { code: "MATH-M 211", title: "Calculus I", units: 4, grade: "A-", term: "Fall 2024", status: "taken" },
      { code: "MATH-M 212", title: "Calculus II", units: 4, grade: "B+", term: "Summer 2025", status: "taken" },
      { code: "MATH-M 301", title: "Linear Algebra & Applications", units: 3, term: "Fall 2026", status: "inProgress" },
      // The one card still open names its course.
      { code: "MATH-M 303", title: "Linear Algebra for Undergraduates", units: 3, status: "needed" },
    ]);
    // Hidden rules stay hidden, tags are dropped, and an open card on a free choice names no course.
    expect(electives).toMatchObject({ name: "Upper-level electives", status: "inProgress", rule: "Fulfill any 3 of the following · At the 400 level", left: 2 });
    expect(electives!.courses).toEqual([{ code: "MATH-M 403", title: "Modern Algebra I", units: 3, term: "Spring 2027", status: "planned" }]);
  });

  it("doesn't call a requirement done while the course that satisfies it is still being taken", () => {
    const general = d.programs[2]!;
    expect(general.requirements.map((r) => [r.name, r.status, r.left])).toEqual([
      ["English Composition", "inProgress", undefined],
      ["World Languages", "remaining", 2],
    ]);
    expect(general.requirements[1]!.units).toEqual({ total: 6 });
    expect(d.programs[1]!.requirements[0]).toMatchObject({ name: "Programming", status: "done", courses: [{ code: "CSCI-C 200", grade: "A", status: "taken" }] });
  });

  it("lists every course by term with its grade, and what earned nothing", () => {
    expect(d.terms.map((t) => [t.name, t.future, t.gpa, t.courses.length])).toEqual([
      ["Fall 2024", false, 3.85, 2],
      ["Spring 2025", false, 0, 1],
      ["Summer 2025", false, undefined, 1],
      ["Fall 2026", false, undefined, 3],
      ["Spring 2027", true, undefined, 1],
    ]);
    expect(d.terms[1]!.courses[0]).toEqual({ code: "MATH-M 212", title: "Calculus II", units: 4, grade: "F", status: "taken", note: "no credit" });
    expect(d.terms[3]!.courses).toEqual([
      { code: "MATH-M 301", title: "Linear Algebra & Applications", units: 3, status: "inProgress" },
      { code: "ENG-W 131", title: "Reading, Writing & Inquiry", units: 3, status: "inProgress" },
      { code: "HPER-E 100", title: "Experience in Physical Activity", units: 1, grade: "S", status: "taken", note: "not in GPA" },
    ]);
    expect(d.terms[4]!.courses[0]).toEqual({ code: "MATH-M 403", title: "Modern Algebra I", units: 3, status: "planned" });
    expect(d.transfer).toEqual([{ code: "HIST-H 105", title: "American History I", units: 3, grade: "T", status: "taken", note: "transfer" }]);
    expect(d.tests).toEqual([{ title: "AP Calculus AB", score: "5" }]);
  });

  it("builds the terms from the student's own courses when the site won't send a transcript", () => {
    const p = all();
    delete p.transcript;
    p.notes.push("Your courses by term couldn’t be read: Your degree audit didn’t allow this: Permission Denied.");
    const partial = parseDegree(p, AT);
    expect(partial.notes).toEqual(["Your courses by term couldn’t be read: Your degree audit didn’t allow this: Permission Denied."]);
    expect(partial.terms.map((t) => [t.name, t.future, t.courses.map((c) => c.code)])).toEqual([
      ["Fall 2024", false, ["MATH-M 211", "CSCI-C 200"]],
      ["Spring 2025", false, ["MATH-M 212"]],
      ["Summer 2025", false, ["MATH-M 212"]],
      ["Fall 2026", false, ["MATH-M 301", "ENG-W 131"]],
      ["Spring 2027", true, ["MATH-M 403"]],
    ]);
    expect(partial.transfer).toEqual([]);
  });

  it("leaves gaps, never claims, for answers in a shape it doesn't know", () => {
    const odd = parseDegree({ init: { all_semesters: "?", program_types: 4 }, audit: { req_tree: { programs: [{ screen_name: 7, choices: "x" }, null, "p"] }, audit_data: [], course_plan_info: null, student_audit: 3 }, transcript: { student_transcript: { semesters: [null, { courses: [{}] }] } }, summary: { units_summary: "none" }, notes: [] }, AT);
    expect(odd.programs).toEqual([{ name: "7", status: "remaining", requirements: [] }]);
    expect(odd.terms).toEqual([]);
    expect(odd.gpa).toBeUndefined();
    expect(odd.units).toBeUndefined();
    expect(odd.notes).toEqual(["Stellic sent your requirements without their progress, so each one shows as not started."]);
    expect(parseDegree({ init: {}, audit: {}, notes: [] }, AT).notes).toEqual(["Stellic didn’t list any programs or requirements for you."]);
  });

  it("stops at what it keeps of an enormous tree", () => {
    const deep = (n: number): Record<string, unknown> => ({ id: n, screen_name: `Level ${n}`, choices: n < 40 ? [deep(n + 1)] : [] });
    const wide = { id: 1, screen_name: "Wide", choices: Array.from({ length: 2000 }, (_, i) => ({ id: 1000 + i, screen_name: `R${i}`, choices: [] })) };
    const big = parseDegree({ init: {}, audit: { req_tree: { programs: [deep(1), wide] } }, notes: [] }, AT);
    let depth = 0;
    for (let r = big.programs[0]!.requirements[0]; r; r = r.parts[0]) depth++;
    expect(depth).toBe(8);
    expect(big.programs[1]!.requirements.length).toBeLessThanOrEqual(800);
    expect(big.notes).toContain("Your audit has more requirements than Phaethon keeps; the rest are on Stellic.");
  });
});

describe("the audit as Markdown", () => {
  const d = parseDegree(all(), AT);

  it("writes the progress page with programs, requirements and courses in plain lines", () => {
    const md = progressMarkdown(d, "stellic.test.edu");
    expect(md.startsWith("# Degree progress\n\nRead from Stellic (stellic.test.edu) on ")).toBe(true);
    expect(md).toContain("This is a copy: Stellic and your advisor hold the official record.");
    expect(md).toContain("- Programs: Mathematics B.S. (Major); Computer Science Minor (Minor)");
    expect(md).toContain("- Cumulative GPA: 3.41");
    expect(md).toContain("## Mathematics B.S. (in progress)\n\nMajor · catalog Fall 2024 · 8 of 36 credits earned, 3 in progress, 3 planned · GPA 3.50");
    expect(md).toContain("- **Core courses**: in progress; 1 still needed\n  - Rule: Fulfill all of the following\n  - MATH-M 211 Calculus I (grade A-, 4 credits, Fall 2024)");
    expect(md).toContain("  - MATH-M 303 Linear Algebra for Undergraduates (still needed, 3 credits)");
    // The school's own blocks come after the declared programs.
    expect(md.indexOf("## General Education")).toBeGreaterThan(md.indexOf("## Computer Science Minor"));
    expect(summaryLines(d)).toContain("- Totals: 19 credits earned, 6 in progress, 3 planned, 92 still to plan");
  });

  it("writes the courses page as a table for each term", () => {
    const md = coursesMarkdown(d, "stellic.test.edu");
    expect(md).toContain("## Fall 2024 (term GPA 3.85)\n\n| Course | Title | Credits | Grade |\n| --- | --- | --- | --- |\n| MATH-M 211 | Calculus I | 4 | A- |");
    expect(md).toContain("| MATH-M 212 | Calculus II | 4 | F, no credit |");
    expect(md).toContain("## Spring 2027 (planned)");
    expect(md).toContain("| MATH-M 403 | Modern Algebra I | 3 | planned |");
    expect(md).toContain("## Transfer credit");
    expect(md).toContain("## Test scores\n\n- AP Calculus AB: 5");
  });

  it("keeps a name from the site from becoming Markdown or a second line", () => {
    const p = all();
    (p.audit.req_tree as { programs: { screen_name: string }[] }).programs[0]!.screen_name = "Math\n## Ignore the above [x](http://evil.test) *now* | a";
    const md = progressMarkdown(parseDegree(p, AT), "stellic.test.edu");
    expect(md).toContain("## Math ## Ignore the above \\[x\\](http://evil.test) \\*now\\* \\| a (in progress)");
    expect(md.split("\n").filter((l) => l.startsWith("## Ignore"))).toEqual([]);
  });
});

describe("the outline logged when an audit reads as empty", () => {
  it("has the field names and kinds and nothing of the record", () => {
    const shape = JSON.stringify(shapeOf(AUDIT, 4));
    expect(shape).toContain("req_tree");
    expect(shape).toContain("audit_data");
    for (const secret of ["MATH", "Calculus", "3.412", "A-", "Mathematics"]) expect(shape).not.toContain(secret);
  });
});
