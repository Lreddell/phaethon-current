import { useState } from "react";
import { folderIcons, type FolderIcon, type Folders, type Notebook } from "#shared/notebooks.ts";
import { HUES } from "@/app/NewSpaceDialog";
import { FieldError } from "@/components/errors";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ConfirmDialog } from "@/features/settings/ui";
import { toast } from "@/components/toast";
import { errorText, invoke } from "@/lib/core";
import { invalidate } from "@/lib/query";
import { cn } from "@/lib/utils";
import { destination, draftFolder, expand, foldFolders, folderKey, foldersKey, markUsed, moveChat, showDialog, useFiling } from "./folders";

/** The icon choices' names, which are also the picker buttons' accessible names. */
const ICON_NAMES: Record<FolderIcon, string> = {
  folder: "Folder",
  courses: "Graduation cap",
  study: "Cards",
  plan: "Calendar",
  mic: "Microphone",
  chat: "Chat",
  fileText: "Document",
  fileCode: "Code",
  research: "Globe",
  fileAudio: "Audio",
};

/** A folder's glyph in the muted icon colour, the one folder mark everywhere; a course folder always shows the course glyph. */
export function FolderMark({ folder, className }: { folder: Pick<Notebook, "icon" | "course">; className?: string }) {
  return <Icon icon={folder.course ? icons.courses : icons[folder.icon]} className={cn("shrink-0 text-icon-muted", className)} />;
}

export function FolderDialogs() {
  const dialog = useFiling((s) => s.dialog);
  if (!dialog) return null;
  return <FolderDialog key={`${dialog.type}:${dialog.space}:${dialog.folder?.id ?? "new"}`} request={dialog} />;
}

function FolderDialog({ request }: { request: NonNullable<ReturnType<typeof useFiling.getState>["dialog"]> }) {
  const { space } = request;
  const initial = request.folder;
  // A folder's hue is kept in the file for older versions; the sidebar no longer colours folders.
  const [folder, set] = useState<Notebook>(initial ?? { id: "", name: "", icon: "folder", hue: HUES[0]! });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  function close() {
    showDialog(null);
  }
  async function save() {
    if (busy) return;
    setBusy(true);
    try {
      const { id } = await invoke<{ id: string; folders: Folders }>("folder_edit", { space, folder, remove: request.type === "remove" });
      if (request.type === "edit" && request.select) destination(space, id);
      if (request.type === "edit" && !initial) {
        // A new folder shows in the sidebar (its block unfolded) and is scrolled into view there.
        markUsed(space, id);
        foldFolders(space, false);
        useFiling.setState({ reveal: folderKey(space, id) });
        if (request.thread) await moveChat(space, request.thread, id);
        else expand(space, id);
      }
      if (request.type === "remove") {
        if (useFiling.getState().drafts[space] === id) draftFolder(space, "");
        if (useFiling.getState().destinations[space] === id) destination(space, "");
      }
      invalidate(foldersKey(space));
      close();
    } catch (e) {
      if (request.type === "remove") toast.error("Couldn’t delete the folder", errorText(e));
      else setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  if (request.type === "remove")
    return (
      <ConfirmDialog open onOpenChange={close} title={`Delete “${folder.name}”?`} confirm="Delete" destructive onConfirm={() => void save()}>
        Its conversations stay in the list. Transcripts stay in Files.
      </ConfirmDialog>
    );
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <DialogPopup className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{initial ? "Edit folder" : "New folder"}</DialogTitle>
        </DialogHeader>
        <DialogPanel className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="folder-name">Name</Label>
            <Input
              id="folder-name"
              autoFocus
              value={folder.name}
              maxLength={100}
              onChange={(e) => set({ ...folder, name: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Enter" && folder.name.trim() && !e.nativeEvent.isComposing) void save();
              }}
            />
          </div>
          {folder.course ? null : (
            <div className="space-y-1.5">
              <Label>Icon</Label>
              <div className="flex flex-wrap gap-1">
                {folderIcons.map((icon) => (
                  <Button
                    key={icon}
                    size="icon-sm"
                    variant={folder.icon === icon ? "secondary" : "ghost"}
                    aria-label={ICON_NAMES[icon]}
                    aria-pressed={folder.icon === icon}
                    onClick={() => set({ ...folder, icon })}
                  >
                    <FolderMark folder={{ icon }} />
                  </Button>
                ))}
              </div>
            </div>
          )}
          <FieldError>{error}</FieldError>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={close}>
            Cancel
          </Button>
          <Button size="sm" pending={busy} disabled={!folder.name.trim()} onClick={() => void save()}>
            {initial ? "Save" : "Create folder"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
