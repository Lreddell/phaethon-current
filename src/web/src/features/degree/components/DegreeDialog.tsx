import { useState } from "react";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Dialog, DialogDescription, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@/components/ui/tabs";
import { whenText } from "@/features/courses/lib/sites";
import { cn } from "@/lib/utils";
import { outsideCreditTitle, type Degree, type DegreeCourse, type DegreeProgram, type DegreeRequirement, type DegreeStatus } from "#shared/degree.ts";
import { gpaText, gradeText, num, STATUS_LABEL, unitsText } from "../lib/words";

const STATUS_ICON = { done: icons.done, inProgress: icons.time, remaining: icons.pending } as const;
const STATUS_TONE: Record<DegreeStatus, string> = { done: "text-success-foreground", inProgress: "text-info-foreground", remaining: "text-muted-foreground" };

/** Where a requirement stands: a glyph and the word, so it never rests on colour. */
function Status({ status, className }: { status: DegreeStatus; className?: string }) {
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs", STATUS_TONE[status], className)}>
      <Icon icon={STATUS_ICON[status]} className="size-3.5" />
      {STATUS_LABEL[status]}
    </span>
  );
}

function CourseLine({ course, label }: { course: DegreeCourse; label: string }) {
  const facts = [gradeText(course), course.units !== undefined ? `${num(course.units)} ${label}` : "", course.term ?? ""].filter(Boolean);
  return (
    <li className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 py-1 text-sm">
      <span className="shrink-0 font-medium tabular-nums">{course.code}</span>
      {course.title ? <span className="min-w-0 flex-1 basis-40 text-muted-foreground [overflow-wrap:anywhere]">{course.title}</span> : <span className="flex-1" />}
      {facts.length ? <span className="shrink-0 text-muted-foreground text-xs tabular-nums">{facts.join(" · ")}</span> : null}
    </li>
  );
}

function RequirementHead({ r, label }: { r: DegreeRequirement; label: string }) {
  const facts = [r.left ? `${r.left} still needed` : "", unitsText(r.units, label) ?? ""].filter(Boolean);
  return (
    <>
      <span className="min-w-0 flex-1 text-left">
        <span className="block text-sm [overflow-wrap:anywhere]">{r.name}</span>
        {facts.length ? <span className="block text-muted-foreground text-xs tabular-nums">{facts.join(" · ")}</span> : null}
      </span>
      <Status status={r.status} />
    </>
  );
}

/** A requirement, with what counts for it folded under it. What's unfinished starts open. */
function Requirement({ r, label }: { r: DegreeRequirement; label: string }) {
  const [open, setOpen] = useState(r.status !== "done");
  const inside = Boolean(r.rule || r.courses.length || r.parts.length);
  if (!inside) {
    return (
      <li className="flex min-h-9 items-center gap-2 py-1.5 ps-6 pe-1">
        <RequirementHead r={r} label={label} />
      </li>
    );
  }
  return (
    <li>
      <Collapsible open={open} onOpenChange={setOpen}>
        <CollapsibleTrigger className="flex min-h-9 w-full items-center gap-2 rounded-md py-1.5 ps-1 pe-1 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring">
          <Icon icon={icons.chevronRight} className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none", open && "rotate-90")} />
          <RequirementHead r={r} label={label} />
        </CollapsibleTrigger>
        <CollapsiblePanel>
          <div className="ms-2.5 border-s ps-3.5 pb-1">
            {r.rule ? <p className="py-1 text-muted-foreground text-xs [overflow-wrap:anywhere]">{r.rule}</p> : null}
            {r.courses.length ? (
              <ul>
                {r.courses.map((c, i) => (
                  <CourseLine key={`${c.code}-${i}`} course={c} label={label} />
                ))}
              </ul>
            ) : null}
            {r.parts.length ? (
              <ul>
                {r.parts.map((p, i) => (
                  <Requirement key={`${p.name}-${i}`} r={p} label={label} />
                ))}
              </ul>
            ) : null}
          </div>
        </CollapsiblePanel>
      </Collapsible>
    </li>
  );
}

function Program({ p, label }: { p: DegreeProgram; label: string }) {
  const facts = [p.kind ?? "", p.catalog ? `Catalog ${p.catalog}` : "", unitsText(p.units, label) ?? "", p.gpa !== undefined ? `GPA ${gpaText(p.gpa)}` : ""].filter(Boolean);
  return (
    <section className="rounded-card border bg-card">
      <div className="flex items-start gap-3 px-4 py-3">
        <div className="min-w-0 flex-1">
          <h3 className="font-medium text-sm [overflow-wrap:anywhere]">{p.name}</h3>
          {facts.length ? <p className="text-muted-foreground text-xs tabular-nums">{facts.join(" · ")}</p> : null}
        </div>
        <Status status={p.status} className="pt-0.5" />
      </div>
      {p.requirements.length ? (
        <ul className="border-t px-3 py-1.5">
          {p.requirements.map((r, i) => (
            <Requirement key={`${r.name}-${i}`} r={r} label={label} />
          ))}
        </ul>
      ) : (
        <p className="border-t px-4 py-2.5 text-muted-foreground text-sm">No requirements listed.</p>
      )}
    </section>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="text-sm tabular-nums [overflow-wrap:anywhere]">{value}</dd>
    </div>
  );
}

function CourseTable({ title, aside, courses, label }: { title: string; aside?: string; courses: DegreeCourse[]; label: string }) {
  const unit = `${label.charAt(0).toUpperCase()}${label.slice(1)}`;
  return (
    <section className="overflow-hidden rounded-card border bg-card">
      <div className="flex items-baseline justify-between gap-3 px-4 py-2.5">
        <h3 className="font-medium text-sm">{title}</h3>
        {aside ? <span className="text-muted-foreground text-xs tabular-nums">{aside}</span> : null}
      </div>
      <table className="w-full table-fixed border-t text-sm">
        <caption className="sr-only">{title}</caption>
        <thead>
          <tr className="text-left text-muted-foreground text-xs">
            <th scope="col" className="w-[30%] px-4 py-1.5 font-normal">Course</th>
            <th scope="col" className="px-2 py-1.5 font-normal">Title</th>
            <th scope="col" className="w-[14%] px-2 py-1.5 text-right font-normal">{unit}</th>
            <th scope="col" className="w-[22%] py-1.5 ps-2 pe-4 font-normal">Grade</th>
          </tr>
        </thead>
        <tbody>
          {courses.map((c, i) => (
            <tr key={`${c.code}-${i}`} className="border-t align-baseline">
              <th scope="row" className="px-4 py-1.5 text-left font-medium tabular-nums [overflow-wrap:anywhere]">{c.code}</th>
              <td className="px-2 py-1.5 text-muted-foreground [overflow-wrap:anywhere]">{c.title ?? ""}</td>
              <td className="px-2 py-1.5 text-right tabular-nums">{c.units !== undefined ? num(c.units) : ""}</td>
              <td className={cn("py-1.5 ps-2 pe-4 [overflow-wrap:anywhere]", !c.grade && "text-muted-foreground")}>{gradeText(c)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/** The saved degree audit: programs and their requirements, and every course by term. Read-only. */
export function DegreeDialog({ degree, from, open, onOpenChange }: { degree: Degree | null; from: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  const [tab, setTab] = useState<"progress" | "courses">("progress");
  if (!degree) return null;
  const d = degree;
  const s = d.student;
  const declared = d.programs.filter((p) => !p.general);
  const general = d.programs.filter((p) => p.general);
  const facts: [string, string][] = [];
  if (d.gpa !== undefined) facts.push(["Cumulative GPA", gpaText(d.gpa)]);
  const totals = unitsText(d.units, d.unitsLabel);
  if (totals) facts.push([`${d.unitsLabel.charAt(0).toUpperCase()}${d.unitsLabel.slice(1)}`, totals.replace(` ${d.unitsLabel} earned`, " earned")]);
  if (s.level) facts.push(["Standing", s.level]);
  if (s.graduation) facts.push(["Expected graduation", s.graduation]);
  if (s.advisors.length) facts.push([s.advisors.length === 1 ? "Advisor" : "Advisors", s.advisors.join(", ")]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>Degree audit</DialogTitle>
          <DialogDescription>
            {from} · Read {whenText(d.readAt)}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="space-y-4">
          <Tabs value={tab} onValueChange={(v) => setTab(v === "courses" ? "courses" : "progress")} className="gap-4">
            <TabsList aria-label="Degree audit" className="w-fit">
              <TabsTab value="progress">Progress</TabsTab>
              <TabsTab value="courses">Courses</TabsTab>
            </TabsList>
            <TabsPanel value="progress" className="space-y-4">
              {facts.length ? (
                <dl className="grid grid-cols-2 gap-x-6 gap-y-3 rounded-card border bg-well px-4 py-3 sm:grid-cols-3">
                  {facts.map(([k, v]) => (
                    <Fact key={k} label={k} value={v} />
                  ))}
                </dl>
              ) : null}
              {d.notes.length ? (
                <ul className="space-y-0.5 px-1">
                  {d.notes.map((n, i) => (
                    <li key={i} className="text-warning-foreground text-xs [overflow-wrap:anywhere]">
                      {n}
                    </li>
                  ))}
                </ul>
              ) : null}
              {d.programs.length === 0 ? <p className="px-1 text-muted-foreground text-sm">Stellic didn’t list any programs.</p> : null}
              {[...declared, ...general].map((p, i) => (
                <Program key={`${p.name}-${i}`} p={p} label={d.unitsLabel} />
              ))}
            </TabsPanel>
            <TabsPanel value="courses" className="space-y-4">
              {!d.terms.length && !d.transfer.length ? <p className="px-1 text-muted-foreground text-sm">Stellic didn’t list any courses.</p> : null}
              {d.terms.map((t, i) => (
                <CourseTable key={`${t.name}-${i}`} title={t.name} aside={[t.future ? "Upcoming" : "", t.gpa !== undefined ? `Term GPA ${gpaText(t.gpa)}` : ""].filter(Boolean).join(" · ") || undefined} courses={t.courses} label={d.unitsLabel} />
              ))}
              {d.transfer.length ? <CourseTable title={outsideCreditTitle(d.transfer)} courses={d.transfer} label={d.unitsLabel} /> : null}
              {d.tests.length ? (
                <section className="rounded-card border bg-card">
                  <h3 className="px-4 py-2.5 font-medium text-sm">Test scores</h3>
                  <ul className="divide-y border-t">
                    {d.tests.map((t, i) => (
                      <li key={`${t.title}-${i}`} className="flex items-baseline justify-between gap-3 px-4 py-1.5 text-sm">
                        <span className="min-w-0 [overflow-wrap:anywhere]">{t.title}</span>
                        {t.score ? <span className="shrink-0 tabular-nums">{t.score}</span> : null}
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
            </TabsPanel>
          </Tabs>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
