import { useEffect, useRef, useState } from "react";
import type { Notebook, Transcript } from "#shared/notebooks.ts";
import { useViewActive } from "@/app/Header";
import { useNav } from "@/app/store";
import { FieldError } from "@/components/errors";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { toast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "@/components/ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "@/components/ui/select";
import { errorText, invoke } from "@/lib/core";
import { useQuery } from "@/lib/query";
import { useFiling, useItems } from "./folders";
import { clock, transcriptsKey, useRecording } from "./session";

export function FolderDot({ folder }: { folder: Notebook }) {
  return <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: `oklch(0.66 0.14 ${folder.hue})` }} />;
}

function group(day: string, now: Date) {
  // Compare calendar dates independent of DST and the user's time zone.
  const gap = (Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) - Date.parse(day)) / 86400000;
  if (gap === 0) return "Today";
  if (gap === 1) return "Yesterday";
  if (gap > 1 && gap <= 7) return "Previous 7 days";
  const date = new Date(day + "T12:00:00");
  return Number.isNaN(+date) ? day : date.toLocaleDateString(undefined, { month: "long", year: "numeric" });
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
  const duration = entry.seconds === undefined ? "" : entry.seconds < 60 ? entry.seconds + " sec" :
    entry.seconds >= 3600 ? clock(entry.seconds) : Math.floor(entry.seconds / 60) + " min";
  const detail = [stamp, duration, entry.incomplete && "Incomplete"].filter(Boolean).join(" · ");
  return (
    <div className="flex min-w-0 items-center gap-1 px-2 py-1.5 @lg/page:gap-3 @lg/page:px-3">
      <button type="button" onClick={open} title={entry.path}
        className="flex min-w-0 flex-1 items-center gap-4 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring">
        <Icon icon={icons.fileText} className="shrink-0 text-muted-foreground @max-sm/page:hidden" />
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="truncate text-sm font-medium">{entry.title}</span>
          <span className="flex items-center gap-2 text-xs text-muted-foreground">
            {folder && <FolderDot folder={folder} />}<span className="truncate">{folder?.name ?? "Transcripts"}</span>
          </span>
          <span className="text-xs text-muted-foreground @lg/page:hidden">{detail}</span>
        </span>
        <span className="text-xs text-muted-foreground tabular-nums @max-lg/page:hidden">{detail}</span>
      </button>
      <Button size="sm" variant="ghost-muted" onClick={ask}><Icon icon={icons.chat} />Ask</Button>
      <Menu>
        <MenuTrigger render={<Button size="icon-sm" variant="ghost-muted" aria-label={`Actions for ${entry.title}`} />}><Icon icon={icons.more} /></MenuTrigger>
        <MenuPopup align="end">
          <MenuItem onClick={open}><Icon icon={icons.fileText} />Open transcript</MenuItem>
          <MenuItem onClick={() => void navigator.clipboard.writeText(entry.path).then(
            () => toast.success("Copied"), () => toast.error("Couldn’t copy the path", "The clipboard isn’t available right now. Try again."),
          )}><Icon icon={icons.copy} />Copy path</MenuItem>
        </MenuPopup>
      </Menu>
    </div>
  );
}

export function TranscriptLibrary({ space, visible }: { space: string; visible: boolean }) {
  const active = useViewActive();
  const folders = useItems(space);
  const q = useQuery(active && visible ? transcriptsKey(space) : null, () => invoke<Transcript[]>("transcripts_list", { space }));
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
  const entries = (q.data ?? []).filter((t) => {
    if (t.path === writing) return false;
    const rowFolder = byId.get(t.folder);
    if (unfiled ? !!rowFolder : chosen && t.folder !== chosen.id) return false;
    return [t.title, t.day, rowFolder?.name ?? "Transcripts"].join(" ").toLowerCase().includes(query);
  });
  const groups = new Map<string, Transcript[]>();
  const now = new Date();
  for (const entry of entries.slice(0, limit)) {
    const key = group(entry.day, now);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(entry);
  }
  return (
    <section className="page-scroll min-h-0 flex-1">
      <div className="mx-auto flex w-full max-w-[54rem] flex-col gap-6 px-8 pt-8 pb-16 @max-lg/page:px-4">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="mr-auto text-xl font-semibold @max-xl/page:w-full">Transcripts</h1>
          <div className="relative w-60 min-w-36 @max-xl/page:flex-1">
            <Icon icon={icons.search} className="pointer-events-none absolute top-1/2 left-3 z-10 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input type="search" className="[&_input]:pl-9" placeholder="Search transcripts" aria-label="Search transcripts"
              value={search} onChange={(e) => { setSearch(e.target.value); setLimit(30); }} />
          </div>
          <Select value={activeFilter} onValueChange={(v) => { setFilter(v ?? "all"); setLimit(30); }}>
            <SelectTrigger aria-label="Filter by folder" className="w-auto max-w-48">
              {chosen && <FolderDot folder={chosen} />}<SelectValue>{() => unfiled ? "Unfiled" : chosen?.name ?? "All folders"}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="all">All folders</SelectItem>
              <SelectItem value="unfiled">Unfiled</SelectItem>
              {folders.map((f) => <SelectItem key={f.id} value={f.id}><FolderDot folder={f} /><span className="truncate">{f.name}</span></SelectItem>)}
            </SelectPopup>
          </Select>
        </div>
        {q.error ? <FieldError>{errorText(q.error)}</FieldError> : !entries.length ?
          <p role="status" className="py-12 text-center text-sm text-muted-foreground">
            {q.loading ? "Loading transcripts…" : query || chosen || unfiled ? "No matching transcripts." : "Saved transcripts will appear here."}
          </p> : [...groups].map(([label, rows]) => (
            <section key={label} className="space-y-2">
              <h2 className="px-1 text-sm font-medium text-muted-foreground">{label}</h2>
              <div className="divide-y rounded-card border bg-card">
                {rows.map((entry) => <TranscriptRow key={entry.path} entry={entry} space={space} folder={byId.get(entry.folder)}
                  recent={label === "Today" || label === "Yesterday"} />)}
              </div>
            </section>
          ))}
        {entries.length > limit && <Button size="sm" variant="ghost" onClick={() => setLimit(limit + 30)}>Show more</Button>}
      </div>
    </section>
  );
}
