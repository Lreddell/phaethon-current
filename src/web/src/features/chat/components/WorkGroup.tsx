import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ToolCategory } from "#shared/agent.ts";
import { FileChip } from "@/components/file-chip";
import { Icon, type IconData } from "@/components/icon";
import { icons } from "@/components/icons";
import { Spinner } from "@/components/ui/spinner";
import { Collapse, ToolSummary, formatDuration } from "@/components/ui/step-list";
import { commandIsCut, WorkLogCommand, WorkLogCommandBody, WorkLogDetails, WorkLogList, WorkLogRow } from "@/components/ui/work-log";
import { usePrefs } from "@/features/settings/prefs";
import { cn } from "@/lib/utils";
import { elapsedText, friendlyStep, patienceHint } from "../lib/progress";
import { activitySummary, groupSteps, kindOf, nextAnnouncement, stepLabel as groupLabel, stepsText, type Spoken, type StepGroup, type StepKind } from "../lib/activity";
import type { ToolRecord } from "../lib/timeline";

/** One glyph per kind of step, readable without knowing what a tool is (docs/UI-REBUILD.md › Icons). */
const ICON: Record<ToolCategory, IconData> = {
  read: icons.read,
  list: icons.list,
  search: icons.search,
  command: icons.terminal,
  write: icons.write,
  other: icons.step,
};

/** One glyph per kind of grouped step. */
const KIND_ICON: Record<StepKind, IconData> = {
  read: icons.read,
  list: icons.list,
  search: icons.search,
  web: icons.webSearch,
  classes: icons.courses,
  mail: icons.mail,
  memory: icons.memory,
  people: icons.people,
  calendar: icons.event,
  command: icons.terminal,
  write: icons.write,
  shortcut: icons.automation,
  other: icons.step,
};

/**
 * When something was first and last seen running in this window, so a step,
 * a work group or a reasoning block can say how long it took ("Thought 12s",
 * "6m 12s"). Saved conversations carry no timings, so those show none.
 */
const spans = new Map<string, { start: number; end?: number }>();
export function trackSpan(id: string, active: boolean): { ms: number; done: boolean } | null {
  let s = spans.get(id);
  if (!s) {
    if (!active) return null;
    s = { start: Date.now() };
    spans.set(id, s);
    if (spans.size > 500) spans.delete(spans.keys().next().value!);
  }
  if (!active && s.end === undefined) s.end = Date.now();
  if (active) s.end = undefined;
  return { ms: (s.end ?? Date.now()) - s.start, done: s.end !== undefined };
}

export function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

/** A reassuring second line under a long step; grows in and out. */
function Patience({ hint, className }: { hint: string | null; className?: string }) {
  return (
    <AnimatePresence initial={false}>
      {hint ? (
        <motion.span
          key={hint}
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: "auto" }}
          exit={{ opacity: 0, height: 0 }}
          transition={{ duration: 0.18 }}
          className={cn("block text-subtle-foreground text-xs", className)}
        >
          {hint}
        </motion.span>
      ) : null}
    </AnimatePresence>
  );
}

/**
 * The live line under a reply while Phaethon works on something that isn't a
 * tool step (waiting for an answer, starting up): the spinner arc, what it is
 * doing in plain words with a shimmer, and how long it has taken. The words
 * cross-fade when they change.
 */
/** "Waiting for you": the amber dot that replaces the spinner while a card above the composer needs an answer. */
function WaitingDot() {
  return <span className="size-1.5 rounded-full bg-warning" aria-hidden />;
}

export function ProgressLine({ text, since, category, technical, waiting = false }: { text: string; since?: number; category?: ToolCategory; technical?: string; waiting?: boolean }) {
  const now = useNow(!waiting);
  const ms = since ? now - since : 0;
  if (waiting) {
    return (
      <div className="my-1 flex h-8 min-w-0 items-center gap-2 px-0.5 text-muted-foreground text-sm" role="status" data-slot="progress-line" data-waiting="">
        <span className="flex w-5 shrink-0 justify-center">
          <WaitingDot />
        </span>
        Waiting for you
      </div>
    );
  }
  return (
    <div className="my-1 flex flex-col" role="status" aria-live="polite" data-slot="progress-line">
      <div className="flex h-8 min-w-0 items-center gap-2 px-0.5 text-muted-foreground text-sm">
        <span className="flex w-5 shrink-0 justify-center">
          <Spinner size="sm" className="text-subtle-foreground" />
        </span>
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.span
            key={text}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.18, ease: "easeOut" }}
            className="min-w-0 truncate text-shimmer"
          >
            {text}…
          </motion.span>
        </AnimatePresence>
        {technical ? <span className="min-w-0 truncate font-mono text-subtle-foreground text-xs">{technical}</span> : null}
        {since ? <span className="ml-auto shrink-0 type-meta type-live">{elapsedText(ms)}</span> : null}
      </div>
      <Patience hint={patienceHint(ms, category)} className="pl-7.5" />
    </div>
  );
}

function stepState(t: ToolRecord) {
  if (t.status === "running") return "active" as const;
  if (t.status === "failed") return "failed" as const;
  if (t.status === "success") return "done" as const;
  return "pending" as const;
}

/** What a step says: plain words, or the tool's own label with Settings › Show technical details. */
function stepLabel(t: ToolRecord, technical: boolean, spaceName?: string): string {
  if (technical) return t.label;
  if (t.category === "command") return t.status === "running" ? "Running a command" : "Ran a command";
  // A tool known only by name ("Using mcp__canvas__list_announcements") reads as what it is about.
  if (t.category === "other") return groupLabel({ kind: kindOf(t), tools: [t] }, t.status === "running" ? "now" : "done", spaceName);
  const isFile = !!t.target && (t.category === "read" || t.category === "write");
  if (!isFile) return friendlyStep(t, spaceName);
  if (t.category === "read") return t.status === "running" ? "Reading" : "Read";
  return t.status === "running" ? "Writing" : "Wrote";
}

/** A tool's raw output (Settings › Show technical details): a quiet code-like block. */
function StepDetail({ text }: { text: string }) {
  return <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-lg bg-code px-3 py-2 font-mono text-muted-foreground text-xs wrap-anywhere">{text}</pre>;
}

/** The command a step ran. Older records and Phaethon's own tools may carry only a label ("Running ls"). */
function commandOf(t: ToolRecord): string | null {
  if (t.target?.trim()) return t.target;
  const rest = t.label.replace(/^(Ran|Running)\s+/i, "").trim();
  return rest && !/^(a\s+)?command$/i.test(rest) ? rest : null;
}

/** How many finished steps the live trail keeps in view. */
const TRAIL = 4;

/**
 * What a screen reader hears about a burst of work: the first step, then an
 * update every so often, then the summary (lib/activity.ts › nextAnnouncement).
 * The visible lines change with every tool and are not a live region.
 */
function useSpoken(state: Parameters<typeof nextAnnouncement>[1]): string {
  const said = useRef<Spoken | null>(null);
  const [text, setText] = useState("");
  // Runs after every render: while work is active the group renders at least once a second.
  useEffect(() => {
    const next = nextAnnouncement(said.current, state, Date.now());
    if (!next) return;
    said.current = next;
    setText(next.text);
  });
  return text;
}

/** How long the line keeps a step's words after it ends, so a burst doesn't flicker "Thinking" between its steps. */
const LINGER_MS = 900;

/** `value`, or the last one it had until it has been gone for `ms`. */
function useLinger<T>(value: T | undefined, ms: number): T | undefined {
  const [kept, setKept] = useState(value);
  useEffect(() => {
    if (value !== undefined) {
      setKept(value);
      return;
    }
    const t = setTimeout(() => setKept(undefined), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return value ?? kept;
}

/** A finished step in the live trail: a tick and what was done. */
function TrailRow({ group, spaceName }: { group: StepGroup; spaceName?: string }) {
  const reduce = useReducedMotion();
  return (
    <motion.li
      layout={reduce ? false : "position"}
      initial={reduce ? false : { opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2, ease: "easeOut" }}
      data-slot="activity-step"
      className="flex h-7 min-w-0 items-center gap-2 px-0.5 text-muted-foreground text-sm"
    >
      <span className="flex w-5 shrink-0 justify-center" aria-hidden>
        <Icon icon={group.failed === group.tools.length ? icons.failed : icons.check} className={cn("size-3.5", group.failed === group.tools.length ? "text-destructive-foreground" : "text-subtle-foreground")} />
      </span>
      <span className="min-w-0 truncate">{groupLabel(group, "done", spaceName)}</span>
      {group.failed && group.failed < group.tools.length ? <span className="shrink-0 text-destructive-foreground text-xs">{group.failed} didn’t work</span> : null}
    </motion.li>
  );
}

/**
 * A burst of tool steps as a calm progress surface (refs 7cad, 95ba). While
 * the reply works here, one line says what is happening in plain words
 * ("Reading 6 files in School…") with how many steps so far and, once the
 * work is long, how long it has taken; the steps already done gather above it,
 * one line per kind of step. When the work ends the trail folds into one
 * summary line ("Read 6 files in School, looked things up on the web · 9
 * steps · 42s").
 *
 * The line opens to the detail: each kind of step, and under it every call,
 * after T3 Code's work log: a small muted glyph and the step in plain words,
 * each file a chip that opens it. A command shows the command line itself
 * (mono, cut to one line) and opens to the whole command and what it printed.
 * Other tools' labels, raw paths and output appear only with Settings ›
 * General › Show technical details.
 */
export function WorkGroup({
  tools,
  live,
  tail = false,
  idleText,
  space,
  spaceName,
  spanKey,
  waiting = false,
}: {
  tools: ToolRecord[];
  /** The reply is still being written. */
  live: boolean;
  /** Nothing follows these steps yet: while the reply is live, more may join them. */
  tail?: boolean;
  /** What the reply is doing between steps, when it says ("Summarizing the earlier conversation"). */
  idleText?: string;
  space: string;
  spaceName?: string;
  spanKey?: string;
  /** A card under this reply needs an answer: the line stops spinning and counting and says so. */
  waiting?: boolean;
}) {
  const technical = usePrefs((s) => s.technicalDetails);
  const reduce = useReducedMotion();
  const running = live ? tools.findLast((t) => t.status === "running") : undefined;
  // Between two steps the reply is still working here; the line keeps going rather than flashing "done".
  const active = live && (tail || !!running);
  const groups = useMemo(() => groupSteps(tools), [tools]);
  const runningGroup = running ? groups.find((g) => g.tools.includes(running)) : undefined;
  // The step on the line: the one running, or the one that just ended (as it stands now) until the next starts.
  const lingering = useLinger(runningGroup?.key, LINGER_MS);
  const current = active ? (runningGroup ?? groups.find((g) => g.key === lingering)) : undefined;
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState<Record<string, boolean>>({});
  const [groupOpen, setGroupOpen] = useState<Record<string, boolean>>({});
  // Open commands whose row cut the command short: those show it whole above their output.
  const [cut, setCut] = useState<Record<string, boolean>>({});
  const span = trackSpan(`work:${spanKey ?? tools[0]?.id ?? ""}`, active);
  useNow(active);
  const stepSpan = running ? trackSpan(`step:${spanKey ?? ""}:${running.id}`, true) : null;
  const failed = tools.filter((t) => t.status === "failed").length;

  const held = active && waiting;
  const idle = idleText && !/^waiting for you/i.test(idleText) ? idleText.replace(/[.…]+$/, "") : "Thinking";
  const nowText = current ? groupLabel(current, "now", spaceName) : idle;
  const summary = activitySummary(tools, spaceName);
  const line = held ? "Waiting for you" : active ? `${nowText}…` : summary;
  // A count of one says nothing; the time shows once the work is long enough to wonder about.
  const steps = tools.length > 1 ? stepsText(tools.length) : null;
  const time = held || !span ? null : active ? (span.ms >= 5000 ? elapsedText(span.ms) : null) : span.ms >= 1000 ? formatDuration(span.ms) : null;
  const meta = [steps, time].filter(Boolean).join(" · ");
  const spoken = useSpoken({ active, waiting: held, current: nowText, steps: tools.length, summary });

  // The steps already done, above the live line, while the detail is closed.
  const done = active && !open ? groups.filter((g) => g !== current) : [];
  const trail = done.slice(-TRAIL);
  const earlier = done.length - trail.length;

  const toolRow = (t: ToolRecord) => {
    const isFile = !!t.target && (t.category === "read" || t.category === "write");
    const command = t.category === "command" ? commandOf(t) : null;
    const isActive = t.status === "running";
    const stopped =
      t.status === "cancelled" || t.status === "incomplete" ? (
        <Icon icon={icons.blocked} label={t.status === "cancelled" ? "stopped" : "unfinished"} className="size-3.5 shrink-0 text-subtle-foreground" />
      ) : null;
    if (command !== null) {
      return (
        <WorkLogRow
          key={t.id}
          icon={icons.terminal}
          state={stepState(t)}
          label={<WorkLogCommand command={command} active={isActive} />}
          accessibleLabel={`${isActive ? "Running" : "Ran"} ${command}${t.status === "failed" ? ", didn’t work" : ""}`}
          trailing={stopped}
          expanded={!!shown[t.id]}
          onExpandedChange={(o, row) => {
            if (o) setCut((c) => ({ ...c, [t.id]: commandIsCut(row, command) }));
            setShown((s) => ({ ...s, [t.id]: o }));
          }}
        >
          <WorkLogDetails>
            <WorkLogCommandBody command={command} output={t.detail === "Tool reported an error" ? undefined : t.detail} running={isActive} full={cut[t.id] ?? true} />
          </WorkLogDetails>
        </WorkLogRow>
      );
    }
    // A command saved before its line was kept shows only that it ran, and what it printed.
    // What a step found is always there to open (Phaethon's tools, searches); raw file contents only with technical details on.
    const telling = t.category === "command" || t.category === "other" || t.category === "search" || technical;
    const detail = telling && t.detail && t.detail !== "Tool reported an error" ? <StepDetail text={t.detail} /> : null;
    return (
      <WorkLogRow
        key={t.id}
        icon={ICON[t.category] ?? icons.step}
        state={stepState(t)}
        label={
          <>
            <span className={cn("shrink-0", isActive && "text-shimmer")}>{stepLabel(t, technical, spaceName)}</span>
            {isFile ? (
              <FileChip space={space} path={t.target!} className="h-6 min-w-0 rounded-md text-muted-foreground hover:text-foreground" />
            ) : t.target && (technical || t.category === "other" || t.category === "search") ? (
              <span className={cn("min-w-0 truncate text-muted-foreground", technical ? "font-mono text-xs" : "text-sm")}>{t.target}</span>
            ) : null}
            {!technical && t.status === "failed" ? <span className="min-w-0 truncate text-destructive-foreground text-xs">didn’t work, carried on without it</span> : null}
          </>
        }
        trailing={stopped}
        expanded={!!shown[t.id]}
        onExpandedChange={detail ? (o) => setShown((s) => ({ ...s, [t.id]: o })) : undefined}
      >
        {detail ? <WorkLogDetails>{detail}</WorkLogDetails> : null}
      </WorkLogRow>
    );
  };

  return (
    <div className={cn("my-1 transition-[margin]", open && "mb-2")} data-slot="work-group" data-live={active ? "" : undefined}>
      <span className="sr-only" role="status" data-slot="activity-status">
        {spoken}
      </span>
      <Collapse open={trail.length > 0}>
        <ol data-slot="activity-trail" aria-label="Steps so far" className="flex min-w-0 flex-col">
          {earlier > 0 ? (
            <li className="flex h-7 items-center gap-2 px-0.5 text-muted-foreground text-xs" data-slot="activity-earlier">
              <span className="w-5 shrink-0" />
              {stepsText(earlier).replace(/^(\d+) /, "$1 earlier ")}
            </li>
          ) : null}
          {trail.map((g) => (
            <TrailRow key={g.key} group={g} spaceName={spaceName} />
          ))}
        </ol>
      </Collapse>
      <ToolSummary
        summary={
          <span className="inline-flex min-w-0 items-center gap-2">
            <AnimatePresence mode="popLayout" initial={false}>
              <motion.span
                // One step keeps its place while its count goes up; the words slide only when the step changes.
                key={held ? "held" : active ? (current?.key ?? "idle") : "done"}
                initial={reduce ? false : { opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={reduce ? { opacity: 0, transition: { duration: 0 } } : { opacity: 0, y: -6 }}
                transition={{ duration: 0.18, ease: "easeOut" }}
                className={cn("min-w-0 truncate", active && !held && "text-shimmer")}
                data-slot="activity-line"
              >
                {line}
              </motion.span>
            </AnimatePresence>
            {failed && !active ? (
              <span className="size-1.5 shrink-0 rounded-full bg-destructive forced-colors:bg-[Mark]" role="img" aria-label={`${failed} didn’t work`} />
            ) : null}
          </span>
        }
        duration={
          meta ? (
            // The count is something to read, so it takes the readable grey rather than the meta one.
            <span data-slot="activity-meta" className="text-muted-foreground">
              {meta}
            </span>
          ) : undefined
        }
        lead={
          held ? (
            <WaitingDot />
          ) : active ? (
            <Spinner size="sm" className="text-subtle-foreground" role="presentation" aria-label={undefined} aria-hidden />
          ) : undefined
        }
        open={open}
        onOpenChange={setOpen}
      >
        <WorkLogList>
          {groups.map((g) => {
            if (g.tools.length === 1) return toolRow(g.tools[0]!);
            const isOpen = groupOpen[g.key] ?? technical;
            return (
              <WorkLogRow
                key={g.key}
                icon={KIND_ICON[g.kind]}
                state={g.running ? "active" : g.failed === g.tools.length ? "failed" : "done"}
                label={
                  <>
                    <span className={cn("min-w-0 truncate", g.running && "text-shimmer")}>{groupLabel(g, g.running ? "now" : "done", spaceName)}</span>
                    {g.failed && g.failed < g.tools.length ? <span className="shrink-0 text-destructive-foreground text-xs">{g.failed} didn’t work</span> : null}
                  </>
                }
                expanded={isOpen}
                onExpandedChange={(o) => setGroupOpen((s) => ({ ...s, [g.key]: o }))}
              >
                <WorkLogList className="pt-0 pb-1 pl-5">{g.tools.map(toolRow)}</WorkLogList>
              </WorkLogRow>
            );
          })}
        </WorkLogList>
      </ToolSummary>
      {running && !held ? <Patience hint={patienceHint(stepSpan?.ms ?? 0, running.category)} className="pl-7.5" /> : null}
      {running && technical ? <p className="truncate pl-7.5 font-mono text-muted-foreground text-xs">{`${running.label}${running.target ? ` · ${running.target}` : ""}`}</p> : null}
    </div>
  );
}
