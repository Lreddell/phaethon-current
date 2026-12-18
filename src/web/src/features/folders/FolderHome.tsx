import { useEffect, useMemo, useState } from "react";
import type { Notebook } from "#shared/notebooks.ts";
import type { SpaceView } from "@/app/api";
import { Header } from "@/app/Header";
import { byRecency } from "@/app/sidebar/layout";
import { FolderMenuItems, useSpaceFolders } from "@/app/sidebar/rows";
import { chatKey, DRAFT, useNav, type ThreadRow } from "@/app/store";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { Truncate } from "@/components/truncate";
import { Button } from "@/components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "@/components/ui/menu";
import { ChatView } from "@/features/chat/ChatView";
import { useCatalog } from "@/features/chat/catalog";
import { useChats } from "@/features/chat/store";
import { Composer } from "@/features/chat/components/Composer";
import { FolderMark } from "@/features/folders/FolderControls";
import { folderKey, folderName, useFiling } from "@/features/folders/folders";
import { relativeTime } from "@/lib/platform";

/**
 * A space's chat pane: the open conversation, or, while a new chat is
 * started in a folder (the folder's row was chosen), that folder's page.
 */
export function ChatPane({ space }: { space: SpaceView }) {
  const folderId = useFiling((s) => s.drafts[space.id]);
  const draft = useNav((s) => s.open[space.id] === DRAFT);
  const folder = useSpaceFolders(draft && folderId ? space.id : null).items.find((f) => f.id === folderId);
  return draft && folder ? <FolderHome key={folder.id} space={space} folder={folder} /> : <ChatView space={space} />;
}

const noop = () => {};

/** How many of a folder's conversations its page lists until "Show all". */
const RECENT = 3;

/**
 * A chat folder's page, laid out as the new chat is: the folder's mark and
 * name a little above centre, the composer under them (its first message
 * starts a conversation filed in the folder), and the folder's newest
 * conversations under that. "Show all" (here, or in the sidebar) lists every
 * one. Its actions are in the title bar's "…".
 */
export function FolderHome({ space, folder }: { space: SpaceView; folder: Notebook }) {
  const folders = useSpaceFolders(space.id);
  // The page stands in for the new chat's (ChatView), so it loads what that one would: the model the composer's
  // picker shows, and the models to pick from. Without this the picker stayed an empty placeholder.
  const loadChat = useChats((s) => s.load);
  const loadCatalog = useCatalog((s) => s.load);
  useEffect(() => void loadChat(space.id, DRAFT), [space.id, loadChat]);
  useEffect(() => void loadCatalog(), [loadCatalog]);
  const loaded = useNav((s) => s.threads[space.id]?.data);
  const listAll = useFiling((s) => s.listAll === folderKey(space.id, folder.id));
  const [all, setAll] = useState(listAll);
  // "Show all" in the sidebar while the page is already open.
  useEffect(() => {
    if (listAll) setAll(true);
  }, [listAll]);
  const rows = useMemo(() => {
    const chats = folders.chats ?? {};
    const seen = new Set<string>();
    const out: ThreadRow[] = [];
    // A loaded row is the freshest copy (a rename, a new reply); the core's list has the ones not loaded.
    for (const t of [...(loaded ?? []), ...(folders.rows ?? [])]) {
      if (seen.has(t.id) || chats[t.id] !== folder.id) continue;
      seen.add(t.id);
      out.push(t);
    }
    return out.sort(byRecency);
  }, [folders, loaded, folder.id]);
  const name = folderName(folder);
  const shown = all ? rows : rows.slice(0, RECENT);
  const open = (t: ThreadRow, fresh = false) => {
    useNav.getState().ensureThread(space.id, t);
    void useNav.getState().openThread(space.id, t.id, { fresh });
  };
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <Header
        actions={
          <Menu>
            <MenuTrigger render={<Button variant="ghost-muted" size="icon-sm" aria-label={`${name} actions`} />}>
              <Icon icon={icons.more} className="size-4.5" />
            </MenuTrigger>
            <MenuPopup align="end">
              <FolderMenuItems space={space.id} folder={folder} home Item={MenuItem} Separator={MenuSeparator} />
            </MenuPopup>
          </Menu>
        }
      />
      <div className="page-scroll scroll-fade-top flex min-h-0 flex-1 flex-col">
        {/* The new chat's welcome (ChatView): the heading and the composer are one group a little above centre. */}
        <div className="flex shrink-0 grow-2 flex-col items-center justify-end px-8 pt-10">
          <div className="mb-5 flex max-w-(--chat-max-width) flex-col items-center gap-3 text-center">
            <FolderMark folder={folder} className="size-5" />
            <h1 className="type-display [overflow-wrap:anywhere]">{name}</h1>
          </div>
        </div>
        <div className="relative z-10 shrink-0 px-8">
          <Composer key={folder.id} draftKey={chatKey(space.id, DRAFT)} space={space} edit={null} onEditDone={noop} hero />
        </div>
        <div className="flex shrink-0 grow-3 flex-col items-center px-8 pb-6">
          {rows.length ? (
            <section aria-label={`Conversations in ${name}`} className="mt-5 flex w-full max-w-(--chat-max-width) flex-col">
              <ul className="flex flex-col gap-px">
                {shown.map((t) => (
                  <li key={t.id}>
                    <button
                      type="button"
                      onClick={(e) => open(t, e.metaKey || e.ctrlKey)}
                      onAuxClick={(e) => e.button === 1 && open(t, true)}
                      className="flex h-9 w-full min-w-0 items-center gap-3 rounded-lg px-3 text-left text-sm outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <Icon icon={icons.chat} className="shrink-0 text-icon-muted" />
                      <Truncate className="min-w-0 flex-1">{t.title}</Truncate>
                      <span className="shrink-0 type-meta">{relativeTime(t.updated)}</span>
                    </button>
                  </li>
                ))}
                {rows.length > RECENT ? (
                  <li>
                    <button
                      type="button"
                      aria-expanded={all}
                      onClick={() => setAll(!all)}
                      className="flex h-9 w-full min-w-0 items-center gap-3 rounded-lg px-3 text-left text-muted-foreground text-sm outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <Icon icon={all ? icons.chevronUp : icons.more} className="shrink-0 text-icon-muted" />
                      {all ? "Show fewer" : `Show all ${rows.length} conversations`}
                    </button>
                  </li>
                ) : null}
              </ul>
            </section>
          ) : null}
        </div>
      </div>
    </div>
  );
}
