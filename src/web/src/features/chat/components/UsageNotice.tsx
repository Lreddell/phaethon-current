import { motion, useReducedMotion } from "motion/react";
import type { HTMLAttributes, ReactNode } from "react";
import { Icon, type IconData } from "@/components/icon";
import { icons } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { UsageLevel } from "../lib/usage-warning";

/** Where a warning's one click goes: another assistant that is ready, or Settings to add one. */
export type SwitchAction = { label: string; run: () => void };

/**
 * A status about the composer, on a strip whose bottom edge tucks under the
 * composer's top (as the limit card does, ref fd96): it belongs to the box,
 * reads before it, and never pushes the starter chips or the page around
 * under it. The words wrap rather than cut; the actions keep to the right.
 */
export function ComposerStrip({ slot, tone = "quiet", icon, children, actions, ...rest }: { slot: string; tone?: "quiet" | "warning"; icon: IconData; children: ReactNode; actions?: ReactNode } & HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      {...rest}
      data-slot={slot}
      className={cn(
        // The column's gap is 1.5; the strip runs 3 under the composer, so its words sit clear above the box's edge.
        "-mb-4.5 flex min-w-0 items-start gap-2 rounded-card rounded-b-none border border-b-0 px-3.5 pt-2 pb-5 text-muted-foreground text-xs",
        tone === "warning" ? "border-warning/40 bg-warning-surface" : "border-border/70 bg-well",
      )}
    >
      <Icon icon={icon} className="mt-0.5 size-3.5 shrink-0 text-warning-foreground" />
      <span className="min-w-0 flex-1 py-px">{children}</span>
      {actions ? <span className="flex shrink-0 items-center gap-2">{actions}</span> : null}
    </div>
  );
}

const STRIP_ACTION = "rounded-sm py-px font-medium whitespace-nowrap text-foreground underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring";

/** A strip's text action ("Switch to ChatGPT", "Set up"). */
export function StripAction({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" className={STRIP_ACTION} onClick={onClick}>
      {children}
    </button>
  );
}

/**
 * "Claude has used 82% of its 5-hour limit · resets at 3:40 PM": a quiet
 * strip on the composer while the plan is running out. It never stops a
 * message; it says when the limit resets and offers the switch.
 */
export function UsageNotice({ level, text, action, onHide }: { level: UsageLevel; text: string; action: SwitchAction | null; onHide: () => void }) {
  return (
    <ComposerStrip
      slot="usage-notice"
      role="status"
      data-level={level}
      tone={level === "critical" ? "warning" : "quiet"}
      icon={level === "critical" ? icons.warning : icons.time}
      actions={
        <>
          {action ? <StripAction onClick={action.run}>{action.label}</StripAction> : null}
          <button
            type="button"
            aria-label="Hide this warning"
            className="-my-0.5 -mr-1 inline-flex size-5 items-center justify-center rounded-sm text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            onClick={onHide}
          >
            <Icon icon={icons.close} className="size-3.5" />
          </button>
        </>
      }
    >
      {text}
    </ComposerStrip>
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
