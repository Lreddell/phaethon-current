import { useEffect, useState } from "react";
import { Icon, type IconData } from "@/components/icon";
import { icons } from "@/components/icons";
import { cn } from "@/lib/utils";

/**
 * What the email card and the text card share: the countdown ring, the clock
 * that drives it, a labelled line of the compose surface, a recipient chip,
 * and the action bar. One grid for both: every line's label sits on its
 * first row, values start at the same edge whether they are chips, a field
 * or plain text, and the bar's buttons line up with the text above.
 */

export function useNow(everyMs: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (everyMs === null) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(t);
  }, [everyMs]);
  return now;
}

export const mmss = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

export const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

export function Countdown({ left, total }: { left: number; total: number }) {
  const r = 9;
  const c = 2 * Math.PI * r;
  const f = total > 0 ? Math.max(0, Math.min(1, left / total)) : 0;
  return (
    <svg viewBox="0 0 24 24" className="size-5 shrink-0 -rotate-90" aria-hidden>
      <circle cx="12" cy="12" r={r} fill="none" strokeWidth="2.5" className="stroke-border" />
      <circle cx="12" cy="12" r={r} fill="none" strokeWidth="2.5" strokeLinecap="round" className="stroke-primary transition-[stroke-dashoffset] duration-300 ease-linear" strokeDasharray={c} strokeDashoffset={c * (1 - f)} />
    </svg>
  );
}

/**
 * Fields inside a line: no box, no inset, one row high, so typed text starts
 * where a chip or plain text would. (The `Input` primitive puts its own
 * padding and height on the inner element, which `className` doesn't reach.)
 */
export const inlineField = "min-w-0 bg-transparent text-sm outline-none [&_input]:h-7 [&_input]:px-0 [&_input]:leading-7 [&_input]:placeholder:text-subtle-foreground";

/** One labelled line of a compose surface. The label stays beside the first row when the value wraps. */
export function Line({ label, children, htmlFor, className }: { label: string; children: React.ReactNode; htmlFor?: string; className?: string }) {
  return (
    <div className={cn("flex min-w-0 items-start gap-3 border-t px-4 py-1.5", className)}>
      <label htmlFor={htmlFor} className="flex h-7 w-12 shrink-0 items-center text-muted-foreground text-xs">
        {label}
      </label>
      <div className="flex min-h-7 min-w-0 flex-1 flex-wrap items-center gap-1.5">{children}</div>
    </div>
  );
}

/** A recipient: a name (or address) and, quieter, what's under it. Shrinks with the card; the detail gives way first. */
export function Chip({ text, sub, warn, icon, iconLabel, iconClass, onRemove }: { text: string; sub?: string; warn?: boolean; icon?: IconData; iconLabel?: string; iconClass?: string; onRemove?: () => void }) {
  return (
    <span className={cn("inline-flex h-7 max-w-full min-w-0 items-center gap-1.5 rounded-full border ps-2.5 text-sm", warn ? "border-warning/40 bg-warning/8" : "bg-card", onRemove ? "pe-1" : "pe-2.5")} title={sub ? `${text} · ${sub}` : text}>
      {icon ? (
        <span className="-ms-0.5 flex shrink-0" role={iconLabel ? "img" : undefined} aria-label={iconLabel} aria-hidden={iconLabel ? undefined : true}>
          <Icon icon={icon} className={cn("size-3.5", iconClass)} />
        </span>
      ) : null}
      <span className="min-w-0 truncate">{text}</span>
      {sub ? <span className={cn("min-w-0 shrink-[4] truncate", warn ? "text-warning-foreground" : "text-subtle-foreground")}>{sub}</span> : null}
      {onRemove ? (
        <button type="button" onClick={onRemove} aria-label={`Remove ${text}`} className="flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground">
          <Icon icon={icons.close} className="size-3" />
        </button>
      ) : null}
    </span>
  );
}

/** The action bar under a compose surface: on the well, its buttons in line with the text above. */
export function ActionBar({ children }: { children: React.ReactNode }) {
  return <div className="flex min-w-0 flex-wrap items-center gap-1.5 rounded-b-card border-t bg-well px-4 py-2">{children}</div>;
}
