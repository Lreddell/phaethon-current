import type { LearnerNoteKind as NoteKind, Standing, TopicView } from "../../shared/study-plan.ts";
import { spaceDir } from "../core/vault.ts";
import { plainFile, readLossyCapped, writeIn } from "./files.ts";

/**
 * What a student has shown in a space, by topic: kept by Phaethon itself from
 * every answered check question, every graded quiz question that names its
 * topic, and what the assistant notes while teaching (`note_learning`), so
 * nobody has to ask for it to be tracked. It is one readable JSON file,
 * `.phaethon/study/learner.json`, beside the space's other study state.
 *
 * The assistant gets the picture at the start of every turn (`promptSection`):
 * the weak spots to start from, what is solid and needn't be taught again,
 * and what was last seen long enough ago to be worth bringing back. Study's
 * overview shows the same picture to the student (`study_learner`).
 */

export const LEARNER = ".phaethon/study/learner.json";

export type Source = "check" | "explain" | "quiz";
export type { NoteKind };

export type Outcome = {
  at: number;
  correct: boolean;
  /** 0–100, how sure they said they were. */
  confidence?: number;
  source: Source;
};

export type LearnerNote = { at: number; kind: NoteKind; text: string; resolved?: number };

export type LearnerTopic = {
  /** As first written ("Chain rule"). */
  label: string;
  right: number;
  wrong: number;
  /** The newest answers, oldest first (at most `RECENT`). */
  recent: Outcome[];
  notes: LearnerNote[];
  /** `courses/<folder>` when the topic belongs to one course. */
  course?: string;
};

export type Learner = { v: 1; topics: Record<string, LearnerTopic> };

export type { Standing, TopicView };

const RECENT = 12;
const NOTES = 8;
const MAX_TOPICS = 400;
const MAX_BYTES = 2 * 1024 * 1024;
const LABEL_MAX = 80;
const NOTE_MAX = 300;
const DAY = 86_400_000;
/** A solid topic not seen for this long is worth one question to keep it. */
const STALE_DAYS = 10;

const clip = (s: string, max: number) => [...s.replace(/\s+/g, " ").trim()].slice(0, max).join("");

/** The same topic however it is capitalised or punctuated ("Chain rule", "the chain-rule"). */
export function topicKey(label: string): string {
  return label
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(" ")
    .filter((w) => w && w !== "the" && w !== "a" && w !== "an")
    .join(" ");
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);

function parseTopic(v: unknown): LearnerTopic | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (typeof o.label !== "string" || !o.label.trim()) return null;
  const recent: Outcome[] = [];
  for (const r of Array.isArray(o.recent) ? o.recent : []) {
    if (!r || typeof r !== "object") continue;
    const x = r as Record<string, unknown>;
    if (typeof x.correct !== "boolean" || !num(x.at)) continue;
    const source: Source = x.source === "quiz" || x.source === "explain" ? x.source : "check";
    const out: Outcome = { at: num(x.at), correct: x.correct, source };
    if (typeof x.confidence === "number" && Number.isFinite(x.confidence)) out.confidence = Math.max(0, Math.min(100, Math.round(x.confidence)));
    recent.push(out);
  }
  const notes: LearnerNote[] = [];
  for (const n of Array.isArray(o.notes) ? o.notes : []) {
    if (!n || typeof n !== "object") continue;
    const x = n as Record<string, unknown>;
    if (typeof x.text !== "string" || !x.text.trim() || !num(x.at)) continue;
    const kind: NoteKind = x.kind === "strength" || x.kind === "misconception" ? x.kind : "weakness";
    const note: LearnerNote = { at: num(x.at), kind, text: clip(x.text, NOTE_MAX) };
    if (num(x.resolved)) note.resolved = num(x.resolved);
    notes.push(note);
  }
  const t: LearnerTopic = { label: clip(o.label, LABEL_MAX), right: num(o.right), wrong: num(o.wrong), recent: recent.slice(-RECENT), notes: notes.slice(-NOTES) };
  if (typeof o.course === "string" && o.course.startsWith("courses/")) t.course = o.course;
  return t;
}

/** The space's record; a missing or damaged file reads as empty (a damaged one is replaced by the next thing learned). */
export function readLearner(space: string): Learner {
  const out: Learner = { v: 1, topics: {} };
  let dir: string;
  try {
    dir = spaceDir(space);
  } catch {
    return out;
  }
  const file = plainFile(dir, LEARNER);
  if (!file) return out;
  const text = readLossyCapped(file, MAX_BYTES);
  if (!text) return out;
  try {
    const v = JSON.parse(text) as { topics?: unknown } | null;
    if (!v || typeof v !== "object" || !v.topics || typeof v.topics !== "object") return out;
    for (const [k, raw] of Object.entries(v.topics as Record<string, unknown>)) {
      const t = parseTopic(raw);
      const key = topicKey(k);
      if (t && key) out.topics[key] = t;
    }
  } catch {
    // damaged: starts again
  }
  return out;
}

function lastOf(t: LearnerTopic): number {
  return Math.max(0, ...t.recent.map((r) => r.at), ...t.notes.map((n) => n.at));
}

function write(space: string, l: Learner): void {
  const keys = Object.keys(l.topics);
  if (keys.length > MAX_TOPICS) {
    // The topics untouched longest go first.
    keys.sort((a, b) => lastOf(l.topics[a]!) - lastOf(l.topics[b]!));
    for (const k of keys.slice(0, keys.length - MAX_TOPICS)) delete l.topics[k];
  }
  writeIn(spaceDir(space), LEARNER, `${JSON.stringify(l, null, 2)}\n`);
}

function topicFor(l: Learner, label: string, course?: string): LearnerTopic | null {
  const key = topicKey(label);
  if (!key) return null;
  let t = l.topics[key];
  if (!t) {
    t = { label: clip(label, LABEL_MAX), right: 0, wrong: 0, recent: [], notes: [] };
    l.topics[key] = t;
  }
  if (course && !t.course) t.course = course;
  return t;
}

export type OutcomeInput = { topic: string; correct: boolean; confidence?: number; source: Source; course?: string; at?: number };

/** Records answers by topic. Never throws: what a student learned is not worth failing their answer over. */
export function recordOutcomes(space: string, outcomes: OutcomeInput[]): void {
  if (!outcomes.length) return;
  try {
    const l = readLearner(space);
    let changed = false;
    for (const o of outcomes) {
      const t = topicFor(l, o.topic, o.course);
      if (!t) continue;
      const at = o.at ?? Date.now();
      if (o.correct) t.right++;
      else t.wrong++;
      const entry: Outcome = { at, correct: o.correct, source: o.source };
      if (o.confidence !== undefined) entry.confidence = Math.max(0, Math.min(100, Math.round(o.confidence)));
      t.recent = [...t.recent, entry].slice(-RECENT);
      // A right answer after a named mistake doesn't erase the note, but two in a row settle it.
      const streak = rightStreak(t);
      if (streak >= 2) for (const n of t.notes) if (n.kind !== "strength" && !n.resolved && n.at < at) n.resolved = at;
      changed = true;
    }
    if (changed) write(space, l);
  } catch {
    // best effort
  }
}

/**
 * Adds what the assistant noticed about a topic. `resolved` closes the open
 * weaknesses and misconceptions on it instead of adding one. Returns how the
 * topic stands now.
 */
export function recordNote(space: string, input: { topic: string; kind: NoteKind | "resolved"; note: string; course?: string; at?: number }): TopicView {
  const l = readLearner(space);
  const t = topicFor(l, input.topic, input.course);
  if (!t) throw new Error("topic is required: the concept in a few words, like \"chain rule\"");
  const at = input.at ?? Date.now();
  const text = clip(input.note, NOTE_MAX);
  if (input.kind === "resolved") {
    for (const n of t.notes) if (n.kind !== "strength" && !n.resolved) n.resolved = at;
    if (text) t.notes = [...t.notes, { at, kind: "strength" as const, text }].slice(-NOTES);
  } else {
    if (!text) throw new Error("note is required: one line saying what you saw");
    const same = t.notes.find((n) => n.kind === input.kind && !n.resolved && n.text.toLowerCase() === text.toLowerCase());
    if (same) same.at = at;
    else t.notes = [...t.notes, { at, kind: input.kind, text }].slice(-NOTES);
  }
  write(space, l);
  return viewOf(topicKey(input.topic), t);
}

/** Forgets one topic (by its key or its name), or everything when none is named. The student's record is theirs to clear. */
export function forgetLearner(space: string, topic?: string): void {
  const l = readLearner(space);
  if (topic === undefined) l.topics = {};
  else delete l.topics[topicKey(topic)];
  write(space, l);
}

function rightStreak(t: LearnerTopic): number {
  let n = 0;
  for (let i = t.recent.length - 1; i >= 0 && t.recent[i]!.correct; i--) n++;
  return n;
}

/** How a topic stands, from its recent answers first and the assistant's notes second. */
export function standingOf(t: LearnerTopic): Standing {
  const open = t.notes.filter((n) => !n.resolved);
  const trouble = open.some((n) => n.kind !== "strength");
  const recent = t.recent.slice(-6);
  if (!recent.length) return trouble ? "weak" : open.length ? "solid" : "forming";
  const last = recent[recent.length - 1]!;
  const right = recent.filter((r) => r.correct).length;
  const rate = right / recent.length;
  if (!last.correct || trouble || (recent.length >= 2 && rate < 0.6)) return "weak";
  const streak = rightStreak(t);
  // Right but unsure is fragile: it has to be right and sure to count as held.
  const sure = recent.slice(-2).every((r) => r.confidence === undefined || r.confidence >= 60);
  if (streak >= 2 && rate >= 0.75 && sure) return "solid";
  return "forming";
}

function viewOf(key: string, t: LearnerTopic): TopicView {
  const recent = t.recent.slice(-6);
  const miscalibrated = recent.some((r) => r.confidence !== undefined && ((r.correct && r.confidence < 50) || (!r.correct && r.confidence >= 70)));
  const v: TopicView = {
    key,
    label: t.label,
    standing: standingOf(t),
    right: t.right,
    wrong: t.wrong,
    last: lastOf(t),
    miscalibrated,
    notes: t.notes
      .filter((n) => !n.resolved)
      .map((n) => ({ kind: n.kind, text: n.text, at: n.at }))
      .sort((a, b) => b.at - a.at),
  };
  if (t.course) v.course = t.course;
  return v;
}

const ORDER: Record<Standing, number> = { weak: 0, forming: 1, solid: 2 };

/** Every topic, weakest and most recent first. */
export function learnerView(space: string): TopicView[] {
  const l = readLearner(space);
  return Object.entries(l.topics)
    .map(([k, t]) => viewOf(k, t))
    .sort((a, b) => ORDER[a.standing] - ORDER[b.standing] || b.last - a.last);
}

function ago(at: number, now: number): string {
  const days = Math.floor((now - at) / DAY);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.floor(days / 7)} weeks ago`;
  return `${Math.floor(days / 30)} months ago`;
}

const tally = (t: TopicView) => (t.right + t.wrong ? `${t.right} of ${t.right + t.wrong} right` : "no questions yet");

export const LEARNER_HOW =
  "Phaethon keeps this from the student's answers to check questions and quizzes, and from what you record with note_learning. Use it without being asked. Start from what needs work, don't teach again what is solid, and bring a weak spot back later in a different form. When you see something that will still matter next week (a misconception you could name, a skill that is now reliable, a habit that keeps costing marks), record it with note_learning in the same turn, without announcing it. When the student asks how they are doing, or a session ends, tell them from this record and from this session: what they now hold, what is still shaky and what to do next.";

/** The assistant's picture of the student; with nothing recorded yet, only how the record is kept (when `always`). */
export function promptSection(space: string, now: number = Date.now(), always = false): string | null {
  let views: TopicView[];
  try {
    views = learnerView(space);
  } catch {
    views = [];
  }
  if (!views.length) return always ? `# What this student has shown\n\n${LEARNER_HOW}\n\nNothing is recorded yet.` : null;
  const weak = views.filter((v) => v.standing === "weak").slice(0, 10);
  const forming = views.filter((v) => v.standing === "forming").slice(0, 8);
  const solid = views.filter((v) => v.standing === "solid");
  const stale = solid.filter((v) => now - v.last > STALE_DAYS * DAY).slice(0, 5);
  const lines: string[] = [`# What this student has shown\n\n${LEARNER_HOW}`];
  if (weak.length) {
    lines.push(
      "Needs work:\n" +
        weak
          .map((v) => {
            const notes = v.notes.filter((n) => n.kind !== "strength").slice(0, 2).map((n) => `${n.kind === "misconception" ? "misconception" : "noted"}: ${n.text}`);
            return `- ${v.label} (${tally(v)}, last ${ago(v.last, now)}${v.miscalibrated ? ", confidence doesn't match results" : ""})${notes.length ? `; ${notes.join("; ")}` : ""}`;
          })
          .join("\n"),
    );
  }
  if (forming.length) lines.push(`Still forming (right, but not yet reliably): ${forming.map((v) => `${v.label} (${tally(v)})`).join("; ")}.`);
  if (solid.length) lines.push(`Solid: ${solid.slice(0, 15).map((v) => v.label).join("; ")}${solid.length > 15 ? `; and ${solid.length - 15} more` : ""}.`);
  if (stale.length) lines.push(`Solid but not seen lately (one question each keeps them): ${stale.map((v) => `${v.label} (${ago(v.last, now)})`).join("; ")}.`);
  return lines.join("\n\n");
}
