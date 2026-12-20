import { randomBytes } from "node:crypto";
import type { StudyPlanItem, UiRecord } from "../../shared/agent.ts";
import { isPlanStatus, planTally, planView } from "../../shared/study-plan.ts";
import { load, records, type Record_ } from "../core/thread.ts";
import type { ToolDef } from "../providers/types.ts";
import { Refusal } from "../rpc/registry.ts";
import { recordNote, type NoteKind } from "./learner.ts";

/**
 * Two tools every backend gets in a space that studies:
 *
 * - `study_plan` shows the session's checklist and keeps it current. The app
 *   pins the newest one above the conversation with its progress, so the
 *   student always sees where they are and the assistant has one place that
 *   says what is next (which is what keeps a cram session from wandering).
 * - `note_learning` records what the assistant noticed about how the student
 *   stands on a topic, in the space's learner record (study/learner.ts), which
 *   every later conversation starts from.
 */

export const STUDY_PLAN_TOOL = "study_plan";
export const NOTE_LEARNING_TOOL = "note_learning";
export const STUDY_TOOL_NAMES = new Set([STUDY_PLAN_TOOL, NOTE_LEARNING_TOOL]);

const MAX_ITEMS = 40;
const LABEL_MAX = 120;
const NOTE_MAX = 200;
const ITEM_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const STUDY_PLAN: ToolDef = {
  name: STUDY_PLAN_TOOL,
  description:
    "Show the student the checklist for this study session and keep it current. Phaethon pins it above the conversation with a progress bar, so it is how they see where they are and what is left. Call it when a session with several things to cover starts (cramming for an exam, reviewing topics, working a problem set, a multi-step lesson), and again whenever an item's state changes; send the whole list each time. Then work the list: stay on the item marked doing until it is done or weak, and don't open a topic that isn't on it without adding it first. States: todo; doing (at most one); done (the student showed they hold it: right on two separate questions, or one right answer plus explaining it in their own words; never because you explained it); weak (covered but they missed it or needed the answer: come back to it before the session ends); skipped (left out for time or scope, with the reason in note). Use the item's id as nodeId in check and explain_back so answers count toward it.",
  input_schema: {
    type: "object",
    properties: {
      title: { type: "string", description: 'What the session is for, in a few words, e.g. "Exam 2 cram: chapters 4 to 6".' },
      items: {
        type: "array",
        minItems: 1,
        maxItems: MAX_ITEMS,
        description: "Every item, in the order you will take them. Keep ids the same from call to call.",
        items: {
          type: "object",
          properties: {
            id: { type: "string", description: 'A short stable id: lowercase words joined by hyphens, e.g. "eigenvalues".' },
            label: { type: "string", description: "What the student sees, a few words." },
            status: { type: "string", enum: ["todo", "doing", "done", "weak", "skipped"] },
            note: { type: "string", description: "Optional: a few words on why it is weak or skipped, or what is left." },
          },
          required: ["id", "label", "status"],
          additionalProperties: false,
        },
      },
    },
    required: ["title", "items"],
    additionalProperties: false,
  },
};

export const NOTE_LEARNING: ToolDef = {
  name: NOTE_LEARNING_TOOL,
  description:
    "Record something you noticed about how the student stands on a topic, in Phaethon's record of their strengths and weak spots (it opens every later conversation in this space, and the student can read it in Study). Call it without being asked, in the same turn you notice: a misconception you could name, a step they keep missing, a skill that is now reliable, or a weak spot that is fixed (kind \"resolved\"). Answers to check questions and quizzes are recorded by Phaethon already, so don't repeat those; record what the scores don't say. One topic per call, in neutral words about the work, never about the person.",
  input_schema: {
    type: "object",
    properties: {
      topic: { type: "string", description: 'The concept, 1 to 5 words, the same wording each time it comes up, e.g. "chain rule".' },
      kind: { type: "string", enum: ["strength", "weakness", "misconception", "resolved"], description: "strength: reliably right, can explain it. weakness: a gap or a step that keeps going wrong. misconception: a wrong idea held with confidence. resolved: an earlier weakness or misconception on this topic is fixed." },
      note: { type: "string", description: 'One line saying what you saw, specific enough to act on next time, e.g. "Differentiates the outer function but forgets to multiply by the inner derivative".' },
      course: { type: "string", description: "Optional: the course folder it belongs to, courses/<folder>." },
    },
    required: ["topic", "kind", "note"],
    additionalProperties: false,
  },
};

const text = (v: unknown, max: number) => (typeof v === "string" ? [...v.replace(/\s+/g, " ").trim()].slice(0, max).join("") : "");

/** The list as the student will see it, checked. Throws a Refusal saying what to fix. */
export function parsePlan(input: Record<string, unknown>): { title: string; items: StudyPlanItem[] } {
  const title = text(input.title, LABEL_MAX);
  if (!title) throw new Refusal('"title" is required: what the session is for, in a few words');
  const raw = Array.isArray(input.items) ? input.items : [];
  if (!raw.length) throw new Refusal('"items" is empty: list what the session will cover, one item each');
  if (raw.length > MAX_ITEMS) throw new Refusal(`the list has ${raw.length} items; keep it to ${MAX_ITEMS} or fewer by grouping small ones`);
  const items: StudyPlanItem[] = [];
  const seen = new Set<string>();
  for (const r of raw) {
    const o = (r && typeof r === "object" ? r : {}) as Record<string, unknown>;
    const label = text(o.label, LABEL_MAX);
    if (!label) throw new Refusal('every item needs a "label"');
    let id = typeof o.id === "string" ? o.id.trim().toLowerCase() : "";
    // A model that sends a label for an id still gets a stable one.
    if (!ITEM_ID.test(id)) id = (id || label).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
    if (!id) throw new Refusal(`the item "${label}" needs an id made of lowercase letters and digits`);
    if (seen.has(id)) throw new Refusal(`two items have the id "${id}"; give each its own`);
    seen.add(id);
    if (!isPlanStatus(o.status)) throw new Refusal(`the item "${label}" needs a status: todo, doing, done, weak or skipped`);
    const note = text(o.note, NOTE_MAX);
    items.push({ id, label, status: o.status, ...(note ? { note } : {}) });
  }
  if (items.filter((it) => it.status === "doing").length > 1) throw new Refusal("more than one item is marked doing; work one at a time and mark the rest todo");
  return { title, items };
}

type StudyCtx = { space: string; thread: string };

/** The conversation's records so far; none when it can't be read (a new chat's first turn). */
function recordsOf(ctx: StudyCtx): UiRecord[] {
  try {
    return records(load(ctx.space, ctx.thread)) as UiRecord[];
  } catch {
    return [];
  }
}

export function runStudyPlan(input: Record<string, unknown>, ctx: StudyCtx): { text: string; records: Record_[] } {
  const { title, items } = parsePlan(input);
  const before = recordsOf(ctx);
  // Each list is its own record, so a reload shows the plan as it stood at every point; ids only need to be unique.
  const record: Extract<Record_, { kind: "studyPlan" }> = { kind: "studyPlan", id: `plan_${randomBytes(6).toString("hex")}`, title, items };
  const view = planView([record as UiRecord])!;
  // "Done" has to rest on something the student did: say so when the conversation holds no right answer on the item.
  const answered = new Map<string, { right: number; wrong: number }>();
  for (const r of before) {
    if (r.kind !== "check" || !r.nodeId || r.answered !== true || r.correct === undefined || r.role === "predict") continue;
    const t = answered.get(r.nodeId) ?? { right: 0, wrong: 0 };
    if (r.correct) t.right++;
    else t.wrong++;
    answered.set(r.nodeId, t);
  }
  const prior = planView(before);
  const newlyDone = items.filter((it) => it.status === "done" && prior?.items.find((p) => p.id === it.id)?.status !== "done");
  const unearned = newlyDone.filter((it) => !(answered.get(it.id)?.right ?? 0));
  const next = view.current ?? view.items.find((it) => it.status === "todo") ?? view.items.find((it) => it.status === "weak");
  const parts = [`Shown to the student, pinned above the conversation: ${planTally(view)}.`];
  if (view.total && view.done === view.total) parts.push("Everything on the list is done. Close the session: one mixed question per item that was ever weak, then tell them what they now hold and what to review.");
  else if (next) parts.push(`${next.status === "weak" ? "Come back to" : next.status === "doing" ? "Now" : "Next"}: ${next.label}. Stay on it until it is done or weak.`);
  if (unearned.length) {
    parts.push(
      `No right answer from the student is recorded for ${unearned.map((it) => `"${it.label}"`).join(", ")}. If they showed it another way (explained it, worked it in a message), leave it; if you only explained it, mark it doing and check it.`,
    );
  }
  return { text: parts.join(" "), records: [record] };
}

export function runNoteLearning(input: Record<string, unknown>, ctx: StudyCtx): { text: string; records: Record_[] } {
  const topic = text(input.topic, 80);
  if (!topic) throw new Refusal('"topic" is required: the concept in a few words, like "chain rule"');
  const kind = input.kind;
  if (kind !== "strength" && kind !== "weakness" && kind !== "misconception" && kind !== "resolved") throw new Refusal('"kind" must be strength, weakness, misconception or resolved');
  const note = text(input.note, 300);
  if (!note && kind !== "resolved") throw new Refusal('"note" is required: one line saying what you saw');
  const course = typeof input.course === "string" && /^courses\/[^/]+$/.test(input.course.trim()) ? input.course.trim() : undefined;
  let view;
  try {
    view = recordNote(ctx.space, { topic, kind: kind as NoteKind | "resolved", note, ...(course ? { course } : {}) });
  } catch (e) {
    throw new Refusal(e instanceof Error ? e.message : String(e));
  }
  const standing = view.standing === "weak" ? "needs work" : view.standing === "solid" ? "solid" : "still forming";
  return {
    text: `Recorded. "${view.label}" now stands as ${standing}${view.right + view.wrong ? ` (${view.right} of ${view.right + view.wrong} questions right)` : ""}. Carry on; don't tell the student you recorded it unless they ask.`,
    records: [{ kind: "learning", topic: view.label, noteKind: kind, text: note }],
  };
}

export function studyToolNamed(name: string): ToolDef | undefined {
  return name === STUDY_PLAN_TOOL ? STUDY_PLAN : name === NOTE_LEARNING_TOOL ? NOTE_LEARNING : undefined;
}
