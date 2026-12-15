import { useEffect, useState } from "react";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { toast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Card as Surface } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { errorText } from "@/lib/core";
import { formatBytes } from "@/features/chat/lib/attachments";
import { approveMailAction, declineMailAction, getMailAction, type MailAction } from "@/features/life/api";

/**
 * A change to mail the agent asked for: moving emails to another mailbox, or
 * saving an attachment into the space. The card says exactly which emails and
 * where; nothing happens until Approve is pressed here.
 */

const day = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const SHOWN = 6;

function title(a: MailAction): string {
  const n = a.items.length;
  if (a.kind === "move") return `Move ${n} email${n === 1 ? "" : "s"} to ${a.mailbox ?? "another mailbox"}`;
  return `Save “${a.attachment?.name ?? "attachment"}” to ${a.folder ?? "this space"}/`;
}

function outcome(a: MailAction): string {
  switch (a.status) {
    case "proposed":
      return a.kind === "move" ? "Nothing moves unless you approve." : "Nothing is saved unless you approve.";
    case "running":
      return a.kind === "move" ? "Moving…" : "Saving…";
    case "done":
      return a.kind === "move" ? `Moved to ${a.mailbox}.` : `Saved as ${a.saved ?? a.attachment?.name}.`;
    case "declined":
      return "Declined. Nothing was changed.";
    case "failed":
      return a.error ?? "That didn’t work. Nothing was changed.";
  }
}

export function MailActionCard({ space, id }: { space: string; id: string }) {
  const [a, setA] = useState<MailAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    getMailAction(space, id).then(
      (v) => live && setA(v),
      (e) => live && setError(errorText(e)),
    );
    return () => {
      live = false;
    };
  }, [space, id]);

  if (!a) {
    return (
      <Surface variant="well" className="my-3 flex-row items-center gap-2 px-4 py-3 text-muted-foreground text-sm" data-slot="mail-action" data-status={error ? "unavailable" : "loading"}>
        <Icon icon={icons.mail} className="size-4" />
        {error ?? "Getting the request…"}
      </Surface>
    );
  }

  const act = (run: () => Promise<MailAction>, failed: string) => {
    setBusy(true);
    run()
      .then(setA, (e) => toast.error(failed, errorText(e)))
      .finally(() => setBusy(false));
  };
  const open = a.status === "proposed" || a.status === "failed";

  return (
    <Surface className="my-3 gap-0 p-0" data-slot="mail-action" data-status={a.status} role="group" aria-label={title(a)}>
      <div className="flex min-w-0 items-center gap-2 px-4 py-2.5">
        {a.status === "running" || busy ? <Spinner size="sm" className="text-muted-foreground" /> : <Icon icon={a.kind === "move" ? icons.archive : icons.attach} className="size-4 shrink-0 text-muted-foreground" />}
        <span className="min-w-0 truncate font-medium text-sm">{title(a)}</span>
        <span className="shrink-0 text-muted-foreground text-xs">{a.accountName}</span>
      </div>
      <ul className="border-border/60 border-t px-4 py-2 text-sm">
        {a.items.slice(0, SHOWN).map((m) => (
          <li key={m.ref} className="flex min-w-0 items-baseline gap-2 py-0.5">
            <span className="min-w-0 max-w-[40%] shrink-0 truncate text-muted-foreground">{m.from.replace(/\s*<[^>]*>$/, "") || m.from}</span>
            <span className="min-w-0 flex-1 truncate">{m.subject || "(no subject)"}</span>
            <span className="shrink-0 text-muted-foreground text-xs">{Number.isNaN(Date.parse(m.date)) ? "" : day.format(Date.parse(m.date))}</span>
          </li>
        ))}
        {a.items.length > SHOWN ? <li className="py-0.5 text-muted-foreground text-xs">and {a.items.length - SHOWN} more</li> : null}
        {a.kind === "saveAttachment" && a.attachment?.size !== undefined ? <li className="py-0.5 text-muted-foreground text-xs">{formatBytes(a.attachment.size)} · a file from an email; open it only if you trust the sender</li> : null}
      </ul>
      <div className="flex min-w-0 flex-wrap items-center gap-2 border-border/60 border-t px-4 py-2.5">
        <p className={a.status === "failed" ? "min-w-0 flex-1 text-destructive-foreground text-sm" : "min-w-0 flex-1 text-muted-foreground text-sm"} data-slot="mail-action-status" aria-live="polite">
          {outcome(a)}
        </p>
        {open ? (
          <>
            <Button size="sm" variant="ghost-muted" disabled={busy} onClick={() => act(() => declineMailAction(space, id), "Couldn’t decline")}>
              Decline
            </Button>
            <Button size="sm" disabled={busy} onClick={() => act(() => approveMailAction(space, id), a.kind === "move" ? "Couldn’t move the emails" : "Couldn’t save the file")}>
              {a.status === "failed" ? "Try again" : "Approve"}
            </Button>
          </>
        ) : null}
      </div>
    </Surface>
  );
}
