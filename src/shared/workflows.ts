export type WorkflowPlatform = "powershell" | "posix-shell";
export const SHORTCUT_INPUT_LIMIT = 1500;
export type WorkflowProvider = WorkflowPlatform | "apple-shortcuts" | "power-automate";
export type WorkflowRegistration = { id: string; provider: WorkflowPlatform; path: string; name: string; digest: string };
export type WorkflowSelection = { token: string; provider: WorkflowPlatform; path: string; name: string; digest: string };
export type WorkflowRunStatus = "running" | "completed" | "cancelled" | "timed-out" | "failed" | "interrupted" | "launch-requested";
export type WorkflowRun = { id: string; workflow: string; name: string; started: number; status: WorkflowRunStatus; finished?: number; provider?: WorkflowProvider; space?: string };
export type WorkflowRunResult = { run: WorkflowRun; output?: string; error?: string };
export type DesktopFlow = { id: string; name: string; environmentId: string; workflowId: string; lastRequest?: { id: string; at: number } };
export type WorkflowView = {
  platform: WorkflowPlatform | null;
  canRegister: boolean;
  reason?: string;
  shortcuts: boolean;
  workflows: WorkflowRegistration[];
  runs: WorkflowRun[];
};
