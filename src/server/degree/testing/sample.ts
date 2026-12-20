/**
 * Tests only: what Stellic's page calls answer for one made-up student, in the
 * shapes its script reads (see ../stellic.ts and ../parse.ts). Nobody's real
 * record.
 */

type Raw = Record<string, unknown>;

const leaf = (id: number, code: string, name: string, units = 3): Raw => ({
  id,
  uid: `r-${id}`,
  course_parent_id: id + 1000,
  screen_name: code,
  constraints: [{ type: "course", type_string: "Course", data: { course: { code, name, units } } }],
  choices: [],
});

export const INIT: Raw = {
  success: true,
  username: "jstudent",
  first_name: "Jo",
  last_name: "Student",
  role: "student",
  all_semesters: { "1": { name: "fall", sub_semesters: [] }, "2": { name: "spring", sub_semesters: [] }, "3": { name: "summer", sub_semesters: [] } },
  program_types: [
    { id: 1, name: "major", is_major: true },
    { id: 2, name: "minor", is_major: false },
  ],
  class_levels: { "1": "Freshman", "2": "Sophomore", "3": "Junior", "4": "Senior" },
  university_settings: { screen_name: "Test State University", unit_text: "credit" },
};

export const PROFILE: Raw = {
  success: true,
  first_name: "Jo",
  last_name: "Student",
  default_plan_id: 7001,
  plans: [{ id: 7001 }, { id: 7002 }],
  level: 3,
  term_joined: { semester: 1, year: 2024 },
  expected_graduation_usem: { semester: 2, year: 2028 },
  primary_advisor: { first_name: "Dana", last_name: "Reyes" },
  secondary_advisors: [{ first_name: "Sam", last_name: "O&#39;Neil" }],
  school: "College of Arts &amp; Sciences",
  department: "Mathematics",
};

export const AUDIT: Raw = {
  success: true,
  req_tree: {
    programs: [
      {
        id: 100,
        uid: "p-100",
        screen_name: "Mathematics B.S.",
        min_units: 36,
        constraints: [],
        choices: [
          {
            id: 110,
            uid: "r-110",
            screen_name: "Core courses",
            constraints: [{ type: "allof", type_string: "Fulfill all of the following" }],
            choices: [leaf(111, "MATH-M 211", "Calculus I", 4), leaf(112, "MATH-M 212", "Calculus II", 4), leaf(113, "MATH-M 301", "Linear Algebra &amp; Applications"), leaf(114, "MATH-M 303", "Linear Algebra for Undergraduates")],
          },
          {
            id: 120,
            uid: "r-120",
            screen_name: "Upper-level electives",
            constraints: [
              { type: "anyxof", type_string: "Fulfill any 3 of the following", comment: "At the <b>400 level</b>" },
              { type: "gpa", type_string: "Internal check", is_hidden: true },
            ],
            choices: [leaf(121, "MATH-M 403", "Modern Algebra I"), leaf(122, "MATH-M 413", "Analysis I"), leaf(123, "MATH-M 463", "Probability")],
          },
          // An alternative the student isn't on: the tree lists it, the audit doesn't weigh it.
          { id: 130, uid: "r-130", screen_name: "Honors track", constraints: [], choices: [leaf(131, "MATH-S 499", "Honors Thesis")] },
        ],
      },
      {
        id: 200,
        uid: "p-200",
        screen_name: "Computer Science Minor",
        min_units: 15,
        constraints: [],
        choices: [{ id: 210, uid: "r-210", screen_name: "Programming", constraints: [{ type: "allof", type_string: "Fulfill all of the following" }], choices: [leaf(211, "CSCI-C 200", "Intro to Computers &amp; Programming", 4)] }],
      },
      {
        id: 300,
        uid: "p-300",
        screen_name: "General Education",
        is_uni_req: true,
        constraints: [],
        choices: [
          { id: 310, uid: "r-310", screen_name: "English Composition", constraints: [], choices: [leaf(311, "ENG-W 131", "Reading, Writing &amp; Inquiry")] },
          { id: 320, uid: "r-320", screen_name: "World Languages", constraints: [{ type: "units", type_string: "Complete 6 credits" }], min_units: 6, choices: [] },
        ],
      },
    ],
  },
  audit_data: {
    "100": { satisfied: false, units_summary: { taken: 8, taking: 3, registered: 0, planned: 3, unplanned: 22, total: 36 } },
    "110": {
      satisfied: false,
      num_remaining: 1,
      num_taken: 2,
      chosen: { courses: [{ code: "MATH-M 211" }, { code: "MATH-M 212" }, { code: "MATH-M 301" }] },
      cards_remaining: [{ requirement_id: 1114, units: 3 }],
    },
    "120": { satisfied: false, num_remaining: 2, num_planned: 1, chosen: { courses: [{ code: "MATH-M 403" }] }, cards_remaining: [{ requirement_id: 9120, units: 3 }] },
    "200": { satisfied: true, satisfied_status: "taken", units_summary: { taken: 15, total: 15 } },
    "210": { satisfied: true, satisfied_status: "taken", chosen: { courses: [{ code: "CSCI-C 200" }] } },
    "300": { satisfied: false },
    "310": { satisfied: true, satisfied_status: "taking", chosen: { courses: [{ code: "ENG-W 131" }] } },
    "320": { satisfied: false, num_remaining: 2 },
  },
  course_plan_info: {
    "MATH-M 211": [{ name: "Calculus I", units: 4, semester: 1, year: 2024, grade: "A-", status: "taken" }],
    "MATH-M 212": [
      { name: "Calculus II", units: 4, semester: 2, year: 2025, grade: { display_letter: "F", letter: "F", is_fail: true }, status: "taken" },
      { name: "Calculus II", units: 4, semester: 3, year: 2025, grade: { display_letter: "B+", letter: "B+", is_fail: false }, status: "taken" },
    ],
    "MATH-M 301": [{ name: "Linear Algebra &amp; Applications", units: 3, semester: 1, year: 2026, status: "taking", is_registered: true }],
    "MATH-M 403": [{ name: "Modern Algebra I", units: 3, semester: 2, year: 2027, status: "planned" }],
    "CSCI-C 200": [{ name: "Intro to Computers &amp; Programming", units: 4, semester: 1, year: 2024, grade: "A", status: "taken" }],
    "ENG-W 131": [{ name: "Reading, Writing &amp; Inquiry", units: 3, semester: 1, year: 2026, status: "taking", is_registered: true }],
  },
  student_audit: { grades_summary: { c_gpa: 3.412, requirement_gpa: { "100": 3.5, "200": "4.00" } } },
  programs: [
    { id: 1, student_context: { req_id: 100, catalog_term: { semester: 1, year: 2024 }, plan_program_type: 1 } },
    { id: 2, student_context: { req_id: 200, catalog_term: { semester: 1, year: 2025 }, plan_program_type: 2 } },
  ],
};

export const TRANSCRIPT: Raw = {
  success: true,
  student_transcript: {
    semesters: [
      {
        sem: 1,
        physical_year: 2024,
        title: "Fall 2024",
        is_in_future: false,
        term_gpa: 3.85,
        courses: [
          { code: "MATH-M 211", name: "Calculus I", units: 4, grade: "A-", is_credit_earned: true },
          { code: "CSCI-C 200", name: "Intro to Computers &amp; Programming", units: 4, grade: "A", is_credit_earned: true },
        ],
      },
      { sem: 2, physical_year: 2025, title: "Spring 2025", is_in_future: false, term_gpa: 0, courses: [{ code: "MATH-M 212", name: "Calculus II", units: 4, grade: { display_letter: "F", is_fail: true }, is_credit_earned: false }] },
      { sem: 3, physical_year: 2025, is_in_future: false, courses: [{ code: "MATH-M 212", name: "Calculus II", units: 4, grade: "B+", is_credit_earned: true }] },
      {
        sem: 1,
        physical_year: 2026,
        title: "Fall 2026",
        is_in_future: false,
        courses: [
          { code: "MATH-M 301", name: "Linear Algebra &amp; Applications", units: 3 },
          { code: "ENG-W 131", name: "Reading, Writing &amp; Inquiry", units: 3 },
          { code: "HPER-E 100", name: "Experience in Physical Activity", units: 1, grade: "S", is_excluded_from_gpa: true, is_credit_earned: true },
        ],
      },
      { sem: 2, physical_year: 2027, title: "Spring 2027", is_in_future: true, courses: [{ code: "MATH-M 403", name: "Modern Algebra I", units: 3, is_planned: true }] },
      { sem: 1, physical_year: 2027, title: "Fall 2027", is_in_future: true, courses: [] },
    ],
    tr_credit: { courses: [{ code: "HIST-H 105", name: "American History I", units: 3, grade: "T" }] },
    test_scores: [{ title: "AP Calculus AB", score_display: "5" }, { score_display: "no title" }],
  },
};

export const SUMMARY: Raw = { success: true, units_summary: { taken: 19, taking: 6, registered: 0, planned: 3, unplanned: 92, unmatched: 0 } };

/** The answer Stellic gives someone it won't show a thing to. */
export const DENIED: Raw = { success: false, message: { code: 403, text: "Permission Denied." } };
