import { motion, useReducedMotion } from "motion/react";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { UsageLevel } from "../lib/usage-warning";

/** Where a warning's one click goes: another assistant that is ready, or Settings to add one. */
export type SwitchAction = { label: string; run: () => void };

/**
 * "Claude has used 82% of its 5-hour limit · resets at 3:40 PM": one quiet
 * line under the composer while the plan is running out. It never stops a
 * message; it says when the limit resets and offers the switch.
 */
export function UsageNotice({ level, text, action, onHide }: { level: UsageLevel; text: string; action: SwitchAction | null; onHide: () => void }) {
  return (
    <p role="status" data-slot="usage-notice" data-level={level} className="flex min-w-0 items-start gap-1.5 px-1 text-warning-foreground text-xs">
      <Icon icon={level === "critical" ? icons.warning : icons.time} className="mt-px size-3.5 shrink-0" />
      {/* Wraps rather than cuts: which limit and when it resets are the point. */}
      <span className="min-w-0 flex-1">
        {text}
        {action ? (
          <>
            {" "}
            <button type="button" className="rounded-sm font-medium underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring" onClick={action.run}>
              {action.label}
            </button>
          </>
        ) : null}
      </span>
      <button
        type="button"
        aria-label="Hide this warning"
        className="-mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        onClick={onHide}
      >
        <Icon icon={icons.close} className="size-3.5" />
      </button>
    </p>
  );
}

/**
 * Asked once before a message goes to an assistant that is nearly out: the
 * message stays in the box, and Enter again (or Send anyway) sends it.
 */
export function UsageAsk({ text, action, onSend, onCancel }: { text: string; action: SwitchAction | null; onSend: () => void; onCancel: () => void }) {
  const reduce = useReducedMotion();
  return (
    <motion.div
      role="alert"
      data-slot="usage-ask"
      initial={reduce ? false : { opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18, ease: "easeOut" }}
      className={cn("flex flex-col gap-2 rounded-card border border-warning/50 bg-warning-surface px-3.5 py-3")}
    >
      <div className="flex items-start gap-2 text-sm">
        <Icon icon={icons.warning} className="mt-0.5 size-4 shrink-0 text-warning-foreground" />
        <p className="min-w-0">
          <span className="block text-foreground">{text}</span>
          <span className="block text-muted-foreground">This reply may stop partway. Press Enter again to send anyway.</span>
        </p>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button size="xs" shape="rect" variant="ghost" onClick={onCancel}>
          Not now
        </Button>
        {action ? (
          <Button size="xs" shape="rect" variant="outline" onClick={action.run}>
            {action.label}
          </Button>
        ) : null}
        <Button size="xs" shape="rect" onClick={onSend}>
          Send anyway
        </Button>
      </div>
    </motion.div>
  );
}
