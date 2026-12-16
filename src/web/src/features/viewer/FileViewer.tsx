import { type PointerEvent as ReactPointerEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useNav, type ViewerFile } from "@/app/store";
import { cleanMessage, SurfaceError } from "@/components/errors";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { toast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { ContextMenuItem, ContextMenuSeparator } from "@/components/ui/context-menu";
import { PageTab, PageTabList } from "@/components/ui/page-tabs";
import { MiddleTruncate } from "@/components/ui/middle-truncate";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@/components/ui/tooltip";
import { formatBytes } from "@/features/courses/lib/sites";
import { cn } from "@/lib/utils";
import { useDelayed } from "@/hooks/use-delayed";
import { observeResize } from "@/lib/observe-resize";
import { fileBytes, fileOpen, fileView } from "./api";
import { Body, PageSkeleton } from "./bodies";
import { FileIcon, kindOfName } from "./FileIcon";
import { PersonPane, usePersonView } from "@/features/people/PersonPane";
import { Avatar } from "@/features/settings/life/shared";
import { personOfTab } from "./tabs";
import { type FileView, isByteKind, previewByteLimit } from "./kinds";
import { type FileChange, watchFile } from "./watch";

const WIDTH_KEY = "phaethon.viewerWidth";
const MIN = 320;
const MAX = 720;
const DEFAULT = 440;
/** The narrowest page the panel leaves beside it; with less room the panel covers the page instead. */
const PAGE_MIN = 360;

function readWidth(): number {
  try {
    const n = Number(localStorage.getItem(WIDTH_KEY));
    return n >= MIN && n <= MAX ? n : DEFAULT;
  } catch {
    return DEFAULT;
  }
}

/** `copy`: the text Phaethon read from a file it can't show in place (an import writes it beside the file as `<name>.md`). */
type State = { view?: FileView; bytes?: ArrayBuffer; copy?: FileView; error?: string; loading: boolean };

/** Whether a failed read means the file isn't there (moved, renamed or deleted). */
const isGone = (e: unknown) => /ENOENT|no such file|isn’t in this space|isn’t there any more|not found/i.test(cleanMessage(e));

/** Why a file couldn't be opened, in words: a missing file says so instead of the system's message. */
function openError(e: unknown): string {
  const m = cleanMessage(e);
  if (isGone(e)) return "It isn’t there any more. It may have been moved, renamed or deleted.";
  if (/EACCES|EPERM|permission/i.test(m)) return "Phaethon isn’t allowed to read it. Check the file’s permissions, then try again.";
  return m;
}

/** What the viewer can show in place; everything else offers the file's own app. */
export function previewOf(v: FileView): "show" | "tooBig" | "unsupported" {
  if (v.tooBig || (isByteKind(v.kind) && v.size > previewByteLimit(v.kind))) return "tooBig";
  if (["spreadsheet", "slides", "other"].includes(v.kind)) return "unsupported";
  if (!isByteKind(v.kind) && v.text == null) return "unsupported";
  return "show";
}

const fileKey = (f: ViewerFile) => `${f.space}\n${f.path}`;
const nameOf = (path: string) => path.split("/").pop() ?? path;

/**
 * The file panel on the right. Every file opened stays open as a tab across
 * its top (like an editor's), the one on show highlighted; each keeps its
 * place while another is shown. A middle-click or the tab's × closes it, the
 * tab's right-click menu closes the others, and the panel's own × shuts them all.
 * The tabs are the active space's (app/store.ts › fileTabs): each space keeps
 * its own, through other chats, pages and spaces, and through the app closing.
 * `hidden` (Settings is open) puts the panel away without closing anything.
 * A file that changes on disk is shown again as it now is, in place (./watch.ts).
 * It never squeezes the page under `PAGE_MIN`: it gives up width first, and
 * where even its narrowest would, it covers the page until it is shut.
 */
export function FileViewer({ hidden = false }: { hidden?: boolean }) {
  const files = useNav((s) => s.files);
  const target = useNav((s) => s.viewer);
  const closeAll = useNav((s) => s.closeAllFiles);
  // A file's pane is made when its tab is first shown (tabs restored from last time don't all load at once) and kept until it closes.
  const seen = useRef(new Set<string>());
  if (target) seen.current.add(fileKey(target));
  for (const k of seen.current) if (!files.some((f) => fileKey(f) === k)) seen.current.delete(k);
  // A closed file's place isn't kept.
  useEffect(() => {
    const all = useNav.getState().fileTabs;
    for (const k of [...scrolls.keys()]) {
      const [space = "", path = ""] = k.split("\n");
      if (!all[space]?.files.includes(path)) scrolls.delete(k);
    }
  }, [files]);
  /** Files that are open but no longer on disk. */
  const [gone, setGone] = useState<Record<string, true>>({});
  const onGone = useCallback((key: string, is: boolean) => {
    setGone((g) => {
      if (!!g[key] === is) return g;
      const { [key]: _was, ...rest } = g;
      return is ? { ...rest, [key]: true } : rest;
    });
  }, []);
  // What a screen reader is told about the file on show: said once, then cleared so the same words can be said again.
  const [said, setSaid] = useState("");
  useEffect(() => {
    if (!said) return;
    const t = setTimeout(() => setSaid(""), 2000);
    return () => clearTimeout(t);
  }, [said]);
  // Hiding the panel takes focus from whatever in it had it; showing it again gives it back.
  const hadFocus = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const el = self.current;
    if (!el) return;
    if (hidden) {
      hadFocus.current = el.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
    } else if (hadFocus.current) {
      if (hadFocus.current.isConnected && (document.activeElement === document.body || !document.activeElement)) hadFocus.current.focus({ preventScroll: true });
      hadFocus.current = null;
    }
  }, [hidden]);
  const [width, setWidth] = useState(readWidth);
  // The room beside the sidebar (the page's column plus the panel), from the row they share.
  const self = useRef<HTMLElement>(null);
  const [room, setRoom] = useState(Number.POSITIVE_INFINITY);
  useLayoutEffect(() => {
    const row = self.current?.parentElement;
    if (!row) return;
    const gap = row.querySelector<HTMLElement>("[data-slot=sidebar-gap]");
    const measure = () => setRoom(row.getBoundingClientRect().width - (gap?.getBoundingClientRect().width ?? 0));
    measure();
    const stops = [observeResize(row, measure), ...(gap ? [observeResize(gap, measure)] : [])];
    return () => stops.forEach((stop) => stop());
  }, [target === null]);
  const covers = room - PAGE_MIN < MIN;
  const shown = covers ? room : Math.min(width, room - PAGE_MIN);

  // Resize from the left edge; the width is remembered.
  const drag = useRef<{ x: number; w: number } | null>(null);
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    drag.current = { x: e.clientX, w: shown };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    setWidth(Math.round(Math.min(MAX, room - PAGE_MIN, Math.max(MIN, drag.current.w + drag.current.x - e.clientX))));
  };
  const onPointerUp = () => {
    if (!drag.current) return;
    drag.current = null;
    try {
      localStorage.setItem(WIDTH_KEY, String(width));
    } catch {
      // The width lasts for this session only.
    }
  };

  if (!target) return null;
  const people = files.filter((f) => personOfTab(f.path)).length;
  const label = people === 0 ? "Files" : people === files.length ? "People" : "Files and people";
  return (
    <aside
      ref={self}
      className={cn("flex h-full shrink-0 flex-col bg-background", covers ? "absolute inset-y-0 right-0 z-10" : "relative border-l")}
      style={{ width: shown }}
      aria-label={label}
      hidden={hidden}
    >
      <div
        hidden={covers}
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize"
        aria-valuemin={MIN}
        aria-valuemax={MAX}
        aria-valuenow={shown}
        className="-left-1 absolute inset-y-0 z-20 w-2 cursor-col-resize after:absolute after:inset-y-0 after:left-1 after:w-px after:transition-colors hover:after:bg-primary/50 active:after:bg-primary"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={() => {
          setWidth(DEFAULT);
          try {
            localStorage.setItem(WIDTH_KEY, String(DEFAULT));
          } catch {
            // ignore
          }
        }}
      />
      <header className="relative flex h-10 shrink-0 items-center border-b border-border bg-background">
        <FileTabs files={files} active={target} gone={gone} />
        <div className="h-full min-w-2 flex-1" />
        <div className="flex h-full shrink-0 items-center pr-2">
          <HeaderButton label={files.length > 1 ? (people ? "Close all tabs" : "Close all files") : "Close"} onClick={closeAll}>
            <Icon icon={icons.close} />
          </HeaderButton>
        </div>
      </header>
      {files.map((f) => {
        const key = fileKey(f);
        if (!seen.current.has(key)) return null;
        const on = key === fileKey(target);
        const person = personOfTab(f.path);
        if (person) return <PersonPane key={key} space={f.space} id={person} active={on} />;
        return <FilePane key={key} file={f} active={on} visible={on && !hidden} onGone={onGone} announce={setSaid} />;
      })}
      <p className="sr-only" role="status" aria-live="polite">
        {said}
      </p>
    </aside>
  );
}

/** The open files as floating pill tabs (components/ui/page-tabs.tsx): glyph, middle-cut name and ×. Arrows move between them. */
function FileTabs({ files, active, gone }: { files: ViewerFile[]; active: ViewerFile; gone: Record<string, true> }) {
  const show = useNav((s) => s.showFile);
  const close = useNav((s) => s.closeFile);
  const closeOthers = useNav((s) => s.closeOtherFiles);
  const closeAll = useNav((s) => s.closeAllFiles);
  const listRef = useRef<HTMLDivElement>(null);
  const activeKey = fileKey(active);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-file="${CSS.escape(activeKey)}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeKey]);
  const step = (dir: 1 | -1) => {
    const at = files.findIndex((f) => fileKey(f) === activeKey);
    const next = files[(at + dir + files.length) % files.length];
    if (!next) return;
    show(next);
    requestAnimationFrame(() => listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus());
  };
  return (
    <PageTabList
      variant="floating"
      onReorder={(from, to) => useNav.getState().reorderFile(active.space, from, to)}
      ref={listRef}
      aria-label={files.some((f) => personOfTab(f.path)) ? "Open tabs" : "Open files"}
      onKeyDown={(e) => {
        if (e.key === "ArrowRight") step(1);
        else if (e.key === "ArrowLeft") step(-1);
        else return;
        e.preventDefault();
      }}
    >
      {files.map((f) => {
        const key = fileKey(f);
        const on = key === activeKey;
        const person = personOfTab(f.path);
        if (person) return <PersonTab key={key} file={f} id={person} active={on} many={files.length > 1} />;
        const name = nameOf(f.path);
        return (
          <PageTab
            key={key}
            active={on}
            aria-label={gone[key] ? `${name}, moved or deleted` : name}
            title={f.path}
            data-file={key}
            className="w-40 animate-in fade-in duration-150"
            onClick={() => show(f)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                show(f);
              } else if (e.key === "Delete" || e.key === "Backspace") {
                e.preventDefault();
                close(f);
              }
            }}
            icon={<FileIcon kind={kindOfName(name)} name={name} />}
            label={<MiddleTruncate value={name} className={cn("min-w-0 flex-1 [&>span]:whitespace-pre", gone[key] && "text-muted-foreground line-through")} />}
            closeLabel={`Close ${name}`}
            onClose={() => close(f)}
            menu={
              <>
                <ContextMenuItem onClick={() => close(f)}>
                  <Icon icon={icons.close} />
                  Close
                </ContextMenuItem>
                <ContextMenuItem className="ps-7" disabled={files.length < 2} onClick={() => closeOthers(f)}>
                  Close others
                </ContextMenuItem>
                <ContextMenuItem className="ps-7" onClick={closeAll}>
                  Close all
                </ContextMenuItem>
                <ContextMenuSeparator />
                <ContextMenuItem
                  onClick={() =>
                    navigator.clipboard.writeText(f.path).then(
                      () => toast.success("Copied"),
                      () => toast.error("Couldn’t copy the path", "The clipboard isn’t available right now. Try again."),
                    )
                  }
                >
                  <Icon icon={icons.copy} />
                  Copy path
                </ContextMenuItem>
              </>
            }
          />
        );
      })}
    </PageTabList>
  );
}

/** A person's tab: their initials and name; the menu closes it or the others. */
function PersonTab({ file, id, active, many }: { file: ViewerFile; id: string; active: boolean; many: boolean }) {
  const show = useNav((s) => s.showFile);
  const close = useNav((s) => s.closeFile);
  const closeOthers = useNav((s) => s.closeOtherFiles);
  const closeAll = useNav((s) => s.closeAllFiles);
  const q = usePersonView(file.space, id);
  const name = q.data?.person.name ?? (q.error ? "Person" : "…");
  return (
    <PageTab
      active={active}
      aria-label={name}
      data-file={fileKey(file)}
      className="w-40 animate-in fade-in duration-150"
      onClick={() => show(file)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          show(file);
        } else if (e.key === "Delete" || e.key === "Backspace") {
          e.preventDefault();
          close(file);
        }
      }}
      icon={<Avatar name={q.data?.person.name ?? ""} className="size-4" />}
      label={<span className="min-w-0 flex-1 truncate">{name}</span>}
      closeLabel={`Close ${name}`}
      onClose={() => close(file)}
      menu={
        <>
          <ContextMenuItem onClick={() => close(file)}>
            <Icon icon={icons.close} />
            Close
          </ContextMenuItem>
          <ContextMenuItem className="ps-7" disabled={!many} onClick={() => closeOthers(file)}>
            Close others
          </ContextMenuItem>
          <ContextMenuItem className="ps-7" onClick={closeAll}>
            Close all
          </ContextMenuItem>
        </>
      }
    />
  );
}

/** Where each open file was scrolled to, so it is there again after the panel was away (Settings, another space). */
const scrolls = new Map<string, number>();

/** Keeps a file's scroll position: remembered as it moves, put back when the file is on show again with its content. */
function useKeptScroll(key: string, visible: boolean, ready: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const restoring = useRef(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // A hidden panel has no height and reads as scrolled to the top; that isn't where the person left it.
    const onScroll = () => {
      if (!restoring.current && el.clientHeight > 0) scrolls.set(key, el.scrollTop);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [key]);
  useLayoutEffect(() => {
    const el = ref.current;
    const want = scrolls.get(key) ?? 0;
    if (!el || !visible || !ready || want <= 0 || Math.abs(el.scrollTop - want) < 1) return;
    // The content may still be growing (pages being laid out), so try until it is tall enough, or the person scrolls.
    const put = () => {
      el.scrollTop = want;
      return el.scrollTop >= want - 1;
    };
    if (put()) return;
    restoring.current = true;
    const until = performance.now() + 3000;
    let frame = 0;
    const stop = () => {
      cancelAnimationFrame(frame);
      restoring.current = false;
      for (const type of ["wheel", "pointerdown", "keydown"]) el.removeEventListener(type, stop);
    };
    const step = () => {
      if (put() || performance.now() > until) stop();
      else frame = requestAnimationFrame(step);
    };
    for (const type of ["wheel", "pointerdown", "keydown"]) el.addEventListener(type, stop, { passive: true });
    frame = requestAnimationFrame(step);
    return stop;
  }, [key, visible, ready]);
  return ref;
}

/** The least time between two "updated" announcements for one file: an agent may save it many times a minute. */
const SAY_EVERY = 15_000;

/**
 * One open file: its toolbar (where it is, its size, open it elsewhere) and
 * its body, shown by kind. Kept while another tab is on show. When the file
 * changes on disk it is read again and shown in place, where it was scrolled
 * to; when it goes, what was last read stays, under a line saying so.
 */
function FilePane({
  file,
  active,
  visible,
  onGone,
  announce,
}: {
  file: ViewerFile;
  active: boolean;
  /** On show and not put away. */
  visible: boolean;
  onGone: (key: string, gone: boolean) => void;
  announce: (text: string) => void;
}) {
  const [state, setState] = useState<State>({ loading: true });
  const [gone, setGone] = useState(false);
  const [meta, setMeta] = useState<string | null>(null);
  const showSkeleton = useDelayed(state.loading);
  const { space, path } = file;
  const key = fileKey(file);

  // The newest read wins; an older one still on its way is dropped.
  const seq = useRef(0);
  const has = useRef(false);
  has.current = !!state.view && !state.error && !state.loading;
  /** Reads the file. `quiet` keeps what is shown until the new content is here (no skeleton, no jump). */
  const load = useCallback(
    async (quiet: boolean): Promise<boolean> => {
      const mine = ++seq.current;
      const live = () => seq.current === mine;
      if (!quiet) {
        setState({ loading: true });
        setMeta(null);
      }
      try {
        const view = await fileView(space, path);
        if (!live()) return false;
        let next: State = { view, loading: false };
        if (isByteKind(view.kind) && previewOf(view) === "show") {
          if (!quiet) setState({ view, loading: true });
          next = { view, bytes: await fileBytes(space, path), loading: false };
        } else if (previewOf(view) !== "show" && view.kind !== "markdown") {
          // Slides, spreadsheets, old Office files: show the text read from them, when there is one.
          if (!quiet) setState({ view, loading: true });
          const copy = await fileView(space, `${path}.md`).catch(() => null);
          next = { view, copy: copy?.kind === "markdown" && copy.text?.trim() ? copy : undefined, loading: false };
        }
        if (!live()) return false;
        setState(next);
        setGone(false);
        return true;
      } catch (e) {
        if (!live()) return false;
        if (isGone(e)) setGone(true);
        // A quiet read that fails leaves what was shown: a file caught half-written is read again at its next change.
        if (!quiet) setState((s) => ({ view: s.view, error: openError(e), loading: false }));
        return false;
      }
    },
    [space, path],
  );

  const said = useRef(0);
  const onShow = useRef(visible);
  onShow.current = visible;
  const name = state.view?.name ?? nameOf(path);
  const nameRef = useRef(name);
  nameRef.current = name;
  useEffect(() => {
    // Watching starts before the first read, so a change between the two isn't missed.
    const stop = watchFile(space, path, (kind: FileChange) => {
      if (kind === "deleted") {
        if (!has.current) return;
        setGone(true);
        if (onShow.current) announce(`${nameRef.current} was moved or deleted.`);
        return;
      }
      void load(has.current).then((ok) => {
        if (!ok || !onShow.current || Date.now() - said.current < SAY_EVERY) return;
        said.current = Date.now();
        announce(`${nameRef.current} updated.`);
      });
    });
    void load(false);
    return () => {
      stop();
      seq.current++;
    };
  }, [space, path, load, announce]);

  useEffect(() => {
    onGone(key, gone);
  }, [key, gone, onGone]);
  useEffect(() => () => onGone(key, false), [key, onGone]);

  const scroller = useKeptScroll(key, visible, !!state.view && !state.loading && !state.error);

  const open = useCallback(
    (reveal: boolean) => {
      fileOpen(file.space, file.path, reveal).catch((e) => toast.error(reveal ? "Couldn’t show the file" : "Couldn’t open the file", cleanMessage(e)));
    },
    [file],
  );

  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1200);
    return () => clearTimeout(t);
  }, [copied]);
  const copyPath = () => {
    navigator.clipboard.writeText(file.path).then(
      () => setCopied(true),
      // The browser's own reason ("Failed to execute 'writeText'…") means nothing to a person.
      () => toast.error("Couldn’t copy the path", "The clipboard isn’t available right now. Try again."),
    );
  };

  const kind = state.view?.kind ?? kindOfName(name);
  const size = state.view ? (meta ?? formatBytes(state.view.size)) : null;
  const folder = file.path.includes("/") ? file.path.slice(0, file.path.lastIndexOf("/")) : "";

  return (
    <section hidden={!active} aria-label={name} className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b pr-2 pl-4">
        <FileIcon kind={kind} name={name} />
        <span className="flex min-w-0 flex-1 items-baseline gap-1 text-sm">
          {folder ? (
            <span dir="rtl" className="min-w-0 shrink truncate text-left text-subtle-foreground">
              <bdi>{folder.replaceAll("/", " / ")} /</bdi>
            </span>
          ) : null}
          <MiddleTruncate value={name} className="min-w-0 shrink-0 basis-auto font-medium [&>span]:whitespace-pre" />
        </span>
        {size ? <span className="shrink-0 text-muted-foreground text-xs tabular-nums">{size}</span> : null}
        <div className="flex shrink-0 items-center">
          <HeaderButton label="Open in default app" onClick={() => open(false)}>
            <Icon icon={icons.external} />
          </HeaderButton>
          <HeaderButton label="Show in folder" onClick={() => open(true)}>
            <Icon icon={icons.folderOpen} />
          </HeaderButton>
          <HeaderButton label={copied ? "Copied" : "Copy path"} onClick={copyPath}>
            <Icon icon={copied ? icons.check : icons.copy} className={copied ? "text-success-foreground" : undefined} />
          </HeaderButton>
        </div>
      </div>
      {gone && state.view && !state.error ? (
        <p className="flex shrink-0 items-center gap-2 border-b bg-muted/40 px-4 py-2 text-muted-foreground text-xs" data-slot="file-gone">
          <Icon icon={icons.warning} className="shrink-0" />
          Moved or deleted. This is the last version Phaethon read.
        </p>
      ) : null}
      <div ref={scroller} className="page-scroll min-h-0 flex-1 overflow-x-hidden">
        {state.error ? (
          <div className="p-3">
            <SurfaceError title="Couldn’t open this file" message={state.error} onRetry={() => void load(false)} />
          </div>
        ) : state.loading || !state.view ? (
          showSkeleton ? <PageSkeleton kind={kind} /> : null
        ) : (
          <Body key={key} space={file.space} view={state.view} bytes={state.bytes} copy={state.copy} preview={previewOf(state.view)} onOpen={() => open(false)} onMeta={setMeta} />
        )}
      </div>
    </section>
  );
}

function HeaderButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<Button size="icon-sm" variant="ghost-muted" aria-label={label} onClick={onClick} />}>{children}</TooltipTrigger>
      <TooltipPopup side="bottom">{label}</TooltipPopup>
    </Tooltip>
  );
}
