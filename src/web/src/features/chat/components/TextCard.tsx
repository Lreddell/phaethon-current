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
import { Tooltip, TooltipPopup, TooltipTrigger } from "@/components/ui/tooltip";
import { errorText } from "@/lib/core";
import { getQueryData, setQueryData } from "@/lib/query";
import { cn } from "@/lib/utils";
import { initials } from "@/features/settings/life/shared";
import { attachToText, discardText, formatHandle, getText, sendText, stopText, updateText, type TextDraft, type Who } from "@/features/life/messages-api";
import { ActionBar, AttachButton, Countdown, DraftFiles, clock, mmss, useNow } from "./ComposeParts";

/**
 * The text card: a message for one of the space's verified Messages
 * conversations, made by the agent's `draft_message`. It reads like the
 * conversation in Messages: who it goes to at the top (the person, or the
 * group with everyone in it, each marked as Phaethon knows them), and the
 * message as the person's own bubble, edited in place, with any files above
 * it. A text the agent was asked to send counts down (Stop, Edit, Send now)
 * and nothing goes before the count ends; a draft goes only when the person
 * presses Send.
 */

const textKey = (space: string, id: string) => ["messages:text", space, id] as const;
/** Members named in a group's line before the rest are summed up. */
const SHOWN_MEMBERS = 7;

const sourceWord = (w: Who) => (w.source === "people" ? "In People" : w.source === "contacts" ? "In Contacts" : "Not in your contacts");

/** A face for one member: initials, or a person mark for a number Phaethon can't name. */
function Face({ who, className }: { who?: Who; className?: string }) {
  return (
    <span aria-hidden className={cn("flex shrink-0 items-center justify-center rounded-full font-medium", who && who.source !== "unknown" ? "bg-muted text-muted-foreground" : "bg-warning/15 text-warning-foreground", className)}>
      {who && who.source !== "unknown" ? initials(who.name) : <Icon icon={icons.person} className="size-[55%]" />}
    </span>
  );
}

/** One person's face, or a group's mark. */
function ConversationFace({ d }: { d: TextDraft }) {
  if (!d.group) return <Face who={d.members[0]} className="size-9 text-xs" />;
  return (
    <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
      <Icon icon={icons.group} className="size-4.5" />
    </span>
  );
}

/** A member in the group's line: a check for someone known, a warning and their number for someone who isn't. */
function MemberInline({ who, onOpen }: { who: Who; onOpen?: () => void }) {
  const unknown = who.source === "unknown";
  return (
    <span className={cn("whitespace-nowrap", unknown && "text-warning-foreground")} data-slot="text-member" data-source={who.source}>
      <Icon
        icon={unknown ? icons.warning : icons.verified}
        className={cn("me-0.5 inline size-3 align-[-2px]", who.source === "people" ? "text-primary" : who.source === "contacts" ? "text-subtle-foreground" : "")}
        aria-label={sourceWord(who)}
      />
      {onOpen ? <PersonButton name={who.name} onOpen={onOpen} /> : who.name}
    </span>
  );
}

/** A name Phaethon knows from People: it opens their card beside the chat. */
function PersonButton({ name, onOpen, className }: { name: string; onOpen: () => void; className?: string }) {
  return (
    <button type="button" onClick={onOpen} aria-label={`Show ${name}`} data-slot="person-link" className={cn("rounded-sm underline-offset-2 hover:text-foreground hover:underline focus-visible:underline", className)}>
      {name}
    </button>
  );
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
  const openPerson = useNav((s) => s.openPerson);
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
    if (text !== d.text) setD(await updateText(space, id, { text }));
  };
  const files = d.attachments ?? [];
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
  // The person's own bubble, in the colour Messages gives it.
  const bubble = service === "iMessage" ? "bg-primary text-primary-foreground placeholder:text-primary-foreground/65" : "bg-success text-white placeholder:text-white/70";
  const nothing = !text.trim() && !files.length;

  if (d.status === "discarded") {
    return (
      <div className="my-1 flex min-h-8 items-center gap-3 text-muted-foreground text-sm">
        <Icon icon={icons.message} className="ml-0.5 size-4" />
        <span className="shrink-0">Discarded text to {d.chatName}</span>
        <span className="min-w-0 truncate text-foreground">{d.text || (files.length === 1 ? files[0]!.name : `${files.length} files`)}</span>
      </div>
    );
  }

  const one = !d.group ? d.members[0] : undefined;
  const members = d.members.slice(0, d.members.length > SHOWN_MEMBERS ? SHOWN_MEMBERS - 1 : SHOWN_MEMBERS);
  const more = d.members.slice(members.length);
  const unknown = d.members.filter((m) => m.source === "unknown").length;

  return (
    <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ type: "spring", stiffness: 460, damping: 36 }} className="my-3">
      <Surface className="gap-0 p-0" data-slot="text-draft" data-status={d.status} role="group" aria-label={`Text to ${d.chatName}`}>
        <span className="sr-only" aria-live="polite">
          {announce}
        </span>

        {/* Who it goes to, as Messages heads a conversation. */}
        <div className="flex min-w-0 items-center gap-3 px-4 py-2.5" data-slot="text-to">
          <ConversationFace d={d} />
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="flex min-w-0 items-center gap-1 font-medium text-sm">
              <span className="sr-only">To </span>
              {one?.personId ? (
                <PersonButton name={d.chatName} onOpen={() => openPerson(space, one.personId!)} className="min-w-0 truncate" />
              ) : (
                <span className="min-w-0 truncate">{d.chatName}</span>
              )}
              {one && one.source !== "unknown" ? <Icon icon={icons.verified} className={cn("size-3.5 shrink-0", one.source === "people" ? "text-primary" : "text-subtle-foreground")} aria-label={sourceWord(one)} /> : null}
            </span>
            {one ? (
              <span className={cn("min-w-0 truncate text-xs", one.source === "unknown" ? "text-warning-foreground" : "text-muted-foreground")}>
                {one.source === "unknown" ? `${formatHandle(one.handle)} · Not in your contacts` : `${formatHandle(one.handle)} · ${sourceWord(one)}`}
              </span>
            ) : d.group ? (
              <span className="min-w-0 text-muted-foreground text-xs leading-5" data-slot="text-members">
                <span className="sr-only">
                  {d.members.length} people{unknown ? `, ${unknown} not in your contacts` : ""}:{" "}
                </span>
                {members.map((m, i) => (
                  <span key={m.handle}>
                    {i ? ", " : ""}
                    <MemberInline who={m} onOpen={m.personId ? () => openPerson(space, m.personId!) : undefined} />
                  </span>
                ))}
                {more.length ? (
                  <>
                    {", "}
                    <Tooltip>
                      <TooltipTrigger render={<button type="button" className="rounded-sm underline decoration-dotted underline-offset-2 hover:text-foreground" />}>{more.length} more</TooltipTrigger>
                      <TooltipPopup className="max-w-72">{more.map((m) => m.name).join(", ")}</TooltipPopup>
                    </Tooltip>
                  </>
                ) : null}
              </span>
            ) : null}
          </div>
          <div className="flex shrink-0 flex-col items-end gap-0.5 self-start pt-0.5 text-muted-foreground text-xs">
            {spaceName ? (
              <span className="flex max-w-32 items-center gap-1.5" title="Texts here go only to conversations verified for this space">
                <SpaceAvatar hue={spaceName.hue} />
                <span className="truncate">{spaceName.name}</span>
              </span>
            ) : null}
            <span className="text-subtle-foreground">{service}</span>
          </div>
        </div>

        {/* The message as it will read: files first, then the person's own bubble, edited in place. */}
        <div className="flex flex-col items-end gap-1.5 border-t bg-well/50 px-4 pt-3 pb-2" data-slot="text-body">
          <DraftFiles
            space={space}
            files={files}
            busy={!!busy}
            className="justify-end"
            onRemove={editable ? (path) => void run("save", () => updateText(space, id, { attachments: files.filter((f) => f.path !== path).map((f) => f.path) }), "Couldn’t remove it") : undefined}
          />
          {editable ? (
            <textarea
              value={text}
              rows={1}
              aria-label="Message"
              placeholder={service}
              onFocus={() => (editingRef.current = true)}
              onChange={(e) => setText(e.target.value)}
              onBlur={() => {
                editingRef.current = false;
                if (text !== d.text && (text.trim() || files.length)) void run("save", () => updateText(space, id, { text }), "Couldn’t save the change");
              }}
              className={cn(
                "field-sizing-content block max-h-72 min-h-9 w-auto max-w-[85%] min-w-32 resize-none rounded-[1.125rem] px-3.5 py-2 text-sm leading-snug outline-none wrap-anywhere focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-well",
                bubble,
              )}
            />
          ) : d.text ? (
            <p className={cn("w-fit max-w-[85%] rounded-[1.125rem] px-3.5 py-2 text-sm leading-snug whitespace-pre-wrap wrap-anywhere", bubble)}>{d.text}</p>
          ) : null}
          {/* Where Messages says "Delivered": what state it's in. */}
          <span className={cn("flex items-center gap-1.5 text-xs", d.status === "sent" ? "text-success-foreground" : d.status === "failed" ? "text-destructive-foreground" : d.status === "scheduled" ? "text-primary" : "text-muted-foreground")} data-slot="text-status">
            {d.status === "scheduled" ? <Countdown left={left} total={total} /> : d.status === "sending" ? <Spinner size="sm" /> : d.status === "sent" ? <Icon icon={icons.done} className="size-3.5" /> : d.status === "failed" ? <Icon icon={icons.failed} className="size-3.5" /> : null}
            {d.status === "scheduled" ? <LiveFigures text={status} /> : status}
          </span>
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
              <Button size="sm" pending={busy === "send"} disabled={nothing || !!busy} onClick={() => void run("send", async () => (await flush(), sendText(space, id)), "Couldn’t send it")} aria-label={`Send to ${d.chatName}`}>
                <Icon icon={icons.send} />
                {d.status === "failed" ? "Try again" : "Send"}
              </Button>
              <span className="ms-auto flex items-center gap-0.5">
                <AttachButton disabled={!!busy} onFiles={(picked) => run("save", () => attachToText(space, id, picked), "Couldn’t attach it")} />
                <Button size="icon-sm" variant="ghost-destructive" aria-label="Discard this text" pending={busy === "discard"} onClick={() => void run("discard", () => discardText(space, id), "Couldn’t discard it")}>
                  <Icon icon={icons.delete} />
                </Button>
              </span>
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
