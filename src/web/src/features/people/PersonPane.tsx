import { useMemo, useState } from "react";
import { useNav } from "@/app/store";
import { cleanMessage, SurfaceError } from "@/components/errors";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { toast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { useDelayed } from "@/hooks/use-delayed";
import { type Interaction, type PersonConversation, type PersonView, viewPerson } from "@/features/life/api";
import { formatHandle } from "@/features/life/messages-api";
import { Avatar, shortDate } from "@/features/settings/life/shared";
import { useQuery } from "@/lib/query";
import { cn } from "@/lib/utils";
import { CHANNEL, subtitle } from "./labels";
import { MENTION_EVENT, type MentionDetail } from "./mentions";

/**
 * A person from People, beside the page: who they are to the user, how to
 * reach them, notes, the Messages conversations they're in, and everything
 * that has passed between them, newest first. Opened from their name on an
 * email or a text, or from an @mention. Read-only; "Edit in People" opens
 * their card in Settings. Shows only what the space may see.
 */

const HISTORY_PAGE = 25;

export const personKey = (space: string, id: string) => ["people:view", id, space] as const;

/** The person a tab shows, shared with their pane. */
export function usePersonView(space: string, id: string) {
  return useQuery<PersonView>(personKey(space, id), () => viewPerson(id, space));
}

export function PersonPane({ space, id, active }: { space: string; id: string; active: boolean }) {
  const q = usePersonView(space, id);
  const view = useNav((s) => s.view);
  const openSettings = useNav((s) => s.openSettings);
  const skeleton = useDelayed(q.loading);
  const p = q.data?.person;
  const name = p?.name ?? "Person";

  const mention = () => {
    if (!p) return;
    window.dispatchEvent(new CustomEvent<MentionDetail>(MENTION_EVENT, { detail: { space, name: p.name, id: p.id } }));
  };

  return (
    <section hidden={!active} aria-label={name} className="flex min-h-0 flex-1 flex-col" data-slot="person-pane" data-person={id}>
      <div className="page-scroll min-h-0 flex-1 overflow-x-hidden">
        {q.error ? (
          <div className="p-3">
            <SurfaceError title="Couldn’t show this person" message={cleanMessage(q.error)} onRetry={() => void q.reload()} />
          </div>
        ) : !q.data ? (
          skeleton ? <PersonSkeleton /> : null
        ) : (
          <PersonBody
            data={q.data}
            actions={
              <>
                {view === "chat" ? (
                  <Button size="xs" variant="outline" onClick={mention}>
                    <Icon icon={icons.chat} />
                    Mention in chat
                  </Button>
                ) : null}
                <Button size="xs" variant="outline" onClick={() => p && openSettings("people", { person: p.id })}>
                  <Icon icon={icons.edit} />
                  Edit in People
                </Button>
              </>
            }
          />
        )}
      </div>
    </section>
  );
}

function PersonSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading" className="flex flex-col gap-4 px-5 pt-5">
      <div className="flex items-center gap-3.5">
        <span className="size-12 animate-skeleton rounded-full" />
        <span className="flex flex-1 flex-col gap-2">
          <span className="h-4 w-1/2 animate-skeleton rounded" />
          <span className="h-3 w-1/3 animate-skeleton rounded" />
        </span>
      </div>
      <span className="h-20 animate-skeleton rounded-lg" />
      <span className="h-32 animate-skeleton rounded-lg" />
    </div>
  );
}

function Section({ title, count, children }: { title: string; count?: number; children: React.ReactNode }) {
  return (
    <section className="flex flex-col pt-4" aria-label={title}>
      <h3 className="flex items-baseline gap-1.5 px-5 pb-1.5 type-label">
        {title}
        {count ? <span className="tabular-nums">{count}</span> : null}
      </h3>
      {children}
    </section>
  );
}

function copy(text: string, what: string) {
  navigator.clipboard.writeText(text).then(
    () => toast.success(`${what} copied`),
    () => toast.error(`Couldn’t copy the ${what.toLowerCase()}`, "The clipboard isn’t available right now. Try again."),
  );
}

/** A way to reach them: the value, selectable, and a copy button that shows on hover. */
function ContactRow({ icon, value, what, href }: { icon: React.ComponentProps<typeof Icon>["icon"]; value: string; what: string; href?: string }) {
  return (
    <div className="group/contact flex min-h-8 items-center gap-2.5 px-5">
      <Icon icon={icon} className="size-4 shrink-0 text-subtle-foreground" aria-label={what} />
      {href ? (
        <a href={href} target="_blank" rel="noreferrer noopener" className="min-w-0 flex-1 truncate text-primary text-sm underline-offset-2 hover:underline">
          {value}
        </a>
      ) : (
        <span className="min-w-0 flex-1 truncate select-text text-sm">{value}</span>
      )}
      <Button
        size="icon-xs"
        variant="ghost-muted"
        aria-label={`Copy ${value}`}
        className="opacity-0 transition-opacity group-hover/contact:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
        onClick={() => copy(href ?? value, what)}
      >
        <Icon icon={icons.copy} />
      </Button>
    </div>
  );
}

function PersonBody({ data, actions }: { data: PersonView; actions: React.ReactNode }) {
  const { person: p, conversations } = data;
  const sub = subtitle(p);
  const sorted = useMemo(() => [...p.interactions].sort((a, b) => b.at - a.at), [p.interactions]);
  const first = sorted.at(-1)?.at;
  const contacts = p.emails.length + p.phones.length + p.links.length;
  return (
    <div className="flex flex-col pb-6" data-slot="person-body">
      <header className="flex items-center gap-3.5 px-5 pt-5">
        <Avatar name={p.name} className="size-12 text-base" />
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 className="truncate type-title">{p.name}</h2>
          {sub ? <p className="text-muted-foreground text-sm">{sub}</p> : null}
          {p.aliases.length ? <p className="type-meta">Also {p.aliases.join(", ")}</p> : null}
        </div>
      </header>
      <div className="flex flex-wrap gap-1.5 px-5 pt-3.5">{actions}</div>
      {sorted.length ? (
        <p className="px-5 pt-3 type-meta" data-slot="person-summary">
          {sorted.length === 1 ? "1 interaction" : `${sorted.length} interactions`} · last {shortDate(sorted[0]!.at)}
          {first && sorted.length > 1 ? ` · since ${shortDate(first)}` : ""}
        </p>
      ) : null}

      {contacts ? (
        <Section title="Contact">
          {p.emails.map((e) => (
            <ContactRow key={e} icon={icons.mail} value={e} what="Email" />
          ))}
          {p.phones.map((n) => (
            <ContactRow key={n} icon={icons.message} value={formatHandle(n)} what="Phone" />
          ))}
          {p.links.map((l) => (
            <ContactRow key={l.url} icon={icons.external} value={l.label || l.url} what="Link" href={l.url} />
          ))}
        </Section>
      ) : null}

      {p.notes.length ? (
        <Section title="Notes">
          <ul className="flex flex-col gap-1.5 px-5">
            {p.notes.map((n, i) => (
              <li key={i} className="flex gap-2 text-sm [overflow-wrap:anywhere]">
                <span aria-hidden className="mt-2 size-1 shrink-0 rounded-full bg-subtle-foreground" />
                {n}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      {conversations.length ? (
        <Section title="Messages" count={conversations.length}>
          {conversations.map((c) => (
            <ConversationRow key={c.ref} c={c} />
          ))}
        </Section>
      ) : null}

      <Section title="History" count={sorted.length || undefined}>
        <History list={sorted} />
      </Section>
    </div>
  );
}

function ConversationRow({ c }: { c: PersonConversation }) {
  return (
    <div className="flex min-h-9 items-center gap-2.5 px-5" data-slot="person-conversation">
      <Icon icon={c.group ? icons.group : icons.message} className="size-4 shrink-0 text-subtle-foreground" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm">{c.group ? c.name : "One to one"}</span>
        <span className="type-meta">
          {c.service}
          {c.group ? ` · ${c.members} people` : ""}
        </span>
      </span>
      {c.last ? <span className="shrink-0 type-meta">{shortDate(c.last)}</span> : null}
    </div>
  );
}

const monthOf = (ms: number) => new Date(ms).toLocaleDateString(undefined, { month: "long", year: "numeric" });

/** What has passed between you, newest first, under a heading per month; a chat opens where it happened. */
function History({ list }: { list: Interaction[] }) {
  const openThread = useNav((s) => s.openThread);
  const [limit, setLimit] = useState(HISTORY_PAGE);
  if (!list.length) return <p className="px-5 text-muted-foreground text-sm">Nothing yet. Mail, chats and texts with them show up here.</p>;
  const shown = list.slice(0, limit);
  return (
    <ol className="flex flex-col" data-slot="person-history">
      {shown.map((i, n) => {
        const c = CHANNEL[i.channel];
        const thread = i.ref && "thread" in i.ref ? i.ref : undefined;
        const month = monthOf(i.at);
        const newMonth = n === 0 || monthOf(shown[n - 1]!.at) !== month;
        const last = n === shown.length - 1 || monthOf(shown[n + 1]!.at) !== month;
        return (
          <li key={`${i.at}-${n}`} className="flex flex-col">
            {newMonth ? <p className={cn("px-5 pb-1 type-meta", n > 0 && "pt-3")}>{month}</p> : null}
            <div className="relative flex gap-3 px-5 py-1.5">
              {/* The thread between one month's entries. */}
              {!last ? <span aria-hidden className="absolute top-8 bottom-0 left-8 w-px bg-border" /> : null}
              <span className="z-0 flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
                <Icon icon={c.icon} className="size-3.5" />
              </span>
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <p className="text-sm [overflow-wrap:anywhere]">{i.summary}</p>
                <p className="flex flex-wrap items-center gap-x-2 type-meta">
                  <span>{[c.label, i.direction ? (i.direction === "in" ? "From them" : "To them") : "", shortDate(i.at)].filter(Boolean).join(" · ")}</span>
                  {thread ? (
                    <button type="button" className="rounded-sm text-primary underline-offset-2 hover:underline" onClick={() => void openThread(thread.space, thread.thread)}>
                      Open chat
                    </button>
                  ) : null}
                </p>
              </div>
            </div>
          </li>
        );
      })}
      {list.length > limit ? (
        <li className="px-4 pt-1">
          <Button variant="ghost-muted" size="xs" shape="rect" onClick={() => setLimit((n) => n + HISTORY_PAGE * 2)}>
            Show {list.length - limit} more
          </Button>
        </li>
      ) : null}
    </ol>
  );
}
