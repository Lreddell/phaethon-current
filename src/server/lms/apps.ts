import { displayTime, nowSecs } from "./store.ts";
import { oneLine, type App } from "./types.ts";

/**
 * apps.md: the outside tools (LTI) a course uses, as the course site lists
 * them. Phaethon names them and says how each is opened so an agent knows
 * they exist and can point the person at them; it never signs in to one,
 * never reads from one, and never keeps a tool's key or launch token.
 */

export const APPS_MD = "apps.md";

type Known = { match: RegExp; name: string; what: string };

/** Common course tools, told by their host or their name in the course menu. */
const KNOWN: Known[] = [
  { match: /gradescope/i, name: "Gradescope", what: "handing in and grading of problem sets and exams, with marked-up feedback" },
  { match: /piazza/i, name: "Piazza", what: "the class question-and-answer board" },
  { match: /edstem|ed discussion/i, name: "Ed Discussion", what: "the class question-and-answer board" },
  { match: /tophat|top hat/i, name: "Top Hat", what: "in-class questions, attendance and assigned reading" },
  { match: /mheducation|mcgraw|connect\.mh|aleks/i, name: "McGraw Hill (Connect / ALEKS)", what: "the publisher’s homework, quizzes and e-book" },
  { match: /pearson|mylab|mastering/i, name: "Pearson (MyLab / Mastering)", what: "the publisher’s homework, quizzes and e-book" },
  { match: /cengage|webassign|mindtap/i, name: "Cengage (WebAssign / MindTap)", what: "the publisher’s homework, quizzes and e-book" },
  { match: /wiley/i, name: "WileyPLUS", what: "the publisher’s homework and e-book" },
  { match: /macmillan|achieve|iclicker/i, name: "Macmillan (Achieve / iClicker)", what: "the publisher’s homework, or in-class polling" },
  { match: /zybooks/i, name: "zyBooks", what: "an interactive textbook with graded activities" },
  { match: /panopto/i, name: "Panopto", what: "lecture recordings" },
  { match: /kaltura|mediaspace/i, name: "Kaltura", what: "lecture recordings and course video" },
  { match: /echo360/i, name: "Echo360", what: "lecture recordings" },
  { match: /yuja/i, name: "YuJa", what: "lecture recordings and course video" },
  { match: /zoom/i, name: "Zoom", what: "online class meetings and their recordings" },
  { match: /inscribe/i, name: "InScribe", what: "the class community and question board" },
  { match: /perusall/i, name: "Perusall", what: "shared annotation of assigned readings" },
  { match: /hypothes\.?is/i, name: "Hypothesis", what: "shared annotation of assigned readings" },
  { match: /turnitin/i, name: "Turnitin", what: "similarity checking of handed-in writing" },
  { match: /voicethread/i, name: "VoiceThread", what: "recorded discussion around slides and video" },
  { match: /packback/i, name: "Packback", what: "graded discussion questions" },
  { match: /playposit/i, name: "PlayPosit", what: "video with questions in it" },
  { match: /honorlock|proctorio|respondus|examity|proctoru/i, name: "an exam proctoring tool", what: "monitoring during online exams" },
  { match: /polleverywhere|poll everywhere/i, name: "Poll Everywhere", what: "in-class polling" },
  { match: /labster/i, name: "Labster", what: "virtual lab simulations" },
  { match: /kritik|peerceptiv/i, name: "a peer-review tool", what: "students grading each other’s work" },
  { match: /github/i, name: "GitHub Classroom", what: "code assignments handed in as repositories" },
  { match: /codio|vocareum|prairielearn|codepost/i, name: "a coding homework tool", what: "programming assignments with automatic checks" },
  { match: /libguides|leganto|ares|reserves/i, name: "library reserves", what: "the library’s reading list for the course" },
];

/** What a tool is, when its host or name is one Phaethon knows. */
export function knownApp(app: Pick<App, "name" | "target">): { name: string; what: string } | null {
  const k = KNOWN.find((x) => (app.target !== undefined && x.match.test(app.target)) || x.match.test(app.name));
  return k ? { name: k.name, what: k.what } : null;
}

const WHERE: Record<App["where"], string> = { menu: "the course menu", module: "a module", assignment: "an assignment" };

/** One tool with every place the course uses it. */
type Tool = { title: string; known: { name: string; what: string } | null; target?: string; description?: string; uses: App[] };

/** The apps grouped by tool: the same host (or, without one, the same name) is one tool. */
export function tools(apps: App[]): Tool[] {
  const out: Tool[] = [];
  const index = new Map<string, Tool>();
  // The menu entry carries the tool's own name, so it names the group.
  const ordered = [...apps].sort((a, b) => Number(a.where !== "menu") - Number(b.where !== "menu"));
  for (const app of ordered) {
    const known = knownApp(app);
    const key = known ? `known:${known.name}` : app.target !== undefined ? `host:${app.target.toLowerCase()}` : `name:${app.name.toLowerCase()}`;
    let t = index.get(key);
    if (!t) {
      t = { title: app.where === "menu" || !known ? oneLine(app.name) : known.name, known, uses: [] };
      index.set(key, t);
      out.push(t);
    }
    if (t.target === undefined && app.target !== undefined) t.target = app.target;
    if (t.description === undefined && app.description !== undefined) t.description = app.description;
    t.uses.push(app);
  }
  return out;
}

/** A short list of the tools' names, for the README and the prompt. */
export function appNames(apps: App[]): string[] {
  return tools(apps).map((t) => t.title);
}

const USES_MAX = 40;

export function appsMarkdown(course: string, apps: App[]): string {
  let s = `# Connected apps: ${oneLine(course)}\n\n`;
  s += `Outside tools this course uses through the course site, as listed on ${displayTime(nowSecs())}. `;
  s += "Phaethon only lists them: it doesn’t sign in to them or read anything from them, so what’s inside (scores, posts, recordings, e-books) isn’t in this folder. ";
  s += "Open one from its course site page below, where your course site sign-in carries over.\n\n";
  for (const t of tools(apps)) {
    s += `## ${t.title.replace(/[[\]]/g, "")}\n\n`;
    if (t.known) s += `- What it is: ${t.known.what}${t.known.name !== t.title ? ` (${t.known.name})` : ""}\n`;
    if (t.description) s += `- The course site says: ${oneLine(t.description)}\n`;
    if (t.target) s += `- Tool address: ${t.target}\n`;
    for (const u of t.uses.slice(0, USES_MAX)) {
      const label = u.where === "menu" ? "In the course menu" : u.where === "module" ? `${u.from ?? "In a module"}: ${oneLine(u.name)}` : `Assignment handed in through it: ${oneLine(u.name)}`;
      s += `- ${label}`;
      if (u.url) s += `. Open: <${u.url.href}>`;
      s += "\n";
      if (u.launch) s += `  - Launch address from the course site’s API (needs your course site sign-in): \`GET ${u.launch.href}\`\n`;
    }
    if (t.uses.length > USES_MAX) s += `- …and ${t.uses.length - USES_MAX} more places in ${WHERE[t.uses[USES_MAX].where]}\n`;
    s += "\n";
  }
  return s.trimEnd() + "\n";
}
