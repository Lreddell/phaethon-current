import type { Degree, DegreeCourse, DegreeProgram, DegreeRequirement, DegreeStatus, DegreeUnits } from "#shared/degree.ts";
import { displayTime, num } from "../lms/store.ts";

/**
 * The audit as Markdown: the two files kept in the vault's `degree/` folder,
 * and what an agent is handed. Everything in it came from the school's site,
 * so text is kept on one line and out of Markdown's way.
 */

/** A name from the site inside a line of Markdown: nothing that starts a link, a heading or emphasis. */
const safe = (s: string) => s.replace(/[\r\n]+/g, " ").replace(/[\\`*_[\]<>|]/g, (c) => `\\${c}`);

/** A GPA as schools print it: 3.5 reads "3.50". */
const gpa = (n: number) => n.toFixed(2);

const STATUS: Record<DegreeStatus, string> = { done: "done", inProgress: "in progress", remaining: "not started" };

function unitsText(u: DegreeUnits | undefined, label: string): string | undefined {
  if (!u) return undefined;
  const got = (u.earned ?? 0) + (u.inProgress ?? 0);
  if (u.total !== undefined && u.total > 0) {
    const parts = [`${num(u.earned ?? 0)} of ${num(u.total)} ${label} earned`];
    if (u.inProgress) parts.push(`${num(u.inProgress)} in progress`);
    if (u.planned) parts.push(`${num(u.planned)} planned`);
    return parts.join(", ");
  }
  const parts = [u.earned !== undefined ? `${num(u.earned)} ${label} earned` : "", u.inProgress ? `${num(u.inProgress)} in progress` : "", u.planned ? `${num(u.planned)} planned` : "", u.remaining ? `${num(u.remaining)} still to plan` : ""].filter(Boolean);
  return parts.length && (got > 0 || u.planned || u.remaining) ? parts.join(", ") : undefined;
}

const COURSE_STATUS = { taken: "", inProgress: "in progress", planned: "planned", needed: "still needed" } as const;

function courseLine(c: DegreeCourse, label: string): string {
  const facts = [c.grade ? `grade ${safe(c.grade)}` : "", COURSE_STATUS[c.status], c.units !== undefined ? `${num(c.units)} ${label}` : "", c.term ? safe(c.term) : "", c.note ? safe(c.note) : ""].filter(Boolean);
  return `${safe(c.code)}${c.title ? ` ${safe(c.title)}` : ""}${facts.length ? ` (${facts.join(", ")})` : ""}`;
}

function requirementLines(r: DegreeRequirement, label: string, depth: number): string[] {
  const pad = "  ".repeat(depth);
  const facts = [STATUS[r.status], unitsText(r.units, label), r.left ? `${r.left} still needed` : ""].filter(Boolean);
  const lines = [`${pad}- **${safe(r.name)}**: ${facts.join("; ")}`];
  if (r.rule) lines.push(`${pad}  - Rule: ${safe(r.rule)}`);
  for (const c of r.courses) lines.push(`${pad}  - ${courseLine(c, label)}`);
  for (const part of r.parts) lines.push(...requirementLines(part, label, depth + 1));
  return lines;
}

function programSection(p: DegreeProgram, label: string): string {
  const facts = [p.kind ?? "", p.catalog ? `catalog ${p.catalog}` : "", unitsText(p.units, label) ?? "", p.gpa !== undefined ? `GPA ${gpa(p.gpa)}` : ""].filter(Boolean).map(safe);
  const lines = [`## ${safe(p.name)} (${STATUS[p.status]})`, ""];
  if (facts.length) lines.push(facts.join(" · "), "");
  if (p.requirements.length) for (const r of p.requirements) lines.push(...requirementLines(r, label, 0));
  else lines.push("No requirements listed.");
  return lines.join("\n");
}

/** One line of who, what and how far: the top of the file and the prompt's summary. */
export function summaryLines(d: Degree): string[] {
  const s = d.student;
  const declared = d.programs.filter((p) => !p.general);
  const lines: string[] = [];
  const who = [s.name, s.level, s.school, s.department].filter(Boolean).map((x) => safe(x!));
  if (who.length) lines.push(`- Student: ${who.join(" · ")}`);
  if (declared.length) lines.push(`- Programs: ${declared.map((p) => `${safe(p.name)}${p.kind ? ` (${safe(p.kind)})` : ""}`).join("; ")}`);
  if (d.gpa !== undefined) lines.push(`- Cumulative GPA: ${gpa(d.gpa)}`);
  const totals = unitsText(d.units, d.unitsLabel);
  if (totals) lines.push(`- Totals: ${totals}`);
  if (s.joined) lines.push(`- Started: ${safe(s.joined)}`);
  if (s.graduation) lines.push(`- Expected graduation: ${safe(s.graduation)}`);
  if (s.advisors.length) lines.push(`- ${s.advisors.length === 1 ? "Advisor" : "Advisors"}: ${s.advisors.map(safe).join(", ")}`);
  return lines;
}

const readLine = (d: Degree, from: string) => `Read from Stellic (${from}) on ${displayTime(Math.floor(d.readAt / 1000))}. This is a copy: Stellic and your advisor hold the official record.`;

/** `degree/progress.md`: the programs and their requirements, each with where it stands. */
export function progressMarkdown(d: Degree, from: string): string {
  const parts = ["# Degree progress", readLine(d, from)];
  const top = summaryLines(d);
  if (top.length) parts.push(top.join("\n"));
  if (d.notes.length) parts.push(d.notes.map((n) => `> ${safe(n)}`).join("\n"));
  const declared = d.programs.filter((p) => !p.general);
  const general = d.programs.filter((p) => p.general);
  for (const p of [...declared, ...general]) parts.push(programSection(p, d.unitsLabel));
  return `${parts.join("\n\n")}\n`;
}

function table(courses: DegreeCourse[], label: string): string {
  const head = `| Course | Title | ${label.charAt(0).toUpperCase()}${label.slice(1)} | Grade |\n| --- | --- | --- | --- |`;
  const rows = courses.map((c) => {
    const grade = [c.grade ? safe(c.grade) : COURSE_STATUS[c.status], c.note ? safe(c.note) : ""].filter(Boolean).join(", ");
    return `| ${safe(c.code)} | ${c.title ? safe(c.title) : ""} | ${c.units !== undefined ? num(c.units) : ""} | ${grade} |`;
  });
  return [head, ...rows].join("\n");
}

/** `degree/courses.md`: every course by term, with its grade. */
export function coursesMarkdown(d: Degree, from: string): string {
  const parts = ["# Courses by term", readLine(d, from)];
  if (d.gpa !== undefined) parts.push(`Cumulative GPA: ${gpa(d.gpa)}`);
  if (!d.terms.length && !d.transfer.length) parts.push("Stellic didn’t list any courses.");
  for (const t of d.terms) {
    const facts = [t.future ? "planned" : "", t.gpa !== undefined ? `term GPA ${gpa(t.gpa)}` : ""].filter(Boolean);
    parts.push(`## ${safe(t.name)}${facts.length ? ` (${facts.join(", ")})` : ""}`, table(t.courses, d.unitsLabel));
  }
  if (d.transfer.length) parts.push("## Transfer credit", table(d.transfer, d.unitsLabel));
  if (d.tests.length) parts.push("## Test scores", d.tests.map((t) => `- ${safe(t.title)}${t.score ? `: ${safe(t.score)}` : ""}`).join("\n"));
  return `${parts.join("\n\n")}\n`;
}
