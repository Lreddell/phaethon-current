import { commands, Refusal } from "../rpc/registry.ts";
import { spaceDir } from "../core/vault.ts";
import { listThreadsIn, threadSummaryIn } from "../threads/store.ts";
import { editFolder, fileChat, folders } from "./folders.ts";
import { transcriptList } from "./transcripts.ts";

commands({
  folders_list: ({ space }: { space: string }) => {
    const data = folders(space);
    const dir = spaceDir(space);
    // Include older filed chats even when the first page of Recents is all new.
    const rows = Object.keys(data.chats).length ? listThreadsIn(dir).filter((t) => data.chats[t.id]) : [];
    return { ...data, rows };
  },
  folder_edit: editFolder,
  folder_move_chat: ({ space, thread, folder }: { space: string; thread: string; folder: string }) => {
    if (!threadSummaryIn(spaceDir(space), thread)) throw new Refusal("This conversation isn’t saved yet.");
    fileChat(space, thread, folder);
  },
  transcripts_list: ({ space }: { space: string }) => transcriptList(space),
});
