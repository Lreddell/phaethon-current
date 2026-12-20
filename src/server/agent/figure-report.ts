import { createHash } from "node:crypto";
import { spaceDir } from "../core/vault.ts";
import { commands } from "../rpc/registry.ts";

/**
 * What happened when the app ran the figures of a reply, told to the model
 * with the user's next message.
 *
 * A model writes an ```interactive figure without ever seeing it run. When
 * one failed, the user saw the error and the model saw nothing: asked "why is
 * it blank?", it could only guess, and it would write the same mistake again.
 * The chat reports each figure it runs here (ran clean, ran with problems,
 * did not run), and the turn that answers the user's next message carries
 * that as a note, so the model knows which line failed and how, or that the
 * figure ran and the trouble is elsewhere.
 *
 * Reports are kept by space and by the figure's source, in memory: the chat
 * runs a figure again whenever its conversation is opened, so nothing is
 * lost by forgetting them when the app closes. The text of a problem comes
 * out of a sandboxed frame running what a model wrote, so it is cut short,
 * kept to one line, and given to the model as what the figure's script
 * reported, never as an instruction of ours.
 */

type Report = { fatal: boolean; problems: string[] };

const MAX_REPORTS = 300;
const MAX_PROBLEMS = 5;
const MAX_PROBLEM = 500;
const MAX_SOURCE = 400_000;
const reports = new Map<string, Report>();

/** A figure's source as both sides see it: the chat's Markdown and the reply's text differ only in indentation and line ends. */
function normal(source: string): string {
  return source
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .join("\n")
    .trim();
}

function keyOf(space: string, source: string): string {
  return `${space}\0${createHash("sha256").update(normal(source)).digest("hex")}`;
}

function oneLine(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  const clean = value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/** The problem with the line of the figure it names quoted after it: "(line 5)" becomes "(line 5: `s.vector("up");`)". */
function withLine(problem: string, source: string): string {
  const hit = /\(line (\d+)\)$/.exec(problem);
  if (!hit) return problem;
  const line = source.replace(/\r\n?/g, "\n").split("\n")[Number(hit[1]) - 1]?.trim();
  if (!line) return problem;
  const code = line.length > 160 ? `${line.slice(0, 159)}…` : line;
  return `${problem.slice(0, hit.index)}(line ${hit[1]}: \`${code.replace(/`/g, "'")}\`)`;
}

/** Records how one figure ran. A later report for the same figure replaces the earlier one. */
export function recordFigure(space: string, source: unknown, problems: unknown, fatal: unknown): void {
  if (typeof source !== "string" || !source.trim() || source.length > MAX_SOURCE) return;
  const list = (Array.isArray(problems) ? problems : [])
    .map((p) => oneLine(p, MAX_PROBLEM))
    .filter(Boolean)
    .slice(0, MAX_PROBLEMS)
    .map((p) => withLine(p, source));
  const key = keyOf(space, source);
  reports.delete(key);
  reports.set(key, { fatal: fatal === true && list.length > 0, problems: [...new Set(list)] });
  // The oldest go first: only the figures of the reply being answered are ever read.
  for (const old of reports.keys()) {
    if (reports.size <= MAX_REPORTS) break;
    reports.delete(old);
  }
}

/** The ```interactive fences of a reply: each one's source and, if it has one, its title. */
export function figuresIn(text: string): Array<{ source: string; title: string }> {
  const out: Array<{ source: string; title: string }> = [];
  const fence = /^[ \t]*(`{3,}|~{3,})[ \t]*interactive[^\n]*\n([\s\S]*?)\n[ \t]*\1[ \t]*$/gm;
  for (let m = fence.exec(text); m; m = fence.exec(text)) {
    const source = m[2]!;
    const title = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(source)?.[1] ?? "";
    out.push({ source, title: oneLine(title.replace(/<[^>]*>/g, " "), 80) });
  }
  return out;
}

/**
 * The note for a turn that answers `previousReply`: how each of that reply's
 * figures ran, for the ones the chat has run. Null when the reply drew no
 * figure, or none of them has been run yet.
 */
export function figureReportNote(space: string, previousReply: string): string | null {
  if (!previousReply.includes("interactive")) return null;
  const figures = figuresIn(previousReply);
  const lines: string[] = [];
  let failed = false;
  figures.forEach((figure, i) => {
    const report = reports.get(keyOf(space, figure.source));
    if (!report) return;
    const name = figure.title ? `“${figure.title}”` : figures.length > 1 ? `Figure ${i + 1}` : "The figure";
    if (report.problems.length === 0) {
      lines.push(`- ${name} ran without errors.`);
      return;
    }
    failed = true;
    lines.push(report.fatal ? `- ${name} did not run. The user saw this error in its place:` : `- ${name} ran, but part of it failed. The user saw this beside it:`);
    for (const problem of report.problems) lines.push(`    ${problem}`);
  });
  if (lines.length === 0) return null;
  const many = figures.length > 1;
  if (!failed) return `(Phaethon ran the interactive figure${many ? "s" : ""} in your last reply: ${many ? (lines.length === figures.length ? "all" : `${lines.length} of them`) : "it"} ran without errors.)`;
  return [
    `(Phaethon ran the interactive figure${many ? "s" : ""} in your last reply. What follows is what ${many ? "their scripts" : "its script"} reported, word for word:`,
    ...lines,
    "If the user is asking about the figure or still needs it, write the whole figure again with this fixed and say in a sentence what was wrong. Otherwise answer what they asked.)",
  ].join("\n");
}

/** For tests: forget every report. */
export function forgetFigureReports(): void {
  reports.clear();
}

commands({
  /** The chat ran a figure of a reply in `space`: `problems` is empty when it ran clean, `fatal` when it did not run at all. */
  figure_report: ({ space, source, problems, fatal }: { space: unknown; source: unknown; problems?: unknown; fatal?: unknown }) => {
    spaceDir(space);
    recordFigure(space as string, source, problems, fatal);
    return null;
  },
});
