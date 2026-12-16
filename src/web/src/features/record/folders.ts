import { create } from "zustand";
import type { Folders, Notebook } from "#shared/notebooks.ts";
import type { ThreadRow } from "@/app/store";
import { useQuery } from "@/lib/query";
import { invoke } from "@/lib/core";

type FolderList = Folders & { rows: ThreadRow[] };
type Request =
  | { type: "edit"; space: string; folder?: Notebook; select?: boolean }
  | { type: "remove"; space: string; folder: Notebook }
  | { type: "move"; space: string; thread: string };

type State = {
  dialog: Request | null;
  ask: Record<string, string>;
  expanded: Record<string, boolean>;
  drafts: Record<string, string>;
  destinations: Record<string, string>;
  recordRequests: Record<string, number>;
};
export const useFiling = create<State>(() => ({ dialog: null, ask: {}, expanded: {}, drafts: {}, destinations: {}, recordRequests: {} }));
export const showDialog = (dialog: Request | null) => useFiling.setState({ dialog });
export const folderKey = (space: string, id: string) => space + "/" + id;
export function expand(space: string, id: string, open = true) {
  useFiling.setState((s) => ({ expanded: { ...s.expanded, [folderKey(space, id)]: open } }));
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

export const foldersKey = (space: string) => "folders:" + space;
export function useFolders(space: string | null) {
  return useQuery(space ? foldersKey(space) : null, () => invoke<FolderList>("folders_list", { space }));
}
export const EMPTY: Notebook[] = [];
export function useItems(space: string | null) {
  const list = useFolders(space);
  return list.data?.items ?? EMPTY;
}
