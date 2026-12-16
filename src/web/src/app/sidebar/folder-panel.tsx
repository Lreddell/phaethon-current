import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { Notebook } from "#shared/notebooks.ts";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { Truncate, TruncateTips } from "@/components/truncate";
import { RowHighlightGroup } from "@/components/ui/row-highlight";
import { SearchField, SearchFieldAction } from "@/components/ui/search-field";
import { SidebarContent, SidebarMenuBadge, SidebarMenuButton } from "@/components/ui/sidebar";
import { FolderMark } from "@/features/folders/FolderControls";
import { closePanel, folderName, useFiling } from "@/features/folders/folders";
import { relativeTime } from "@/lib/platform";
import { cn } from "@/lib/utils";
import { DRAFT, useNav, type ThreadRow } from "../store";
import { byRecency, foldTitle } from "./layout";
import { useSpaceFolders } from "./rows";

/**
 * Every chat folder of the space and every conversation in each, in a column
 * that slides out beside the sidebar ("All folders", "All 12 conversations").
 * The sidebar lists only a few of each; this is where the rest are. A search
 * narrows folders by name and conversations by title. Choosing a conversation
 * opens it and puts the panel away, as do Esc and a click outside it; focus
 * goes back to the row that opened it. In a compact window it takes the
 * floating sidebar's place, with Back.
 */

type Group = { folder: Notebook; rows: ThreadRow[] };

const rowsIn = (root: HTMLElement | null) => [...(root?.querySelectorAll<HTMLElement>("[data-panel-row]") ?? [])];

export function FolderPanel({ space, inline = false }: { space: string; inline?: boolean }) {
  const panel = useFiling((s) => s.panel);
  const folders = useSpaceFolders(space);
  const loaded = useNav((s) => s.threads[space]?.data);
  const shown = useNav((s) => (s.settings === null && s.view === "chat" ? s.open[space] : undefined));
  const draftIn = useFiling((s) => s.drafts[space]);
  const [text, setText] = useState("");
  const query = foldTitle(text);
  const root = useRef<HTMLElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const opener = useRef<Element | null>(null);

  const groups = useMemo<Group[]>(() => {
    const chats = folders.chats ?? {};
    const byId = new Map(folders.items.map((f) => [f.id, [] as ThreadRow[]]));
    const seen = new Set<string>();
    // A loaded row is the freshest copy (a rename, a new reply); the core's list has the ones not loaded.
    for (const t of [...(loaded ?? []), ...(folders.rows ?? [])]) {
      if (seen.has(t.id)) continue;
      seen.add(t.id);
      byId.get(chats[t.id] ?? "")?.push(t);
    }
    return folders.items.map((folder) => ({ folder, rows: byId.get(folder.id)!.sort(byRecency) }));
  }, [folders, loaded]);
  const filtered = useMemo(() => {
    if (!query) return groups;
    return groups
      .map((g) => (foldTitle(folderName(g.folder)).includes(query) ? g : { ...g, rows: g.rows.filter((t) => foldTitle(t.title).includes(query)) }))
      .filter((g) => g.rows.length || foldTitle(folderName(g.folder)).includes(query));
  }, [groups, query]);

  // Opening: note what opened it, then focus the folder it opened on (else the search field).
  useLayoutEffect(() => {
    opener.current = document.activeElement;
    const at = panel?.folder ? root.current?.querySelector<HTMLElement>(`[data-panel-folder="${CSS.escape(panel.folder)}"]`) : null;
    if (at) {
      at.scrollIntoView({ block: "start" });
      at.focus({ preventScroll: true });
    } else field.current?.focus();
    // Closing hands focus back to the row that opened it, unless focus moved on to what was chosen.
    const box = root.current;
    return () => {
      const el = opener.current;
      const focus = document.activeElement;
      if (el instanceof HTMLElement && el.isConnected && (!focus || focus === document.body || box?.contains(focus))) el.focus({ preventScroll: true });
    };
  }, [panel?.space, panel?.folder]);

  // A click anywhere else puts it away (the sidebar's rows that open it toggle it themselves).
  useEffect(() => {
    if (inline) return;
    const away = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (!t || root.current?.contains(t) || t.closest("[role=menu], [role=dialog], [role=alertdialog]")) return;
      closePanel();
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [inline]);

  const choose = (t: ThreadRow) => {
    closePanel();
    useNav.getState().ensureThread(space, t);
    void useNav.getState().openThread(space, t.id);
  };
  const openFolder = (f: Notebook) => {
    closePanel();
    void useNav.getState().newChat(space, f.id);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === "Escape" && !e.defaultPrevented) {
      e.preventDefault();
      e.stopPropagation();
      closePanel();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    const rows = rowsIn(root.current);
    const inField = e.target === field.current;
    if (inField && e.key !== "ArrowDown") return;
    const at = rows.indexOf(e.target as HTMLElement);
    e.preventDefault();
    if (e.key === "Home") rows[0]?.focus();
    else if (e.key === "End") rows.at(-1)?.focus();
    else if (e.key === "ArrowDown") rows[inField ? 0 : Math.min(rows.length - 1, at + 1)]?.focus();
    else if (at <= 0) field.current?.focus();
    else rows[at - 1]?.focus();
  };

  return (
    <section
      ref={root}
      aria-label="All folders"
      onKeyDown={onKeyDown}
      data-slot="folder-panel"
      className={cn(
        "flex min-h-0 flex-col bg-sidebar text-sidebar-foreground",
        inline
          ? "h-full w-full"
          : "absolute inset-y-0 left-full z-(--z-sheet) w-(--sidebar-width) border-r shadow-popup motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-left-2 motion-safe:duration-200",
      )}
    >
      <div className="flex shrink-0 flex-col gap-(--pane-row-gap) px-2 pt-(--pane-top)">
        <div className="flex h-(--pane-row-height) items-center gap-1">
          {inline ? (
            <SidebarMenuButton onClick={closePanel} className="w-auto">
              <Icon icon={icons.chevronLeft} />
              <span>Back</span>
            </SidebarMenuButton>
          ) : null}
          <h2 className={cn("min-w-0 flex-1 truncate text-sm font-medium text-foreground", !inline && "pl-2")}>Folders</h2>
          {inline ? null : (
            <button
              type="button"
              aria-label="Close folders"
              onClick={closePanel}
              className="flex size-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Icon icon={icons.close} className="size-4" />
            </button>
          )}
        </div>
        <SearchField
          ref={field}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onClear={() => setText("")}
          placeholder="Search folders and conversations"
          aria-label="Search folders and conversations"
          trailing={
            text ? (
              <SearchFieldAction aria-label="Clear search" onClick={() => setText("")}>
                <Icon icon={icons.close} />
              </SearchFieldAction>
            ) : null
          }
        />
      </div>
      <TruncateTips>
        <SidebarContent fade="end" className="mt-3 px-2 pb-3">
          {filtered.length ? null : <p className="flex h-7 items-center pl-2 text-xs text-subtle-foreground">Nothing matches “{text.trim()}”</p>}
          <RowHighlightGroup>
            {filtered.map(({ folder, rows }) => {
              const home = shown === DRAFT && draftIn === folder.id;
              return (
                <ul key={folder.id} aria-label={folderName(folder)} className="mb-2 flex flex-col gap-px">
                  <li className="group/menu-item relative">
                    <SidebarMenuButton
                      data-panel-row=""
                      data-panel-folder={folder.id}
                      isActive={home}
                      aria-current={home ? "page" : undefined}
                      onClick={() => openFolder(folder)}
                      className="font-medium text-foreground"
                    >
                      <FolderMark folder={folder} />
                      <Truncate lazy side="right" className="flex-1">
                        {folderName(folder)}
                      </Truncate>
                      <SidebarMenuBadge className="group-hover/menu-item:visible group-has-focus-visible/menu-item:visible">{rows.length || null}</SidebarMenuBadge>
                    </SidebarMenuButton>
                  </li>
                  {rows.map((t) => {
                    const on = shown === t.id;
                    return (
                      <li key={t.id} className="group/menu-item relative pl-5">
                        <SidebarMenuButton data-panel-row="" isActive={on} aria-current={on ? "page" : undefined} onClick={() => choose(t)} className="pl-8">
                          <Truncate lazy side="right" className="flex-1">
                            {t.title}
                          </Truncate>
                          <SidebarMenuBadge className="group-hover/menu-item:visible group-has-focus-visible/menu-item:visible">{relativeTime(t.updated)}</SidebarMenuBadge>
                        </SidebarMenuButton>
                      </li>
                    );
                  })}
                  {rows.length || query ? null : (
                    <li className="flex h-7 items-center pl-13 text-xs text-subtle-foreground">No conversations yet</li>
                  )}
                </ul>
              );
            })}
          </RowHighlightGroup>
        </SidebarContent>
      </TruncateTips>
    </section>
  );
}
