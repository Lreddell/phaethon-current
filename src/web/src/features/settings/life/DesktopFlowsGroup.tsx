import { useState } from "react";
import type { DesktopFlow } from "#shared/workflows";
import { cleanMessage, FieldError } from "@/components/errors";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { toast } from "@/components/toast";
import { Truncate } from "@/components/truncate";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "@/components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@/components/ui/tooltip";
import { invoke } from "@/lib/core";
import { invalidate } from "@/lib/query";
import { ConfirmDialog, EmptyRow, Loader, SettingsGroup, useLoad } from "../ui";
import { pastTime } from "./shared";

/** Settings › Automations › Power Automate flows (Windows): flows the person already has, opened in Power Automate for desktop. */

const loadFlows = () => invoke<{ available: boolean; flows: DesktopFlow[] }>("desktop_flows_get");

export function DesktopFlowsGroup() {
  const state = useLoad(loadFlows, [], "workflows:desktop-flows");
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [confirm, setConfirm] = useState<{ flow: DesktopFlow; action: "open" | "remove" } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const add = async () => {
    setSaving(true);
    setError(null);
    try {
      await invoke("desktop_flow_register", { name, url });
      setAdding(false);
      await state.reload();
    } catch (e) {
      setError(cleanMessage(e));
    } finally {
      setSaving(false);
    }
  };
  const act = async (flow: DesktopFlow, action: "open" | "remove") => {
    try {
      await invoke(action === "remove" ? "desktop_flow_remove" : "desktop_flow_launch", { id: flow.id });
      if (action === "remove") toast.success(`${flow.name} removed`);
      await state.reload();
    } catch (e) {
      toast.error(action === "remove" ? "Couldn’t remove the flow" : `Couldn’t open ${flow.name}`, cleanMessage(e));
    } finally {
      // Recent runs lists the launches too.
      invalidate("workflows:list");
    }
  };

  return (
    <>
      <SettingsGroup
        label="Power Automate flows"
        action={
          state.data?.available ? (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                setName("");
                setUrl("");
                setError(null);
                setAdding(true);
              }}
            >
              <Icon icon={icons.add} />
              Add flow
            </Button>
          ) : null
        }
        note={state.data && !state.data.available ? "Install Power Automate for desktop and sign in to use its flows." : undefined}
      >
        <Loader state={state} errorTitle="Couldn’t load your flows">
          {(view) =>
            view.flows.length === 0 ? (
              <EmptyRow>No flows yet.</EmptyRow>
            ) : (
              view.flows.map((flow) => (
                <div key={flow.id} className="flex items-start gap-3 px-3 py-2.5">
                  <span className="flex size-6 shrink-0 items-center justify-center text-muted-foreground">
                    <Icon icon={icons.automation} className="size-4" />
                  </span>
                  <div className="flex min-w-0 flex-1 flex-col gap-1 pt-0.5">
                    <Truncate className="min-w-0 text-sm">{flow.name}</Truncate>
                    {flow.lastRequest ? (
                      <span className="text-muted-foreground text-xs">
                        Requested {pastTime(flow.lastRequest.at).replace(/^(Just|Today|Yesterday)/, (m) => m.toLowerCase())}
                      </span>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <Button size="icon-xs" variant="ghost-muted" aria-label={`Open ${flow.name}`} disabled={!view.available} onClick={() => setConfirm({ flow, action: "open" })} />
                        }
                      >
                        <Icon icon={icons.play} />
                      </TooltipTrigger>
                      <TooltipPopup>Open in Power Automate</TooltipPopup>
                    </Tooltip>
                    <Menu>
                      <MenuTrigger render={<Button size="icon-xs" variant="ghost-muted" aria-label={`More for ${flow.name}`} />}>
                        <Icon icon={icons.more} />
                      </MenuTrigger>
                      <MenuPopup align="end" className="w-40">
                        <MenuItem variant="destructive" onClick={() => setConfirm({ flow, action: "remove" })}>
                          <Icon icon={icons.delete} />
                          Remove
                        </MenuItem>
                      </MenuPopup>
                    </Menu>
                  </div>
                </div>
              ))
            )
          }
        </Loader>
      </SettingsGroup>
      <Dialog
        open={adding}
        onOpenChange={(o) => {
          if (!saving) setAdding(o);
        }}
      >
        <DialogPopup className="max-w-md">
          <DialogHeader>
            <DialogTitle>Add a flow</DialogTitle>
          </DialogHeader>
          <DialogPanel className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="desktop-flow-name">Name</Label>
              <Input id="desktop-flow-name" autoFocus value={name} maxLength={80} placeholder="Weekly timesheet" onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="desktop-flow-url">Run link</Label>
              <Input
                id="desktop-flow-url"
                font="mono"
                value={url}
                maxLength={512}
                placeholder="ms-powerautomate:/console/flow/run?…"
                aria-describedby="desktop-flow-url-hint"
                onChange={(e) => setUrl(e.target.value)}
              />
              <p id="desktop-flow-url-hint" className="text-muted-foreground text-xs">
                In Power Automate, open the flow’s Properties and copy its run link.
              </p>
            </div>
            <FieldError>{error}</FieldError>
          </DialogPanel>
          <DialogFooter>
            <Button size="sm" variant="outline" disabled={saving} onClick={() => setAdding(false)}>
              Cancel
            </Button>
            <Button size="sm" pending={saving} disabled={!name.trim() || !url.trim()} onClick={() => void add()}>
              Add flow
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
      <ConfirmDialog
        open={confirm !== null}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={`${confirm?.action === "remove" ? "Remove" : "Open"} ${confirm?.flow.name ?? "flow"}?`}
        confirm={confirm?.action === "remove" ? "Remove" : "Open in Power Automate"}
        destructive={confirm?.action === "remove"}
        onConfirm={() => confirm && void act(confirm.flow, confirm.action)}
      >
        {null}
      </ConfirmDialog>
    </>
  );
}
