import type { StudyPlanItem, StudyPlanStatus, UiRecord } from "./agent.ts";

/**
 * A study session's plan as the student sees it: the newest `study_plan`
 * checklist or `plan_lesson` map in a conversation, with each item's state
 * brought up to date from the check questions answered on it since. The
 * assistant sets a checklist's states itself, but an answer always shows: a
 * miss marks the item to come back to, and a right answer on an item that was
 * never marked moves it forward, so the plan reflects what happened even when
 * the assistant forgot to update it.
 */

export type PlanItemView = StudyPlanItem & {
  /** Check questions answered on this item in the conversation. */
  right: number;
  wrong: number;
};

export type PlanView = {
  id: string;
  kind: "checklist" | "lesson";
  title: string;
  items: PlanItemView[];
  /** Items that count toward the total (everything not skipped). */
  total: number;
  done: number;
  weak: number;
  /** The item being worked on, if one is. */
  current?: PlanItemView;
};

type Check = Extract<UiRecord, { kind: "check" }>;

const STATUSES: readonly StudyPlanStatus[] = ["todo", "doing", "done", "weak", "skipped"];

export function isPlanStatus(v: unknown): v is StudyPlanStatus {
  return typeof v === "string" && (STATUSES as readonly string[]).includes(v);
}

/** Whether a check counts as evidence about its item: a prediction has no wrong answer, and an unanswered one says nothing. */
const counts = (c: Check) => c.answered === true && c.correct !== undefined && c.role !== "predict";

/**
 * The plan a conversation's records add up to, or null when it has none.
 * `records` are the conversation's, oldest first.
 */
export function planView(records: readonly UiRecord[]): PlanView | null {
  let at = -1;
  for (let i = records.length - 1; i >= 0; i--) {
    const r = records[i]!;
    if (r.kind === "studyPlan" || r.kind === "lessonPlan") {
      at = i;
      break;
    }
  }
  if (at < 0) return null;
  const plan = records[at]!;
  const checklist = plan.kind === "studyPlan";
  const base: StudyPlanItem[] = plan.kind === "studyPlan" ? plan.items : plan.kind === "lessonPlan" ? plan.nodes.map((n) => ({ id: n.id, label: n.label, status: "todo" as const })) : [];
  const items: PlanItemView[] = base.map((it) => ({ ...it, right: 0, wrong: 0 }));
  const byId = new Map(items.map((it) => [it.id, it]));
  // Every answer on an item counts in its tally. Its state is another matter: a lesson map is never restated, so
  // every answer moves it, while a checklist's states already take in what was answered before it was last sent.
  const from = checklist ? at + 1 : 0;
  let asked: PlanItemView | undefined;
  for (let i = 0; i < records.length; i++) {
    const r = records[i]!;
    if (r.kind !== "check" || !r.nodeId) continue;
    const it = byId.get(r.nodeId);
    if (!it) continue;
    const moves = i >= from;
    if (!r.answered) {
      if (moves) asked = it;
      continue;
    }
    if (!counts(r)) continue;
    if (r.correct) it.right++;
    else it.wrong++;
    if (!moves) continue;
    if (r.correct) {
      if (it.status === "todo" || it.status === "doing") it.status = checklist ? "doing" : "done";
      // A map's node that was missed and is now right is held again.
      else if (!checklist && it.status === "weak") it.status = "done";
    } else if (it.status !== "skipped") it.status = "weak";
    asked = it;
  }
  // The lesson map has no "doing" of its own: it is the node last asked about, while that one is still open.
  if (!checklist && asked && asked.status === "todo") asked.status = "doing";
  const live = items.filter((it) => it.status !== "skipped");
  const current = items.find((it) => it.status === "doing") ?? (asked && asked.status !== "done" && asked.status !== "skipped" ? asked : undefined);
  const view: PlanView = {
    id: plan.kind === "studyPlan" || plan.kind === "lessonPlan" ? plan.id : "",
    kind: checklist ? "checklist" : "lesson",
    title: plan.kind === "studyPlan" ? plan.title : plan.kind === "lessonPlan" ? plan.goal : "",
    items,
    total: live.length,
    done: live.filter((it) => it.status === "done").length,
    weak: live.filter((it) => it.status === "weak").length,
  };
  if (current) view.current = current;
  return view;
}

/** "3 of 8 done · 1 to come back to", for a line or a label. */
export function planTally(v: Pick<PlanView, "total" | "done" | "weak">): string {
  const parts = [`${v.done} of ${v.total} done`];
  if (v.weak) parts.push(`${v.weak} to come back to`);
  return parts.join(" · ");
}

/** How a student stands on a topic in a space's learner record (server: study/learner.ts). */
export type Standing = "weak" | "forming" | "solid";
export type LearnerNoteKind = "strength" | "weakness" | "misconception";

/** One topic of the learner record, as Study shows it and the assistant is told it. */
export type TopicView = {
  key: string;
  label: string;
  standing: Standing;
  right: number;
  wrong: number;
  /** When it last came up (an answer or a note). */
  last: number;
  /** Right answers given while unsure, or wrong ones given while sure, among the recent ones. */
  miscalibrated: boolean;
  /** Open notes, newest first. */
  notes: { kind: LearnerNoteKind; text: string; at: number }[];
  course?: string;
};
