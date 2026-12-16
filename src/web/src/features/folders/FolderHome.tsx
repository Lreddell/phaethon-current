import { useMemo } from "react";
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
import { Composer } from "@/features/chat/components/Composer";
import { FolderMark } from "@/features/folders/FolderControls";
import { folderName, useFiling } from "@/features/folders/folders";
import { relativeTime } from "@/lib/platform";

/**
 * A space's chat pane: the open conversation, or, while a new chat is
 * started in a folder (the folder's row was chosen), that folder's page.
 */
export function ChatPane({ space }: { space: SpaceView }) {
  const folderId = useFiling((s) => s.drafts[space.id]);
  const draft = useNav((s) => s.open[space.id] === DRAFT);
  const folder = useSpaceFolders(draft && folderId ? space.id : null).items.find((f) => f.id === folderId);
  return draft && folder ? <FolderHome space={space} folder={folder} /> : <ChatView space={space} />;
}

const noop = () => {};

/**
 * A chat folder's page: its name (a course folder's course under it), the
 * composer, whose first message starts a conversation filed in the folder,
 * and every conversation in it, newest first. The sidebar lists only a few of
 * them; this is where they all are. Its actions are in the title bar's "…".
 */
export function FolderHome({ space, folder }: { space: SpaceView; folder: Notebook }) {
  const folders = useSpaceFolders(space.id);
  const loaded = useNav((s) => s.threads[space.id]?.data);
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
      <div className="page-scroll scroll-fade-top min-h-0 flex-1">
        <div className="@container/page mx-auto flex min-h-full w-full max-w-(--page-max-width) flex-col gap-6 px-8 pt-10 pb-16 @max-3xl/page:px-6">
          <div className="flex min-w-0 items-start gap-2.5">
            <FolderMark folder={folder} className="mt-0.5 size-5" />
            <div className="flex min-w-0 flex-col gap-1">
              <h1 className="type-title [overflow-wrap:anywhere]">{name}</h1>
              {folder.course ? <p className="type-meta [overflow-wrap:anywhere]">{folder.name}</p> : null}
            </div>
          </div>
          <Composer key={folder.id} draftKey={chatKey(space.id, DRAFT)} space={space} edit={null} onEditDone={noop} hero />
          {rows.length ? (
            <section aria-labelledby="folder-conversations" className="flex flex-col gap-2">
              <h2 id="folder-conversations" className="type-heading">
                Conversations
              </h2>
              <ul className="flex flex-col gap-px">
                {rows.map((t) => (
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
              </ul>
            </section>
          ) : null}
        </div>
      </div>
    </div>
  );
}
