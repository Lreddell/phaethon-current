import { useEffect, useRef, useState } from "react";
import { FileChip } from "@/components/file-chip";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { toast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { errorText } from "@/lib/core";
import { cn } from "@/lib/utils";
import { formatBytes, toBase64 } from "@/features/chat/lib/attachments";

/**
 * What the email card and the text card share: the countdown ring, the clock
 * that drives it, a labelled line of the compose surface, a recipient token,
 * the files going with it, the Attach button and the action bar. One grid
 * for both: every line's label sits on its first row, values start at the
 * same edge whether they are tokens, a field or plain text, and the bar's
 * buttons line up with the text above.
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

/** One labelled line of a compose surface: 36 px high, wrapping rows 4 px apart. The label stays beside the first row when the value wraps. */
export function Line({ label, children, htmlFor, className, end }: { label?: string; children: React.ReactNode; htmlFor?: string; className?: string; end?: React.ReactNode }) {
  return (
    <div className={cn("flex min-w-0 items-start gap-2 border-t px-4 py-1", className)}>
      {label ? (
        <label htmlFor={htmlFor} className="flex h-7 w-8 shrink-0 items-center text-muted-foreground text-xs">
          {label}
        </label>
      ) : null}
      <div className="flex min-h-7 min-w-0 flex-1 flex-wrap items-center gap-x-1 gap-y-1">{children}</div>
      {end ? <div className="flex h-7 shrink-0 items-center gap-0.5">{end}</div> : null}
    </div>
  );
}

/**
 * A recipient in a line: the name, on a light tint, no border; someone
 * Phaethon doesn't know has an amber mark before it. Its address (or why it
 * needs a look) is in its title and read out after the name; the × is faint
 * until hovered or focused.
 */
export function Token({ text, detail, warn, onRemove, onOpen }: { text: string; detail?: string; warn?: boolean; onRemove?: () => void; onOpen?: () => void }) {
  return (
    <span
      data-slot="recipient"
      data-warn={warn ? "" : undefined}
      title={detail ? `${text} · ${detail}` : text}
      className={cn("group/token inline-flex h-6 max-w-full min-w-0 items-center gap-1 rounded-md bg-muted/70 ps-1.5 text-sm", onRemove ? "pe-0.5" : "pe-1.5")}
    >
      {warn ? <Icon icon={icons.warning} className="size-3 shrink-0 text-warning-foreground" aria-hidden /> : null}
      {onOpen ? (
        <button type="button" onClick={onOpen} aria-label={`Show ${text}`} data-slot="person-link" className="min-w-0 truncate rounded-sm underline-offset-2 hover:underline focus-visible:underline">
          {text}
        </button>
      ) : (
        <span className="min-w-0 truncate">{text}</span>
      )}
      {detail ? <span className="sr-only">, {detail}</span> : null}
      {onRemove ? (
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove ${text}`}
          className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground opacity-40 transition-opacity group-hover/token:opacity-100 hover:bg-background/70 hover:text-foreground focus-visible:opacity-100 pointer-coarse:opacity-100"
        >
          <Icon icon={icons.close} className="size-3" />
        </button>
      ) : null}
    </span>
  );
}

export type DraftFile = { path: string; name: string; size: number };

/** The files going with an email or a text: each opens in Phaethon's viewer, so what goes out can be checked first, and comes off with its ×. */
export function DraftFiles({ space, files, onRemove, busy, className }: { space: string; files: DraftFile[]; onRemove?: (path: string) => void; busy?: boolean; className?: string }) {
  if (!files.length) return null;
  return (
    <div role="group" aria-label="Attachments" className={cn("flex min-w-0 flex-wrap items-center gap-1.5", className)} data-slot="draft-attachments">
      {files.map((a) => (
        <span key={a.path} className="inline-flex h-7 max-w-full min-w-0 items-center overflow-hidden rounded-lg border bg-background">
          <FileChip
            space={space}
            path={a.path}
            className={cn("h-full min-w-0 rounded-none border-0 bg-transparent", !onRemove && "pe-2.5")}
            label={
              <>
                {a.name} <span className="text-subtle-foreground">{formatBytes(a.size)}</span>
              </>
            }
          />
          {onRemove ? (
            <button
              type="button"
              aria-label={`Remove ${a.name}`}
              disabled={busy}
              onClick={() => onRemove(a.path)}
              className="flex h-full w-7 shrink-0 items-center justify-center border-s text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
            >
              <Icon icon={icons.close} className="size-3.5" />
            </button>
          ) : null}
        </span>
      ))}
    </div>
  );
}

/** The paperclip: picks files from the computer and hands them over read, for the card to save into the space. */
export function AttachButton({ onFiles, label = "Attach files", disabled }: { onFiles: (files: { name: string; data: string }[]) => Promise<unknown>; label?: string; disabled?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState(false);
  return (
    <>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        onChange={async (e) => {
          const picked = [...(e.currentTarget.files ?? [])];
          e.currentTarget.value = "";
          if (!picked.length) return;
          setPending(true);
          try {
            await onFiles(await Promise.all(picked.map(async (f) => ({ name: f.name, data: await toBase64(f) }))));
          } catch (err) {
            toast.error(picked.length === 1 ? `Couldn’t attach ${picked[0]!.name}` : "Couldn’t attach those files", errorText(err));
          } finally {
            setPending(false);
          }
        }}
      />
      <Button size="icon-sm" variant="ghost-muted" aria-label={label} title={label} pending={pending} disabled={disabled} onClick={() => input.current?.click()}>
        <Icon icon={icons.attach} />
      </Button>
    </>
  );
}

/** The action bar under a compose surface: on the well, its buttons in line with the text above. */
export function ActionBar({ children }: { children: React.ReactNode }) {
  return <div className="flex min-w-0 flex-wrap items-center gap-1.5 rounded-b-card border-t bg-well px-3 py-2">{children}</div>;
}
