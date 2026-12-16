import { useEffect, useRef, useState } from "react";
import type { Notebook, Transcript } from "#shared/notebooks.ts";
import { useViewActive } from "@/app/Header";
import { useNav } from "@/app/store";
import { cleanMessage, EmptyState, SurfaceError } from "@/components/errors";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { SkeletonRows } from "@/components/skeletons";
import { toast } from "@/components/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "@/components/ui/menu";
import { SearchField, SearchFieldAction } from "@/components/ui/search-field";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useDelayed } from "@/hooks/use-delayed";
import { invoke } from "@/lib/core";
import { useQuery } from "@/lib/query";
import { FolderMark } from "@/features/folders/FolderControls";
import { useFiling, useItems } from "@/features/folders/folders";
import { transcriptsKey, useRecording } from "./session";

function group(day: string, now: Date) {
  // Compare calendar dates independent of DST and the user's time zone.
  const gap = (Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) - Date.parse(day)) / 86400000;
  if (gap === 0) return "Today";
  if (gap === 1) return "Yesterday";
  if (gap > 1 && gap <= 7) return "Previous 7 days";
  const date = new Date(day + "T12:00:00");
  return Number.isNaN(+date) ? day : date.toLocaleDateString(undefined, { month: "long", year: "numeric" });
}

/** A recording's length in words: "45 sec", "52 min", "1 h 5 min". */
function length(seconds: number) {
  if (seconds < 60) return `${Math.round(seconds)} sec`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  return minutes % 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes / 60} h`;
}

function TranscriptRow({ entry, space, folder, recent }: { entry: Transcript; space: string; folder?: Notebook; recent: boolean }) {
  const open = () => void useNav.getState().openFile(space, entry.path);
  const ask = () => {
    useFiling.setState((s) => ({ ask: { ...s.ask, [space]: entry.path } }));
    void useNav.getState().newChat(space, folder?.id ?? "");
  };
  const date = new Date(entry.day + "T" + entry.time);
  const stamp = Number.isNaN(+date) ? entry.day : recent
    ? date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
    : date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const detail = [stamp, entry.seconds === undefined ? "" : length(entry.seconds)].filter(Boolean).join(" · ");
  return (
    <div className="group relative flex min-w-0 items-center gap-3 py-2 pr-2 pl-3 transition-colors hover:bg-accent">
      <button type="button" aria-label={entry.title} onClick={open}
        className="absolute inset-0 cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset" />
      <Icon icon={icons.fileText} className="pointer-events-none shrink-0 text-muted-foreground @max-sm/page:hidden" />
      <span className="pointer-events-none flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate text-sm font-medium">{entry.title}</span>
          {entry.incomplete ? <Badge variant="warning" size="sm">Incomplete</Badge> : null}
        </span>
        {folder ? <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground text-xs"><FolderMark folder={folder} /><span className="truncate">{folder.name}</span></span> : null}
      </span>
      {/* The time and length give way to the row's actions on hover or focus. */}
      <span className="relative flex min-w-20 shrink-0 items-center justify-end">
        <span className="type-meta pointer-events-none group-focus-within:invisible group-hover:invisible group-has-data-popup-open:invisible">{detail}</span>
        <span className="absolute inset-y-0 right-0 flex items-center gap-0.5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 group-has-data-popup-open:opacity-100">
          <Button size="xs" variant="ghost-muted" onClick={ask}><Icon icon={icons.chat} />Ask</Button>
          <Menu>
            <MenuTrigger render={<Button size="icon-xs" variant="ghost-muted" aria-label={`Actions for ${entry.title}`} />}><Icon icon={icons.more} /></MenuTrigger>
            <MenuPopup align="end">
              <MenuItem onClick={open}><Icon icon={icons.fileText} />Open transcript</MenuItem>
              <MenuItem onClick={() => void navigator.clipboard.writeText(entry.path).then(
                () => toast.success("Copied"), () => toast.error("Couldn’t copy the path", "The clipboard isn’t available right now. Try again."),
              )}><Icon icon={icons.copy} />Copy path</MenuItem>
            </MenuPopup>
          </Menu>
        </span>
      </span>
    </div>
  );
}

export function TranscriptLibrary({ space, visible, onBack }: { space: string; visible: boolean; onBack: () => void }) {
  const active = useViewActive();
  const folders = useItems(space);
  const q = useQuery(active && visible ? transcriptsKey(space) : null, () => invoke<Transcript[]>("transcripts_list", { space }));
  const skeleton = useDelayed(q.loading);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [limit, setLimit] = useState(30);
  const writing = useRecording((s) => s.phase !== "idle" && s.info?.space === space ? s.saved : undefined);
  const byId = new Map(folders.map((f) => [f.id, f]));
  const unfiled = filter === "unfiled";
  const chosen = unfiled || filter === "all" ? undefined : byId.get(filter);
  const activeFilter = unfiled ? "unfiled" : chosen?.id ?? "all";
  const opened = useRef(false);
  useEffect(() => {
    if (!active || !visible) return;
    if (!opened.current) {
      opened.current = true;
      return;
    }
    void q.reload();
  }, [active, visible, q.reload]);
  if (!visible || !active) return null;
  const query = search.trim().toLowerCase();
  const all = (q.data ?? []).filter((t) => t.path !== writing);
  const entries = all.filter((t) => {
    const rowFolder = byId.get(t.folder);
    if (unfiled ? !!rowFolder : chosen && t.folder !== chosen.id) return false;
    return [t.title, t.day, rowFolder?.name ?? ""].join(" ").toLowerCase().includes(query);
  });
  const groups = new Map<string, Transcript[]>();
  const now = new Date();
  for (const entry of entries.slice(0, limit)) {
    const key = group(entry.day, now);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(entry);
  }
  const reset = () => { setSearch(""); setFilter("all"); setLimit(30); };
  return (
    <section className="page-scroll min-h-0 flex-1">
      <div className="mx-auto flex min-h-full w-full max-w-(--page-max-width) flex-col gap-6 px-8 pt-10 pb-16 @max-3xl/page:px-6 @max-md/page:px-4">
        <div className="flex flex-col gap-3">
          <div>
            <Button size="sm" variant="ghost-muted" className="-ml-2" onClick={onBack}><Icon icon={icons.arrowLeft} />Record</Button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="type-title mr-auto min-w-40 @max-xl/page:basis-full">Transcripts</h1>
            {all.length > 0 ? (
              <>
                <SearchField aria-label="Search transcripts" placeholder="Search transcripts" value={search}
                  onChange={(e) => { setSearch(e.target.value); setLimit(30); }} onClear={() => setSearch("")}
                  trailing={search ? <SearchFieldAction aria-label="Clear search" onClick={() => setSearch("")}><Icon icon={icons.close} /></SearchFieldAction> : null}
                  className="min-w-40 flex-1 basis-48 @2xl/page:max-w-60" />
                <Select value={activeFilter} onValueChange={(v) => { setFilter(v ?? "all"); setLimit(30); }}>
                  <SelectTrigger size="sm" aria-label="Filter by folder" className="w-auto max-w-48">
                    {chosen && <FolderMark folder={chosen} />}<SelectValue>{() => unfiled ? "Unfiled" : chosen?.name ?? "All folders"}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value="all">All folders</SelectItem>
                    <SelectItem value="unfiled">Unfiled</SelectItem>
                    {folders.map((f) => <SelectItem key={f.id} value={f.id}><FolderMark folder={f} /><span className="truncate">{f.name}</span></SelectItem>)}
                  </SelectPopup>
                </Select>
              </>
            ) : null}
          </div>
        </div>
        {q.error ? <SurfaceError title="Couldn’t load your transcripts" message={cleanMessage(q.error)} onRetry={() => void q.reload()} /> : null}
        {skeleton ? <SkeletonRows count={4} withIcon className="rounded-card border bg-card p-2" /> : null}
        {q.data && !all.length ? (
          <div className="flex flex-1 items-start justify-center pt-6">
            <EmptyState palette="ember" seed={`transcripts-${space}`} title="No transcripts yet"
              action={<Button size="sm" onClick={onBack}><Icon icon={icons.mic} />Start recording</Button>} />
          </div>
        ) : null}
        {all.length > 0 && !entries.length ? (
          <EmptyState compact palette="ember" seed={`transcripts-${space}`} title="No matching transcripts"
            action={<Button size="sm" variant="outline" onClick={reset}>Clear filters</Button>} />
        ) : null}
        {[...groups].map(([label, rows]) => (
          <section key={label} className="flex flex-col gap-2">
            <h2 className="type-label px-1">{label}</h2>
            <div className="divide-y overflow-hidden rounded-card border bg-card">
              {rows.map((entry) => <TranscriptRow key={entry.path} entry={entry} space={space} folder={byId.get(entry.folder)}
                recent={label === "Today" || label === "Yesterday"} />)}
            </div>
          </section>
        ))}
        {entries.length > limit && <Button size="sm" variant="ghost" className="self-center" onClick={() => setLimit(limit + 30)}>Show more</Button>}
      </div>
    </section>
  );
}
