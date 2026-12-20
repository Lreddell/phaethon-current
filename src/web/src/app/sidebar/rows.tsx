import { memo, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import type { Notebook } from "#shared/notebooks.ts";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { RowError } from "@/components/errors";
import { toast } from "@/components/toast";
import { Truncate } from "@/components/truncate";
import { Combobox, ComboboxEmpty, ComboboxItem, ComboboxList, ComboboxPopup, ComboboxSearchInput, ComboboxTrigger } from "@/components/ui/combobox";
import { MenuItem, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuSub, MenuSubPopup, MenuSubTrigger, MenuTrigger } from "@/components/ui/menu";
import { SidebarMenuAction, SidebarMenuButton, SidebarMenuSkeleton, SidebarMenuTrail } from "@/components/ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@/components/ui/tooltip";
import { Spinner } from "@/components/ui/spinner";
import { useChats, useConvState, type ConvState } from "@/features/chat/store";
import { FolderMark } from "@/features/folders/FolderControls";
import { destination, EMPTY, expand, foldFolders, folderKey, folderName, moveChat, showDialog, useFiling, useFolders } from "@/features/folders/folders";
import { useRecording } from "@/features/record/session";
import { errorText } from "@/lib/core";
import { cn } from "@/lib/utils";
import { type ThreadRow, chatKey, tabId, useNav } from "../store";
import { useList, type ListContextValue } from "./list-context";

/**
 * A conversation row and the pieces around it. Rows are cheap to mount,
 * since the windowed list mounts a few on every scroll step: no menu of
 * their own (the "…" trigger opens the list's one shared menu and the list
 * owns the right-click menu), no motion components, and the title measures
 * whether it is cut only when hovered (the list owns its one tooltip).
 */

type RowState = ConvState | "unread" | "pinned" | null;

/** How far a folder's conversations sit in from the folder's row (`pl-5`); the selected fill starts there too. */
export const NESTED_INDENT = 20;

/** The spinner arc, in the info blue, so a busy row reads as moving even at 12 px. */
export function WorkingMark({ className }: { className?: string }) {
  return <Spinner size="xs" aria-hidden role={undefined} aria-label={undefined} className={cn("text-info-foreground", className)} />;
}

type RecordingPhase = ReturnType<typeof useRecording.getState>["phase"];
const RECORDING_LABELS: Record<Exclude<RecordingPhase, "idle">, string> = {
  starting: "Starting to record",
  recording: "Recording",
  paused: "Recording paused",
  saving: "Saving the recording",
  failed: "Recording needs attention",
};

/** Where a recording session is ("idle" for none, or for a dictation); with `space`, only that space's session counts. */
export function useRecordingPhase(space?: string): RecordingPhase {
  return useRecording((s) => (s.dictation || (space !== undefined && s.info?.space !== space) ? "idle" : s.phase));
}

/**
 * The one mark of a recording session (in the icon column of the Record row and tab): a still dot in the
 * recording colour while it records, a grey one while it starts, pauses or saves, the error glyph when it
 * needs attention.
 */
export function RecordingMark({ phase }: { phase: Exclude<RecordingPhase, "idle"> }) {
  return (
    <span className="flex size-4 shrink-0 items-center justify-center">
      {phase === "failed" ? (
        <Icon icon={icons.error} className="size-3 text-error-foreground" />
      ) : (
        <span className={cn("size-1.5 rounded-full", phase === "recording" ? "bg-recording" : "bg-muted-foreground")} />
      )}
      <span className="sr-only">{RECORDING_LABELS[phase]}</span>
    </span>
  );
}

/** The status gutter. A change of state pops the new mark in; a row scrolling in shows its mark as it is. */
function StatusMark({ state }: { state: RowState }) {
  const first = useRef(state);
  const changed = state !== first.current;
  return (
    <span key={state ?? "idle"} className={cn("flex items-center justify-center", changed && "animate-in fade-in zoom-in-50 duration-150")}>
      {state === "working" ? (
        <WorkingMark />
      ) : state === "waiting" ? (
        <span className="size-1.5 rounded-full bg-warning" />
      ) : state === "failed" ? (
        <Icon icon={icons.error} className="size-3 text-error-foreground" />
      ) : state === "unread" ? (
        <span className="size-1.5 rounded-full bg-primary" />
      ) : state === "pinned" ? (
        <Icon icon={icons.pin} className="size-3 text-subtle-foreground" />
      ) : (
        <span className="size-1.5 rounded-full border border-subtle-foreground/60" />
      )}
    </span>
  );
}

/** A row's state: live work first, then something waiting to be read, then the pin. */
function useRowState(space: string, t: ThreadRow): RowState {
  const live = useConvState(space, t.id);
  const unread = useNav((s) => !!s.unread[chatKey(space, t.id)]);
  // Replying in another window: the core's list knows, this window's store doesn't.
  const elsewhere = useChats((s) => !s.convs[chatKey(space, t.id)] && !!t.running);
  if (live) return live;
  if (elsewhere) return "working";
  if (unread) return "unread";
  if (t.pinned) return "pinned";
  return null;
}

const ROW_LABELS: Record<NonNullable<RowState>, string> = {
  working: "replying",
  waiting: "needs your answer",
  failed: "reply failed",
  unread: "new reply",
  pinned: "pinned",
};

// ---- Actions -------------------------------------------------------------------

type ThreadActions = { open: () => void; rename: () => void; resetTitle?: () => void; retitle?: () => void; pin: () => void; copy: () => void; remove: () => void; pinned: boolean; busy: boolean };

/** What can be done to a conversation. A row the filter found further back joins the space's list before anything changes it. */
function threadActions(list: ListContextValue, key: string, space: string, thread: ThreadRow, busy: boolean): ThreadActions {
  const nav = () => useNav.getState();
  const ensure = () => nav().ensureThread(space, thread);
  return {
    open: () => {
      ensure();
      void nav().openThread(space, thread.id);
    },
    rename: () => list.rename(key),
    resetTitle: thread.renamed ? () => renameTo(space, thread, "") : undefined,
    // A conversation with nothing said in it yet has nothing to be named after.
    retitle:
      thread.optimistic || thread.titling || !thread.messages
        ? undefined
        : () => {
            ensure();
            void nav()
              .titleThread(space, thread.id, true)
              .catch((e) => toast.error("Couldn’t write a new title", errorText(e)));
          },
    pin: () => {
      const on = !thread.pinned;
      ensure();
      void nav()
        .pinThread(space, thread.id, on)
        .catch((e) => toast.error(on ? "Couldn’t pin the conversation" : "Couldn’t unpin the conversation", errorText(e)));
    },
    copy: () =>
      void navigator.clipboard.writeText(thread.title).then(
        () => toast.success("Title copied"),
        () => toast.error("Couldn’t copy the title"),
      ),
    remove: () => list.onDelete(space, thread),
    pinned: !!thread.pinned,
    busy,
  };
}

function renameTo(space: string, thread: ThreadRow, title: string | null) {
  if (title === null || title.trim() === thread.title) return;
  useNav.getState().ensureThread(space, thread);
  void useNav
    .getState()
    .renameThread(space, thread.id, title)
    .catch((e) => toast.error("Couldn’t rename the conversation", errorText(e)));
}

/** The chat folders a space lists (course folders only where study tools are on), and which folder each conversation is in. */
export function useSpaceFolders(space: string | null) {
  const list = useFolders(space).data;
  const edu = useNav((s) => !!s.spaces.data?.find((x) => x.id === space)?.educationEnabled);
  // One object per answer, so the sidebar's layout isn't rebuilt on every render.
  return useMemo(() => ({ items: (list?.items ?? EMPTY).filter((f) => !f.course || edu), chats: list?.chats, rows: list?.rows }), [list, edu]);
}

/** Opens a folder's page; with `all`, the page lists every conversation in it, not only the recent few. */
export function openFolder(space: string, id: string, all = false) {
  useFiling.setState({ listAll: all ? folderKey(space, id) : null });
  void useNav.getState().newChat(space, id);
}

/** "Move to folder ›" with every folder (the conversation's own ticked), or a new folder to put it in when there are none yet. */
function FolderItems({ space, thread, Item, Separator }: { space: string; thread: ThreadRow; Item: typeof MenuItem; Separator: typeof MenuSeparator }) {
  const folders = useSpaceFolders(space);
  if (thread.optimistic) return null;
  const filed = folders.chats?.[thread.id] ?? "";
  const move = (folder: string) => {
    useNav.getState().ensureThread(space, thread);
    void moveChat(space, thread.id, folder);
  };
  const newFolder = () => showDialog({ type: "edit", space, thread: thread.id });
  if (!folders.items.length) {
    return (
      <Item onClick={newFolder}>
        <Icon icon={icons.folderAdd} />
        Move to new folder…
      </Item>
    );
  }
  return (
    <MenuSub>
      <MenuSubTrigger>
        <Icon icon={icons.folder} />
        Move to folder
      </MenuSubTrigger>
      <MenuSubPopup>
        <MenuRadioGroup value={filed} onValueChange={(v) => v !== filed && move(String(v))}>
          {folders.items.map((f) => (
            <MenuRadioItem key={f.id} value={f.id} closeOnClick>
              <span className="flex items-center gap-2">
                <FolderMark folder={f} />
                <span className="min-w-0 flex-1 truncate">{folderName(f)}</span>
                {f.id === filed ? <Icon icon={icons.check} className="size-4 shrink-0" /> : null}
              </span>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
        <Separator />
        {filed ? (
          <Item onClick={() => move("")}>
            <Icon icon={icons.undo} />
            Remove from folder
          </Item>
        ) : null}
        <Item onClick={newFolder}>
          <Icon icon={icons.folderAdd} />
          New folder…
        </Item>
      </MenuSubPopup>
    </MenuSub>
  );
}

/** A folder's actions, in the sidebar's shared menus and on its own page (`home`, which leaves out Open). */
export function FolderMenuItems({ space, folder, home = false, Item, Separator }: { space: string; folder: Notebook; home?: boolean; Item: typeof MenuItem; Separator: typeof MenuSeparator }) {
  return (
    <>
      {home ? null : (
        <Item onClick={() => openFolder(space, folder.id)}>
          <Icon icon={icons.folderOpen} />
          Open
        </Item>
      )}
      <Item
        onClick={() => {
          destination(space, folder.id);
          useNav.getState().setView("record");
        }}
      >
        <Icon icon={icons.mic} />
        Record here
      </Item>
      <Item onClick={() => showDialog({ type: "edit", space, folder })}>
        <Icon icon={icons.edit} />
        Edit folder…
      </Item>
      {folder.course ? null : (
        <>
          <Separator />
          <Item variant="destructive" onClick={() => showDialog({ type: "remove", space, folder })}>
            <Icon icon={icons.delete} />
            Delete folder…
          </Item>
        </>
      )}
    </>
  );
}

/** The same actions in the "…" menu and the right-click menu. */
export function ThreadMenuItems({ itemKey, space, thread, Item, Separator }: { itemKey: string; space: string; thread: ThreadRow; Item: typeof MenuItem; Separator: typeof MenuSeparator }) {
  const list = useList();
  const state = useRowState(space, thread);
  const a = threadActions(list, itemKey, space, thread, state === "working" || state === "waiting");
  return (
    <>
      <Item onClick={a.open}>
        <Icon icon={icons.chat} />
        Open
      </Item>
      <Item onClick={a.rename}>
        <Icon icon={icons.rename} />
        Rename
        <span className="ml-auto pl-4 text-2xs text-muted-foreground">F2</span>
      </Item>
      <Item disabled={!a.retitle} onClick={a.retitle}>
        <Icon icon={icons.retry} />
        Regenerate title
      </Item>
      {a.resetTitle ? (
        <Item onClick={a.resetTitle}>
          <Icon icon={icons.undo} />
          Reset title
        </Item>
      ) : null}
      <FolderItems space={space} thread={thread} Item={Item} Separator={Separator} />
      <Item onClick={a.pin}>
        <Icon icon={a.pinned ? icons.unpin : icons.pin} />
        {a.pinned ? "Unpin" : "Pin to top"}
      </Item>
      <Item onClick={a.copy}>
        <Icon icon={icons.copy} />
        Copy title
      </Item>
      <Separator />
      <Item variant="destructive" disabled={a.busy} onClick={a.remove}>
        <Icon icon={icons.delete} />
        Delete…
      </Item>
    </>
  );
}

// ---- Rows ----------------------------------------------------------------------

/** The title as an input: Enter or leaving saves, Escape cancels, empty goes back to the automatic title. */
function RenameField({ initial, onDone }: { initial: string; onDone: (title: string | null) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const finish = (value: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(value);
  };
  return (
    <input
      ref={ref}
      aria-label="Conversation title"
      defaultValue={initial}
      maxLength={120}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") finish(e.currentTarget.value);
        if (e.key === "Escape") finish(null);
      }}
      onBlur={(e) => finish(e.currentTarget.value)}
      className="h-7 w-full min-w-0 rounded-md bg-background pr-2 pl-8 text-sm text-foreground outline-none ring-1 ring-ring ring-inset"
    />
  );
}

export type RowProps = { canFile?: boolean; folderId?: string; itemKey: string; space: string; thread: ThreadRow; active: boolean; renaming: boolean; menuOpen: boolean };

function ThreadRowItem({ itemKey, space, thread, active, renaming, menuOpen, canFile = false, folderId }: RowProps) {
  const list = useList();
  const state = useRowState(space, thread);
  const busy = state === "working" || state === "waiting";
  // A plain click shows it in the preview tab; ⌘-click (middle-click) opens a new tab; a double-click keeps the tab.
  const open = (e?: { metaKey?: boolean; ctrlKey?: boolean }) => {
    useNav.getState().ensureThread(space, thread);
    void useNav.getState().openThread(space, thread.id, { fresh: !!(e?.metaKey || e?.ctrlKey) });
  };
  const keep = () => useNav.getState().keepTab(tabId({ kind: "chat", space, thread: thread.id }));
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "F2") {
      e.preventDefault();
      list.rename(itemKey);
    } else if ((e.key === "Delete" || (e.key === "Backspace" && (e.metaKey || e.ctrlKey))) && !busy) {
      e.preventDefault();
      list.onDelete(space, thread);
    }
  };
  const mark = (
    <span className="pointer-events-none absolute inset-y-0 left-2 flex w-4 items-center justify-center">
      <StatusMark state={state} />
    </span>
  );

  if (renaming) {
    return (
      <div className="relative">
        <RenameField
          initial={thread.title}
          onDone={(title) => {
            list.rename(null);
            renameTo(space, thread, title);
          }}
        />
        {mark}
      </div>
    );
  }
  return (
    <div className="group/menu-item relative" data-slot="sidebar-menu-item" data-keep={menuOpen || undefined}>
      <SidebarMenuButton
        isActive={active}
        draggable={canFile}
        data-drag-thread={thread.id}
        data-drag-space={space}
        data-drag-folder={folderId ?? ""}
        // The list draws the selected fill as one highlight gliding between rows (SpacesList).
        glide
        aria-current={active ? "page" : undefined}
        aria-label={state ? `${thread.title}, ${ROW_LABELS[state]}` : thread.title}
        aria-busy={thread.titling || undefined}
        data-nav-row=""
        data-state={state ?? undefined}
        onClick={open}
        onDoubleClick={keep}
        onAuxClick={(e) => e.button === 1 && open({ metaKey: true })}
        onKeyDown={onKeyDown}
        // The hover actions (a 20 px "…" at 4 px from the edge) take the end of the row; the title's ellipsis moves in for them.
        className={cn("pl-8 group-hover/menu-item:pr-7 group-has-focus-visible/menu-item:pr-7 group-data-[keep=true]/menu-item:pr-7", state === "unread" && "font-medium text-foreground")}
      >
        <Truncate lazy side="right" className={cn("flex-1", thread.titling && "animate-pulse motion-reduce:animate-none motion-reduce:opacity-60")}>
          {thread.title}
        </Truncate>
      </SidebarMenuButton>
      {mark}
      <SidebarMenuTrail keep={menuOpen}>
        <MenuTrigger handle={list.rowMenu} payload={itemKey} render={<SidebarMenuAction aria-label="Conversation actions" />}>
          <Icon icon={icons.more} />
        </MenuTrigger>
      </SidebarMenuTrail>
    </div>
  );
}

/**
 * A chat folder's row: its name opens the folder's page, the chevron (or ← and →) opens and closes it
 * in place. The "…" and the chevron sit at the row's end on hover and focus, like a conversation's "…".
 */
export function FolderRow({ itemKey, space, folder, open, active, page, menuOpen }: { itemKey: string; space: string; folder: Notebook; open: boolean; active: boolean; page: boolean; menuOpen: boolean }) {
  const list = useList();
  const name = folderName(folder);
  return (
    <div className="group/menu-item relative" data-slot="sidebar-menu-item" data-keep={menuOpen || undefined}>
      <SidebarMenuButton
        // The list draws the selected fill as one highlight gliding between rows (SpacesList).
        glide
        isActive={active}
        aria-current={page ? "page" : undefined}
        aria-expanded={open}
        data-nav-row=""
        onClick={() => openFolder(space, folder.id)}
        onKeyDown={(e) => {
          if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
          e.preventDefault();
          expand(space, folder.id, e.key === "ArrowRight");
        }}
        className="group-hover/menu-item:pr-12 group-has-focus-visible/menu-item:pr-12 group-data-[keep=true]/menu-item:pr-12"
      >
        <FolderMark folder={folder} />
        <Truncate lazy side="right" className="flex-1">
          {name}
        </Truncate>
      </SidebarMenuButton>
      {/* The "…" and the chevron show on hover and focus only, as other rows' actions do; at rest a folder row is its mark and name. */}
      <SidebarMenuTrail keep={menuOpen}>
        <MenuTrigger handle={list.rowMenu} payload={itemKey} render={<SidebarMenuAction aria-label={`${name} actions`} />}>
          <Icon icon={icons.more} />
        </MenuTrigger>
        <SidebarMenuAction tabIndex={-1} aria-expanded={open} aria-label={`${open ? "Collapse" : "Expand"} ${name}`} onClick={() => expand(space, folder.id, !open)}>
          <Icon icon={icons.chevronRight} className={cn("transition-transform duration-150 ease-out-soft", open && "rotate-90")} />
        </SidebarMenuAction>
      </SidebarMenuTrail>
    </div>
  );
}

/** Jump to any folder from the sticky heading, even while the list is folded. */
export function FolderSearch({ space }: { space: string }) {
  const folders = useSpaceFolders(space).items;
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <Combobox
      items={folders}
      autoHighlight
      open={open}
      onOpenChange={setOpen}
      value={null}
      itemToStringLabel={(f: Notebook) => folderName(f)}
      isItemEqualToValue={(a: Notebook, b: Notebook) => a.id === b.id}
      onValueChange={(f: Notebook | null) => {
        if (!f) return;
        setOpen(false);
        foldFolders(space, false);
        useFiling.setState({ reveal: folderKey(space, f.id) });
        openFolder(space, f.id);
      }}
    >
      <Tooltip>
        <ComboboxTrigger
          ref={anchor}
          aria-label="Find a folder"
          // ↑/↓ move through the sidebar's rows, as on every other row; Enter and Space open the list.
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") e.preventBaseUIHandler();
            // Open, but focus not yet moved into the search: Escape still puts it away.
            else if (e.key === "Escape" && open) {
              e.preventDefault();
              setOpen(false);
            } else if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              e.preventBaseUIHandler();
              setOpen(true);
            }
          }}
          render={<TooltipTrigger render={<SidebarMenuAction className="pointer-events-auto mr-1 ml-auto data-popup-open:bg-accent data-popup-open:text-foreground" />} />}
        >
          <Icon icon={icons.search} />
        </ComboboxTrigger>
        <TooltipPopup>Find a folder</TooltipPopup>
      </Tooltip>
      <ComboboxPopup anchor={anchor} side="right" align="start" sideOffset={8} className="w-64">
        <ComboboxSearchInput placeholder="Search folders" aria-label="Search folders" />
        <ComboboxEmpty>No folders match</ComboboxEmpty>
        <ComboboxList>
          {(f: Notebook) => (
            <ComboboxItem key={f.id} value={f} selectedFill={false}>
              <FolderMark folder={f} />
              <Truncate className="min-w-0 flex-1">{folderName(f)}</Truncate>
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );
}

/**
 * One windowed row at its offset in its group. It slides when rows above it
 * come or go and fades in when it is new to the list (not when it scrolls in
 * or a page of older ones arrives). A deleted row stays a moment as a ghost
 * (`leaving`) to fade out; one scrolling out simply goes.
 */
export const RowSlot = memo(function RowSlot({ y, step = 0, fresh, leaving = false, nested, ...row }: RowProps & { y: number; step?: number; fresh: boolean; /** Inside a folder: indented under it, by `NESTED_INDENT`. */ nested?: boolean; leaving?: boolean }) {
  return (
    <li
      data-slide=""
      data-enter=""
      data-chat-folder={row.folderId}
      data-item-key={leaving ? undefined : row.itemKey}
      aria-hidden={leaving || undefined}
      className={cn("absolute inset-x-0 top-0 h-7", nested && "pl-5", fresh && !leaving && "animate-in fade-in duration-200", leaving && "pointer-events-none opacity-0 transition-opacity duration-150")}
      style={{ transform: `translateY(${y}px)`, "--i": step } as CSSProperties}
    >
      <ThreadRowItem {...row} />
    </li>
  );
});

export type LoaderMode = "loading" | "failed" | "more";

/**
 * The quiet row at the end of the loaded run: a skeleton while the next page
 * loads, a retry when it couldn't, or "Show older" once a space with more
 * spaces below it has loaded its share on its own (so scrolling on reaches the
 * next space instead of paging through every conversation of this one).
 */
export function LoaderRow({ itemKey, space, mode, y }: { itemKey: string; space: string; mode: LoaderMode; y: number }) {
  const list = useList();
  return (
    <li data-slide="" data-item-key={itemKey} className="absolute inset-x-0 top-0 h-7" style={{ transform: `translateY(${y}px)` }}>
      {mode === "failed" ? (
        <RowError className="h-7 pl-8" message="Couldn’t load older conversations" onRetry={() => list.retryMore(space)} />
      ) : mode === "more" ? (
        <SidebarMenuButton data-nav-row="" tone="muted" onClick={() => list.showOlder(space)} className="pl-8">
          <span className="flex-1 truncate">Show older</span>
        </SidebarMenuButton>
      ) : (
        <SidebarMenuSkeleton index={3} className="pl-8" />
      )}
    </li>
  );
}
