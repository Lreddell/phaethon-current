import { create } from "zustand";
import type { Folders, Notebook } from "#shared/notebooks.ts";
import type { ThreadRow } from "@/app/store";
import { toast } from "@/components/toast";
import { shortCourseName } from "@/features/courses/lib/course-name";
import { useQuery, invalidate } from "@/lib/query";
import { errorText, invoke } from "@/lib/core";

type FolderList = Folders & { rows: ThreadRow[] };
type Request =
  /** New (no `folder`) or edit; a new one can take `thread` in with it, or become the recording's destination (`select`). */
  | { type: "edit"; space: string; folder?: Notebook; select?: boolean; thread?: string }
  | { type: "remove"; space: string; folder: Notebook };

type State = {
  dialog: Request | null;
  ask: Record<string, string>;
  /** Open folders, by `folderKey`. */
  expanded: Record<string, boolean>;
  /** Spaces whose Folders block is folded away. */
  folded: Record<string, boolean>;
  /** When each folder (by `folderKey`) was made or last had a conversation moved in, for choosing which folders the sidebar shows. */
  used: Record<string, number>;
  /** A folder (by `folderKey`) to scroll into view once the sidebar lists it. */
  reveal: string | null;
  /** The panel of every folder beside the sidebar, and the folder it opened on. */
  panel: { space: string; folder?: string } | null;
  drafts: Record<string, string>;
  destinations: Record<string, string>;
  recordRequests: Record<string, number>;
};

/** Open folders, folded blocks and use times last across launches, as the sidebar's other folds do. */
const SAVED = "phaethon.chatFolders";
type Saved = Pick<State, "expanded" | "folded" | "used">;
function readSaved(): Saved {
  try {
    const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(SAVED);
    const v = raw ? (JSON.parse(raw) as Partial<Saved>) : {};
    return { expanded: v.expanded ?? {}, folded: v.folded ?? {}, used: v.used ?? {} };
  } catch {
    return { expanded: {}, folded: {}, used: {} };
  }
}

export const useFiling = create<State>(() => ({
  dialog: null,
  ask: {},
  ...readSaved(),
  reveal: null,
  panel: null,
  drafts: {},
  destinations: {},
  recordRequests: {},
}));
useFiling.subscribe((s, prev) => {
  if (s.expanded === prev.expanded && s.folded === prev.folded && s.used === prev.used) return;
  try {
    localStorage.setItem(SAVED, JSON.stringify({ expanded: s.expanded, folded: s.folded, used: s.used }));
  } catch {
    // Private window: folders stay as they are for the session.
  }
});

export const showDialog = (dialog: Request | null) => useFiling.setState({ dialog });
export const folderKey = (space: string, id: string) => space + "/" + id;
export function expand(space: string, id: string, open = true) {
  useFiling.setState((s) => (!!s.expanded[folderKey(space, id)] === open ? s : { expanded: { ...s.expanded, [folderKey(space, id)]: open } }));
}
/** Folds every folder of `space` but `keep`, and opens `keep`. */
export function expandOnly(space: string, keep: string | undefined) {
  useFiling.setState((s) => {
    const prefix = space + "/";
    const next = Object.fromEntries(Object.entries(s.expanded).filter(([k, v]) => v && !k.startsWith(prefix)));
    if (keep) next[folderKey(space, keep)] = true;
    const same = Object.keys(next).length === Object.values(s.expanded).filter(Boolean).length && Object.keys(next).every((k) => s.expanded[k]);
    return same ? s : { expanded: next };
  });
}
export function foldFolders(space: string, folded: boolean) {
  useFiling.setState((s) => ({ folded: { ...s.folded, [space]: folded } }));
}
export function markUsed(space: string, id: string) {
  useFiling.setState((s) => ({ used: { ...s.used, [folderKey(space, id)]: Date.now() } }));
}
export function destination(space: string, id: string) {
  useFiling.setState((s) => ({
    destinations: { ...s.destinations, [space]: id },
    ...(id ? { recordRequests: { ...s.recordRequests, [space]: (s.recordRequests[space] ?? 0) + 1 } } : {}),
  }));
}
export function draftFolder(space: string, id: string) {
  useFiling.setState((s) => ({ drafts: { ...s.drafts, [space]: id } }));
}
export const openPanel = (space: string, folder?: string) => useFiling.setState({ panel: { space, folder } });
export const closePanel = () => useFiling.setState({ panel: null });

/** Files a conversation in a folder ("" takes it out of its folder); the folder opens to show it. */
export function moveChat(space: string, thread: string, folder: string): Promise<void> {
  return invoke("folder_move_chat", { space, thread, folder }).then(
    () => {
      if (folder) {
        expand(space, folder);
        markUsed(space, folder);
      }
      invalidate(foldersKey(space));
    },
    (e) => {
      toast.error("Couldn’t move the conversation", errorText(e));
    },
  );
}

/** A folder's name as shown: a course folder reads as the course's short name; the name on disk stays as it is. */
export function folderName(folder: Notebook): string {
  return folder.course ? shortCourseName(folder.name) || folder.name : folder.name;
}

export const foldersKey = (space: string) => "folders:" + space;
export function useFolders(space: string | null) {
  return useQuery(space ? foldersKey(space) : null, () => invoke<FolderList>("folders_list", { space }));
}
export const EMPTY: Notebook[] = [];
export function useItems(space: string | null) {
  const list = useFolders(space);
  return list.data?.items ?? EMPTY;
}
