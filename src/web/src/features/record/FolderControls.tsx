import { useState } from "react";
import { folderIcons, type Folders, type Notebook } from "#shared/notebooks.ts";
import { HUES, HuePicker } from "@/app/NewSpaceDialog";
import { DRAFT, useNav } from "@/app/store";
import { FieldError } from "@/components/errors";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "@/components/ui/menu";
import { SidebarMenuAction, SidebarMenuButton, SidebarMenuTrail } from "@/components/ui/sidebar";
import { ConfirmDialog } from "@/features/settings/ui";
import { toast } from "@/components/toast";
import { errorText, invoke } from "@/lib/core";
import { invalidate } from "@/lib/query";
import { draftFolder, destination, expand, folderKey, foldersKey, showDialog, useFiling, useFolders, useItems } from "./folders";

export function FolderMark({ folder }: { folder: Notebook }) {
  return <span className="flex shrink-0" style={{ color: `oklch(0.66 0.14 ${folder.hue})` }}><Icon icon={icons[folder.icon]} /></span>;
}

export function FolderRow({ space, folder }: { space: string; folder: Notebook }) {
  const [menu, setMenu] = useState(false);
  const open = useFiling((s) => !!s.expanded[folderKey(space, folder.id)]);
  const draft = useFiling((s) => s.drafts[space]);
  const active = useNav((s) => s.open[space]);
  const { data } = useFolders(space);
  const selected = useNav((s) => !s.settings && s.view === "chat") &&
    (active && data?.chats[active] === folder.id && !open || active === DRAFT && draft === folder.id);
  const newChat = () => {
    expand(space, folder.id);
    void useNav.getState().newChat(space, folder.id);
  };
  return (
    <div className="group/menu-item relative w-full" data-slot="sidebar-menu-item" data-keep={menu || undefined}>
      <SidebarMenuButton data-nav-row="" aria-expanded={open} isActive={!!selected} title={folder.name} onClick={() => expand(space, folder.id, !open)}
        onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setMenu(true); }}
        className="group/folder pr-7 group-hover/menu-item:pr-14 group-has-focus-visible/menu-item:pr-14">
        <FolderMark folder={folder} />
        <span className="min-w-0 flex-1 truncate">{folder.name}</span>
        <Icon icon={open ? icons.chevronDown : icons.chevronRight} className="size-3 group-hover/menu-item:hidden group-has-focus-visible/menu-item:hidden" />
      </SidebarMenuButton>
      <SidebarMenuTrail keep={menu}>
        <SidebarMenuAction aria-label={`New chat in ${folder.name}`} title="New chat" onClick={newChat}><Icon icon={icons.newChat} /></SidebarMenuAction>
        <Menu open={menu} onOpenChange={setMenu}>
          <MenuTrigger render={<SidebarMenuAction aria-label={`Actions for ${folder.name}`} />}><Icon icon={icons.more} /></MenuTrigger>
          <MenuPopup side="right" align="start">
            <MenuItem onClick={newChat}><Icon icon={icons.newChat} />New chat</MenuItem>
            <MenuItem onClick={() => { destination(space, folder.id); useNav.getState().setView("record"); }}><Icon icon={icons.mic} />Record here</MenuItem>
            <MenuItem onClick={() => showDialog({ type: "edit", space, folder })}><Icon icon={icons.edit} />Edit folder…</MenuItem>
            {!folder.course && <><MenuSeparator /><MenuItem variant="destructive" onClick={() => showDialog({ type: "remove", space, folder })}><Icon icon={icons.delete} />Delete folder…</MenuItem></>}
          </MenuPopup>
        </Menu>
      </SidebarMenuTrail>
    </div>
  );
}

export function FolderDialogs() {
  const dialog = useFiling((s) => s.dialog);
  if (!dialog) return null;
  const key = dialog.type === "move"
    ? `${dialog.type}:${dialog.space}:${dialog.thread}`
    : `${dialog.type}:${dialog.space}:${dialog.folder?.id ?? "new"}`;
  return <FolderDialog key={key} request={dialog} />;
}

function FolderDialog({ request }: { request: NonNullable<ReturnType<typeof useFiling.getState>["dialog"]> }) {
  const { space } = request;
  const initial = request.type !== "move" ? request.folder : undefined;
  const folders = useItems(space);
  const current = useFolders(space).data?.chats;
  const [folder, set] = useState<Notebook>(initial ?? { id: "", name: "", icon: "folder", hue: HUES[0]! });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  function close() { showDialog(null); }
  async function save(target = "") {
    if (busy) return;
    setBusy(true);
    try {
      if (request.type === "move") {
        await invoke("folder_move_chat", { space, thread: request.thread, folder: target });
        if (target) expand(space, target);
      } else {
        const { id } = await invoke<{ id: string; folders: Folders }>("folder_edit", { space, folder, remove: request.type === "remove" });
        if (request.type === "edit" && request.select) destination(space, id);
        if (request.type === "remove") {
          if (useFiling.getState().drafts[space] === id) draftFolder(space, "");
          if (useFiling.getState().destinations[space] === id) destination(space, "");
        }
      }
      invalidate(foldersKey(space));
      close();
    } catch (e) {
      if (request.type === "remove") toast.error("Couldn’t delete folder", errorText(e));
      else setError(errorText(e));
    } finally { setBusy(false); }
  }
  if (request.type === "remove") return (
    <ConfirmDialog open onOpenChange={close} title={`Delete “${folder.name}”?`} confirm="Delete" destructive onConfirm={() => void save()}>
      Chats return to your history. Transcripts stay in Files.
    </ConfirmDialog>
  );
  const move = request.type === "move";
  return (
    <Dialog open onOpenChange={(v) => { if (!v) close(); }}>
      <DialogPopup className="max-w-sm">
        <DialogHeader><DialogTitle>{move ? "Move to folder" : initial ? "Edit folder" : "New folder"}</DialogTitle></DialogHeader>
        <DialogPanel className="space-y-4">
          {request.type === "move" ? (
            <div>
              {folders.map((f) => <SidebarMenuButton key={f.id} disabled={busy} onClick={() => void save(f.id)}>
                <FolderMark folder={f} /><span className="flex-1 truncate">{f.name}</span>{current?.[request.thread] === f.id && <Icon icon={icons.check} />}
              </SidebarMenuButton>)}
              {current?.[request.thread] && <SidebarMenuButton disabled={busy} onClick={() => void save()}><Icon icon={icons.undo} />Remove from folder</SidebarMenuButton>}
              {!folders.length && <p className="text-sm text-muted-foreground">Create a folder in the sidebar first.</p>}
            </div>
          ) : (
            <>
              <div className="space-y-1.5">
                <Label htmlFor="folder-name">Name</Label>
                <Input id="folder-name" autoFocus value={folder.name} maxLength={100} onChange={(e) => set({ ...folder, name: e.target.value })}
                  onKeyDown={(e) => { if (e.key === "Enter" && folder.name.trim() && !e.nativeEvent.isComposing) void save(); }} />
              </div>
              <div className="space-y-1.5"><Label>Icon</Label>
                <div className="flex flex-wrap gap-1">
                  {folderIcons.map((icon) => <Button key={icon} size="icon-sm" variant={folder.icon === icon ? "secondary" : "ghost"}
                    aria-label={icon.replace("fileText", "document").replace("fileCode", "code").replace("fileAudio", "audio")} aria-pressed={folder.icon === icon} onClick={() => set({ ...folder, icon })}>
                    <FolderMark folder={{ ...folder, icon }} />
                  </Button>)}
                </div>
              </div>
              <HuePicker hue={folder.hue} setHue={(hue) => set({ ...folder, hue })} />
            </>
          )}
          <FieldError>{error}</FieldError>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={close}>Cancel</Button>
          {!move && <Button size="sm" pending={busy} disabled={!folder.name.trim()} onClick={() => void save()}>{initial ? "Save" : "Create folder"}</Button>}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
