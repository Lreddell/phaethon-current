import { createContext, useContext, useId, useMemo, useState } from "react";
import type { UiRecord } from "#shared/agent.ts";
import { planView, type PlanItemView, type PlanView } from "#shared/study-plan.ts";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { cn } from "@/lib/utils";
import type { Message } from "../lib/timeline";

/**
 * A study session's plan, kept in front of the student: the newest checklist
 * (or lesson map) of the conversation with its progress, pinned above the
 * composer. Collapsed it is one line (the session, the item on now, the
 * count) over a thin bar; opened it is the whole list. Each state has its own
 * mark and a word for screen readers, so nothing depends on colour alone.
 */

/** The plan a conversation's saved and streaming records add up to. */
export function usePlan(messages: Message[]): PlanView | null {
  // Only the records matter, so a streaming reply's text doesn't rebuild the plan.
  const records = useMemo(() => {
    const out: UiRecord[] = [];
    for (const m of messages) if (m.role === "assistant") for (const p of m.parts) if (p.type === "record") out.push(p.record);
    return out;
  }, [messages]);
  const signature = useMemo(() => JSON.stringify(records.filter((r) => r.kind === "studyPlan" || r.kind === "lessonPlan" || r.kind === "check")), [records]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the signature stands for the records that matter.
  return useMemo(() => planView(records), [signature]);
}

/** The conversation's plan, for the cards inside the timeline that draw it. */
export const PlanContext = createContext<PlanView | null>(null);
export const usePlanView = () => useContext(PlanContext);

export const STATUS_WORD: Record<PlanItemView["status"], string> = { todo: "To do", doing: "Now", done: "Done", weak: "Review", skipped: "Skipped" };

/** An item's state as a mark: a tick, a filled ring for the current one, a return arrow, a dash, or an open ring. */
export function StatusMark({ status }: { status: PlanItemView["status"] }) {
  if (status === "done") {
    return (
      <span className="flex size-4 items-center justify-center rounded-full bg-success-foreground text-background forced-colors:bg-[CanvasText] forced-colors:text-[Canvas]">
        <Icon icon={icons.check} className="size-3" />
      </span>
    );
  }
  if (status === "weak") return <Icon icon={icons.retry} className="size-4 text-warning-foreground" />;
  if (status === "skipped") return <span className="h-px w-3 bg-subtle-foreground forced-colors:bg-[CanvasText]" />;
  return (
    <span className={cn("flex size-4 items-center justify-center rounded-full border-[1.5px]", status === "doing" ? "border-primary" : "border-subtle-foreground")}>
      {status === "doing" ? <span className="size-1.5 rounded-full bg-primary forced-colors:bg-[CanvasText]" /> : null}
    </span>
  );
}

export function PlanItems({ items, className }: { items: PlanItemView[]; className?: string }) {
  return (
    <ol className={cn("flex flex-col", className)}>
      {items.map((it) => (
        <li key={it.id} data-status={it.status} className="flex min-h-8 items-start gap-2.5 py-1 text-sm">
          <span className="flex h-5 w-4 shrink-0 items-center justify-center">
            <StatusMark status={it.status} />
          </span>
          <span className="min-w-0 flex-1">
            <span className={cn("wrap-anywhere", it.status === "skipped" ? "text-muted-foreground line-through" : it.status === "todo" ? "text-muted-foreground" : "text-foreground", it.status === "doing" && "font-medium")}>{it.label}</span>
            {it.note ? <span className="block text-muted-foreground text-xs">{it.note}</span> : null}
          </span>
          {/* The mark says the state; only the return arrow needs its word beside it. */}
          <span className={cn("shrink-0 text-muted-foreground text-xs leading-5", it.status !== "weak" && "sr-only")}>{STATUS_WORD[it.status]}</span>
        </li>
      ))}
    </ol>
  );
}

export function PlanBar({ plan }: { plan: PlanView }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const tally = `${plan.done} of ${plan.total}`;
  return (
    <section aria-label="Study plan" data-testid="plan-bar" className="mx-auto w-full max-w-(--chat-max-width) px-4 pb-1.5">
      <div className="overflow-hidden rounded-card border bg-card">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => setOpen((o) => !o)}
          className="flex min-h-10 w-full items-center gap-2.5 px-3 py-1.5 text-left text-sm outline-none transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <Icon icon={icons.path} className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">
            <span className="font-medium">{plan.title}</span>
            {plan.current ? <span className="text-muted-foreground"> · {plan.current.label}</span> : null}
          </span>
          <span className="shrink-0 text-muted-foreground tabular-nums" data-testid="plan-tally">
            {tally}
          </span>
          <Icon icon={icons.chevronDown} className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none", open && "rotate-180")} />
        </button>
        <div className="h-0.5 bg-muted" role="progressbar" aria-label="Study plan progress" aria-valuemin={0} aria-valuemax={plan.total} aria-valuenow={plan.done} aria-valuetext={`${tally} done`}>
          <div className="h-full bg-primary transition-[width] duration-300 motion-reduce:transition-none forced-colors:bg-[Highlight]" style={{ width: `${plan.total ? (plan.done / plan.total) * 100 : 0}%` }} />
        </div>
        {open ? (
          <div id={listId} className="scroll-quiet max-h-64 overflow-y-auto px-3 py-1.5">
            <PlanItems items={plan.items} />
          </div>
        ) : null}
      </div>
    </section>
  );
}
