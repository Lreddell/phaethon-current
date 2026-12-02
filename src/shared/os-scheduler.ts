export const SCHEDULER_FLAG = "--scheduler-tick";
export const SCHEDULER_CONSENT = "os-scheduler-enabled";
export const SCHEDULER_INTERVAL = 15;

export type SchedulerAction = "status" | "enable" | "disable";
export type SchedulerProvider = "task-scheduler" | "launchd" | "systemd";
export type SchedulerStatus = {
  provider: SchedulerProvider | null;
  state: "unsupported" | "off" | "active" | "repair" | "unavailable";
  enabled: boolean;
  reason?: string;
};

export const schedulerLabel: Record<SchedulerProvider, string> = {
  "task-scheduler": "Windows Task Scheduler",
  launchd: "macOS LaunchAgent",
  systemd: "systemd user timer",
};
