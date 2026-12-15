import { AnimatePresence, motion } from "motion/react";
import { useId, useState, type ReactNode } from "react";
import { chatKey } from "@/app/store";
import { ClampedText } from "@/components/errors";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { toast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@/components/ui/tooltip";
import { FileIcon } from "@/features/viewer/FileIcon";
import { cn } from "@/lib/utils";
import { useChats, type Queue } from "../store";
import { MentionText } from "@/features/people/MentionText";

/**
 * Messages queued while the conversation was replying, at the end of the
 * timeline where they will land (after T3 Code's queued turns): dashed and
 * unfilled, read in full, each with Send now, Edit (in the composer) and
 * Remove (with Undo), and up and down when there are several. A long queue
 * shows its first two and a button for the rest.
 */

const SHOWN = 3;

const HELD: Record<NonNullable<Queue["held"]>, string> = {
  stopped: "Paused because you stopped the reply.",
  failed: "Paused because the reply didn’t finish.",
  asked: "Paused while the reply waits for your answer.",
};

function Action({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<Button variant="ghost-muted" size="icon-xs" aria-label={label} disabled={disabled} onClick={onClick} />}>{children}</TooltipTrigger>
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  );
}

export function QueuedMessages({ space, thread, running, editBlocked }: { space: string; thread: string; running: boolean; editBlocked: boolean }) {
  const queue = useChats((s) => s.queues[chatKey(space, thread)]);
  const [all, setAll] = useState(false);
  const listId = useId();
  const items = queue?.items ?? [];
  if (!queue || items.length === 0) return null;
  const chats = useChats.getState();
  const collapsible = items.length > SHOWN;
  // The one open in the message box is always shown.
  const expanded = all || items.findIndex((x) => x.id === queue.editing) >= SHOWN - 1;
  const visible = collapsible && !expanded ? items.slice(0, SHOWN - 1) : items;
  const n = items.length;

  const takeBack = (id: string) => {
    const { item, index } = chats.removeQueued(space, id, thread);
    if (!item) return;
    toast.show({ title: "Removed from the queue", action: { label: "Undo", onClick: () => chats.restoreQueued(space, item, index, thread) } });
  };

  return (
    <section aria-label={n === 1 ? "1 queued message" : `${n} queued messages`} data-slot="queue" className="relative flex flex-col items-end gap-3 pb-5">
      <span className="sr-only" aria-live="polite">
        {n} queued
      </span>
      {queue.held ? (
        <div className="flex items-center gap-2 text-muted-foreground text-xs" data-slot="queue-held">
          <Icon icon={icons.pause} className="size-3.5" />
          <span>{HELD[queue.held]}</span>
          <Button size="xs" variant="outline" onClick={() => chats.resumeQueue(space, thread)}>
            Resume
          </Button>
        </div>
      ) : null}
      <ol id={listId} className="flex w-full flex-col items-end gap-3">
        <AnimatePresence initial={false}>
          {visible.map((m, i) => {
            const editing = queue.editing === m.id;
            return (
              <motion.li
                key={m.id}
                layout
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.97 }}
                transition={{ type: "spring", duration: 0.28, bounce: 0.15 }}
                aria-label={`Queued message ${i + 1} of ${n}, not sent yet`}
                aria-current={editing ? "true" : undefined}
                data-slot="queued-message"
                className="group/queued flex w-full flex-col items-end gap-1"
              >
                {/* Dashed and unfilled: a message that hasn't gone yet. */}
                <div
                  className={cn(
                    "flex max-w-3/4 flex-col gap-1.5 rounded-2xl border border-dashed px-3.5 py-2 text-base",
                    editing ? "border-primary/60 text-foreground" : "border-border-strong text-muted-foreground",
                  )}
                >
                  {m.files.length ? (
                    <span className="flex flex-wrap justify-end gap-1">
                      {m.files.map((f, j) => (
                        <span key={j} className="inline-flex max-w-56 items-center gap-1 rounded-md border bg-card px-1.5 py-0.5 text-xs">
                          <FileIcon name={f.name} className="size-3.5 shrink-0" />
                          <span className="truncate">{f.name}</span>
                        </span>
                      ))}
                    </span>
                  ) : null}
                  {m.text.trim() ? <ClampedText text={m.text} lines={12} render={(t) => <MentionText text={t} space={space} />} /> : null}
                </div>
                <div className="flex h-6 items-center gap-0.5 text-muted-foreground text-xs">
                  {editing ? (
                    <>
                      <span className="px-1 text-foreground">Editing in the message box</span>
                      <Button size="xs" variant="ghost" aria-label="Cancel editing the queued message" onClick={() => chats.editQueued(space, null, thread)}>
                        Cancel
                      </Button>
                    </>
                  ) : (
                    <>
                      {n > 1 ? (
                        <span className="flex opacity-0 transition-opacity focus-within:opacity-100 group-hover/queued:opacity-100 pointer-coarse:opacity-100">
                          <Action label="Move up" disabled={items[0]?.id === m.id} onClick={() => chats.moveQueued(space, m.id, -1, thread)}>
                            <Icon icon={icons.chevronUp} />
                          </Action>
                          <Action label="Move down" disabled={items.at(-1)?.id === m.id} onClick={() => chats.moveQueued(space, m.id, 1, thread)}>
                            <Icon icon={icons.chevronDown} />
                          </Action>
                        </span>
                      ) : null}
                      <Tooltip>
                        <TooltipTrigger render={<Button size="xs" variant="ghost-muted" onClick={() => void chats.sendQueuedNow(space, m.id, thread)} />}>
                          <Icon icon={icons.send} />
                          Send now
                        </TooltipTrigger>
                        <TooltipPopup>{running ? "Stops this reply and sends this message" : "Sends this message now"}</TooltipPopup>
                      </Tooltip>
                      <Action label={editBlocked ? "Finish editing your sent message first" : "Edit queued message"} disabled={editBlocked} onClick={() => chats.editQueued(space, m.id, thread)}>
                        <Icon icon={icons.edit} />
                      </Action>
                      <Action label="Remove from queue" onClick={() => takeBack(m.id)}>
                        <Icon icon={icons.close} />
                      </Action>
                    </>
                  )}
                </div>
              </motion.li>
            );
          })}
        </AnimatePresence>
      </ol>
      {collapsible ? (
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={listId}
          // The message box keeps focus; the keyboard still works.
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => setAll((v) => !v)}
          className="inline-flex items-center gap-1 pe-1 text-muted-foreground text-xs hover:text-foreground"
        >
          {expanded ? "Show fewer" : `Show all ${n} queued`}
          <Icon icon={icons.chevronDown} className={cn("size-3.5 transition-transform motion-reduce:transition-none", expanded && "rotate-180")} />
        </button>
      ) : null}
    </section>
  );
}
