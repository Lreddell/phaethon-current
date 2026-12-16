import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useId, type ReactNode } from "react";
import { Icon, type IconData } from "@/components/icon";
import { icons } from "@/components/icons";
import { Truncate } from "@/components/truncate";
import { Button } from "@/components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "@/components/ui/menu";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { RowDetail, Status } from "./ui";

export type ServiceStatus = { tone: "ready" | "warning" | "neutral" | "error" | "busy"; text: string };

export function ServiceHeader({
  icon, name, tagline, secondary, status, setUp, open, panelId, onToggle, extra, label,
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
}) {
  const showTagline = !!tagline && !open && !setUp;
  const descId = useId();
  const description = label ? status?.text ?? "Set up" : undefined;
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
        <span aria-hidden className="shrink-0 rounded-full border px-2 py-0.5 font-medium text-foreground text-xs">Set up</span>
      )}
      {description ? <span id={descId} className="sr-only">{description}</span> : null}
      {!setUp && !open && !label ? <span className="sr-only">, {status?.text ?? "Set up"}</span> : null}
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

/** A row's controls while a sign-in waits on the person (InstanceRow's pattern): what to do, the spinner, and Cancel when it can be cancelled. */
export function SignInWait({ onCancel, children = "Finish in your browser…" }: { onCancel?: () => void; children?: ReactNode }) {
  return (
    <>
      <span className="inline-flex min-w-0 items-center gap-1.5 text-muted-foreground text-xs">
        <Spinner size="sm" />
        {children}
      </span>
      {onCancel ? <Button size="xs" variant="ghost" onClick={onCancel}>Cancel</Button> : null}
    </>
  );
}

/** A connected account's "…" menu (InstanceRow's pattern): the rarer actions, then Disconnect. */
export function AccountMenu({ name, busy, disabled, items, onDisconnect }: {
  name: string;
  busy?: boolean;
  disabled?: boolean;
  items: ({ label: string; icon: IconData; onClick: () => void } | null | false)[];
  onDisconnect: () => void;
}) {
  return (
    <Menu>
      <MenuTrigger render={<Button size="icon-xs" variant="ghost-muted" disabled={disabled} aria-label={`${name} actions`} />}>
        {busy ? <Spinner /> : <Icon icon={icons.more} />}
      </MenuTrigger>
      <MenuPopup align="end">
        {items.map((item) => item ? (
          <MenuItem key={item.label} onClick={item.onClick}>
            <Icon icon={item.icon} />
            {item.label}
          </MenuItem>
        ) : null)}
        <MenuItem variant="destructive" onClick={onDisconnect}>
          <Icon icon={icons.disconnected} />
          Disconnect
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}

/** Where direct mail and calendar sign-in is explained step by step, so the rows don't have to. */
export const MAIL_CALENDAR_GUIDE = "https://github.com/jerynv/phaethon/blob/main/docs/MAIL-AND-CALENDAR.md";

/** A group's link to its setup guide, in the group label's action slot. */
export function GuideLink({ href }: { href: string }) {
  return (
    <Button size="xs" variant="ghost" render={<a href={href} target="_blank" rel="noopener noreferrer" />}>
      Setup guide
      <Icon icon={icons.external} />
    </Button>
  );
}
