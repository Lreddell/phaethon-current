import { motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { useNav } from "@/app/store";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { LiveFigures } from "@/components/live-figures";
import { SpaceAvatar } from "@/components/space-avatar";
import { toast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Card as Surface } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@/components/ui/tooltip";
import { errorText } from "@/lib/core";
import { getQueryData, setQueryData } from "@/lib/query";
import { cn } from "@/lib/utils";
import { discardText, formatHandle, getText, sendText, stopText, updateText, type TextDraft, type Who } from "@/features/life/messages-api";
import { ActionBar, Chip, Countdown, Line, clock, mmss, useNow } from "./ComposeParts";

/**
 * The text card: a message for one of the space's verified Messages
 * conversations, made by the agent's `draft_message`. It shows exactly where it
 * goes (the person, or the group and everyone in it, each as Phaethon knows
 * them) and what it says. A text the agent was asked to send counts down here
 * (Stop, Edit, Send now) and nothing goes before the count ends; a draft goes
 * only when the person presses Send.
 */

const textKey = (space: string, id: string) => ["messages:text", space, id] as const;
const SHOWN_MEMBERS = 6;

/** A member as Phaethon knows them: in People, in Contacts, or an unknown number. */
function MemberChip({ who, lead }: { who: Who; lead?: boolean }) {
  const number = who.source !== "unknown" ? formatHandle(who.handle) : undefined;
  if (who.source === "people") return <Chip text={who.name} sub={lead ? number : undefined} icon={icons.verified} iconLabel="In People" iconClass="text-primary" />;
  if (who.source === "contacts") return <Chip text={who.name} sub={lead ? number : undefined} icon={icons.verified} iconLabel="In Contacts, not in People" iconClass="text-muted-foreground" />;
  return <Chip text={who.name} sub="unknown number" warn icon={icons.warning} iconClass="text-warning-foreground" />;
}

export function TextCard({ space, id, intent }: { space: string; id: string; intent?: "draft" | "send" }) {
  const [d, setDraftState] = useState<TextDraft | null>(() => getQueryData<TextDraft>(textKey(space, id)) ?? null);
  const setD = (x: TextDraft) => {
    setDraftState(x);
    setQueryData(textKey(space, x.id), x);
  };
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [text, setText] = useState(d?.text ?? "");
  const spaceName = useNav((s) => s.spaces.data?.find((x) => x.id === space));
  const now = useNow(d?.status === "scheduled" ? 250 : null);
  const left = d?.sendAt !== undefined ? d.sendAt - now : 0;
  const live = d?.status === "scheduled" || d?.status === "sending";
  const [announce, setAnnounce] = useState("");
  const said = useRef("");
  const editingRef = useRef(false);
  // The save made on leaving the text: queued, never blocking, so a click on Send right after typing still lands.
  const saving = useRef<Promise<unknown>>(Promise.resolve());

  useEffect(() => {
    let alive = true;
    getText(space, id).then(
      (x) => alive && setD(x),
      (e) => alive && !d && setLoadError(errorText(e)),
    );
    return () => {
      alive = false;
    };
  }, [space, id]);

  useEffect(() => {
    if (d && !editingRef.current) setText(d.text);
  }, [d?.updated]);

  // The core owns the countdown; follow it, faster near the end.
  useEffect(() => {
    if (!live) return;
    let alive = true;
    const t = setInterval(
      () =>
        getText(space, id).then(
          (x) => alive && setD(x),
          () => {},
        ),
      d?.status === "sending" || left < 1500 ? 400 : 1000,
    );
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [live, id, space, d?.status, left < 1500]);

  useEffect(() => {
    if (!d) return;
    const k = `${d.status}:${d.sendAt ?? ""}`;
    if (k === said.current) return;
    said.current = k;
    setAnnounce(
      d.status === "scheduled" ? `Sending to ${d.chatName} in ${Math.round((d.sendAt! - Date.now()) / 1000)} seconds unless you stop it.` : d.status === "sent" ? `Sent to ${d.chatName}.` : d.status === "failed" ? `Not sent: ${d.error ?? ""}` : "",
    );
  }, [d]);

  if (loadError) return <p className="my-2 text-muted-foreground text-sm">This text couldn’t be shown: {loadError}</p>;
  if (!d) return <Surface variant="well" className="my-3 h-36 animate-skeleton" aria-busy="true" aria-label="Loading the text" />;

  const editable = d.status === "draft" || d.status === "failed";
  const run = (which: string, f: () => Promise<TextDraft>, failed: string) => {
    const go = () => f().then((x) => setD(x), (e) => toast.error(failed, errorText(e)));
    if (which === "save") return (saving.current = saving.current.then(go));
    if (busy) return Promise.resolve();
    setBusy(which);
    return saving.current.then(go).finally(() => setBusy(null));
  };
  const flush = async () => {
    if (text !== d.text) setD(await updateText(space, id, text));
  };
  const total = d.sendAt !== undefined ? Math.max(1, d.sendAt - d.updated) : 1;
  const status =
    d.status === "scheduled"
      ? `Sending in ${mmss(left)}`
      : d.status === "sending"
        ? "Sending…"
        : d.status === "sent"
          ? `Sent ${d.sentAt ? clock.format(d.sentAt) : ""}`
          : d.status === "failed"
            ? "Not sent"
            : intent === "send" || d.intent === "send"
              ? "Ready to send"
              : "Draft";
  const service = d.service === "SMS" ? "SMS" : d.service === "RCS" ? "RCS" : "iMessage";

  if (d.status === "discarded") {
    return (
      <div className="my-1 flex min-h-8 items-center gap-3 text-muted-foreground text-sm">
        <Icon icon={icons.message} className="ml-0.5 size-4" />
        <span className="shrink-0">Discarded text to {d.chatName}</span>
        <span className="min-w-0 truncate text-foreground">{d.text}</span>
      </div>
    );
  }

  const members = d.members.slice(0, d.members.length > SHOWN_MEMBERS ? SHOWN_MEMBERS - 1 : SHOWN_MEMBERS);
  const more = d.members.slice(members.length);

  return (
    <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ type: "spring", stiffness: 460, damping: 36 }} className="my-3">
      <Surface className="gap-0 p-0" data-slot="text-draft" data-status={d.status} role="group" aria-label={`Text to ${d.chatName}`}>
        <span className="sr-only" aria-live="polite">
          {announce}
        </span>
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2.5">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {d.status === "scheduled" ? (
              <Countdown left={left} total={total} />
            ) : d.status === "sending" ? (
              <Spinner size="sm" className="text-muted-foreground" />
            ) : (
              <Icon icon={d.status === "sent" ? icons.done : d.status === "failed" ? icons.failed : icons.message} className={cn("size-4.5 shrink-0", d.status === "sent" ? "text-success-foreground" : d.status === "failed" ? "text-destructive-foreground" : "text-muted-foreground")} />
            )}
            <span className={cn("shrink-0 font-medium text-sm", d.status === "sent" ? "text-success-foreground" : d.status === "failed" ? "text-destructive-foreground" : d.status === "scheduled" ? "text-primary" : "text-foreground")} data-slot="text-status">
              {d.status === "scheduled" ? <LiveFigures text={status} /> : status}
            </span>
            {spaceName ? (
              <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground text-xs" title="Texts here go only to conversations verified for this space">
                <SpaceAvatar hue={spaceName.hue} />
                <span className="truncate">{spaceName.name}</span>
              </span>
            ) : null}
          </div>
          <span className="flex shrink-0 items-center gap-1.5 text-muted-foreground text-xs">
            <Icon icon={icons.message} className="size-4" />
            {service}
          </span>
        </div>

        <Line label="To">
          {d.group ? (
            <>
              <Chip text={d.chatName} icon={icons.group} iconClass="text-muted-foreground" />
              {members.map((m) => (
                <MemberChip key={m.handle} who={m} />
              ))}
              {more.length ? (
                <Tooltip>
                  <TooltipTrigger render={<span className="flex h-7 items-center rounded-full border px-2.5 text-muted-foreground text-sm tabular-nums" />}>+{more.length}</TooltipTrigger>
                  <TooltipPopup className="max-w-72">{more.map((m) => m.name).join(", ")}</TooltipPopup>
                </Tooltip>
              ) : null}
            </>
          ) : d.members[0] ? (
            <MemberChip who={d.members[0]} lead />
          ) : (
            <Chip text={d.chatName} />
          )}
        </Line>

        <div className="border-t px-4 py-3" data-slot="text-body">
          {editable ? (
            <Textarea
              unstyled
              value={text}
              aria-label="Message"
              placeholder="Message"
              onFocus={() => (editingRef.current = true)}
              onChange={(e) => setText(e.target.value)}
              onBlur={() => {
                editingRef.current = false;
                if (text !== d.text) void run("save", () => updateText(space, id, text), "Couldn’t save the change");
              }}
              className="block w-full text-sm leading-relaxed [&_textarea]:max-h-none [&_textarea]:min-h-14 [&_textarea]:resize-none [&_textarea]:bg-transparent [&_textarea]:p-0"
            />
          ) : (
            // How it reads in Messages: the person's own bubble, on the right.
            <p className={cn("ms-auto w-fit max-w-[85%] rounded-[1.125rem] px-3.5 py-2 text-sm leading-snug whitespace-pre-wrap wrap-anywhere", service === "iMessage" ? "bg-primary text-primary-foreground" : "bg-muted text-foreground")}>{d.text}</p>
          )}
        </div>

        {(d.note && (d.status === "draft" || d.status === "sent")) || (d.status === "failed" && d.error) ? (
          <p className={cn("border-t px-4 py-2 text-xs", d.status === "failed" ? "text-destructive-foreground" : "text-muted-foreground")}>{d.status === "failed" ? d.error : d.note}</p>
        ) : null}

        <ActionBar>
          {d.status === "scheduled" ? (
            <>
              <Button size="sm" pending={busy === "stop"} onClick={() => void run("stop", () => stopText(space, id), "Couldn’t stop it")}>
                <Icon icon={icons.stop} />
                Stop
              </Button>
              <Button size="sm" variant="outline" pending={busy === "pause"} onClick={() => void run("pause", () => updateText(space, id), "Couldn’t pause the send")}>
                <Icon icon={icons.edit} />
                Edit
              </Button>
              <Button size="sm" variant="ghost" pending={busy === "now"} onClick={() => void run("now", () => sendText(space, id, true), "Couldn’t send it")}>
                Send now
              </Button>
            </>
          ) : editable ? (
            <>
              <Button size="sm" pending={busy === "send"} disabled={!text.trim() || !!busy} onClick={() => void run("send", async () => (await flush(), sendText(space, id)), "Couldn’t send it")} aria-label={`Send to ${d.chatName}`}>
                <Icon icon={icons.send} />
                {d.status === "failed" ? "Try again" : "Send"}
              </Button>
              <Button size="icon-sm" variant="ghost-destructive" className="ms-auto" aria-label="Discard this text" pending={busy === "discard"} onClick={() => void run("discard", () => discardText(space, id), "Couldn’t discard it")}>
                <Icon icon={icons.delete} />
              </Button>
            </>
          ) : d.status === "sent" ? (
            <span className="text-muted-foreground text-xs">Sent to {d.chatName} via Messages</span>
          ) : d.status === "sending" ? (
            <span className="text-muted-foreground text-xs">Handing it to Messages…</span>
          ) : null}
        </ActionBar>
      </Surface>
    </motion.div>
  );
}
