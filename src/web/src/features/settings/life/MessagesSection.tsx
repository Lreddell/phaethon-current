import { useMemo, useState } from "react";
import { cleanMessage } from "@/components/errors";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { SkeletonRows } from "@/components/skeletons";
import { toast } from "@/components/toast";
import { Truncate } from "@/components/truncate";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { relativeTime } from "@/lib/platform";
import { cn } from "@/lib/utils";
import { addPersonFromChat, formatHandle, messagesSettings, openFullDiskAccess, setConversationSpaces, setMessagesSettings, type Conversation, type MessagesView, type Who } from "@/features/life/messages-api";
import { EmptyRow, Loader, Row, SettingsGroup, Status, SwitchRow, useLoad, type Loaded } from "../ui";
import { Avatar, SmallSelect, SpacesPicker, useSpaceList, type SpaceLite } from "./shared";

/**
 * Settings › Messages: reading the Messages app on this Mac, which
 * conversations each space may use, and how texts are sent.
 *
 * A conversation is usable only where it is verified: the person picks the
 * spaces for each one here, seeing who is in it as Phaethon knows them (in
 * People, in Contacts, or an unknown number). Nothing else in Messages is
 * ever read by an agent.
 */

const delayLabel = (s: number) => (s < 60 ? `${s} s` : `${s / 60} min`);
const SEARCH_FROM = 8;
const SHOWN = 60;

/** A member as Phaethon knows them, as a word and a mark. */
function Known({ who }: { who: Who }) {
  if (who.source === "people")
    return (
      <span className="inline-flex min-w-0 items-center gap-1">
        <Icon icon={icons.verified} className="size-3.5 shrink-0 text-primary" aria-label="In People" />
        <span className="truncate">{who.name}</span>
      </span>
    );
  if (who.source === "contacts")
    return (
      <span className="inline-flex min-w-0 items-center gap-1">
        <Icon icon={icons.verified} className="size-3.5 shrink-0 text-subtle-foreground" aria-label="In Contacts" />
        <span className="truncate">{who.name}</span>
      </span>
    );
  return (
    <span className="inline-flex min-w-0 items-center gap-1 text-warning-foreground">
      <Icon icon={icons.warning} className="size-3.5 shrink-0" aria-label="Unknown number" />
      <span className="truncate">{who.name}</span>
    </span>
  );
}

/** A member inline in running text, so the line truncates once at its end. */
function KnownInline({ who }: { who: Who }) {
  const unknown = who.source === "unknown";
  return (
    <span className={cn(unknown && "text-warning-foreground")}>
      <Icon
        icon={unknown ? icons.warning : icons.verified}
        className={cn("me-0.5 inline size-3 align-[-2px]", who.source === "people" ? "text-primary" : who.source === "contacts" ? "text-subtle-foreground" : "")}
        aria-label={unknown ? "Unknown number" : who.source === "people" ? "In People" : "In Contacts"}
      />
      {who.name}
    </span>
  );
}

/** "Just now", "3 h ago" and "Yesterday" read on in a sentence; a date keeps its capital. */
const lastSaid = (ms: number) => {
  const r = relativeTime(ms);
  return /\d/.test(r[0] ?? "") || /^[A-Z][a-z]{2,} \d/.test(r) ? r : r.toLowerCase();
};

const sourceWord = (w: Who) => (w.source === "people" ? "In People" : w.source === "contacts" ? "In Contacts" : "Not in your contacts");

function ConversationRow({ c, spaces, onAssign, onAdded }: { c: Conversation; spaces: SpaceLite[]; onAssign: (next: string[]) => void; onAdded: () => Promise<void> }) {
  const [adding, setAdding] = useState(false);
  const one = !c.group ? c.members[0] : undefined;
  const add = async () => {
    setAdding(true);
    try {
      const p = await addPersonFromChat(c.guid);
      await onAdded();
      toast.success(`Added ${p.name} to People`);
    } catch (e) {
      toast.error("Couldn’t add them to People", cleanMessage(e));
    } finally {
      setAdding(false);
    }
  };
  const unknown = c.members.filter((m) => m.source === "unknown").length;
  return (
    <div className="flex min-h-14 items-center gap-3 py-2 ps-3 pe-2" data-slot="messages-conversation" data-chat={c.ref}>
      {c.group || one?.source === "unknown" ? (
        <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <Icon icon={c.group ? icons.group : icons.person} className="size-4" />
        </span>
      ) : (
        <Avatar name={c.name} className="size-8 text-2xs" />
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-1.5 text-sm">
          {one ? <Known who={one} /> : <Truncate>{c.name}</Truncate>}
          {c.unread ? <span className="shrink-0 rounded-full bg-primary/10 px-1.5 text-2xs text-primary tabular-nums">{c.unread} unread</span> : null}
        </span>
        <span className="flex min-w-0 items-center gap-1 text-muted-foreground text-xs">
          {one ? (
            <span className="min-w-0 truncate">
              {one.source === "unknown" ? "Not in your contacts" : `${formatHandle(one.handle)} · ${sourceWord(one)}`}
            </span>
          ) : (
            <span className="block min-w-0 truncate" title={c.members.map((m) => `${m.name} (${sourceWord(m)})`).join(", ")}>
              {c.members.length} people:{" "}
              {c.members.map((m, i) => (
                <span key={m.handle}>
                  {i ? ", " : null}
                  <KnownInline who={m} />
                </span>
              ))}
            </span>
          )}
        </span>
        <span className="text-subtle-foreground text-xs">
          {c.last ? `Last message ${lastSaid(c.last)}` : "No messages"}
          {c.group && unknown ? ` · ${unknown} not in your contacts` : ""}
        </span>
      </div>
      {one && one.source === "contacts" ? (
        <Button size="xs" variant="ghost" pending={adding} onClick={() => void add()} aria-label={`Add ${one.name} to People`}>
          <Icon icon={icons.add} />
          People
        </Button>
      ) : null}
      <SpacesPicker value={c.spaces} spaces={spaces} empty="Verify for a space" label={`Spaces that may use the conversation with ${c.name}`} onChange={onAssign} />
    </div>
  );
}

function ConversationsGroup({ view, state, spaces }: { view: MessagesView; state: Loaded<MessagesView>; spaces: SpaceLite[] }) {
  const [query, setQuery] = useState("");
  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    const digits = q.replace(/\D/g, "");
    return view.conversations
      .filter((c) => !q || c.name.toLowerCase().includes(q) || c.members.some((m) => m.name.toLowerCase().includes(q) || (digits.length >= 3 && m.handle.replace(/\D/g, "").includes(digits))))
      .sort((a, b) => Number(b.spaces.length > 0) - Number(a.spaces.length > 0) || b.last - a.last);
  }, [view.conversations, query]);
  const assign = async (c: Conversation, next: string[]) => {
    const before = state.data;
    if (!before) return;
    state.setData({ ...before, conversations: before.conversations.map((x) => (x.guid === c.guid ? { ...x, spaces: next } : x)) });
    try {
      await setConversationSpaces(c.guid, next);
    } catch (e) {
      state.setData(before);
      toast.error("Couldn’t change who may use that conversation", cleanMessage(e));
    }
  };
  const verified = view.conversations.filter((c) => c.spaces.length).length;
  return (
    <SettingsGroup
      label="Conversations"
      action={verified ? <span className="text-muted-foreground text-xs tabular-nums">{verified} verified</span> : null}
      note="A space’s agents can read and text only the conversations verified for it. Each person shows as Phaethon knows them: in People, in Contacts, or not in your contacts."
    >
      {view.error ? (
        <EmptyRow>{view.error}</EmptyRow>
      ) : view.conversations.length === 0 ? (
        <EmptyRow>No conversations in Messages yet.</EmptyRow>
      ) : (
        <>
          {view.conversations.length > SEARCH_FROM ? (
            <div className="relative px-3 py-2">
              <Icon icon={icons.search} className="-translate-y-1/2 pointer-events-none absolute top-1/2 left-5.5 z-10 size-3.5 text-muted-foreground" />
              <Input size="sm" type="search" value={query} placeholder="Search by name or number" aria-label="Search conversations" className="*:data-[slot=input]:ps-8" onChange={(e) => setQuery(e.target.value)} />
            </div>
          ) : null}
          <div className="max-h-[32rem] divide-y overflow-y-auto">
            {list.slice(0, SHOWN).map((c) => (
              <ConversationRow key={c.guid} c={c} spaces={spaces} onAssign={(next) => void assign(c, next)} onAdded={state.reload} />
            ))}
            {list.length === 0 ? <EmptyRow>No conversation matches “{query.trim()}”.</EmptyRow> : null}
            {list.length > SHOWN ? <p className="px-3 py-2 text-muted-foreground text-xs">{list.length - SHOWN} more; search to find them.</p> : null}
          </div>
        </>
      )}
    </SettingsGroup>
  );
}

export function MessagesSection() {
  const spaces = useSpaceList();
  const state = useLoad(messagesSettings, [], "messages:settings");
  const [pending, setPending] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const save = async (key: string, patch: Parameters<typeof setMessagesSettings>[0]) => {
    const before = state.data;
    if (!before) return;
    state.setData({ ...before, settings: { ...before.settings, ...patch } });
    setPending(key);
    try {
      await setMessagesSettings(patch);
      await state.reload();
    } catch (e) {
      state.setData(before);
      toast.error(patch.enabled ? "Couldn’t read Messages" : "Couldn’t change that", cleanMessage(e));
    } finally {
      setPending(null);
    }
  };
  const check = async () => {
    setChecking(true);
    try {
      await state.reload();
    } finally {
      setChecking(false);
    }
  };
  return (
    <>
      <SettingsGroup label="Messages">
        <Loader state={state} errorTitle="Couldn’t read the Messages settings" skeleton={<SkeletonRows count={1} className="px-3 py-2" />}>
          {(v) =>
            !v.mac ? (
              <EmptyRow>Messages can only be read on a Mac.</EmptyRow>
            ) : (
              <SwitchRow
                label="Read Messages on this Mac"
                description={
                  v.status.ok ? (
                    v.settings.enabled ? (
                      <Status tone="ready">Reading the Messages app</Status>
                    ) : (
                      "Agents see only the conversations you verify for a space."
                    )
                  ) : (
                    <Status tone="warning" className="whitespace-normal">
                      {v.status.fullDiskAccess ? "Phaethon needs Full Disk Access to read Messages." : v.status.reason}
                    </Status>
                  )
                }
                checked={v.settings.enabled && v.status.ok}
                disabled={!v.status.ok}
                pending={pending === "enabled"}
                onCheckedChange={(on) => void save("enabled", { enabled: on })}
                below={
                  !v.status.ok && v.status.fullDiskAccess ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button size="xs" variant="outline" onClick={() => void openFullDiskAccess().catch((e) => toast.error("Couldn’t open System Settings", cleanMessage(e)))}>
                        <Icon icon={icons.privacy} />
                        Open Full Disk Access
                      </Button>
                      <Button size="xs" variant="ghost" pending={checking} onClick={() => void check()}>
                        Check again
                      </Button>
                      <span className="text-muted-foreground text-xs">Turn it on for Phaethon, then check again.</span>
                    </div>
                  ) : undefined
                }
              />
            )
          }
        </Loader>
      </SettingsGroup>

      {state.data?.mac && state.data.status.ok && state.data.settings.enabled ? (
        <>
          <ConversationsGroup view={state.data} state={state} spaces={spaces} />

          <SettingsGroup label="Sending">
            <SwitchRow
              label="Let agents send texts"
              description={state.data.settings.allowSend ? "Each text counts down on its card first, and you can stop it." : "Agents can only write drafts."}
              checked={state.data.settings.allowSend}
              pending={pending === "allowSend"}
              onCheckedChange={(on) => void save("allowSend", { allowSend: on })}
            />
            <Row label="Countdown before sending" className={cn(!state.data.settings.allowSend && "opacity-60")}>
              <SmallSelect
                value={String(state.data.settings.sendDelaySeconds)}
                label="Countdown before sending a text"
                className="w-28"
                disabled={!state.data.settings.allowSend || pending === "sendDelaySeconds"}
                options={(state.data.delays.includes(state.data.settings.sendDelaySeconds) ? state.data.delays : [...state.data.delays, state.data.settings.sendDelaySeconds].sort((a, b) => a - b)).map((d) => ({ value: String(d), label: delayLabel(d) }))}
                onChange={(v) => void save("sendDelaySeconds", { sendDelaySeconds: Number(v) })}
              />
            </Row>
          </SettingsGroup>
        </>
      ) : null}
    </>
  );
}
