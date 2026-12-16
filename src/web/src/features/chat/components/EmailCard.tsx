import { motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { useNav, useOpenThread } from "@/app/store";
import { copyText } from "@/components/file-chip";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { MailMark, appLabel } from "@/components/mail-mark";
import { LiveFigures } from "@/components/live-figures";
import { SpaceAvatar } from "@/components/space-avatar";
import { toast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Card as Surface } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "@/components/ui/menu";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { errorText } from "@/lib/core";
import { fetchQuery, getQueryData, setQueryData } from "@/lib/query";
import { seenIn } from "@/features/people/labels";
import { cn } from "@/lib/utils";
import { ActionBar, AttachButton, Countdown, DraftFiles, Line, Token, clock, inlineField, mmss, useNow } from "./ComposeParts";
import {
  accountsFor,
  attachToDraft,
  discardDraft,
  draftForBlock,
  getDraft,
  listPeople,
  openDraft,
  reviewDraft,
  rewriteDraft,
  sendDraft,
  stopDraft,
  updateDraft,
  type Draft,
  type DraftPatch,
  type MailAccount,
  type MailApp,
  type PersonListed,
} from "@/features/life/api";

/**
 * The email card: one compact compose surface for every email in chat,
 * whether the agent made it with its draft tool or wrote a `phaethon-email`
 * block (every backend can). Its head says where it belongs: the space, and
 * the account it sends from, chosen only among that space's accounts. Fields
 * are edited in place and saved as you leave them; one Send button sends
 * after a short undo window. An email the agent was asked to send counts down
 * here (Stop, Edit, Send now) and nothing goes before the count ends.
 */

/** Shared with Settings › People and every other card (lib/query.ts), so a card shows names at once. */
const PEOPLE_KEY = ["people:list"] as const;
const draftKey = (space: string, id: string) => ["mail:draft", space, id] as const;

type Known = { name: string; id: string; spaces: string[] };
/** Each address's card, one the space can see first when two cards share it. */
function namesFrom(list: PersonListed[] | undefined, space: string): Map<string, Known> {
  const m = new Map<string, Known>();
  for (const p of list ?? [])
    for (const e of p.emails) {
      const had = m.get(e.toLowerCase());
      if (!had || (!seenIn(had, space) && seenIn(p, space))) m.set(e.toLowerCase(), { name: p.name, id: p.id, spaces: p.spaces });
    }
  return m;
}

const splitList = (s: string) =>
  s
    .split(/[,;\s]+/)
    .map((x) => x.trim())
    .filter(Boolean);

const TONES = [
  { label: "More formal", ask: "Make it more formal and professional." },
  { label: "Shorter", ask: "Make it shorter and more direct; keep every fact." },
  { label: "Warmer", ask: "Make it warmer and friendlier." },
];

export function EmailCard({ space, initial, id, intent }: { space: string; initial?: Draft; id?: string; intent?: "draft" | "send" }) {
  // A card shown again (scrolled back to, a reopened chat) starts from the draft it last showed.
  const [d, setDraftState] = useState<Draft | null>(() => {
    const own = initial?.id ?? id;
    const cached = own ? getQueryData<Draft>(draftKey(space, own)) : undefined;
    return cached && (!initial || cached.updated >= initial.updated) ? cached : (initial ?? null);
  });
  const setD = (x: Draft) => {
    setDraftState(x);
    setQueryData(draftKey(space, x.id), x);
  };
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [accounts, setAccounts] = useState<MailAccount[]>(() => getQueryData<MailAccount[]>(["mail:accounts", space]) ?? []);
  const [names, setNames] = useState<Map<string, Known>>(() => namesFrom(getQueryData<PersonListed[]>(PEOPLE_KEY), space));
  const [subject, setSubject] = useState(initial?.subject ?? "");
  const [body, setBody] = useState(initial?.body ?? "");
  const [showCc, setShowCc] = useState(false);
  const [showBcc, setShowBcc] = useState(false);
  const [custom, setCustom] = useState<string | null>(null);
  const spaceName = useNav((s) => s.spaces.data?.find((x) => x.id === space));
  const openSettings = useNav((s) => s.openSettings);
  const openPerson = useNav((s) => s.openPerson);
  const draftId = d?.id ?? id;
  const now = useNow(d?.status === "scheduled" ? 250 : null);
  const left = d?.sendAt !== undefined ? d.sendAt - now : 0;
  const live = d?.status === "scheduled" || d?.status === "sending";
  const [announce, setAnnounce] = useState("");
  const said = useRef("");

  useEffect(() => {
    let alive = true;
    const own = initial?.id ?? id;
    if (initial && !getQueryData(draftKey(space, initial.id))) setQueryData(draftKey(space, initial.id), initial);
    // Always read it again quietly: it may have been sent, stopped or edited elsewhere.
    if (own)
      getDraft(space, own).then(
        (x) => alive && setD(x),
        (e) => alive && !d && setLoadError(errorText(e)),
      );
    fetchQuery(["mail:accounts", space], () => accountsFor(space)).then((a) => alive && setAccounts(a), () => {});
    fetchQuery(PEOPLE_KEY, () => listPeople()).then((list) => alive && setNames(namesFrom(list, space)), () => {});
    return () => {
      alive = false;
    };
  }, [space, id, initial]);

  // Fields follow the saved draft, except while being typed in.
  const editingRef = useRef(false);
  // Saves made on leaving a field: queued, never blocking, so a click on Send right after typing still lands.
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    if (!d || editingRef.current) return;
    setSubject(d.subject);
    setBody(d.body);
    if (d.cc.length) setShowCc(true);
    if (d.bcc.length) setShowBcc(true);
  }, [d?.updated]);

  // The core owns the countdown; follow it, faster near the end.
  useEffect(() => {
    if (!live || !draftId) return;
    let alive = true;
    const t = setInterval(
      () =>
        getDraft(space, draftId).then(
          (x) => alive && setD(x),
          () => {},
        ),
      d?.status === "sending" || left < 1500 ? 400 : 1000,
    );
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [live, draftId, space, d?.status, left < 1500]);

  useEffect(() => {
    if (!d) return;
    const k = `${d.status}:${d.sendAt ?? ""}`;
    if (k === said.current) return;
    said.current = k;
    setAnnounce(
      d.status === "scheduled" ? `Sending in ${Math.round((d.sendAt! - Date.now()) / 1000)} seconds unless you stop it.` : d.status === "sent" ?
        d.acceptedByProvider ? `Accepted by ${d.account.startsWith("google-mail:") ? "Gmail" : "Microsoft"}.` : "Sent." : d.status === "failed" || d.status === "uncertain" ? d.error ?? "" : "",
    );
  }, [d]);

  if (loadError) return <p className="my-2 text-muted-foreground text-sm">This email couldn’t be shown: {loadError}</p>;
  if (!d || !draftId) return <Surface variant="well" className="my-3 h-44 animate-skeleton" aria-busy="true" aria-label="Loading the email" />;

  const editable = d.status === "draft" || d.status === "failed" || d.status === "opened";
  const run = (which: string, f: () => Promise<Draft>, failed: string) => {
    const go = () => f().then((x) => setD(x), (e) => toast.error(failed, errorText(e)));
    if (which === "save") return (saving.current = saving.current.then(go));
    if (busy) return Promise.resolve();
    setBusy(which);
    return saving.current.then(go).finally(() => setBusy(null));
  };
  const save = (patch: DraftPatch) => run("save", () => updateDraft(space, draftId, patch), "Couldn’t save the change");
  const dirty = subject !== d.subject || body !== d.body;
  const flush = async () => {
    if (!dirty) return d;
    const saved = await updateDraft(space, draftId, { subject, body });
    setD(saved);
    return saved;
  };
  const addRecipients = (field: "to" | "cc" | "bcc", text: string) => {
    const add = splitList(text).filter((a) => !d[field].includes(a));
    if (add.length) void save({ [field]: [...d[field], ...add] });
  };
  /** A recipient as a token: the name from People, else the address marked as someone Phaethon doesn't know. */
  const tokenFor = (field: "to" | "cc" | "bcc", a: string) => {
    const p = names.get(a.toLowerCase());
    const open = p && seenIn(p, space) ? () => openPerson(space, p.id) : undefined;
    return (
      <Token
        key={a}
        text={p?.name ?? a}
        detail={p ? a : "not in People"}
        warn={!p}
        onOpen={open}
        onRemove={editable ? () => void save({ [field]: d[field].filter((x) => x !== a) }) : undefined}
      />
    );
  };
  const send = () =>
    run(
      "send",
      async () => {
        const reviewed = await flush();
        return sendDraft(space, draftId, reviewed.updated);
      },
      "Couldn’t send it",
    );
  const pause = () => run("pause", () => updateDraft(space, draftId, {}), "Couldn’t pause the send");

  const total = d.sendAt !== undefined ? Math.max(1, d.sendAt - d.updated) : 1;
  const app = d.account.split(":")[0] as MailApp;
  const gmail = app === "google-mail";
  const cloud = gmail || d.account.startsWith("graph:");
  const acceptanceProvider = gmail ? "Gmail" : "Microsoft";
  const status =
    d.status === "scheduled"
      ? `Sending in ${mmss(left)}`
      : d.status === "sending"
        ? "Sending…"
        : d.status === "sent"
          ? d.acceptedByProvider ? `Accepted by ${acceptanceProvider}` : `Sent ${d.sentAt ? clock.format(d.sentAt) : ""}`
          : d.status === "failed"
            ? "Not sent"
            : d.status === "uncertain"
              ? "Send outcome unknown"
            : d.status === "opened"
              ? cloud ? "Saved to mailbox drafts" : "Opened in Mail"
              : d.status === "discarded"
                ? "Discarded"
                : intent === "send" || d.intent === "send"
                  ? "Ready to send"
                  : "Draft";
  const account = accounts.find((a) => a.key === d.account);
  const fromAddress = /<([^>]+)>/.exec(d.sender)?.[1] ?? d.sender;
  // An account that can't send offers its other way out (mailbox drafts, the mail app) as the main button instead of a dead Send.
  const canSend = account?.canSend !== false && (!cloud || account?.canSend === true);

  if (d.status === "discarded") {
    return (
      <div className="my-1 flex min-h-8 items-center gap-3 text-muted-foreground text-sm">
        <Icon icon={icons.mail} className="ml-0.5 size-4" />
        <span className="shrink-0">Discarded email</span>
        <span className="min-w-0 truncate text-foreground">{d.subject || "(no subject)"}</span>
      </div>
    );
  }

  return (
    <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ type: "spring", stiffness: 460, damping: 36 }} className="my-3">
      <Surface className="gap-0 p-0" data-slot="mail-draft" data-status={d.status} role="group" aria-label={`Email: ${d.subject || "no subject"}`}>
        <span className="sr-only" aria-live="polite">
          {announce}
        </span>
        {/* Where it belongs: status, the space, and the account it goes from. */}
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {d.status === "scheduled" ? (
              <Countdown left={left} total={total} />
            ) : d.status === "sending" ? (
              <Spinner size="sm" className="text-muted-foreground" />
            ) : (
              // The account's own mark is on the right, beside its address; here, only what state it's in.
              <Icon icon={d.status === "sent" ? icons.done : d.status === "failed" ? icons.failed : d.status === "uncertain" ? icons.warning : icons.mail} className={cn("size-4 shrink-0", d.status === "sent" ? "text-success-foreground" : d.status === "failed" ? "text-destructive-foreground" : d.status === "uncertain" ? "text-warning-foreground" : "text-muted-foreground")} />
            )}
            <span className={cn("shrink-0 font-medium text-sm", d.status === "sent" ? "text-success-foreground" : d.status === "failed" ? "text-destructive-foreground" : d.status === "uncertain" ? "text-warning-foreground" : d.status === "scheduled" ? "text-primary" : "text-foreground")} data-slot="draft-status">
              {d.status === "scheduled" ? <LiveFigures text={status} /> : status}
            </span>
            {spaceName ? (
              <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground text-xs" title="This email uses this space’s mail accounts only">
                <SpaceAvatar hue={spaceName.hue} />
                <span className="truncate">{spaceName.name}</span>
              </span>
            ) : null}
          </div>
          {editable && accounts.length > 1 ? (
            <Menu>
              <MenuTrigger render={<Button size="xs" variant="ghost-muted" className="-me-1.5 min-w-0 gap-1.5" aria-label={`From ${d.sender}. Change account`} />}>
                <MailMark provider={d.provider} className="size-4" />
                <span className="min-w-0 truncate">{fromAddress}</span>
                <Icon icon={icons.chevronsUpDown} />
              </MenuTrigger>
              <MenuPopup align="end" className="w-64">
                {accounts.map((a) => (
                  <MenuItem key={a.key} onClick={() => void save({ account: a.key })}>
                    <MailMark provider={a.provider} className="size-4" />
                    <span className="min-w-0 flex-1 truncate">{a.emails[0]}</span>
                    {a.key === d.account ? <Icon icon={icons.check} /> : null}
                  </MenuItem>
                ))}
              </MenuPopup>
            </Menu>
          ) : (
            <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground text-xs" title={`${d.accountName} via ${appLabel(app)}`}>
              <MailMark provider={d.provider} className="size-4" />
              <span className="truncate">{fromAddress}</span>
            </span>
          )}
        </div>

        <Line
          label="To"
          htmlFor={`to-${draftId}`}
          end={
            editable && (!showCc || !showBcc) ? (
              <>
                {!showCc ? (
                  <button type="button" onClick={() => setShowCc(true)} className="flex h-6 items-center rounded-md px-1.5 text-muted-foreground text-xs hover:bg-accent hover:text-foreground">
                    Cc
                  </button>
                ) : null}
                {!showBcc ? (
                  <button type="button" onClick={() => setShowBcc(true)} className="flex h-6 items-center rounded-md px-1.5 text-muted-foreground text-xs hover:bg-accent hover:text-foreground">
                    Bcc
                  </button>
                ) : null}
              </>
            ) : undefined
          }
        >
          {d.to.map((a) => tokenFor("to", a))}
          {(d.missing ?? []).map((n) => (
            <Token key={`missing:${n}`} text={n} detail="add their address" warn />
          ))}
          {editable ? <AddRecipient id={`to-${draftId}`} label="Add a recipient" placeholder={d.missing?.length ? "Type their address" : d.to.length ? "" : "Name or address"} onAdd={(t) => addRecipients("to", t)} onBackspace={d.to.length ? () => void save({ to: d.to.slice(0, -1) }) : undefined} /> : null}
        </Line>
        {showCc ? (
          <Line label="Cc" htmlFor={`cc-${draftId}`}>
            {d.cc.map((a) => tokenFor("cc", a))}
            {editable ? <AddRecipient id={`cc-${draftId}`} label="Add a Cc recipient" onAdd={(t) => addRecipients("cc", t)} onBackspace={d.cc.length ? () => void save({ cc: d.cc.slice(0, -1) }) : undefined} /> : null}
          </Line>
        ) : null}
        {showBcc ? (
          <Line label="Bcc" htmlFor={`bcc-${draftId}`}>
            {d.bcc.map((a) => tokenFor("bcc", a))}
            {editable ? <AddRecipient id={`bcc-${draftId}`} label="Add a Bcc recipient" onAdd={(t) => addRecipients("bcc", t)} onBackspace={d.bcc.length ? () => void save({ bcc: d.bcc.slice(0, -1) }) : undefined} /> : null}
          </Line>
        ) : null}
        {/* The subject reads as the email's title, with no label of its own. */}
        <Line>
          {editable ? (
            <Input
              id={`subject-${draftId}`}
              unstyled
              nativeInput
              value={subject}
              placeholder="Subject"
              aria-label="Subject"
              onFocus={() => (editingRef.current = true)}
              onChange={(e) => setSubject(e.target.value)}
              onBlur={() => {
                editingRef.current = false;
                if (subject !== d.subject) void save({ subject });
              }}
              className={cn(inlineField, "flex-1 font-medium")}
            />
          ) : (
            <span className="min-w-0 py-1 font-medium text-sm leading-5 wrap-anywhere">{d.subject || "(no subject)"}</span>
          )}
        </Line>
        <div className="flex flex-col gap-3 border-t px-4 py-3" data-slot="draft-body">
          {editable ? (
            <Textarea
              unstyled
              value={body}
              aria-label="Message"
              onFocus={() => (editingRef.current = true)}
              onChange={(e) => setBody(e.target.value)}
              onBlur={() => {
                editingRef.current = false;
                if (body !== d.body) void save({ body });
              }}
              className="block w-full text-sm leading-relaxed [&_textarea]:max-h-none [&_textarea]:min-h-24 [&_textarea]:resize-none [&_textarea]:bg-transparent [&_textarea]:p-0"
            />
          ) : (
            <p className="text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere">{d.body}</p>
          )}
          <DraftFiles space={space} files={d.attachments ?? []} busy={!!busy} onRemove={editable ? (path) => void save({ attachments: d.attachments!.filter((x) => x.path !== path).map((x) => x.path) }) : undefined} />
        </div>

        {d.review && editable ? (
          <div className="flex flex-col gap-1 border-t px-4 py-2.5 text-xs" data-slot="draft-review">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="rounded-full bg-info/8 px-2 py-0.5 font-medium text-info-foreground">{d.review.tone || "Reviewed"}</span>
              <span className="min-w-0 text-muted-foreground">{d.review.summary}</span>
            </div>
            {d.review.issues.length ? (
              d.review.issues.map((i) => (
                <p key={i} className="flex items-start gap-1.5 text-warning-foreground">
                  <Icon icon={icons.warning} className="mt-0.5 size-3.5 shrink-0" />
                  {i}
                </p>
              ))
            ) : (
              <p className="flex items-center gap-1.5 text-success-foreground">
                <Icon icon={icons.check} className="size-3.5" />
                Ready to send.
              </p>
            )}
          </div>
        ) : null}
        {(d.note && (d.status === "draft" || d.status === "sent")) || ((d.status === "failed" || d.status === "uncertain") && d.error) ? (
          <p className={cn("border-t px-4 py-2 text-xs", d.status === "failed" ? "text-destructive-foreground" : "text-muted-foreground")}>{d.error ?? d.note}</p>
        ) : null}

        <ActionBar>
          {d.status === "scheduled" ? (
            <>
              <Button size="sm" pending={busy === "stop"} onClick={() => void run("stop", () => stopDraft(space, draftId), "Couldn’t stop it")}>
                <Icon icon={icons.stop} />
                Stop
              </Button>
              <Button size="sm" variant="outline" pending={busy === "pause"} onClick={() => void pause()}>
                <Icon icon={icons.edit} />
                Edit
              </Button>
              <Button size="sm" variant="ghost" pending={busy === "now"} onClick={() => void run("now", () => sendDraft(space, draftId, d.updated, true), "Couldn’t send it")}>
                Send now
              </Button>
            </>
          ) : editable ? (
            <>
              {canSend ? (
                <Button size="sm" pending={busy === "send"} disabled={!d.to.length || !!busy} onClick={() => void send()} aria-label={d.to.length ? `Send to ${d.to.map((a) => names.get(a.toLowerCase())?.name ?? a).join(", ")}` : "Send (add a recipient first)"}>
                  <Icon icon={icons.mailSend} />
                  {d.status === "failed" ? "Try again" : "Send"}
                </Button>
              ) : null}
              {account?.canOpen !== false && (!cloud || account?.canOpen === true) ? (
                <Button size="sm" variant={canSend ? "ghost" : "default"} pending={busy === "open"} onClick={() => void run("open", async () => (await flush(), openDraft(space, draftId)), "Couldn’t hand the draft to the provider")}>
                  {cloud ? "Save to mailbox drafts" : "Open in Mail"}
                </Button>
              ) : null}
              {account?.canSend === false && <Button size="sm" variant="link" onClick={() => openSettings("mail", { brand: app })}>Allow sending in Settings</Button>}
              {custom === null ? (
                <Menu>
                  <MenuTrigger render={<Button size="sm" variant="ghost-muted" pending={busy === "review" || busy === "tone"} />}>
                    Review &amp; tone
                    <Icon icon={icons.chevronDown} />
                  </MenuTrigger>
                  <MenuPopup align="start" className="w-48">
                    <MenuItem onClick={() => void run("review", async () => (await flush(), reviewDraft(space, draftId)), "Couldn’t review it")}>
                      <Icon icon={icons.view} />
                      Review it
                    </MenuItem>
                    <MenuSeparator />
                    {TONES.map((t) => (
                      <MenuItem key={t.label} onClick={() => void run("tone", async () => (await flush(), rewriteDraft(space, draftId, t.ask)), "Couldn’t rewrite it")}>
                        {t.label}
                      </MenuItem>
                    ))}
                    <MenuItem onClick={() => setCustom("")}>Something else…</MenuItem>
                  </MenuPopup>
                </Menu>
              ) : (
                <form
                  className="flex min-w-48 flex-1 items-center gap-1.5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const ask = custom.trim();
                    setCustom(null);
                    if (ask) void run("tone", async () => (await flush(), rewriteDraft(space, draftId, ask)), "Couldn’t rewrite it");
                  }}
                >
                  <Input size="compact" autoFocus placeholder="How should it change?" value={custom} onChange={(e) => setCustom(e.target.value)} aria-label="How should it change?" onKeyDown={(e) => e.key === "Escape" && setCustom(null)} />
                  <Button size="xs" type="submit" variant="outline">
                    Rewrite
                  </Button>
                </form>
              )}
              <span className="ms-auto flex items-center gap-0.5">
                <AttachButton disabled={!!busy} onFiles={(files) => run("save", () => attachToDraft(space, draftId, files), "Couldn’t attach it")} />
                <Button size="icon-sm" variant="ghost-destructive" aria-label="Discard this email" pending={busy === "discard"} onClick={() => void run("discard", () => discardDraft(space, draftId), "Couldn’t discard it")}>
                  <Icon icon={icons.delete} />
                </Button>
              </span>
            </>
          ) : d.status === "sent" ? (
            <span className="text-muted-foreground text-xs">Sent from {fromAddress} via {appLabel(app)}</span>
          ) : d.status === "uncertain" ? (
            // Nothing can be sent again from here; a copy is what composing it again needs once Sent has been checked.
            <Button size="sm" variant="ghost" onClick={() => void copyText(`Subject: ${d.subject}\n\n${d.body}`, "Email copied")}>
              <Icon icon={icons.copy} />
              Copy email
            </Button>
          ) : d.status === "sending" ? (
            <span className="text-muted-foreground text-xs">Sending…</span>
          ) : null}
          {account === undefined && accounts.length === 0 && editable ? (
            <Button size="sm" variant="link" className="ml-1" onClick={() => openSettings("mail")}>
              Mail settings
            </Button>
          ) : null}
        </ActionBar>
      </Surface>
    </motion.div>
  );
}

/** The field at the end of a line of recipients: Enter, a comma or leaving it adds what was typed; Backspace in it, empty, takes the last one off. */
function AddRecipient({ id, label, placeholder = "", onAdd, onBackspace }: { id: string; label: string; placeholder?: string; onAdd: (text: string) => void; onBackspace?: () => void }) {
  // Beside recipients it takes only the room left on their last line (none needed until it's focused), so it never adds an empty line (its gap goes too); alone, it shows its hint.
  const [value, setValue] = useState("");
  const add = () => {
    if (!value.trim()) return;
    onAdd(value);
    setValue("");
  };
  return (
    <Input
      id={id}
      unstyled
      nativeInput
      value={value}
      placeholder={placeholder}
      aria-label={label}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        if ((e.key === "Enter" || e.key === "," || e.key === "Tab") && value.trim()) {
          e.preventDefault();
          add();
        } else if (e.key === "Backspace" && !value) onBackspace?.();
      }}
      onBlur={add}
      className={cn(inlineField, "flex-1", placeholder ? "min-w-32" : "-ms-1 w-0 focus-within:ms-0 focus-within:min-w-24")}
    />
  );
}

/** Reads a block leniently for the fallback card. */
function readLoose(code: string): { to: string[]; subject: string; body: string } | null {
  try {
    const o = JSON.parse(code) as Record<string, unknown>;
    const to = Array.isArray(o.to) ? o.to.filter((x): x is string => typeof x === "string") : typeof o.to === "string" ? [o.to] : [];
    return { to, subject: typeof o.subject === "string" ? o.subject : "", body: typeof o.body === "string" ? o.body : "" };
  } catch {
    return null;
  }
}

/** A `phaethon-email` block: the email card once the block is whole; until a space has mail, the email to copy and a way to set mail up. */
export function EmailBlock({ code, space, streaming }: { code: string; space: string; streaming: boolean }) {
  const thread = useOpenThread(space);
  const openSettings = useNav((s) => s.openSettings);
  const blockKey = ["mail:block", space, code] as const;
  const [draft, setDraft] = useState<Draft | null>(() => getQueryData<Draft>(blockKey) ?? null);
  const [error, setError] = useState<string | null>(null);
  const asked = useRef<string | null>(null);
  const loose = readLoose(code);

  useEffect(() => {
    if (streaming || asked.current === code) return;
    asked.current = code;
    fetchQuery(blockKey, () => draftForBlock(space, code, thread)).then(setDraft, (e) => setError(errorText(e)));
  }, [streaming, code, space, thread]);

  if (streaming || (!draft && !error)) {
    return (
      <Surface variant="well" className="my-3 flex-row items-center gap-2.5 px-4 py-3 text-muted-foreground text-sm" aria-busy="true">
        <Spinner size="sm" />
        {streaming ? "Writing an email…" : "Getting the email ready…"}
      </Surface>
    );
  }
  if (draft) return <EmailCard space={space} initial={draft} />;
  return (
    <Surface className="my-3 gap-0 p-0" data-slot="mail-draft" data-status="unavailable">
      <div className="flex items-center gap-2 px-4 py-2.5">
        <Icon icon={icons.mail} className="size-4 text-muted-foreground" />
        <span className="font-medium text-sm">Email</span>
        <span className="min-w-0 truncate text-muted-foreground text-xs">{error}</span>
      </div>
      {loose ? (
        <>
          {loose.to.length ? (
            <Line label="To">
              <span className="min-w-0 text-sm">{loose.to.join(", ")}</span>
            </Line>
          ) : null}
          <Line label="Subject">
            <span className="min-w-0 font-medium text-sm">{loose.subject || "(no subject)"}</span>
          </Line>
          <p className="border-t px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere">{loose.body}</p>
        </>
      ) : (
        <pre className="border-t px-4 py-3 text-xs whitespace-pre-wrap">{code}</pre>
      )}
      <ActionBar>
        <Button size="sm" onClick={() => openSettings("mail")}>
          <Icon icon={icons.mail} />
          Set up mail
        </Button>
        <Button size="sm" variant="ghost" onClick={() => void copyText(loose ? `Subject: ${loose.subject}\n\n${loose.body}` : code, "Email copied")}>
          <Icon icon={icons.copy} />
          Copy
        </Button>
      </ActionBar>
    </Surface>
  );
}
