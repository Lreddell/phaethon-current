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
    expect(md).toContain("## Spring 2027 (upcoming)");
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

/**
 * The same audit as a school's current Stellic sends it (the shape IU's came in, with a made-up
 * student): years are both a count of the student's years and a date, a course signed up for next
 * term says so, credits are counted finely, and the whole degree's count rides in the audit.
 */
describe("an audit in the shape Stellic sends now", () => {
  const grade = (letter: string) => ({ letter, display_letter: letter, in_progress: false, is_fail: false, type: "final" });
  const taken = { code: "CSCI-C 200", name: "Intro to Computers & Programming", units: 4, semester: 1, year: 0, physical_year: 2025, grade: grade("A"), registration_status: "Enrolled" };
  const taking = { code: "CSCI-C 241", name: "Discrete Structures", units: 3, semester: 1, year: 1, physical_year: 2026, grade: null, registration_status: "Enrolled" };
  const next = { code: "CSCI-C 343", name: "Data Structures", units: 4, semester: 2, year: 1, physical_year: 2027, grade: null, registration_status: "Enrolled" };
  const fine = (taken: number, in_progress: number, registered: number, remaining: number) => ({ units_summary: { taken, in_progress, registered, waitlisted: 0, cart: 0, planned: 0, pre_registered: 0, remaining } });
  const sets = (x: number, lines: string, more: object = {}) => ({ type: "xfromcourseset", type_string: lines, data: { x, ...more }, is_hidden: false });
  const p: Payloads = {
    init: {
      username: "jstudent",
      current_semester: 1,
      current_year: 2026,
      all_semesters: { "1": { name: "fall", physical_order: 3 }, "2": { name: "spring", physical_order: 1 }, "3": { name: "summer", physical_order: 2 } },
      program_types: [{ id: 8, name: "major" }, { id: 9, name: "minor" }],
      university_settings: { unit_text: "credit", screen_name: "Test State University" },
    },
    profile: { first_name: "Jo", last_name: "Student", level_name: "Sophomore", term_joined: { semester: 1, year: 2025 }, expected_graduation_usem: null, default_plan_id: "p1" },
    audit: {
      req_tree: {
        id: 1,
        programs: [
          {
            id: 10,
            screen_name: "Computer Science B.S.",
            constraints: [{ type: "anyxof", type_string: "Fulfill all of the following requirements" }, { type: "dc", type_string: "Courses may double count without any limit with other programs" }],
            choices: [
              {
                id: 11,
                screen_name: "Core courses",
                constraints: [{ type: "anyxof", type_string: "Fulfill all of the following requirements" }],
                choices: [
                  { id: 12, screen_name: "CSCI-C 241", choices: [], constraints: [sets(1, "Take at least 1.0 course that matches the following:\nCSCI-H 241 (hidden from the student unless taken) \nCSCI-C 241 \n")] },
                  { id: 13, screen_name: "CSCI-C 343", choices: [], constraints: [sets(1, "Take at least 1.0 course that matches the following:\nCSCI-C 343 \n")] },
                ],
              },
              {
                id: 14,
                screen_name: "45 Credit Hours of CSCI",
                is_check: true,
                choices: [],
                constraints: [
                  sets(45, "Take at least 45.0 units that match the following:\nCourse within one of these ranges: CSCI-C 2~-CSCI-C 4~ \n", { is_units: true }),
                  { type: "alwayshide", type_string: "Courses that are only counting towards this requirement are listed below", data: { hide_unless_attempted: false } },
                ],
              },
              {
                id: 15,
                screen_name: "Transition to Calculus",
                choices: [],
                constraints: [
                  sets(2, "Take at least 2.0 courses that match the following:\nMATH-M 119, MATH-X 201 \n"),
                  { type: "alwayshide", type_string: "This requirement will only be displayed to students that have taken any of the listed courses", data: { hide_unless_attempted: true } },
                ],
              },
            ],
          },
        ],
      },
      programs: [{ id: 500, name: "Computer Science B.S.", type: 8, student_context: { enrolled: true, req_id: 10, catalog_term: { semester: 1, year: 2025 }, plan_program_type: { type: "stndr", type_display: "Standard" } } }],
      audit_data: {
        "10": { satisfied: false, satisfied_status: null, chosen: { courses: [taken, taking, next] }, cards_remaining: [], units_summary: { taken: 4, planned: 0, registered: 7, total: 11 }, progress_data: fine(4, 3, 4, 58) },
        "11": { satisfied: false, satisfied_status: null, chosen: { courses: [taking, next] }, cards_remaining: [], progress_data: fine(0, 3, 4, 0) },
        // Satisfied, by a course that hasn't been graded yet.
        "12": { satisfied: true, satisfied_status: null, chosen: { courses: [taking] }, cards_remaining: [], progress_data: fine(0, 3, 0, 0) },
        "13": { satisfied: true, satisfied_status: null, chosen: { courses: [next] }, cards_remaining: [], progress_data: fine(0, 0, 4, 0) },
        // A check across the program: the site counts what is there and leaves "remaining" at nothing.
        "14": { satisfied: false, satisfied_status: null, chosen: { courses: [] }, cards_remaining: [], units_summary: { taken: 4, planned: 0, registered: 7, total: 11 }, progress_data: fine(4, 3, 4, 0) },
        "15": { satisfied: false, satisfied_status: null, chosen: { courses: [] }, cards_remaining: [{ requirement_id: 15, units: 3 }], num_taken: 0, num_planned: 0, num_remaining: 2, progress_data: fine(0, 0, 0, 6) },
      },
      course_plan_info: {
        "CSCI-C 200": [{ code: "CSCI-C 200", status: "taken", progress_status: "taken", is_registered: true, semester: 1, year: 2025, logical_year: 0, units: 4, grade: grade("A") }],
        "CSCI-C 241": [{ code: "CSCI-C 241", status: "planned", progress_status: "in_progress", is_registered: true, semester: 1, year: 2026, logical_year: 1, units: 3, grade: null }],
        "CSCI-C 343": [{ code: "CSCI-C 343", status: "planned", progress_status: "registered", is_registered: true, semester: 2, year: 2027, logical_year: 1, units: 4, grade: null }],
      },
      student_audit: { grades_summary: { c_gpa: 3.2, requirement_gpa: { "10": 4 } }, breakdown: { units_summary: { taken: 46, taking: 13, registered: 30, planned: 0, unplanned: 44 }, progress_data: fine(46, 13, 17, 44) } },
    },
    transcript: {
      student_transcript: {
        semesters: [
          { sem: 1, physical_year: 2025, term_gpa: 4, courses: [{ ...taken, year: undefined, semester: undefined, is_credit_earned: true, registration_status: { type: "enrolled", screen_name: "Enrolled" } }] },
          { sem: 2, physical_year: 2026, term_gpa: null, courses: [] },
          { sem: 1, physical_year: 2026, term_gpa: null, courses: [{ code: "CSCI-C 241", name: "Discrete Structures", units: 3, grade: null, is_credit_earned: false, registration_status: { type: "enrolled" } }] },
          { sem: 2, physical_year: 2027, term_gpa: null, courses: [{ code: "CSCI-C 343", name: "Data Structures", units: 4, grade: null, is_credit_earned: false, registration_status: { type: "enrolled" } }] },
        ],
        exam_credits: { courses: [{ code: "HIST-H 105", name: "American History I", units: 3, grade: grade("T"), is_credit_earned: true, EXCLUDED_FROM_GPA: true, sem: 1, physical_year: 2025 }] },
        tr_credit: { courses: [] },
        test_scores: [{ academic_test: { external_id: "MP", title: "Math Placement" }, attempted: "2025-06-01", score_display: "82" }],
      },
    },
    notes: [],
  };
  const d = parseDegree(structuredClone(p), AT);
  const major = d.programs[0]!;

  it("counts the degree from the audit itself, with what is signed up for apart from what is under way", () => {
    expect(d.units).toEqual({ earned: 46, inProgress: 13, registered: 17, planned: 0, remaining: 44, total: 120 });
    expect([major.name, major.kind, major.catalog, major.status]).toEqual(["Computer Science B.S.", "Major", "Fall 2025", "inProgress"]);
    expect(major.units).toEqual({ earned: 4, inProgress: 3, registered: 4, planned: 0, remaining: 58, total: 69 });
  });

  it("dates a course by the calendar, and tells this term's course from next term's", () => {
    const core = major.requirements[0]!;
    expect(core.courses).toEqual([
      { code: "CSCI-C 241", title: "Discrete Structures", units: 3, term: "Fall 2026", status: "inProgress" },
      { code: "CSCI-C 343", title: "Data Structures", units: 4, term: "Spring 2027", status: "registered" },
    ]);
    expect(d.terms.map((t) => [t.name, t.future, t.courses.map((c) => c.status).join()])).toEqual([
      ["Fall 2025", false, "taken"],
      ["Fall 2026", false, "inProgress"],
      ["Spring 2027", true, "registered"],
    ]);
  });

  it("doesn't call a requirement done on a course still to be graded, and takes a credit rule's own amount", () => {
    const [core, hours, ...rest] = major.requirements;
    expect(core!.parts.map((r) => [r.name, r.status, r.rule])).toEqual([
      // The set the page hides is left out of the rule, and a count loses its ".0".
      ["CSCI-C 241", "inProgress", "Take at least 1 course that matches the following: CSCI-C 241"],
      ["CSCI-C 343", "inProgress", "Take at least 1 course that matches the following: CSCI-C 343"],
    ]);
    expect(hours).toMatchObject({ name: "45 Credit Hours of CSCI", status: "inProgress", rule: "Take at least 45 units that match the following: Course within one of these ranges: CSCI-C 2~-CSCI-C 4~" });
    expect(hours!.units).toEqual({ earned: 4, inProgress: 3, registered: 4, planned: 0, remaining: 34, total: 45 });
    // An alternative the page shows only once a course counts for it.
    expect(rest).toEqual([]);
    // How the page is to draw or count is not a rule for the student.
    expect(JSON.stringify(d)).not.toMatch(/double count|listed below|only be displayed/i);
  });

  it("keeps credit for an exam and test scores, and words all of it on the pages", () => {
    expect(d.transfer).toEqual([{ code: "HIST-H 105", title: "American History I", units: 3, grade: "T", status: "taken", note: "exam credit" }]);
    expect(d.tests).toEqual([{ title: "Math Placement", score: "82" }]);
    const courses = coursesMarkdown(d, "stellic.example.edu");
    expect(courses).toContain("## Spring 2027 (upcoming)");
    expect(courses).toContain("| CSCI-C 343 | Data Structures | 4 | registered |");
    expect(courses).toContain("## Exam credit");
    expect(progressMarkdown(d, "stellic.example.edu")).toContain("46 of 120 credits earned, 13 in progress, 17 registered");
  });
});
