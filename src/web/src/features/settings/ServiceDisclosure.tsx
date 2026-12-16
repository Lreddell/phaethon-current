import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useId, type ReactNode } from "react";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { Truncate } from "@/components/truncate";
import { cn } from "@/lib/utils";
import { RowDetail, Status } from "./ui";

export type ServiceStatus = { tone: "ready" | "warning" | "neutral" | "error" | "busy"; text: string };

export function ServiceHeader({
  icon, name, tagline, secondary, status, setUp, open, panelId, onToggle, extra, label, setupLabel = "Set up",
}: {
  icon: ReactNode;
  name: string;
  tagline?: ReactNode;
  secondary?: string | null;
  status: ServiceStatus | null;
  setUp: boolean;
  open: boolean;
  panelId: string;
  onToggle: () => void;
  extra?: ReactNode;
  label?: string;
  setupLabel?: string;
}) {
  const showTagline = !!tagline && !open && !setUp;
  const descId = useId();
  const description = label ? status?.text ?? setupLabel : undefined;
  return (
    <button
      type="button"
      aria-label={label}
      aria-describedby={description ? descId : undefined}
      aria-expanded={open}
      aria-controls={panelId}
      onClick={onToggle}
      className={cn(
        "flex w-full min-w-0 items-center gap-3 px-3 text-left outline-none transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        showTagline ? "min-h-12 py-2" : "h-10",
      )}
    >
      {icon}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm">{name}</span>
        {showTagline ? <span className="truncate text-muted-foreground text-xs">{tagline}</span> : null}
      </span>
      {extra}
      {secondary && !open ? <span className="hidden max-w-48 truncate text-muted-foreground text-xs sm:block">{secondary}</span> : null}
      {setUp || open ? (
        status ? <Status tone={status.tone} className="max-w-56 shrink-0"><Truncate className="min-w-0">{status.text}</Truncate></Status> : null
      ) : (
        <span aria-hidden className="shrink-0 rounded-full border px-2 py-0.5 font-medium text-foreground text-xs">{setupLabel}</span>
      )}
      {description ? <span id={descId} className="sr-only">{description}</span> : null}
      {!setUp && !open && !label ? <span className="sr-only">, {status?.text ?? setupLabel}</span> : null}
      <Icon icon={icons.chevronDown} className={cn("size-4 shrink-0 text-muted-foreground transition-transform duration-200", !open && "-rotate-90")} />
    </button>
  );
}

export function ServicePanel({ id, open, children }: { id: string; open: boolean; children: ReactNode }) {
  const reduce = useReducedMotion();
  return (
    <AnimatePresence initial={false}>
      {open ? (
        <motion.div id={id}
          initial={reduce ? false : { height: 0, opacity: 0 }}
          animate={{ height: "auto", opacity: 1 }}
          exit={reduce ? { opacity: 0 } : { height: 0, opacity: 0 }}
          transition={{ duration: reduce ? 0 : 0.18 }}
          className="overflow-hidden"
        >
          <RowDetail>{children}</RowDetail>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
