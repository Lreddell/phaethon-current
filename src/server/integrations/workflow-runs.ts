import { randomUUID } from "node:crypto";
import path from "node:path";
import type { WorkflowProvider, WorkflowRegistration, WorkflowRun, WorkflowRunResult } from "../../shared/workflows.ts";
import { prettyJson, readJson, writeFileAtomic } from "../core/fsx.ts";
import { appDataDir } from "../env.ts";
import { onStop } from "../lifecycle.ts";
import { log } from "../log.ts";
import { Refusal } from "../rpc/registry.ts";

type State = { version: 1; workflows: WorkflowRegistration[]; runs: WorkflowRun[] };
const configFile = () => path.join(appDataDir(), "local-workflows.json");
const active = new Map<string, AbortController>();

export function workflowState(): State {
  const entry = readJson<State>(configFile(), { version: 1, workflows: [], runs: [] });
  if (entry?.version !== 1 || !Array.isArray(entry.workflows) || !Array.isArray(entry.runs)) {
    throw new Refusal("The local workflows file couldn’t be read.");
  }
  return entry;
}

export function updateWorkflows(change: (entry: State) => void): void {
  const entry = workflowState();
  change(entry);
  writeFileAtomic(configFile(), prettyJson(entry) + "\n", { mode: 0o600 });
}

export function workflowActive(id: string): boolean { return active.has(id); }

export function cancelWorkflow(id: string): void { active.get(id)?.abort(); }

onStop("cancel active workflows", () => {
  for (const c of active.values()) c.abort();
});

export function workflowHistory(runs: WorkflowRun[]): WorkflowRun[] {
  return runs.map((run) => run.status === "running" && !workflowActive(run.workflow) ? { ...run, status: "interrupted" } : run);
}

export async function trackWorkflow(
  workflow: { id: string; name: string; provider: WorkflowProvider; space?: string },
  requester: AbortSignal,
  execute: (signal: AbortSignal) => Promise<{ output?: string; status?: "completed" | "launch-requested" }>,
  failure: (error: unknown) => string,
): Promise<WorkflowRunResult> {
  if (workflowActive(workflow.id)) throw new Refusal("This workflow is already running.");
  requester.throwIfAborted();
  const record: WorkflowRun = { id: randomUUID(), workflow: workflow.id, name: workflow.name, provider: workflow.provider,
    ...(workflow.space ? { space: workflow.space } : {}), started: Date.now(), status: "running" };
  updateWorkflows((entry) => { entry.runs = [record, ...entry.runs].slice(0, 100); });
  const controller = new AbortController();
  active.set(workflow.id, controller);
  const timeout = AbortSignal.timeout(120_000);
  try {
    const result = await execute(AbortSignal.any([requester, controller.signal, timeout]));
    record.status = result.status ?? "completed";
    return { run: record, output: result.output?.slice(0, 20_000) };
  } catch (error) {
    record.status = controller.signal.aborted || requester.aborted ? "cancelled" : timeout.aborted ? "timed-out" : "failed";
    const detail = record.status === "cancelled" ? "Workflow cancelled." : record.status === "timed-out" ? "The workflow exceeded two minutes." : failure(error);
    return { run: record, error: detail };
  } finally {
    active.delete(workflow.id);
    record.finished = Date.now();
    try { updateWorkflows((entry) => { entry.runs = entry.runs.map((run) => run.id === record.id ? record : run); }); }
    catch { log.warn("could not record workflow outcome", { provider: record.provider, status: record.status }); }
  }
}
