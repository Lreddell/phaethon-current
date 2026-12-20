/**
 * Fake core for the education screens (Study, Grades, Plan, Courses), with
 * payloads shaped like the core's (research F-ui §4, scripts/ui-preview/mock-ipc.js).
 * State lives in memory for the page's life. Scenarios (`#mock&scenario=…`):
 * `empty` (nothing imported, no decks), `nomodel` (short answers can't be
 * graded, making fails with a model error), `signedout` (the site's session
 * ended), `signin-cancelled` (the sign-in window is closed).
 */
import { applyImportEvent, finishRun, newRun, type Run } from "#shared/course-import.ts";
import type { Degree, DegreeView } from "#shared/degree.ts";
import type { MockChannel } from "../mock-core";
import { mockScenario } from "../mock-core";

type Args = Record<string, unknown>;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const DAY = 86_400_000;
const scenario = mockScenario();
const fresh = scenario === "fresh";
const empty = scenario === "empty" || fresh;

function spaceOk(args: Args) {
  if (!spaces.some((s) => s.id === args.space)) throw `space "${String(args.space)}" does not exist in this vault`;
}

/** More spaces than fit in a column each, so the access list shows its scale (Settings › Courses). Shared with settings-agents' list. */
export const MORE_SPACES = [
  { id: "study-group", name: "Study group", description: "", hue: 200, educationEnabled: true, lastUsed: null },
  { id: "lab", name: "Lab notebook", description: "", hue: 110, educationEnabled: false, lastUsed: null },
  { id: "thesis", name: "Senior thesis", description: "Reading notes and drafts", hue: 320, educationEnabled: false, lastUsed: null },
  { id: "internship", name: "Internship", description: "", hue: 60, educationEnabled: false, lastUsed: null },
  { id: "robotics", name: "Robotics club", description: "", hue: 285, educationEnabled: false, lastUsed: null },
  { id: "travel", name: "Travel", description: "", hue: 175, educationEnabled: false, lastUsed: null },
  { id: "reading", name: "Reading list", description: "", hue: 30, educationEnabled: false, lastUsed: null },
  { id: "language", name: "Language exchange", description: "", hue: 345, educationEnabled: false, lastUsed: null },
  { id: "side", name: "Side projects", description: "", hue: 90, educationEnabled: false, lastUsed: null },
];

const spaces = fresh
  ? [
      { id: "school", name: "School", description: "Classes this term", hue: 250, educationEnabled: true, lastUsed: Date.now() },
      { id: "work", name: "Work", description: "Projects & notes", hue: 150, educationEnabled: false, lastUsed: Date.now() - DAY },
    ]
  : [
      { id: "school", name: "School", description: "Classes this term", hue: 250, educationEnabled: true, lastUsed: Date.now() },
      { id: "work", name: "Work", description: "Lab job", hue: 150, educationEnabled: true, lastUsed: Date.now() - DAY },
      { id: "personal", name: "Personal", description: "", hue: 20, educationEnabled: false, lastUsed: null },
      ...MORE_SPACES,
    ];

// ---- Course sites ----

const ALL = ["overview", "syllabus", "assignments", "announcements", "files", "grades", "submissions", "apps"];
// Names arrive the way a registrar stores them (term prefix, capitals, CRN); `folder` is what an import names the course's folder.
const lmsCourseList: { id: string; name: string; code?: string; term?: string; current: boolean; folder: string }[] = [
  { id: "101", name: "FA26: LOGIC AND DISCRETE MATH: 40211", code: "FA26-NF-MTH-214-001", term: "Fall 2026", current: true, folder: "Logic and Discrete Math" },
  { id: "102", name: "FA26: CALCULUS II - SEC 002: 40388", code: "FA26-NF-MTH-162-002", term: "Fall 2026", current: true, folder: "Calculus II" },
  { id: "103", name: "FA26: MIND AND BEHAVIOR: 41502", code: "FA26-NF-PSY-105-001", term: "Fall 2026", current: true, folder: "Mind and Behavior" },
  { id: "104", name: "FA26: BEGINNING SPANISH I: 41977", code: "FA26-NF-SPN-101-003", term: "Fall 2026", current: true, folder: "Beginning Spanish I" },
  { id: "105", name: "FA26: INTRO PLACEHOLDER STUDIES: 42010", code: "FA26-NF-PLC-100-001", term: "Fall 2026", current: true, folder: "Intro Placeholder Studies" },
  { id: "106", name: "FA26: WEB DESIGN WITH HTML AND CSS: 42288", code: "FA26-NF-CMP-140-001", term: "Fall 2026", current: true, folder: "Web Design with HTML and CSS" },
  { id: "90", name: "SP26: PROGRAMMING FOUNDATIONS: 30112", code: "SP26-NF-CMP-110-001", term: "Spring 2026", current: false, folder: "Programming Foundations" },
  { id: "91", name: "SP26: WRITING STUDIO: 30440", code: "SP26-NF-WRT-120-002", term: "Spring 2026", current: false, folder: "Writing Studio" },
  { id: "92", name: "SP26: GENERAL CHEMISTRY I LAB: 30871", code: "SP26-NF-CHM-111L-004", term: "Spring 2026", current: false, folder: "General Chemistry I Lab" },
  { id: "93", name: "SP26: US HISTORY SINCE 1877: 31004", code: "SP26-NF-HIS-202-001", term: "Spring 2026", current: false, folder: "US History Since 1877" },
  { id: "94", name: "SP26: PLACEHOLDER ETHICS: 31266", code: "SP26-NF-PHL-130-001", term: "Spring 2026", current: false, folder: "Placeholder Ethics" },
  { id: "95", name: "FA25: INTRO TO STATISTICS: 20333", code: "FA25-NF-MTH-120-005", term: "Fall 2025", current: false, folder: "Intro to Statistics" },
  { id: "96", name: "FA25: PUBLIC SPEAKING: 20519", code: "FA25-NF-COM-101-002", term: "Fall 2025", current: false, folder: "Public Speaking" },
  { id: "97", name: "FA25: FIRST-YEAR SEMINAR: 20077", code: "FA25-NF-FYS-100-011", term: "Fall 2025", current: false, folder: "First-Year Seminar" },
  { id: "98", name: "SU25: SAMPLE ART APPRECIATION: 10650", code: "SU25-NF-ART-105-001", term: "Summer 2025", current: false, folder: "Sample Art Appreciation" },
];
/** A second school's courses, named the way course sites send them (term, code and section in capitals). */
const ridgewayCourses = [
  ["r1", "FA26 BIO-1406-003 GENERAL BIOLOGY I"],
  ["r2", "FA26 BIO-1106-021 GENERAL BIOLOGY LAB I"],
  ["r3", "FA26 CHM-1311-002 INTRO TO CHEMISTRY II"],
  ["r4", "FA26 ENG-1302-014 COMPOSITION AND RHETORIC II"],
  ["r5", "FA26 HIS-2301-012 WORLD HISTORY OF THE AMERICAS"],
  ["r6", "FA26 PHY-2425-001 UNIVERSITY PHYSICS I"],
  ["r7", "FA26 STA-2381-005 STATISTICS FOR THE SCIENCES"],
  ["r8", "FA26 ART-1316-002 DRAWING STUDIO (Sec 02)"],
  ["r9", "FA26 ECO-2302-004 PRINCIPLES OF MICROECONOMICS"],
  ["r10", "FA26 PSY-2314-010 LIFESPAN DEVELOPMENT"],
  ["r11", "FA26 MUS-1306-001 MUSIC APPRECIATION"],
  ["r12", "FA26 GEO-1403-003 PHYSICAL GEOGRAPHY"],
  ["r13", "SP26 CS-1428-002 FOUNDATIONS OF COMPUTER SCIENCE I"],
  ["r14", "SP26 MAT-2413-006 CALCULUS I"],
  ["r15", "SP26 PHI-2306-001 INTRODUCTION TO ETHICS"],
  ["r16", "SP26 SPN-1412-008 BEGINNING SPANISH II"],
  ["r17", "SU26 KIN-1164-030 HEALTH AND WELLNESS CRN 48213"],
].map(([id, name]) => ({ id, name, folder: name, code: name.split(" ")[1], term: name.startsWith("FA") ? "Fall 2026" : name.startsWith("SP") ? "Spring 2026" : "Summer 2026", current: name.startsWith("FA") }));
const catalogOf = (connection: string) => (connection === "c2" ? ridgewayCourses : lmsCourseList);
const schools = [
  { name: "Northfield State University", address: "https://canvas.northfield.example" },
  { name: "Northfield State, Lakeview campus", address: "https://canvas.northfield.example" },
  { name: "Ridgeway College", address: "https://ridgeway.example" },
  { name: "Harbor Community College", address: "https://harbor.example" },
];
const connections: { id: string; kind: string; address: string; schoolName?: string; signedIn: boolean; lastSync?: number; courses: string[] }[] = empty
  ? []
  : [
      {
        id: "c1",
        kind: "canvas",
        address: "https://canvas.northfield.example",
        schoolName: "Northfield State University",
        signedIn: scenario !== "signedout",
        lastSync: Date.now() - 3 * DAY,
        courses: ["101", "102", "103", "105", "106", "90", "92", "93", "94", "95", "96", "97", "98"],
      },
      {
        id: "c2",
        kind: "brightspace",
        address: "https://ridgeway.example",
        schoolName: "Ridgeway College",
        signedIn: true,
        lastSync: Date.now() - DAY,
        courses: ridgewayCourses.map((c) => c.id),
      },
    ];
const access: Record<string, Record<string, string[]>> = empty
  ? {}
  : {
      school: {
        "c1/101": [...ALL],
        "c1/102": [...ALL],
        "c1/103": ["overview", "syllabus", "assignments", "announcements", "files"],
        "c1/105": [...ALL],
        "c1/106": [...ALL],
        ...Object.fromEntries(["r1", "r2", "r3", "r4", "r5", "r6", "r7", "r13", "r14", "r15", "r16"].map((id) => [`c2/${id}`, [...ALL]])),
        "c2/r8": ["overview", "syllabus", "assignments"],
      },
      work: { "c2/r7": [...ALL], "c2/r9": [...ALL] },
      "study-group": { "c1/101": [...ALL], "c2/r1": [...ALL], "c2/r3": [...ALL], "c2/r6": [...ALL], "c2/r7": [...ALL], "c2/r14": [...ALL] },
      lab: { "c2/r1": [...ALL], "c2/r2": [...ALL], "c2/r3": ["files"] },
      thesis: { "c2/r5": [...ALL] },
      internship: { "c2/r1": [...ALL], "c2/r9": [...ALL] },
      robotics: { "c2/r6": [...ALL], "c2/r13": [...ALL] },
      reading: { "c2/r5": [...ALL], "c2/r7": [...ALL], "c2/r15": [...ALL] },
      language: { "c1/104": [...ALL], "c2/r16": [...ALL] },
      side: { "c2/r7": [...ALL], "c2/r13": [...ALL] },
    };
const material = {
  "101": {
    documents: 14,
    typedDocuments: 12,
    handwritingPages: 6,
    unreadablePages: 1,
    pictures: 3,
    readability: "fair",
    lines: ["12 of 14 documents are typed.", "6 pages of handwriting were read by text recognition; 1 page couldn’t be read."],
    flagged: [
      { path: "files/Lecture notes/Week 3 board.pdf", handwriting: 4, unreadable: 1, pictures: 1 },
      { path: "files/Homework/Problem set 2 solutions.pdf", handwriting: 2, unreadable: 0, pictures: 2 },
    ],
  },
} as Record<string, unknown>;

function courseInfos() {
  return connections
    .flatMap((c) =>
      c.courses.map((id) => {
        const x = catalogOf(c.id).find((k) => k.id === id) ?? { name: id, code: undefined, term: undefined, folder: id };
        return {
          key: `${c.id}/${id}`,
          connection: c.id,
          courseId: id,
          name: x.name,
          ...(x.code ? { code: x.code } : {}),
          ...(x.term ? { term: x.term } : {}),
          folder: `courses/${x.folder}`,
          ...(material[id] ? { material: material[id] } : {}),
        };
      }),
    )
    .sort((a, b) => a.name.localeCompare(b.name));
}

const contentEntries = (name: string) => [
  { path: `courses/${name}/overview.md`, title: "Overview", kind: "overview" },
  { path: `courses/${name}/syllabus.md`, title: "Syllabus", kind: "page" },
  { path: `courses/${name}/modules.md`, title: "Week 1: Propositional logic", kind: "module", anchor: "week-1", headingIndex: 1 },
  { path: `courses/${name}/modules.md`, title: "Week 2: Sets and set operations", kind: "module", anchor: "week-2", headingIndex: 2 },
  { path: `courses/${name}/modules.md`, title: "Week 3: Functions", kind: "module", anchor: "week-3", headingIndex: 3 },
  { path: `courses/${name}/assignments.md`, title: "Homework 5: Functions and relations", kind: "assignment", anchor: "homework-5" },
  { path: `courses/${name}/assignments.md`, title: "Homework 6: Induction", kind: "assignment", anchor: "homework-6" },
  { path: `courses/${name}/files/syllabus.pdf`, title: "syllabus.pdf", kind: "file", bytes: 2048 * 61 },
  { path: `courses/${name}/files/Lecture notes/Week 3 board.pdf`, title: "Week 3 board.pdf", kind: "file", bytes: 1024 * 1024 * 3.2 },
  { path: `courses/${name}/files/Course notes chapter 2.pdf`, title: "Course notes chapter 2.pdf", kind: "file", bytes: 1024 * 1024 * 8.4 },
  { path: `courses/${name}/files/Test 1 review.docx`, title: "Test 1 review.docx", kind: "file", bytes: 1024 * 44 },
  { path: `courses/${name}/files/Exam 1 study guide.pdf`, title: "Exam 1 study guide.pdf", kind: "file", bytes: 1024 * 212, from: "Announcement “Test 1 next Thursday”" },
  { path: `courses/${name}/files/Problem set 6 hints.pdf`, title: "Problem set 6 hints.pdf", kind: "file", bytes: 1024 * 96, from: "Discussion “Homework 6 questions”" },
  { path: `courses/${name}/pages/office-hours.md`, title: "Office hours", kind: "page" },
];

// ---- Study ----

type MockCard = { front: string; back: string; source?: string; quote?: string; picture?: number; confidence?: number; due?: number };
const CS101 = "courses/Logic and Discrete Math";
const CALC = "courses/Calculus II";
const now0 = Date.now();
const decks: Record<string, { title: string; course?: string; sources: string[]; cards: MockCard[] }> = empty
  ? {}
  : {
      "study/decks/Sets and functions.md": {
        title: "MTH 214 Sets and functions",
        course: "Logic and Discrete Math",
        sources: [`${CS101}/files/Course notes chapter 2.pdf`, `${CS101}/syllabus.md`],
        cards: [
          { front: "What is the power set $\\mathcal{P}(S)$ of a set $S$?", back: "The set of all subsets of $S$, including $\\emptyset$ and $S$ itself.", source: `${CS101}/files/Course notes chapter 2.pdf`, quote: "Given a set S, the power set of S is the set of all subsets of the set S.", confidence: 4, due: now0 - DAY },
          { front: "A function is {{injective}} when $f(a) = f(b)$ implies $a = b$.", back: "", source: `${CS101}/files/Course notes chapter 2.pdf`, quote: "A function f is said to be one-to-one, or an injunction, if and only if f(a) = f(b) implies that a = b", confidence: 2, due: now0 - 3600_000 },
          { front: "How many elements does $\\mathcal{P}(S)$ have when $|S| = n$?", back: "$2^n$", source: `${CS101}/files/Course notes chapter 2.pdf`, quote: "the power set of a set with n elements has 2^n elements" },
          { front: "What makes a function a bijection?", back: "It is both one-to-one (injective) and onto (surjective).", source: `${CS101}/files/Lecture notes/Week 3 board.pdf`, quote: "bijection = 1-1 and onto", picture: 2 },
          { front: "State De Morgan’s law for sets.", back: "$\\overline{A \\cup B} = \\overline{A} \\cap \\overline{B}$ and $\\overline{A \\cap B} = \\overline{A} \\cup \\overline{B}$", confidence: 5, due: now0 + 5 * DAY },
          { front: "What is the Cartesian product $A \\times B$?", back: "The set of ordered pairs $(a, b)$ with $a \\in A$ and $b \\in B$." },
        ],
      },
      "study/decks/Logic and proofs.md": {
        title: "MTH 214: Logic and proofs",
        course: "Logic and Discrete Math",
        sources: [`${CS101}/modules.md`],
        cards: [
          { front: "What is the contrapositive of $p \\to q$?", back: "$\\neg q \\to \\neg p$, which is logically equivalent to $p \\to q$.", source: `${CS101}/modules.md`, quote: "The contrapositive of p → q is ¬q → ¬p", confidence: 3, due: now0 - 2 * 3600_000 },
          { front: "When is $p \\to q$ false?", back: "Only when $p$ is true and $q$ is false.", confidence: 5, due: now0 + 7 * DAY },
          { front: "What does a proof by contradiction assume?", back: "That the statement is false, then derives a contradiction.", confidence: 4, due: now0 + 2 * DAY },
        ],
      },
      "study/decks/Relations.md": {
        title: "Logic and Discrete Math — Relations",
        course: "Logic and Discrete Math",
        sources: [`${CS101}/modules.md`],
        cards: [
          { front: "What makes a relation on $A$ reflexive?", back: "Every $a \\in A$ is related to itself: $(a, a) \\in R$." },
          { front: "A relation that is reflexive, symmetric and transitive is an {{equivalence relation}}.", back: "" },
          { front: "What is a partial order?", back: "A relation that is reflexive, antisymmetric and transitive." },
          { front: "What is the transitive closure of $R$?", back: "The smallest transitive relation that contains $R$." },
        ],
      },
      "study/decks/Integration techniques.md": {
        title: "MTH 162 Integration techniques",
        course: "Calculus II",
        sources: [`${CALC}/files/Section 7.1.pdf`],
        cards: [
          { front: "Integration by parts formula", back: "$\\int u\\,dv = uv - \\int v\\,du$", source: `${CALC}/files/Section 7.1.pdf`, quote: "∫u dv = uv − ∫v du", confidence: 1, due: now0 - DAY },
          { front: "Which substitution suits $\\sqrt{a^2 - x^2}$?", back: "$x = a \\sin\\theta$" },
          { front: "What does LIATE help you choose?", back: "Which factor to take as $u$ in integration by parts: logarithmic, inverse trig, algebraic, trig, exponential.", confidence: 4, due: now0 + 3 * DAY },
        ],
      },
      "study/decks/Vocabulary.md": {
        title: "Vocabulary",
        sources: [],
        cards: [
          { front: "Heuristic", back: "A rule of thumb that usually works but isn’t guaranteed.", confidence: 3, due: now0 - DAY },
          { front: "Corollary", back: "A result that follows directly from a theorem." },
        ],
      },
    };

type MockQuestion = {
  id: string;
  kind: string;
  prompt: string;
  choices?: string[];
  answer: string | string[];
  explanation: string;
  source?: string;
  topic?: string;
  citations?: { source: string; quote: string; at?: string; picture?: number }[];
};
const test1: MockQuestion[] = [
  {
    id: "q1",
    kind: "choice",
    prompt: "Which of these is the power set of $\\{a, b\\}$?",
    choices: ["$\\{a, b\\}$", "$\\{\\emptyset, \\{a\\}, \\{b\\}, \\{a, b\\}\\}$", "$\\{\\{a\\}, \\{b\\}\\}$", "$\\{\\emptyset, a, b\\}$"],
    answer: "$\\{\\emptyset, \\{a\\}, \\{b\\}, \\{a, b\\}\\}$",
    explanation: "The power set holds every subset, including the empty set and the set itself.",
    source: `${CS101}/files/Course notes chapter 2.pdf`,
    topic: "Power sets",
    citations: [{ source: `${CS101}/files/Course notes chapter 2.pdf`, quote: "Given a set S, the power set of S is the set of all subsets of the set S.", at: "§2.1" }],
  },
  {
    id: "q2",
    kind: "truefalse",
    prompt: "If $f(a) = f(b)$ implies $a = b$, then $f$ is onto.",
    choices: ["true", "false"],
    answer: "false",
    explanation: "That property is one-to-one (injective). Onto means every element of the codomain is hit.",
    source: `${CS101}/files/Course notes chapter 2.pdf`,
    topic: "Functions",
    citations: [{ source: `${CS101}/files/Course notes chapter 2.pdf`, quote: "A function f is said to be one-to-one, or an injunction, if and only if f(a) = f(b) implies that a = b", at: "§2.3" }],
  },
  {
    id: "q3",
    kind: "multi",
    prompt: "Which of these statements are logically equivalent to $p \\to q$? Choose all that apply.",
    choices: ["$\\neg q \\to \\neg p$", "$q \\to p$", "$\\neg p \\lor q$", "$\\neg p \\to \\neg q$"],
    answer: ["$\\neg q \\to \\neg p$", "$\\neg p \\lor q$"],
    explanation: "The contrapositive and $\\neg p \\lor q$ are equivalent; the converse and the inverse are not.",
    source: `${CS101}/modules.md`,
    topic: "Conditionals",
    citations: [{ source: `${CS101}/modules.md`, quote: "The contrapositive of p → q is ¬q → ¬p", at: "#2" }],
  },
  {
    id: "q4",
    kind: "cloze",
    prompt: "A function that is both one-to-one and onto is called a {{ }}.",
    answer: "bijection",
    explanation: "One-to-one plus onto is a bijection (one-to-one correspondence).",
    source: `${CS101}/files/Lecture notes/Week 3 board.pdf`,
    topic: "Functions",
    citations: [{ source: `${CS101}/files/Lecture notes/Week 3 board.pdf`, quote: "bijection = 1-1 and onto", at: "p. 2", picture: 2 }],
  },
  {
    id: "q5",
    kind: "short",
    prompt: "Explain why $|\\mathcal{P}(S)| = 2^n$ when $|S| = n$.",
    answer: "Each of the n elements is either in a subset or not, so there are 2 choices per element and 2^n subsets.",
    explanation: "Building a subset is n independent yes/no choices.",
    source: `${CS101}/files/Course notes chapter 2.pdf`,
    topic: "Power sets",
    citations: [{ source: `${CS101}/files/Course notes chapter 2.pdf`, quote: "the power set of a set with n elements has 2^n elements", at: "§2.1" }],
  },
];
const grounding = {
  exam: "Test 1",
  scope: "through Problem set 6; not series or sequences",
  fromUser: false,
  evidence: [{ source: `${CS101}/announcements.md`, quote: "Test 1 covers everything through Homework 6. It will not cover series or sequences." }],
  asked: 7,
  kept: 5,
  dropped: [
    { text: "How many edges does $K_5$ have?", why: "Graphs aren’t on Test 1." },
    { text: "Which rule gives $\\binom{n}{k}$?", why: "The quote isn’t in Course notes chapter 2.pdf." },
  ],
  coverage: [
    { topic: "Power sets", sections: "§2.1", count: 2 },
    { topic: "Functions", sections: "§2.3", count: 2 },
    { topic: "Conditionals", sections: "§1.1", count: 1 },
    { topic: "Relations", sections: "§9.1", count: 0, why: "no passage teaches it yet" },
  ],
};
const quizzes: Record<string, { title: string; course?: string; sources: string[]; created: number; questions: MockQuestion[]; grounding?: typeof grounding; lastScore?: number; lastTaken?: number }> = empty
  ? {}
  : {
      "study/quizzes/Test 1 practice.json": {
        title: "MTH 214 Test 1 practice",
        course: "Logic and Discrete Math",
        sources: [CS101],
        created: now0 - 2 * DAY,
        questions: test1,
        grounding,
        lastScore: 0.68,
        lastTaken: now0 - DAY,
      },
      "study/quizzes/Induction drill.json": {
        title: "MTH 214 – Induction drill",
        course: "Logic and Discrete Math",
        sources: [CS101],
        created: now0 - 3 * 3600_000,
        questions: [
          { id: "i1", kind: "choice", prompt: "What does the inductive step of a proof by induction show?", choices: ["$P(k) \\to P(k + 1)$", "$P(1)$", "$P(k)$ for every $k$"], answer: "$P(k) \\to P(k + 1)$", explanation: "The step carries the statement from one case to the next.", source: `${CS101}/modules.md` },
          { id: "i2", kind: "truefalse", prompt: "Strong induction may assume $P(1), \\dots, P(k)$ to prove $P(k + 1)$.", choices: ["true", "false"], answer: "true", explanation: "That is what makes it strong." },
          { id: "i3", kind: "truefalse", prompt: "A base case is optional when the inductive step holds.", choices: ["true", "false"], answer: "false", explanation: "Without a base case nothing gets started." },
        ],
      },
      "study/quizzes/Sets quiz.json": {
        title: "MTH214: Sets and functions quiz",
        course: "Logic and Discrete Math",
        sources: [CS101],
        created: now0 - 4 * DAY,
        questions: test1.slice(0, 2).concat(test1.slice(3, 4)),
        lastScore: 0.33,
        lastTaken: now0 - 3 * DAY,
      },
      "study/quizzes/Series and sequences.json": {
        title: "MTH 162 Series and sequences",
        course: "Calculus II",
        sources: [CALC],
        created: now0 - 5 * DAY,
        questions: [
          { id: "s1", kind: "choice", prompt: "Does $\\sum_{n=1}^{\\infty} \\frac{1}{n^2}$ converge?", choices: ["Yes, it is a p-series with p = 2 > 1", "No, the terms go to 0 too slowly", "Only conditionally"], answer: "Yes, it is a p-series with p = 2 > 1", explanation: "A p-series converges when p > 1.", source: `${CALC}/files/Section 11.3.pdf` },
          { id: "s2", kind: "truefalse", prompt: "If $a_n \\to 0$ then $\\sum a_n$ converges.", choices: ["true", "false"], answer: "false", explanation: "The harmonic series is the counterexample." },
        ],
      },
    };
const progress: Record<string, { confidence: number; due: number }> = {};
const hash = (s: string) => [...s].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7).toString(36);
const cardsOf = (path: string) =>
  (decks[path]?.cards ?? []).map((c) => {
    const id = hash(`${path}\n${c.front}`);
    const p = progress[id] ?? (c.confidence ? { confidence: c.confidence, due: c.due ?? 0 } : null);
    return {
      id,
      kind: /\{\{.+?\}\}/.test(c.front) ? "cloze" : "basic",
      front: c.front,
      back: c.back,
      ...(c.source ? { source: c.source } : {}),
      ...(c.quote ? { quote: c.quote } : {}),
      ...(c.picture ? { picture: c.picture } : {}),
      ...(p ? { confidence: p.confidence, due: p.due } : {}),
    };
  });

const scopeViews: Record<string, unknown> = {
  [CS101]: {
    course: CS101,
    name: "Logic and Discrete Math",
    state: "fresh",
    map: {
      course: CS101,
      name: "Logic and Discrete Math",
      built: now0 - 4 * DAY,
      topics: [
        { id: "t1", title: "Propositional logic", sections: "§1.1–1.3", terms: [], weight: 2, homework: ["Problem set 1"], evidence: [] },
        { id: "t2", title: "Sets and set operations", sections: "§2.1–2.2", terms: [], weight: 2, homework: ["Problem set 3"], evidence: [] },
        { id: "t3", title: "Functions", sections: "§2.3", terms: [], weight: 2, homework: ["Problem set 5"], evidence: [] },
        { id: "t4", title: "Induction", sections: "§5.1", terms: [], weight: 1, homework: ["Problem set 6"], evidence: [] },
        { id: "t5", title: "Series", sections: "§10.1", terms: [], weight: 1, homework: [], evidence: [] },
        { id: "t6", title: "Sequences", sections: "§6.1", terms: [], weight: 1, homework: [], evidence: [] },
      ],
      notation: [],
      exams: [
        {
          title: "Test 1",
          date: new Date(now0 + 4 * DAY).toISOString().slice(0, 10),
          known: true,
          summary: "through Problem set 6",
          includes: ["t1", "t2", "t3", "t4"],
          excludes: ["t5", "t6"],
          excludedWords: ["series", "sequences"],
          homework: ["Problem set 1", "Problem set 6"],
          evidence: [{ source: `${CS101}/announcements.md`, quote: "Test 1 covers everything through Homework 6. It will not cover series or sequences." }],
          fromUser: false,
        },
        { title: "Test 2", date: new Date(now0 + 38 * DAY).toISOString().slice(0, 10), known: false, summary: "", includes: [], excludes: [], excludedWords: [], homework: [], evidence: [], fromUser: false },
      ],
      dropped: 1,
    },
    stated: [] as { exam: string; text: string; at: number }[],
    material: {
      lines: [],
      pages: 120,
      sight: { sees: "yes", model: "claude-sonnet", shown: true },
      exams: [{ title: "Test 1", pages: 40 }],
      alert: { kind: "notShown", text: "6 handwritten pages were read by text recognition, so a few words may be wrong." },
    },
  },
};

function streamTo(ch: unknown) {
  return (ch as MockChannel).send;
}

// ---- Grades ----

function gradeData() {
  const at = (d: number) => new Date(Date.now() + d * DAY).toISOString();
  const item = (title: string, group: string, score: number | undefined, possible: number, extra: Record<string, unknown> = {}) => ({
    title,
    group,
    score,
    possible,
    percent: score != null && possible ? Math.round((score / possible) * 10000) / 100 : undefined,
    submitted: score != null,
    graded: score != null,
    late: false,
    missing: false,
    excused: false,
    comments: [] as string[],
    ...extra,
  });
  // The course grade as it was recorded on each read (grades-history.jsonl).
  const read = (d: number, percent: number, letter: string) => ({ at: Date.now() + d * DAY, percent, letter });
  const file = (id: string, name: string, dir: string, size: number) => ({ id, name, size, mime: "application/pdf", path: `submissions/${dir}/${name}` });
  return [
    {
      connection: "c1",
      courseId: "102",
      // Names as course sites send them (term code, capitals, section); the page shows them short.
      course: "XX99: CALCULUS II: 1234",
      folder: "courses/Calculus II",
      updated: Date.now() - 2 * 3600_000,
      current: { percent: 78.6, letter: "C+" },
      trend: [read(-62, 84.2, "B"), read(-48, 82.9, "B-"), read(-33, 83.4, "B"), read(-20, 80.1, "B-"), read(-15, 76.3, "C"), read(-9, 77.2, "C+"), read(-5, 79, "C+"), read(-0.1, 78.6, "C+")],
      periods: [
        { title: "First half", start: at(-75), end: at(-8), weight: 50, current: { percent: 80.4, letter: "B-" }, final: { percent: 80.4, letter: "B-" } },
        { title: "Second half", start: at(-8), end: at(45), weight: 50, current: { percent: 76.8, letter: "C+" }, final: { percent: 21.5, letter: "F" }, now: true },
      ],
      groups: [
        { name: "Homework", weight: 30 },
        { name: "Quizzes", weight: 20 },
        { name: "Exams", weight: 50 },
      ],
      items: [
        item("Homework 1", "Homework", 18, 20, {
          id: "9001",
          url: "https://canvas.example.edu/courses/102/assignments/9001",
          due: at(-30),
          late: true,
          comments: ["Resubmission accepted. The substitution in 4 is right now.", "Two points off for the late first attempt."],
          submission: {
            state: "graded",
            submittedAt: at(-28.5),
            gradedAt: at(-26),
            attempt: 2,
            type: "online_upload",
            secondsLate: 5460,
            pointsDeducted: 2,
            latePolicy: "late",
            attempts: [
              { attempt: 1, submittedAt: at(-29.94), state: "graded", type: "online_upload", score: 14, late: true, files: [file("f1", "hw1.pdf", "Homework 1/attempt-1", 182_400)] },
              { attempt: 2, submittedAt: at(-28.5), state: "graded", type: "online_upload", score: 18, late: true, files: [file("f2", "hw1-revised.pdf", "Homework 1/attempt-2", 201_900), { id: "f3", name: "scratch-work.heic", size: 48_000_000 }] },
            ],
            comments: [
              { author: "Dr. Example", at: at(-29), attempt: 1, text: "Check the substitution in problem 4: du is missing a factor of 2.", links: [{ name: "hw1-marked.pdf", url: "https://canvas.example.edu/files/771/download" }] },
              { mine: true, author: "You", at: at(-28.6), attempt: 2, text: "Fixed 4 and redid 5 with the same method.", links: [] },
              { author: "Dr. Example", at: at(-26), attempt: 2, text: "Resubmission accepted. The substitution in 4 is right now.\nTwo points off for the late first attempt.", links: [] },
            ],
            rubric: [
              { criterion: "Correctness", description: "Answers are right and exact", possible: 12, points: 11, rating: "Mostly correct", comment: "Sign slip in 6b.", ratings: [{ label: "All correct", points: 12 }, { label: "Mostly correct", points: 10 }, { label: "Several errors", points: 6 }] },
              { criterion: "Method shown", possible: 6, points: 6, rating: "Complete", ratings: [{ label: "Complete", points: 6 }, { label: "Partial", points: 3 }] },
              { criterion: "Presentation", possible: 2, points: 1, rating: "Hard to follow in places", ratings: [{ label: "Clear", points: 2 }, { label: "Hard to follow in places", points: 1 }] },
            ],
          },
        }),
        item("Homework 2", "Homework", 0, 20, { due: at(-16), missing: true, submitted: false, submission: { state: "unsubmitted", latePolicy: "missing", attempts: [], comments: [], rubric: [] } }),
        item("Quiz 1", "Quizzes", 8, 10, { due: at(-12) }),
        item("Midterm 1", "Exams", 81, 100, { due: at(-6), comments: ["Review integration by parts before the next exam."] }),
        item("Homework 3", "Homework", undefined, 20, { due: at(3) }),
        // A long term's worth: weekly sets and reading checks, so the tables run well below the fold.
        ...Array.from({ length: 14 }, (_, i) => item(`Problem set ${i + 1}`, "Homework", i < 10 ? [19, 17, 20, 15, 18, 16, 20, 14, 19, 18][i] : undefined, 20, { due: at(-70 + i * 7) })),
        ...Array.from({ length: 10 }, (_, i) => item(`Reading check ${i + 1}`, "Quizzes", i < 8 ? [5, 4, 5, 3, 5, 4, 4, 5][i] : undefined, 5, { due: at(-60 + i * 7), ...(i === 7 ? { late: true } : {}) })),
        item("Quiz 2", "Quizzes", undefined, 10, { due: at(1) }),
        item("Midterm 2", "Exams", undefined, 100, { due: at(12) }),
        item("Final exam", "Exams", undefined, 100, { due: at(40) }),
      ],
    },
    {
      connection: "c1",
      courseId: "101",
      course: "XX99: LOGIC AND DISCRETE MATH (All Sections)",
      folder: CS101,
      updated: Date.now() - 2 * 3600_000,
      current: { percent: 91.25, letter: "A-", points: 146, possible: 160 },
      final: { percent: 42.1, letter: "F" },
      trend: [read(-27, 94, "A"), read(-20, 96.25, "A"), read(-13, 90.8, "A-"), read(-6, 91.25, "A-")],
      groups: [{ name: "Problem sets" }, { name: "Labs" }],
      items: [
        item("Problem set 1", "Problem sets", 47, 50, { due: at(-28), comments: ["Clean proofs.", "Watch the base case in 3b."] }),
        item("Problem set 2", "Problem sets", 41, 50, { due: at(-14), late: true }),
        item("Lab 1", "Labs", 30, 30, { due: at(-21) }),
        item("Lab 2", "Labs", 28, 30, { due: at(-7) }),
        item("Participation", "Labs", undefined, 0, { graded: true, grade: "complete", submitted: true }),
        item("Problem set 3", "Problem sets", undefined, 50, {
          due: at(-1),
          submitted: true,
          url: "https://canvas.example.edu/courses/101/assignments/9103",
          submission: {
            state: "submitted",
            submittedAt: at(-1.2),
            attempt: 1,
            type: "online_text_entry",
            attempts: [{ attempt: 1, submittedAt: at(-1.2), state: "submitted", type: "online_text_entry", text: "1. By induction on n. Base case n = 1: the sum is 1 = 1(1 + 1)/2.\n\n2. Suppose the claim holds for k. Then adding k + 1 to both sides gives (k + 1)(k + 2)/2.", files: [] }],
            comments: [],
            rubric: [],
          },
        }),
        item("Lab 3", "Labs", undefined, 30, { due: at(-2), excused: true, graded: true }),
      ],
    },
    {
      connection: "c1",
      courseId: "103",
      course: "XX99: INTRO PLACEHOLDER STUDIES: 1234",
      folder: "courses/Mind and Behavior",
      updated: Date.now() - 2 * 3600_000,
      current: {},
      groups: [],
      items: [],
      note: "Your course site doesn’t show you grades for this course.",
    },
  ];
}
let grades: ReturnType<typeof gradeData> | null = null;

// ---- Plan ----

function at2359(days: number) {
  const d = new Date(Date.now() + days * DAY);
  d.setHours(23, 59, 0, 0);
  return d.getTime();
}
const localDate = (days: number) => {
  const d = new Date(Date.now() + days * DAY);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
let exams: { id: string; course?: string; title: string; date: string }[] = empty
  ? []
  : [
      { id: "e1", course: "Logic and Discrete Math", title: "Test 1", date: localDate(4) },
      { id: "e2", course: "Calculus II", title: "Midterm 2", date: localDate(12) },
    ];
let planState = { studyDays: [0, 1, 2, 3, 4, 5], sessionsPerDay: 3, sessionMinutes: 25, done: [] as string[] };
let lmsSyncSettings = { autoSyncCanvas: false, intervalHours: 6 as 1 | 3 | 6 | 12 | 24 };
let syncRun: Run | undefined;
let syncStopped = false;
const appListeners = new Set<MockChannel>();

function publishSync(run: Run) {
  syncRun = run;
  for (const listener of appListeners) listener.send({ kind: "canvasSync", run });
}

let iuCreds: { saved: boolean; username: string | null; autoFill: boolean; updatedAt: number | null } = {
  saved: false,
  username: null,
  autoFill: true,
  updatedAt: null,
};

// ---- Handlers ----

/** The learner record, for Study's Topics section. */
let learnerTopics: import("#shared/study-plan.ts").TopicView[] = [
  { key: "eigenvectors", label: "Eigenvectors", standing: "weak", right: 1, wrong: 2, last: Date.now() - 3_600_000, miscalibrated: true, notes: [{ kind: "misconception", text: "Treats every vector on the line as a different eigenvector", at: Date.now() - 3_600_000 }] },
  { key: "row reduction", label: "Row reduction", standing: "forming", right: 2, wrong: 1, last: Date.now() - 86_400_000, miscalibrated: false, notes: [] },
  { key: "determinants", label: "Determinants", standing: "solid", right: 4, wrong: 0, last: Date.now() - 6 * 86_400_000, miscalibrated: false, notes: [{ kind: "strength", text: "Expands along the row with the most zeros without being told", at: Date.now() - 6 * 86_400_000 }] },
];

/** The degree audit (Settings › Courses): connected with a saved copy, or nothing in the `empty` scenarios. */
const degreeSample = (): Degree => ({
  readAt: Date.now() - 3 * 3_600_000,
  student: { name: "Jo Student", level: "Junior", school: "College of Arts & Sciences", department: "Mathematics", joined: "Fall 2024", graduation: "Spring 2028", advisors: ["Dana Reyes"] },
  gpa: 3.412,
  units: { earned: 78, inProgress: 15, planned: 12, remaining: 15 },
  unitsLabel: "credits",
  programs: [
    {
      name: "Mathematics B.S.",
      kind: "Major",
      catalog: "Fall 2024",
      status: "inProgress",
      units: { earned: 21, inProgress: 6, planned: 3, remaining: 6, total: 36 },
      gpa: 3.5,
      requirements: [
        {
          name: "Core courses",
          status: "inProgress",
          rule: "Fulfill all of the following",
          left: 1,
          courses: [
            { code: "MATH-M 211", title: "Calculus I", units: 4, grade: "A-", term: "Fall 2024", status: "taken" },
            { code: "MATH-M 212", title: "Calculus II", units: 4, grade: "B+", term: "Spring 2025", status: "taken" },
            { code: "MATH-M 301", title: "Linear Algebra and Applications", units: 3, term: "Fall 2026", status: "inProgress" },
            { code: "MATH-M 303", title: "Linear Algebra for Undergraduates", units: 3, status: "needed" },
          ],
          parts: [],
        },
        {
          name: "Upper-level electives",
          status: "inProgress",
          rule: "Fulfill any 3 of the following · At the 400 level",
          left: 2,
          courses: [{ code: "MATH-M 403", title: "Modern Algebra I", units: 3, term: "Spring 2027", status: "registered" }],
          parts: [],
        },
      ],
    },
    {
      name: "Computer Science Minor",
      kind: "Minor",
      catalog: "Fall 2025",
      status: "done",
      units: { earned: 15, total: 15 },
      gpa: 4,
      requirements: [{ name: "Programming", status: "done", rule: "Fulfill all of the following", courses: [{ code: "CSCI-C 200", title: "Intro to Computers and Programming", units: 4, grade: "A", term: "Fall 2024", status: "taken" }], parts: [] }],
    },
    {
      name: "General Education",
      general: true,
      status: "inProgress",
      requirements: [
        { name: "English Composition", status: "inProgress", courses: [{ code: "ENG-W 131", title: "Reading, Writing and Inquiry", units: 3, term: "Fall 2026", status: "inProgress" }], parts: [] },
        { name: "World Languages", status: "remaining", rule: "Complete 6 credits", units: { total: 6 }, left: 2, courses: [], parts: [] },
      ],
    },
  ],
  terms: [
    {
      name: "Fall 2024",
      gpa: 3.85,
      future: false,
      courses: [
        { code: "MATH-M 211", title: "Calculus I", units: 4, grade: "A-", status: "taken" },
        { code: "CSCI-C 200", title: "Intro to Computers and Programming", units: 4, grade: "A", status: "taken" },
      ],
    },
    { name: "Spring 2025", gpa: 3.3, future: false, courses: [{ code: "MATH-M 212", title: "Calculus II", units: 4, grade: "B+", status: "taken" }] },
    {
      name: "Fall 2026",
      future: false,
      courses: [
        { code: "MATH-M 301", title: "Linear Algebra and Applications", units: 3, status: "inProgress" },
        { code: "ENG-W 131", title: "Reading, Writing and Inquiry", units: 3, status: "inProgress" },
      ],
    },
    { name: "Spring 2027", future: true, courses: [{ code: "MATH-M 403", title: "Modern Algebra I", units: 3, status: "registered" }] },
  ],
  transfer: [{ code: "HIST-H 105", title: "American History I", units: 3, grade: "T", status: "taken", note: "transfer" }],
  tests: [{ title: "AP Calculus AB", score: "5" }],
  notes: [],
});
let degree: DegreeView = empty
  ? { connection: null, degree: null, spaces: [] }
  : { connection: { address: "https://stellic.state.edu", schoolName: "State University", signedIn: scenario !== "signedout", readAt: Date.now() - 3 * 3_600_000 }, degree: degreeSample(), spaces: ["school"] };

export default {
  degree_status: () => structuredClone(degree),
  degree_connect: async (args: Args) => {
    await sleep(1800);
    if (scenario === "signin-cancelled") throw "cancelled";
    const sample = degreeSample();
    degree = {
      connection: { address: String(args.address).replace(/\/+$/, ""), schoolName: "State University", signedIn: true, readAt: Date.now() },
      degree: { ...sample, readAt: Date.now() },
      spaces: degree.connection ? degree.spaces : typeof args.space === "string" ? [args.space] : [],
    };
    return structuredClone(degree);
  },
  degree_connect_cancel: () => null,
  degree_refresh: async () => {
    await sleep(1200);
    if (!degree.connection || !degree.degree) throw "Your degree audit isn’t connected.";
    degree = { ...degree, connection: { ...degree.connection, signedIn: true, readAt: Date.now() }, degree: { ...degree.degree, readAt: Date.now() } };
    return structuredClone(degree);
  },
  degree_disconnect: () => {
    degree = { connection: null, degree: null, spaces: [] };
    return null;
  },
  degree_access_set: (args: Args) => {
    spaceOk(args);
    const space = String(args.space);
    degree = { ...degree, spaces: args.allow === true ? [...new Set([...degree.spaces, space])] : degree.spaces.filter((s) => s !== space) };
    return structuredClone(degree);
  },

  app_events: (args: Args) => {
    const listener = args.onEvent as MockChannel;
    appListeners.add(listener);
    listener.onClose(() => appListeners.delete(listener));
    if (syncRun) listener.send({ kind: "canvasSync", run: syncRun });
  },

  spaces_list: () => spaces,

  // Course sites
  lms_schools: async (args: Args) => {
    await sleep(200);
    if (args.kind !== "canvas") return [];
    const q = String(args.query ?? "").trim().toLowerCase();
    if (q.length < 2) return [];
    return schools.filter((s) => s.name.toLowerCase().includes(q) || s.address.includes(q));
  },
  lms_connections: () => connections.map((c) => ({ ...c, courses: [...c.courses] })),
  lms_connect: async (args: Args) => {
    await sleep(1800);
    if (scenario === "signin-cancelled") throw "cancelled";
    const address = String(args.address).replace(/\/+$/, "");
    let c = connections.find((x) => x.kind === args.kind && x.address === address);
    if (!c) {
      c = { id: `c${connections.length + 1}`, kind: String(args.kind), address, signedIn: true, courses: [], ...(args.schoolName ? { schoolName: String(args.schoolName) } : {}) };
      connections.push(c);
    }
    c.signedIn = true;
    return { ...c, courses: [...c.courses] };
  },
  lms_connect_cancel: () => null,
  lms_courses: async (args: Args) => {
    await sleep(400);
    const c = connections.find((x) => x.id === args.connection);
    if (!c) throw "That course site isn’t connected.";
    if (!c.signedIn) throw "You’ve been signed out of your course site. Sign in again to continue.";
    return catalogOf(c.id).map(({ folder: _, ...x }) => ({ ...x, imported: c.courses.includes(x.id), ...(x.id === "104" && c.courses.length ? { partial: true } : {}) }));
  },
  lms_import: async (args: Args) => {
    const send = streamTo(args.onEvent);
    const c = connections.find((x) => x.id === args.connection);
    if (!c) throw "That course site isn’t connected.";
    const ids = args.courseIds as string[];
    let cancelled = false;
    importCancel = () => (cancelled = true);
    const late: (() => void)[] = [];
    for (const id of ids) {
      const course = catalogOf(c.id).find((x) => x.id === id);
      const name = course?.name ?? id;
      const steps: [string, number, number][] = [["reading", 0, 1], ["reading", 1, 1], ["files", 0, 12], ["files", 5, 12], ["files", 12, 12], ["readings", 0, 2], ["readings", 2, 2], ["writing", 0, 1]];
      for (const [step, done, total] of steps) {
        await sleep(350);
        if (cancelled) break;
        send({ type: "progress", course: id, step, done, total });
      }
      if (cancelled) break;
      if (id === "91") {
        send({ type: "error", message: `${name}: the site said you don’t have access to its files.` });
        continue;
      }
      const first = !c.courses.includes(id);
      if (first) {
        c.courses.push(id);
        for (const s of args.spaces as string[]) (access[s] ??= {})[`${c.id}/${id}`] = [...ALL];
      }
      const event = { type: "course", course: id, folder: `courses/${course?.folder ?? id}`, files: 12 + (Number(id) % 7), readings: Number(id) % 4, links: 5, skipped: id === "103" ? ["Announcements: the site didn’t answer.", "File “Quiz 3 key.pdf”: locked for now"] : [], ...(material[id] ? { material: material[id] } : {}) };
      // The last course's event is big; it lands after the command has returned, as Tauri did with 8 KB+ messages.
      if (id === ids[ids.length - 1]) late.push(() => send(event));
      else send(event);
    }
    importCancel = null;
    setTimeout(() => {
      for (const f of late) f();
      send(cancelled ? { type: "cancelled" } : { type: "done" });
    }, 120);
  },
  lms_import_cancel: () => {
    if (!importCancel) return false;
    importCancel();
    return true;
  },
  lms_disconnect: (args: Args) => {
    const c = connections.find((x) => x.id === args.connection);
    if (c) c.signedIn = false;
  },
  lms_sync_settings_get: () => ({ ...lmsSyncSettings }),
  lms_sync_settings_set: (args: Args) => {
    if (typeof args.autoSyncCanvas === "boolean") lmsSyncSettings.autoSyncCanvas = args.autoSyncCanvas;
    if (typeof args.intervalHours === "number" && [1, 3, 6, 12, 24].includes(args.intervalHours)) {
      lmsSyncSettings.intervalHours = args.intervalHours as 1 | 3 | 6 | 12 | 24;
    }
    return { ...lmsSyncSettings };
  },
  lms_auto_sync_now: async () => {
    const canvas = connections.filter((c) => c.kind === "canvas" && c.courses.length > 0);
    if (!canvas.length) return { summary: "No imported Canvas courses to sync.", started: false };
    const targets = canvas.flatMap((c) => c.courses.map((id) => ({ id: `${c.id}/${id}`, name: catalogOf(c.id).find((course) => course.id === id)?.name ?? id })));
    const first = canvas[0];
    let run: Run = { ...newRun(Date.now(), "", [], first.id, canvas.length === 1 ? first.schoolName ?? "Canvas" : "", targets), update: true, autoSync: true };
    syncStopped = false;
    publishSync(run);
    for (const c of targets) {
      run = applyImportEvent(run, { type: "progress", course: c.id, step: "reading", done: 0, total: 1 }).run;
      publishSync(run);
      await sleep(400);
      if (syncStopped) {
        publishSync(finishRun(run, "cancelled", undefined, "Stopped"));
        return { summary: "Update stopped", started: true };
      }
      const [connection, id] = c.id.split("/");
      const folder = catalogOf(connection).find((course) => course.id === id)?.folder ?? id;
      run = applyImportEvent(run, { type: "course", course: c.id, folder: `courses/${folder}`, files: 12, readings: 0, links: 5, skipped: [] }).run;
      connections.find((site) => site.id === connection)!.lastSync = Date.now();
      publishSync(run);
    }
    publishSync(finishRun(run, "done"));
    const total = targets.length;
    return { summary: `Updated ${total} course${total === 1 ? "" : "s"} across ${canvas.length} Canvas site${canvas.length === 1 ? "" : "s"}.`, started: true };
  },
  lms_auto_sync_cancel: (args: Args) => {
    if (syncRun?.key !== args.key || syncRun?.status !== "running") return false;
    syncStopped = true;
    return true;
  },
  iu_credentials_get: () => ({ ...iuCreds }),
  iu_credentials_set: (args: Args) => {
    if (typeof args.username === "string") {
      const username = args.username.trim();
      if (!username) throw "Enter your IU username (without spaces).";
      iuCreds = {
        saved: true,
        username,
        autoFill: typeof args.autoFill === "boolean" ? args.autoFill : iuCreds.autoFill,
        updatedAt: Date.now(),
      };
    } else if (typeof args.autoFill === "boolean") {
      if (!iuCreds.saved) throw "Save your IU login first.";
      iuCreds = { ...iuCreds, autoFill: args.autoFill, updatedAt: Date.now() };
    }
    return { ...iuCreds };
  },
  iu_credentials_clear: () => {
    iuCreds = { saved: false, username: null, autoFill: true, updatedAt: null };
    return { ...iuCreds };
  },
  iu_credentials_fill_active: async () => {
    await sleep(150);
    if (!iuCreds.saved) throw "No saved IU login is stored on this computer.";
    return { filled: true, submitted: true };
  },
  course_access_get: (args: Args) => {
    if (args.space != null) spaceOk(args);
    const courses = courseInfos();
    const keys = new Set(courses.map((c) => c.key));
    const out: Record<string, Record<string, string[]>> = {};
    for (const [s, m] of Object.entries(access)) {
      if (args.space != null && s !== args.space) continue;
      out[s] = Object.fromEntries(Object.entries(m).filter(([k, p]) => keys.has(k) && p.length));
    }
    return { spaces: spaces.map((s) => s.id).sort(), courses, access: out, problems: [] };
  },
  course_access_set: async (args: Args) => {
    spaceOk(args);
    await sleep(120);
    const parts = ALL.filter((p) => (args.parts as string[]).includes(p));
    if (parts.length) (access[String(args.space)] ??= {})[String(args.course)] = parts;
    else delete access[String(args.space)]?.[String(args.course)];
  },
  lms_course_content: async (args: Args) => {
    spaceOk(args);
    await sleep(250);
    const c = courseInfos().find((x) => x.key === args.course);
    const parts = access[String(args.space)]?.[String(args.course)] ?? [];
    if (!c || !parts.length) throw "This space cannot access that course.";
    const allowed = (kind: string) => (kind === "file" ? parts.includes("files") : kind === "assignment" ? parts.includes("assignments") : parts.includes("overview"));
    return {
      entries: contentEntries(c.name).filter((e) => allowed(e.kind)),
      updated: Date.now() - 3 * DAY,
      truncated: false,
      skipped: ["File “Test 1 answer key.pdf” (from announcement “Test 1 next Thursday”): locked for now", "Page “Week 12: Graphs”: locked for now", "Lecture 9 recording.mp4: too big to download (1.2 GB; the limit is 500 MB)"],
    };
  },

  // Grades
  lms_grades: async (args: Args) => {
    spaceOk(args);
    await sleep(200);
    if (empty || args.space !== "school") return [];
    grades ??= gradeData();
    return structuredClone(grades);
  },
  lms_grades_refresh: async (args: Args) => {
    spaceOk(args);
    const send = streamTo(args.onEvent);
    grades ??= gradeData();
    const mine = grades.filter((g) => g.connection === args.connection);
    for (let n = 0; n < mine.length; n++) {
      await sleep(500);
      send({ type: "progress", course: mine[n]!.courseId, step: "grades", done: n, total: mine.length });
      if (scenario === "signedout") {
        send({ type: "error", message: "signedOut" });
        break;
      }
      const g = mine[n]!;
      g.updated = Date.now();
      const hw3 = g.items.find((i) => i.title === "Homework 3" && !i.graded);
      if (hw3) Object.assign(hw3, { score: 17, percent: 85, graded: true, submitted: true });
      send({ type: "course", course: g.courseId, grades: structuredClone(g) });
    }
    send({ type: "done" });
  },

  // Study
  study_sources: (args: Args) => {
    spaceOk(args);
    return courseInfos()
      .filter((c) => (access[String(args.space)]?.[c.key]?.length ?? 0) > 0)
      .map((c) => ({ name: c.name, folder: c.folder, ...(c.code ? { code: c.code } : {}), syllabus: true, assignments: true, files: true, readings: c.courseId !== "103" }));
  },
  study_learner: (args: Args) => {
    spaceOk(args);
    return learnerTopics;
  },
  study_learner_forget: (args: Args) => {
    spaceOk(args);
    learnerTopics = args.topic === undefined ? [] : learnerTopics.filter((t) => t.key !== args.topic);
    return learnerTopics;
  },
  study_overview: async (args: Args) => {
    spaceOk(args);
    await sleep(150);
    const now = Date.now();
    const out = Object.entries(decks).map(([path, d]) => {
      const cards = cardsOf(path);
      const rated = cards.filter((c) => c.confidence != null);
      return {
        path,
        title: d.title,
        course: d.course,
        firstFront: cards[0]?.front.replace(/\s+/g, " ").trim() || undefined,
        cards: cards.length,
        due: rated.filter((c) => (c.due ?? 0) <= now).length,
        new: cards.length - rated.length,
        mastery: cards.length ? rated.filter((c) => (c.confidence ?? 0) >= 4).length / cards.length : 0,
        updated: now,
      };
    });
    return {
      decks: out,
      quizzes: Object.entries(quizzes).map(([path, q]) => ({ path, title: q.title, course: q.course, firstPrompt: q.questions[0]?.prompt.replace(/\s+/g, " ").trim() || undefined, questions: q.questions.length, lastScore: q.lastScore, lastTaken: q.lastTaken })),
      due: out.reduce((n, d) => n + d.due, 0),
      streakDays: empty ? 0 : 4,
    };
  },
  study_deck: (args: Args) => {
    const d = decks[String(args.path)];
    if (!d) throw "That deck isn’t in this space any more.";
    return { path: args.path, title: d.title, course: d.course, sources: d.sources, cards: cardsOf(String(args.path)) };
  },
  study_deck_save: (args: Args) => {
    const title = String(args.title ?? "").trim();
    if (!title) throw "A deck needs a name.";
    const cards = args.cards as { front: string; back: string; source?: string }[];
    for (const c of cards) if (!c.front.trim() || (!c.back.trim() && !/\{\{.+?\}\}/.test(c.front))) throw "Every card needs a front and a back.";
    const path = String(args.path || `study/decks/${title}.md`);
    const d = (decks[path] ??= { title, sources: [], cards: [] });
    const old = d.cards;
    d.title = title;
    // As the core: a card with the same front keeps its progress and passage; a new front keeps only the source sent.
    d.cards = cards.map((c) => {
      const o = old.find((x) => x.front.trim() === c.front.trim());
      const source = c.source?.trim() ? c.source : o?.source;
      const same = source === o?.source;
      return { ...(o && { confidence: o.confidence, due: o.due }), front: c.front.trim(), back: c.back.trim(), source, ...(same && o ? { quote: o.quote, picture: o.picture } : {}) };
    });
    return path;
  },
  study_session: async (args: Args) => {
    await sleep(200);
    const paths = (args.paths as string[] | null) ?? Object.keys(decks);
    const now = Date.now();
    const cards = paths.flatMap((p) => cardsOf(p).map((c) => ({ ...c, deck: p })));
    const due = cards.filter((c) => c.confidence != null && (c.due ?? 0) <= now);
    const fresh = cards.filter((c) => c.confidence == null);
    const later = args.paths ? cards.filter((c) => c.confidence != null && (c.due ?? 0) > now) : [];
    return [...due, ...fresh, ...later].slice(0, Number(args.limit ?? 20));
  },
  study_rate: (args: Args) => {
    const conf = Number(args.confidence);
    if (!(conf >= 1 && conf <= 5)) throw "A rating is from 1 to 5.";
    const days = [0, 0, 1, 3, 7][conf - 1]!;
    const due = Date.now() + (days ? days * DAY : 600_000);
    progress[String(args.card)] = { confidence: conf, due };
    return { due, again: conf <= 2 };
  },
  study_quiz: async (args: Args) => {
    await sleep(150);
    const q = quizzes[String(args.path)];
    if (!q) throw "That quiz isn’t in this space any more.";
    const { lastScore: _a, lastTaken: _b, ...quiz } = q;
    return quiz;
  },
  study_quiz_submit: async (args: Args) => {
    const send = streamTo(args.onEvent);
    const q = quizzes[String(args.path)];
    if (!q) throw "That quiz isn’t in this space any more.";
    const answers = args.answers as Record<string, string | string[]>;
    const norm = (s: string) => s.trim().toLowerCase();
    const results = q.questions.map((qq) => {
      const given = answers[qq.id] ?? "";
      const blank = Array.isArray(given) ? !given.length : !given.trim();
      const base = { id: qq.id, given, expected: qq.answer };
      const from = qq.source ? ` (From ${qq.source.split("/").pop()}.)` : "";
      if (blank) return { ...base, correct: false, feedback: `No answer given. The answer is ${[qq.answer].flat().join(", ")}.` };
      if (qq.kind === "multi") {
        const want = (qq.answer as string[]).map(norm);
        const picked = (given as string[]).map(norm);
        const hits = picked.filter((p) => want.includes(p)).length;
        const wrong = picked.length - hits;
        if (hits === want.length && !wrong) return { ...base, correct: true, feedback: `Right: you picked every one. ${qq.explanation}${from}` };
        const credit = Math.max(0, (hits - wrong) / want.length);
        return { ...base, correct: false, ...(credit > 0 ? { partial: credit } : {}), feedback: `Partly: you missed ${want.length - hits}. ${qq.explanation}${from}` };
      }
      if (qq.kind === "short") {
        if (scenario === "nomodel")
          return { ...base, correct: false, ungraded: true, feedback: `This one couldn’t be graded: no model is set up. Add an API key in Settings. Compare yours with a good answer: ${qq.answer}${from}` };
        return { ...base, correct: false, partial: 0.5, feedback: `Half right: you named the two choices per element but didn’t say why that gives $2^n$.${from}` };
      }
      const ok = norm(String(given)) === norm(String(qq.answer));
      return { ...base, correct: ok, feedback: ok ? `Right. ${qq.explanation}${from}` : `Not quite: the answer is ${qq.answer}. ${qq.explanation}${from}` };
    });
    for (let i = 0; i <= 2; i++) {
      await sleep(300);
      send({ type: "progress", step: "grading", done: i, total: 2 });
    }
    const graded = results.filter((r) => !("ungraded" in r && r.ungraded));
    const score = graded.length ? graded.reduce((n, r) => n + (r.correct ? 1 : ("partial" in r ? (r.partial ?? 0) : 0)), 0) / graded.length : 0;
    q.lastScore = score;
    q.lastTaken = Date.now();
    const attempt = { path: `.phaethon/study/attempts/${q.title}-${Date.now()}.json`, quiz: args.path, taken: Date.now(), score, results };
    // Big: lands after the command returns.
    setTimeout(() => send({ type: "done", attempt }), 60);
  },
  study_review_mistakes: async (args: Args) => {
    const send = streamTo(args.onEvent);
    send({ type: "progress", step: "reviewing", done: 0, total: 1 });
    await sleep(900);
    send({ type: "progress", step: "reviewing", done: 1, total: 1 });
    send({
      type: "done",
      summary:
        "## Functions\n\n- Onto and one-to-one are different properties: re-read §2.3 and try two examples of each.\n\n## Conditionals\n\n- The converse $q \\to p$ is **not** equivalent to $p \\to q$. Write out a truth table once.",
      deckPath: "study/decks/Vocabulary.md",
    });
  },
  study_delete: (args: Args) => {
    delete decks[String(args.path)];
    delete quizzes[String(args.path)];
  },
  study_scope: async (args: Args) => {
    await sleep(200);
    const v = scopeViews[String(args.course)] as { stated: unknown[] } | undefined;
    if (!v) return { course: args.course, name: String(args.course).replace(/^courses\//, ""), state: "none", stated: [] };
    return v;
  },
  study_scope_state: (args: Args) => {
    const c = String(args.course);
    scopeViews[c] ??= { course: c, name: c.replace(/^courses\//, ""), state: "none", stated: [] };
    const v = scopeViews[c] as { stated: { exam: string; text: string; at: number }[] };
    v.stated = v.stated.filter((s) => s.exam !== args.exam);
    if (String(args.text).trim()) v.stated.push({ exam: String(args.exam), text: String(args.text), at: Date.now() });
  },
  study_scope_build: async (args: Args) => {
    const send = streamTo(args.onEvent);
    const course = String(args.course);
    const parts = 4;
    for (let d = 0; d <= parts; d++) {
      await sleep(600);
      send({ type: "progress", step: "mapping", done: d, total: parts });
    }
    if (scenario === "nomodel") {
      send({ type: "error", message: "No model is set up for this space. Add an API key in Settings, or sign in to Claude Code." });
      return;
    }
    const base = scopeViews[CS101] as { map: { exams: unknown[] } };
    scopeViews[course] = { ...base, course, name: course.replace(/^courses\//, ""), map: { ...base.map, course, name: course.replace(/^courses\//, ""), exams: [] }, stated: [] };
    send({ type: "done" });
  },
  study_make_cancel: (args: Args) => {
    const stop = runs.get(String(args.runId));
    stop?.();
    return !!stop;
  },
  study_make_deck: (args: Args) => make(args, false),
  study_make_quiz: (args: Args) => make(args, true),
  study_citations_check: (args: Args) =>
    (args.citations as { path: string; quote: string }[]).map((c) => ({ found: true, path: c.path, name: c.path.split("/").pop(), passage: c.quote, before: "… ", after: " …" })),

  // Plan
  plan_upcoming: (args: Args) => {
    spaceOk(args);
    if (empty) return { courses: [], items: [] };
    return {
      courses: [
        { name: "Calculus II", folder: "Calculus II" },
        { name: "Logic and Discrete Math", folder: "Logic and Discrete Math" },
        { name: "Mind and Behavior", folder: "Mind and Behavior" },
      ],
      items: [
        { course: "Logic and Discrete Math", folder: "Logic and Discrete Math", title: "Homework 6: Induction", due: at2359(2), link: `${CS101}/assignments.md#homework-6` },
        { course: "Calculus II", folder: "Calculus II", title: "Homework 3", due: at2359(3), link: "courses/Calculus II/assignments.md#homework-3" },
        { course: "Mind and Behavior", folder: "Mind and Behavior", title: "Reading: Chapter 4, Memory", due: at2359(0), link: "courses/Mind and Behavior/assignments.md#reading-chapter-4" },
        { course: "Mind and Behavior", folder: "Mind and Behavior", title: "Reflection paper 2", due: at2359(9), link: "courses/Mind and Behavior/assignments.md#reflection-paper-2" },
        { course: "Calculus II", folder: "Calculus II", title: "Quiz 3 (online)", due: at2359(6), link: "courses/Calculus II/assignments.md#quiz-3" },
      ],
    };
  },
  plan_exams_get: (args: Args) => {
    spaceOk(args);
    return exams;
  },
  plan_exams_set: (args: Args) => {
    const list = (args.exams as { id: string; course?: string; title: string; date: string }[]).map((e) => ({ ...e, title: e.title.replace(/\s+/g, " ").trim(), ...(e.course?.trim() ? {} : { course: undefined }) }));
    for (const e of list) if (!/^\d{4}-\d{2}-\d{2}$/.test(e.date)) throw "An exam needs a date like 2026-10-15.";
    exams = list.sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title));
    return exams;
  },
  plan_state_get: () => planState,
  plan_state_set: (args: Args) => {
    const s = args.planState as typeof planState;
    if (!s.studyDays.length) throw "Choose at least one day to study on.";
    planState = { ...s, studyDays: [...new Set(s.studyDays)].sort() };
    return planState;
  },
  plan_save: async () => {
    await sleep(200);
    return "study/plan.md";
  },
  file_open: () => undefined,
};

let importCancel: (() => void) | null = null;

const runs = new Map<string, () => void>();

async function make(args: Args, quiz: boolean) {
  const send = streamTo(args.onEvent);
  const sources = args.sources as string[];
  const options = args.options as { count: number; title?: string; focus?: string; exam?: string; fromAttempt?: string };
  if (!sources.length && !options.fromAttempt) throw "Choose what to make them from.";
  let cancelled = false;
  const runId = typeof args.runId === "string" ? args.runId : null;
  if (runId) runs.set(runId, () => (cancelled = true));
  const wait = async (ms: number) => {
    await sleep(ms);
    if (cancelled) throw new Error("cancelled");
  };
  const course = sources.map((x) => /^courses\/[^/]+/.exec(x)?.[0]).find(Boolean);
  const view = course ? (scopeViews[course] as { state: string; map?: { exams: { title: string; known: boolean }[] }; stated: { exam: string }[] } | undefined) : undefined;
  try {
    if (course && (!view || view.state === "none")) {
      for (let d = 0; d <= 3; d++) {
        await wait(500);
        send({ type: "progress", step: "mapping", done: d, total: 3 });
      }
    }
    const said = view?.stated.some((x) => x.exam.toLowerCase() === options.exam?.toLowerCase());
    const known = view?.map?.exams.some((e) => e.known && e.title.toLowerCase() === options.exam?.toLowerCase());
    if (options.exam && course && !said && !known) {
      await wait(300);
      send({ type: "needsScope", course, courseName: course.replace(/^courses\//, ""), exam: options.exam });
      send({ type: "error", message: `I couldn’t find what ${options.exam} covers in the course materials, and I won’t guess.` });
      return;
    }
    const steps: [string, number, number, number?, number?][] = [
      ["reading", 0, 1],
      ["reading", 1, 1],
      ["making", 0, 3],
      ["checking", 0, options.count, 0, 0],
      ["checking", Math.round(options.count / 2), options.count, Math.round(options.count / 2) - 1, 1],
      ["making", 1, 3],
      ["checking", options.count, options.count, options.count, 2],
      ["saving", 0, 1],
    ];
    for (const [step, done, total, kept, dropped] of steps) {
      await wait(700);
      send({ type: "progress", step, done, total, ...(kept != null ? { kept, dropped } : {}) });
      if (scenario === "nomodel" && step === "making") {
        send({ type: "error", message: "No model is set up for this space. Add an API key in Settings, or sign in to Claude Code." });
        return;
      }
    }
  } catch {
    send({ type: "cancelled" });
    return;
  } finally {
    if (runId) runs.delete(runId);
  }
  const title = options.title || (options.fromAttempt ? "Mistakes to review" : options.focus ? `${quiz ? "Quiz" : "Cards"} on ${options.focus}` : quiz ? "Practice quiz" : "New cards");
  if (quiz) {
    const path = `study/quizzes/${title}.json`;
    quizzes[path] = { title, course: "Logic and Discrete Math", sources, created: Date.now(), questions: test1, grounding: { ...grounding, exam: options.exam ?? "", scope: options.exam ? grounding.scope : "" } };
    send({ type: "done", path, questions: test1.length, grounding: quizzes[path]!.grounding });
  } else {
    const path = `study/decks/${title}.md`;
    decks[path] = { title, course: "Logic and Discrete Math", sources, cards: decks["study/decks/Sets and functions.md"]?.cards.map((c) => ({ ...c, confidence: undefined, due: undefined })) ?? [] };
    send({ type: "done", path, cards: decks[path]!.cards.length, grounding });
  }
}
