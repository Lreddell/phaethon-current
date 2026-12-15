import type { ToolDef } from "../providers/types.ts";
import { Refusal } from "../rpc/registry.ts";
import { effectivePick } from "../threads/pick.ts";
import { modelForSpace, type Model } from "./model.ts";
import * as scope from "./scope.ts";
import { loadExams } from "./store.ts";
import { spaceDir } from "../core/vault.ts";
import type { ScopeMap, Topic } from "./types.ts";
import { visibleFor, type Seen, type Visible } from "./visible.ts";

/**
 * `course_scope`: what each of a course's exams covers, from the course's own
 * files, and which files teach each topic. A cram session in chat used to plan
 * from a topics sheet alone, because the map was only made for a quiz; a whole
 * lecture in scope was never taught. The agent calls this before planning
 * study for an exam, and the course is mapped first if it hasn't been.
 */

export const COURSE_SCOPE_TOOL = "course_scope";

export const COURSE_SCOPE: ToolDef = {
  name: COURSE_SCOPE_TOOL,
  description:
    "What a course's exams cover, mapped from the course's own files (syllabus, lectures, worksheets, study guides, announcements): every topic in the order taught, which topics each exam covers and which don't, and the files that teach each topic. Call it before you plan study for an exam, say what an exam covers, or teach for one, and cover every topic it lists for that exam, not only those a topics sheet names. If the course hasn't been mapped yet it is mapped first, which takes several minutes: tell the user before you call it. A map made before the course's newest files says so; pass refresh only when the user wants it mapped again. Read-only.",
  input_schema: {
    type: "object",
    properties: {
      course: { type: "string", description: 'The course, by its folder under courses/, its name or its code, e.g. "CSCI 241".' },
      exam: { type: "string", description: 'One exam to show the files for, as the course names it ("Exam 2", "Final"). Omit for every exam.' },
      refresh: { type: "boolean", description: "Map the course again from its current files (several minutes). Only when the user asks, or the map is missing an exam they named." },
    },
    required: ["course"],
    additionalProperties: false,
  },
};

/** The tool, where the space sees a course. */
export function scopeTools(space: string): ToolDef[] {
  try {
    return visibleFor(space).courses.length ? [COURSE_SCOPE] : [];
  } catch {
    return [];
  }
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** The course `asked` names: its folder, name or code, exactly or as part of one. */
export function findCourse(visible: Visible, asked: string): Seen {
  let folder = asked.trim();
  while (folder.endsWith("/")) folder = folder.slice(0, -1);
  while (folder.startsWith("courses/")) folder = folder.slice("courses/".length);
  const exact = visible.get(folder);
  if (exact) return exact;
  const want = norm(folder);
  if (!want) throw new Refusal("say which course");
  const names = (c: Seen) => [c.state.folder, c.state.name, c.state.code ?? ""].map(norm).filter(Boolean);
  const same = visible.courses.filter((c) => names(c).includes(want));
  if (same.length === 1) return same[0]!;
  // "x101" for "DEPT-X 101": compared without spaces too.
  const bare = (s: string) => s.replace(/ /g, "");
  const part = visible.courses.filter((c) => names(c).some((n) => bare(n).includes(bare(want)) || (n.length > 3 && bare(want).includes(bare(n)))));
  if (part.length === 1) return part[0]!;
  const list = visible.courses.map((c) => c.state.name).join("; ");
  throw new Refusal(part.length > 1 ? `“${asked}” could be more than one course: ${list}` : `this space can't see a course called “${asked}”. Its courses: ${list || "none"}`);
}

const examKey = (s: string) => norm(s).replace(/\bexam\b|\btest\b|\bmidterm\b/g, (w) => (w === "midterm" ? "midterm" : "exam"));

function files(t: Topic): string[] {
  const out = new Set<string>();
  for (const e of [...t.evidence, ...(t.assignedBy ?? [])]) out.add(e.source);
  for (const h of t.homework) out.add(h);
  return [...out];
}

/** Each exam's topics with the files that teach them. */
function perExam(map: ScopeMap, exam: string | undefined): string {
  const exams = exam ? map.exams.filter((e) => examKey(e.title) === examKey(exam)) : map.exams;
  if (exam && !exams.length) return `\n\nNo exam called “${exam}” was found in this course's files. Its exams: ${map.exams.map((e) => e.title).join("; ") || "none found"}.`;
  let s = "";
  for (const e of exams.filter((e) => e.known)) {
    s += `\n\n### ${e.title}: every topic to cover, and the files that teach it`;
    for (const id of e.includes) {
      const t = map.topics.find((t) => t.id === id);
      if (!t) continue;
      const f = files(t);
      s += `\n- ${t.title}${t.sections ? ` (${t.sections})` : ""}${f.length ? `: ${f.join("; ")}` : ""}`;
    }
    if (e.homework.length) s += `\nHomework and worksheets for it: ${e.homework.join("; ")}`;
  }
  return s;
}

/** `model` stands in for the space's model (tests). */
export async function runScopeTool(input: Record<string, unknown>, ctx: { space: string; signal: AbortSignal; model?: Model }): Promise<string> {
  const asked = typeof input.course === "string" ? input.course : "";
  if (!asked.trim()) throw new Refusal("course is required");
  const exam = typeof input.exam === "string" && input.exam.trim() ? input.exam.trim() : undefined;
  const visible = visibleFor(ctx.space);
  const seen = findCourse(visible, asked);
  let kept = scope.cached(visible, seen, null);
  let note = "";
  // A map older than the newest files is still the course's map: only a missing one, or a refresh, is made now.
  if (!kept || input.refresh === true) {
    let pick = null;
    try {
      pick = { ...effectivePick(ctx.space).pick, effort: null };
    } catch {
      pick = null;
    }
    try {
      const model = ctx.model ?? modelForSpace(ctx.space, ctx.signal, pick);
      const map = await scope.build(visible, seen, loadExams(spaceDir(ctx.space)), model, Date.now(), () => {});
      kept = [map, true];
      note = "Mapped just now from the course's files.\n\n";
    } catch (e) {
      if (ctx.signal.aborted) throw new Refusal("cancelled");
      const why = typeof e === "string" ? e : e instanceof Error ? e.message : String(e);
      if (!kept) throw new Refusal(`the course couldn't be mapped: ${why}. Read its syllabus, exam information and the files dated in the exam's window yourself, and say that's what you did`);
      note = `Mapping it again failed (${why}), so this is the earlier map.\n\n`;
    }
  }
  if (!kept[1] && !note) note = "Mapped before the course's newest files: check files added since for anything new.\n\n";
  return `${note}${scope.mapSection(visible, seen, kept)}${perExam(kept[0], exam)}\n\nCover every topic an exam lists, in the order taught, and tell the student which are left. Cite each from its own file.`;
}
