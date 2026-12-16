import { useId, useState } from "react";
import type { WorkflowRegistration, WorkflowRun, WorkflowRunResult, WorkflowSelection, WorkflowView } from "#shared/workflows";
import { cleanMessage, FieldError } from "@/components/errors";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "@/components/ui/menu";
import { Textarea } from "@/components/ui/textarea";
import { invoke } from "@/lib/core";
import { ServiceHeader, ServicePanel, type ServiceStatus } from "../ServiceDisclosure";
import { ConfirmDialog, EmptyRow, Loader, Row, SettingsGroup, Status, useLoad } from "../ui";
import { ShortcutsGroup } from "./ShortcutsGroup";
import type { SpaceLite } from "./shared";

const loadWorkflows = () => invoke<WorkflowView>("workflows_get");
const runStatus: Record<WorkflowRun["status"], ServiceStatus> = {
  running: { tone: "busy", text: "Running" },
  completed: { tone: "ready", text: "Completed" },
  cancelled: { tone: "neutral", text: "Cancelled" },
  "timed-out": { tone: "warning", text: "Timed out" },
  failed: { tone: "error", text: "Failed" },
  interrupted: { tone: "warning", text: "Interrupted" },
  "launch-requested": { tone: "neutral", text: "Opened in app" },
};

export function WorkflowsGroup({ spaces }: { spaces: SpaceLite[] }) {
  const state = useLoad(loadWorkflows, [], "workflows:list");
  const [candidate, setCandidate] = useState<WorkflowSelection | null>(null);
  const [review, setReview] = useState<WorkflowRegistration | null>(null);
  const [remove, setRemove] = useState<WorkflowRegistration | null>(null);
  const [input, setInput] = useState("{}");
  const [showInput, setShowInput] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const scriptsPanel = useId();
  const [pending, setPending] = useState(false);
  const [output, setOutput] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const action = async (work: () => Promise<void>) => {
    setError(null);
    setPending(true);
    try { await work(); }
    catch (e) { setError(cleanMessage(e)); }
    finally { setPending(false); }
  };

  const pick = () => action(async () => setCandidate(await invoke<WorkflowSelection | null>("workflow_choose")));
  const approve = () => action(async () => {
    if (!candidate) return;
    await invoke("workflow_register", { token: candidate.token });
    setCandidate(null);
    await state.reload();
  });
  const run = () => action(async () => {
    if (!review) return;
    setOutput(null);
    const result = await invoke<WorkflowRunResult>("workflow_run", { id: review.id, digest: review.digest, input });
    setOutput(result.output || (result.run.status === "completed" ? "Completed without output." : null));
    setError(result.error ?? null);
    await state.reload();
  });
  const cancel = async () => {
    try { await invoke("workflow_cancel", { id: review?.id }); }
    catch (e) { setError(cleanMessage(e)); }
  };

  return (
    <>
      {state.data?.platform !== null ? <SettingsGroup label="Workflows">
        <Loader state={state} errorTitle="Couldn’t load registered scripts">
          {(view) => (
            <>
              <ServiceHeader icon={<Icon icon={icons.automation} className="size-4 shrink-0 text-muted-foreground" />} name="Registered scripts" tagline="Run a script from this computer"
                status={view.workflows.length ? { tone: "ready", text: String(view.workflows.length) + " registered" } : null} setUp={view.workflows.length > 0}
                open={expanded} panelId={scriptsPanel} onToggle={() => setExpanded(!expanded)} setupLabel="View" />
              <ServicePanel id={scriptsPanel} open={expanded}>
                {view.reason ? <EmptyRow>{view.reason}</EmptyRow> : null}
                {view.canRegister ? <Row label="Add a script" description={view.platform === "powershell" ? "Choose a PowerShell file you trust." : "Choose a shell script you trust."}>
                  <Button size="xs" variant="outline" disabled={pending} onClick={() => void pick()}>Choose script</Button>
                </Row> : null}
                {view.workflows.map((workflow) => (
                  <Row key={workflow.id} label={workflow.name}>
                    <Button size="xs" variant="outline" aria-label={`Review and run ${workflow.name}`} disabled={pending || !view.canRegister} onClick={() => { setReview(workflow); setInput("{}"); setShowInput(false); setOutput(null); setError(null); }}>Review and run</Button>
                    <Menu>
                      <MenuTrigger render={<Button size="icon-xs" variant="ghost" aria-label={`Actions for ${workflow.name}`} disabled={pending} />}><Icon icon={icons.more} /></MenuTrigger>
                      <MenuPopup align="end"><MenuItem onClick={() => setRemove(workflow)}>Remove script</MenuItem></MenuPopup>
                    </Menu>
                  </Row>
                ))}
                {!review && !candidate && error ? <div className="px-3 py-2"><FieldError>{error}</FieldError></div> : null}
              </ServicePanel>
            </>
          )}
        </Loader>
      </SettingsGroup> : null}
      {state.data?.shortcuts ? <ShortcutsGroup spaces={spaces} /> : null}
      {state.data?.runs.length ? (
        <SettingsGroup label="Recent workflow activity" action={<Button size="xs" variant="outline" onClick={() => void state.reload()}>Refresh</Button>}>
          {state.data.runs.slice(0, 10).map((run) => (
            <Row key={run.id} label={run.name} description={`${new Date(run.started).toLocaleString()}${run.space ? ` · ${spaces.find((space) => space.id === run.space)?.name ?? run.space}` : ""}`}>
              <Status tone={runStatus[run.status]?.tone ?? "neutral"}>{runStatus[run.status]?.text ?? run.status}</Status>
            </Row>
          ))}
        </SettingsGroup>
      ) : null}
      <Dialog open={candidate !== null} onOpenChange={(open) => { if (!open && !pending) { setCandidate(null); setError(null); } }}>
        <DialogPopup>
          <DialogHeader><DialogTitle>Register {candidate?.name}</DialogTitle></DialogHeader>
          <DialogPanel className="space-y-3 text-sm">
            <p className="break-all">{candidate?.path}</p>
            <p>Register a script you trust. When you run it, it has the same access to your computer as your user account.</p>
            <FieldError>{error}</FieldError>
          </DialogPanel>
          <DialogFooter>
            <Button size="sm" variant="outline" disabled={pending} onClick={() => { setCandidate(null); setError(null); }}>Cancel</Button>
            <Button size="sm" pending={pending} onClick={() => void approve()}>Register</Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
      <Dialog open={review !== null} onOpenChange={(open) => { if (!open && !pending) { setReview(null); setError(null); } }}>
        <DialogPopup>
          <DialogHeader><DialogTitle>Run {review?.name}</DialogTitle></DialogHeader>
          <DialogPanel className="space-y-3">
            <p className="break-all text-sm text-muted-foreground">{review?.path}</p>
            <Button size="xs" variant="ghost" aria-expanded={showInput} disabled={pending} onClick={() => setShowInput(!showInput)}>
              {showInput ? "Hide inputs" : "Show optional inputs"}
            </Button>
            {showInput ? <>
              <Label htmlFor="workflow-input">Script inputs (JSON)</Label>
              <Textarea id="workflow-input" value={input} rows={4} maxLength={32_768} disabled={pending} onChange={(e) => { setInput(e.target.value); setOutput(null); }} />
            </> : null}
            <FieldError>{error}</FieldError>
            {output !== null ? <pre aria-live="polite" className="max-h-56 overflow-auto rounded bg-muted p-2 text-xs whitespace-pre-wrap">{output}</pre> : null}
          </DialogPanel>
          <DialogFooter>
            <Button size="sm" variant="outline" onClick={() => { if (pending) { void cancel(); } else { setReview(null); setError(null); } }}>{pending ? "Cancel run" : "Close"}</Button>
            <Button size="sm" pending={pending} onClick={() => void run()}>Run script</Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
      <ConfirmDialog open={remove !== null} onOpenChange={(open) => { if (!open) setRemove(null); }} title={`Remove ${remove?.name ?? "script"}?`} confirm="Remove" destructive
        onConfirm={() => void action(async () => { if (remove) await invoke("workflow_remove", { id: remove.id }); setRemove(null); await state.reload(); })}>
        <p>The script file stays on your computer.</p>
      </ConfirmDialog>
    </>
  );
}
