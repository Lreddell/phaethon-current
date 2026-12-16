import { useState } from "react";
import type { WorkflowRegistration, WorkflowRun, WorkflowRunResult, WorkflowSelection, WorkflowView } from "#shared/workflows";
import { cleanMessage, FieldError, SurfaceError } from "@/components/errors";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { toast } from "@/components/toast";
import { StartTruncate, Truncate } from "@/components/truncate";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "@/components/ui/menu";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@/components/ui/tooltip";
import { invoke } from "@/lib/core";
import { ConfirmDialog, CopyButton, EmptyRow, Row, SettingsGroup, Status, useLoad } from "../ui";
import { DesktopFlowsGroup } from "./DesktopFlowsGroup";
import { ShortcutsGroup } from "./ShortcutsGroup";
import { pastTime, spaceName, type SpaceLite } from "./shared";

/**
 * Settings › Automations, after the schedules: scripts from this computer
 * (PowerShell on Windows, shell scripts on Linux), the Shortcuts agents may
 * run (a Mac), Power Automate flows (Windows), and the runs of all three.
 */

const loadWorkflows = () => invoke<WorkflowView>("workflows_get");
const RUN_STATUS: Record<WorkflowRun["status"], { tone: "ready" | "warning" | "neutral" | "error" | "busy"; text: string }> = {
  running: { tone: "busy", text: "Running" },
  completed: { tone: "ready", text: "Completed" },
  cancelled: { tone: "neutral", text: "Cancelled" },
  "timed-out": { tone: "warning", text: "Timed out" },
  failed: { tone: "error", text: "Failed" },
  interrupted: { tone: "warning", text: "Interrupted" },
  "launch-requested": { tone: "neutral", text: "Opened in Power Automate" },
};

/** A path in a dialog: mono, cut from the start so the file's name shows, with a copy button. */
function PathLine({ path }: { path: string }) {
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <StartTruncate value={path} className="font-mono text-muted-foreground text-xs" />
      <CopyButton text={path} label="Copy path" />
    </div>
  );
}

export function WorkflowsGroup({ spaces, flows }: { spaces: SpaceLite[]; flows: boolean }) {
  const state = useLoad(loadWorkflows, [], "workflows:list");
  const view = state.data;
  const [candidate, setCandidate] = useState<WorkflowSelection | null>(null);
  const [review, setReview] = useState<WorkflowRegistration | null>(null);
  const [remove, setRemove] = useState<WorkflowRegistration | null>(null);
  const [input, setInput] = useState("{}");
  const [output, setOutput] = useState<string | null>(null);
  const [busy, setBusy] = useState<"choose" | "register" | "run" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const choose = async () => {
    setBusy("choose");
    try {
      const picked = await invoke<WorkflowSelection | null>("workflow_choose");
      setError(null);
      setCandidate(picked);
    } catch (e) {
      toast.error("Couldn’t add that script", cleanMessage(e));
    } finally {
      setBusy(null);
    }
  };
  const register = async () => {
    if (!candidate) return;
    setBusy("register");
    setError(null);
    try {
      await invoke("workflow_register", { token: candidate.token });
      setCandidate(null);
      await state.reload();
    } catch (e) {
      setError(cleanMessage(e));
    } finally {
      setBusy(null);
    }
  };
  const open = (workflow: WorkflowRegistration) => {
    setReview(workflow);
    setInput("{}");
    setOutput(null);
    setError(null);
  };
  const run = async () => {
    if (!review) return;
    setBusy("run");
    setError(null);
    setOutput(null);
    try {
      const result = await invoke<WorkflowRunResult>("workflow_run", { id: review.id, digest: review.digest, input });
      setOutput(result.output || (result.run.status === "completed" ? "Completed without output." : null));
      setError(result.error ?? null);
      await state.reload();
    } catch (e) {
      setError(cleanMessage(e));
    } finally {
      setBusy(null);
    }
  };
  const stop = async () => {
    try {
      await invoke("workflow_cancel", { id: review?.id });
    } catch (e) {
      setError(cleanMessage(e));
    }
  };
  const removeScript = async (workflow: WorkflowRegistration) => {
    try {
      await invoke("workflow_remove", { id: workflow.id });
      await state.reload();
      toast.success(`${workflow.name} removed`);
    } catch (e) {
      toast.error("Couldn’t remove the script", cleanMessage(e));
    }
  };

  return (
    <>
      {view && view.platform !== null ? (
        <SettingsGroup
          label="Scripts"
          action={
            view.canRegister ? (
              <Button size="xs" variant="ghost" pending={busy === "choose"} disabled={busy !== null} onClick={() => void choose()}>
                <Icon icon={icons.add} />
                Add script
              </Button>
            ) : null
          }
          note={view.reason}
        >
          {view.workflows.length === 0 ? (
            <EmptyRow>No scripts yet.</EmptyRow>
          ) : (
            view.workflows.map((workflow) => (
              <div key={workflow.id} className="flex items-start gap-3 px-3 py-2.5">
                <span className="flex size-6 shrink-0 items-center justify-center text-muted-foreground">
                  <Icon icon={icons.terminal} className="size-4" />
                </span>
                <div className="flex min-w-0 flex-1 flex-col gap-1 pt-0.5">
                  <Truncate className="min-w-0 text-sm">{workflow.name}</Truncate>
                  <StartTruncate value={workflow.path} className="font-mono text-muted-foreground text-xs" />
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Tooltip>
                    <TooltipTrigger
                      render={<Button size="icon-xs" variant="ghost-muted" aria-label={`Run ${workflow.name}`} disabled={!view.canRegister} onClick={() => open(workflow)} />}
                    >
                      <Icon icon={icons.play} />
                    </TooltipTrigger>
                    <TooltipPopup>Run</TooltipPopup>
                  </Tooltip>
                  <Menu>
                    <MenuTrigger render={<Button size="icon-xs" variant="ghost-muted" aria-label={`More for ${workflow.name}`} />}>
                      <Icon icon={icons.more} />
                    </MenuTrigger>
                    <MenuPopup align="end" className="w-40">
                      <MenuItem variant="destructive" onClick={() => setRemove(workflow)}>
                        <Icon icon={icons.delete} />
                        Remove
                      </MenuItem>
                    </MenuPopup>
                  </Menu>
                </div>
              </div>
            ))
          )}
        </SettingsGroup>
      ) : state.error && !view ? (
        <SurfaceError title="Couldn’t load your scripts" message={state.error} onRetry={() => void state.reload()} />
      ) : null}
      {view?.shortcuts ? <ShortcutsGroup spaces={spaces} /> : null}
      {flows ? <DesktopFlowsGroup /> : null}
      {view?.runs.length ? (
        <SettingsGroup label="Recent runs">
          {view.runs.slice(0, 10).map((run) => (
            <Row key={run.id} label={run.name} description={run.space ? `${pastTime(run.started)} · ${spaceName(spaces, run.space)}` : pastTime(run.started)}>
              <Status tone={RUN_STATUS[run.status]?.tone ?? "neutral"}>{RUN_STATUS[run.status]?.text ?? run.status}</Status>
            </Row>
          ))}
        </SettingsGroup>
      ) : null}
      <Dialog
        open={candidate !== null}
        onOpenChange={(o) => {
          if (!o && busy !== "register") setCandidate(null);
        }}
      >
        <DialogPopup className="max-w-md">
          <DialogHeader>
            <DialogTitle>Add {candidate?.name}?</DialogTitle>
          </DialogHeader>
          <DialogPanel className="space-y-4">
            {candidate ? <PathLine path={candidate.path} /> : null}
            <p className="text-muted-foreground text-sm">It runs with your account’s access to this computer.</p>
            <FieldError>{error}</FieldError>
          </DialogPanel>
          <DialogFooter>
            <Button size="sm" variant="outline" disabled={busy === "register"} onClick={() => setCandidate(null)}>
              Cancel
            </Button>
            <Button size="sm" pending={busy === "register"} onClick={() => void register()}>
              Add script
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
      <Dialog
        open={review !== null}
        onOpenChange={(o) => {
          if (!o && busy !== "run") setReview(null);
        }}
      >
        <DialogPopup className="max-w-md">
          <DialogHeader>
            <DialogTitle>Run {review?.name}</DialogTitle>
          </DialogHeader>
          <DialogPanel className="space-y-4">
            {review ? <PathLine path={review.path} /> : null}
            <div className="space-y-1.5">
              <Label htmlFor="workflow-input">Input (JSON)</Label>
              <Textarea
                id="workflow-input"
                className="font-mono"
                value={input}
                rows={3}
                maxLength={32_768}
                disabled={busy === "run"}
                onChange={(e) => {
                  setInput(e.target.value);
                  setOutput(null);
                }}
              />
            </div>
            <FieldError>{error}</FieldError>
            {output !== null ? (
              <div className="space-y-1.5">
                <p className="font-medium text-sm">Output</p>
                <pre aria-live="polite" className="max-h-56 overflow-auto whitespace-pre-wrap rounded-lg border bg-well p-3 font-mono text-xs">
                  {output}
                </pre>
              </div>
            ) : null}
          </DialogPanel>
          <DialogFooter>
            <Button size="sm" variant="outline" onClick={() => (busy === "run" ? void stop() : setReview(null))}>
              {busy === "run" ? "Stop" : "Cancel"}
            </Button>
            <Button size="sm" pending={busy === "run"} onClick={() => void run()}>
              Run script
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
      <ConfirmDialog
        open={remove !== null}
        onOpenChange={(o) => !o && setRemove(null)}
        title={`Remove ${remove?.name ?? "script"}?`}
        confirm="Remove"
        destructive
        onConfirm={() => remove && void removeScript(remove)}
      >
        {null}
      </ConfirmDialog>
    </>
  );
}
