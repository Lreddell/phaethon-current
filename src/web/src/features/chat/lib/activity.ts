import { prettyName } from "./progress";
import type { ToolRecord } from "./timeline";

/**
 * A burst of tool calls as a few plain steps: "Reading 6 files in School",
 * "Looking things up on the web", "Checking your Canvas announcements".
 * Consecutive calls of one kind are one step with a running count; the calls
 * themselves stay available underneath for people who want them. Pure, so the
 * grouping, the wording and what a screen reader hears are unit-tested.
 */

export type StepKind = "read" | "list" | "search" | "web" | "classes" | "mail" | "memory" | "people" | "calendar" | "command" | "write" | "shortcut" | "other";

export type StepGroup = {
  /** Stable while the group grows: its kind and the id of its first call. */
  key: string;
  kind: StepKind;
  /** What separates one group from the next (the kind, or the label of a step Phaethon can't name). */
  family: string;
  tools: ToolRecord[];
  running: boolean;
  failed: number;
};

const GENERIC = /^using (a )?tool$/i;

/**
 * What a call is about, from its label first (Phaethon's own tools and a
 * coding agent's named tools say it there), then its category. A tool
 * Phaethon has never heard of lands in "other" and reads as its own name.
 */
export function kindOf(t: Pick<ToolRecord, "category" | "label">): StepKind {
  if (t.category === "command") return "command";
  const l = t.label.toLowerCase();
  if (/shortcut/.test(l)) return "shortcut";
  if (/mail|inbox|preparing to send/.test(l)) return "mail";
  if (/canvas|announcement|assignment|course|\bclass(es)?\b|grade|syllab|moodle|blackboard|brightspace|\blms\b/.test(l)) return "classes";
  if (/calendar|schedul|\bevents?\b/.test(l)) return "calendar";
  if (/web|\bpage\b|\burl\b|fetch|brows|internet/.test(l)) return "web";
  if (/recall|memor|remember|profile/.test(l)) return "memory";
  if (/person|people|someone|contact/.test(l)) return "people";
  if (t.category === "other") return "other";
  return t.category;
}

function familyOf(t: ToolRecord, kind: StepKind): string {
  return kind === "other" ? `other:${t.label.trim().toLowerCase()}` : kind;
}

/** Consecutive calls of one kind, in order. */
export function groupSteps(tools: ToolRecord[]): StepGroup[] {
  const out: StepGroup[] = [];
  for (const t of tools) {
    const kind = kindOf(t);
    const family = familyOf(t, kind);
    const last = out[out.length - 1];
    if (last && last.family === family) {
      last.tools.push(t);
      last.running ||= t.status === "running";
      if (t.status === "failed") last.failed++;
    } else {
      out.push({ key: `${family}:${t.id}`, kind, family, tools: [t], running: t.status === "running", failed: t.status === "failed" ? 1 : 0 });
    }
  }
  return out;
}

const times = (n: number) => (n <= 1 ? "" : n === 2 ? " twice" : ` ${n} times`);
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "mcp__canvas__list_announcements" → "list announcements". */
function toolName(label: string): string {
  const raw = label.replace(/^using (tool )?/i, "").trim();
  const bare = raw.replace(/^mcp__[^_]+(?:_[^_]+)*__/, "");
  return bare.replace(/[-_.]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/\s+/g, " ").trim().toLowerCase();
}

function classesWhat(tools: ToolRecord[]): string {
  const all = tools.map((t) => t.label.toLowerCase()).join(" ");
  const topics = [/announcement/.test(all) && "announcements", /grade/.test(all) && "grades", /assignment/.test(all) && "assignments"].filter(Boolean) as string[];
  const topic = topics.length === 1 ? topics[0]! : null;
  if (/canvas/.test(all)) return topic ? `your Canvas ${topic}` : "Canvas";
  if (topic) return topic === "announcements" ? "your class announcements" : `your ${topic}`;
  return "your classes";
}

/**
 * A step in words. "now" is what is happening ("Reading 6 files in School"),
 * "done" what happened ("Read 6 files in School").
 */
export function stepLabel(g: Pick<StepGroup, "kind" | "tools">, tense: "now" | "done", spaceName?: string): string {
  const n = g.tools.length;
  const now = tense === "now";
  const first = g.tools[0];
  const files = spaceName ? `your ${spaceName} files` : "your files";
  const where = spaceName ? ` in ${spaceName}` : "";
  switch (g.kind) {
    case "read":
      if (now && n === 1) return first?.target ? `Reading ${prettyName(first.target)}` : "Reading a file";
      return `${now ? "Reading" : "Read"} ${count(n, "file", "files")}${where}`;
    case "list": {
      const folder = n === 1 ? (first?.target ?? "").replace(/\/+$/, "") : "";
      const what = folder && folder !== "." ? prettyName(folder) : files;
      return `${now ? "Looking through" : "Looked through"} ${what}`;
    }
    case "search":
      return now ? `Searching ${files}` : `Searched ${files}${times(n)}`;
    case "web":
      return now ? "Looking things up on the web" : "Looked things up on the web";
    case "classes":
      return `${now ? "Checking" : "Checked"} ${classesWhat(g.tools)}`;
    case "mail":
      return now ? "Checking your mail" : "Checked your mail";
    case "memory":
      return now ? "Checking what Phaethon remembers" : "Checked what Phaethon remembers";
    case "people":
      return now ? "Looking someone up" : "Looked someone up";
    case "calendar":
      return now ? "Checking your calendar" : "Checked your calendar";
    case "command":
      if (now) return n === 1 ? "Running a command" : `Running ${n} commands`;
      return `Ran ${count(n, "command", "commands")}`;
    case "write":
      if (now && n === 1) return first?.target ? `Writing ${prettyName(first.target)}` : "Writing a file";
      return `${now ? "Changing" : "Changed"} ${count(n, "file", "files")}`;
    case "shortcut":
      if (now) return "Running a shortcut";
      return n === 1 ? "Ran a shortcut" : `Ran ${n} shortcuts`;
    case "other": {
      const label = first?.label.trim() ?? "";
      if (!label || GENERIC.test(label)) return now ? "Working on it" : count(n, "other step", "other steps");
      if (/^using /i.test(label)) {
        const name = toolName(label);
        if (!name) return now ? "Working on it" : count(n, "other step", "other steps");
        return now ? `Using ${name}` : `Used ${name}${times(n)}`;
      }
      return now ? label : `${label}${times(n)}`;
    }
  }
}

const lowerFirst = (s: string) => (s ? s[0]!.toLowerCase() + s.slice(1) : s);

/**
 * A finished burst in one sentence: "Read 6 files in School, looked things
 * up on the web, and 2 more". Steps of one kind count together even when
 * something else came between them.
 */
export function activitySummary(tools: ToolRecord[], spaceName?: string): string {
  const merged = new Map<string, { kind: StepKind; tools: ToolRecord[] }>();
  for (const g of groupSteps(tools)) {
    const m = merged.get(g.family);
    if (m) m.tools.push(...g.tools);
    else merged.set(g.family, { kind: g.kind, tools: [...g.tools] });
  }
  const parts = [...merged.values()].map((g) => stepLabel(g, "done", spaceName));
  if (!parts.length) return "Worked";
  const shown = parts.slice(0, 3).map((p, i) => (i === 0 ? p : lowerFirst(p)));
  const more = parts.length - shown.length;
  return more > 0 ? `${shown.join(", ")}, and ${more} more` : shown.join(", ");
}

/** "1 step", "7 steps". */
export const stepsText = (n: number) => count(n, "step", "steps");

/** What a screen reader was last told, and when. */
export type Spoken = { text: string; at: number; done: boolean };

/** At most one progress update this often while work runs. */
export const ANNOUNCE_EVERY_MS = 12_000;

/**
 * What to tell a screen reader next, or null to stay quiet: the first step at
 * once, then no more than one update every `gapMs` (never one per tool), and
 * the summary when the work ends. Nothing while the work waits on the person
 * (the card that needs them speaks for itself), and nothing for work that was
 * already finished when it came on screen.
 */
export function nextAnnouncement(
  prev: Spoken | null,
  s: { active: boolean; waiting: boolean; current: string; steps: number; summary: string },
  now: number,
  gapMs: number = ANNOUNCE_EVERY_MS,
): Spoken | null {
  if (!s.active) {
    if (!prev || prev.done) return null;
    return { text: `Finished. ${s.summary}.`, at: now, done: true };
  }
  if (s.waiting) return null;
  if (!prev || prev.done) return { text: `${s.current}.`, at: now, done: false };
  if (now - prev.at < gapMs) return null;
  const text = s.steps > 1 ? `${s.current}. ${stepsText(s.steps)} so far.` : `${s.current}.`;
  return text === prev.text ? null : { text, at: now, done: false };
}
