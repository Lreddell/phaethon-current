import type { TelemetryCategory } from "../../../src/shared/telemetry";

export { TELEMETRY_CATEGORIES, type TelemetryCategory } from "../../../src/shared/telemetry";

export const CATEGORY_LABELS: Record<TelemetryCategory, string> = {
  usage: "Usage",
  diagnostics: "Diagnostics",
  reports: "Testing reports",
  traces: "Chat traces",
};

export type StaffRole = "owner" | "viewer";
export type Session = { email: string; role: StaffRole };
export const roleName = (role: StaffRole) => (role === "owner" ? "Super admin" : "Viewer");
export type StaffMember = { id: string; email: string; username: string; role: StaffRole; disabled: boolean };
export type AccessChange = {
  id: string;
  actorEmail: string;
  targetEmail: string;
  action: string;
  createdAt: string;
};

export type EventFilters = {
  provider?: string;
  errorCode?: string;
  school?: string;
  sessionId?: string;
};

export type Overview = {
  totals: Record<TelemetryCategory, number>;
  days: { day: string; count: number }[];
  events: { event: string; count: number }[];
  outcomes: { outcome: string; count: number }[];
  dailyActive?: { day: string; cohorts: number; sessions: number; turns: number }[];
  engagement?: {
    activeCohorts: number;
    activeSessions: number;
    iuCohorts: number;
    totalTurns: number;
    completedTurns?: number;
    fallbackTurns: number;
    failedTurns: number;
    errorEvents: number;
  };
  onboardingFunnel?: { step: string; viewed: number; completed: number; skipped: number; iuCompleted: number }[];
  providers?: { provider: string; turns: number; completed?: number; failed: number; fallbacks: number; avgDurationMs: number }[];
  models?: { provider: string; model: string; turns: number; failed: number; avgDurationMs: number }[];
  errors?: { errorCode: string; source: string; count: number }[];
  actions?: { action: string; count: number }[];
  views?: { view: string; count: number }[];
  integrations?: { kind: string; target: string; outcome: string; count: number; avgDurationMs: number }[];
  versions?: { appVersion: string; count: number; cohorts: number }[];
  platforms?: { platform: string; count: number; cohorts: number }[];
  schools?: { school: string; count: number; cohorts: number }[];
  site?: {
    pageViews: number;
    uniqueSessions: number;
    downloadClicks: number;
    iuPageViews: number;
    iuDownloadClicks: number;
    byPath: { path: string; views: number; clicks: number; sessions: number }[];
    byTarget: { target: string; platform: string; count: number }[];
    referrers: { host: string; count: number }[];
  };
};

export type EventSummary = {
  id: string;
  category: TelemetryCategory;
  event: string;
  receivedAt: string;
  sentAt: string;
  appVersion: string;
  platform: string;
  outcome?: string;
  provider?: string;
  model?: string;
  errorCode?: string;
  school?: string;
  actionName?: string;
  stepName?: string;
  stepStatus?: string;
  integrationKind?: string;
  target?: string;
  isFallback?: boolean;
  durationMs?: number;
  sessionId?: string;
};

export type EventPage = { items: EventSummary[]; nextCursor: string | null };
export type Detail = {
  envelope: unknown;
  payload: {
    category: TelemetryCategory;
    event: string;
    appVersion?: string;
    platform?: string;
    sessionId?: string;
    cohortId?: string;
    data: Record<string, unknown> & { text?: string; messages?: { role: string; text: string }[] };
  };
  receivedAt: string;
  verification: string;
};

export class SessionExpired extends Error {}
export class AccessDenied extends Error {}

export async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api${path}`, {
    ...options,
    credentials: "same-origin",
    cache: "no-store",
    headers: { "Content-Type": "application/json", ...options.headers },
  });
  if (response.status === 401) throw new SessionExpired("Sign in to continue.");
  if (!response.ok) {
    const ErrorType = response.status === 403 ? AccessDenied : Error;
    throw new ErrorType(await failureMessage(response));
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

/** Shows the worker's own explanation only for statuses where it writes one for people. */
async function failureMessage(response: Response): Promise<string> {
  if ([400, 403, 409].includes(response.status)) {
    const detail = (await response.json().catch(() => null)) as { error?: unknown } | null;
    if (typeof detail?.error === "string" && detail.error.length <= 200) return detail.error;
  }
  if (response.status === 429) return "Too many attempts. Try again shortly.";
  return "Couldn’t complete the request. Try again.";
}

export function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

const LABELS: Record<string, string> = {
  turn_completed: "Reply attempt finished",
  app_opened: "App opened",
  view_opened: "View opened",
  action_completed: "Action completed",
  onboarding_step: "Onboarding step",
  integration_event: "Integration",
  session_summary: "Session summary",
  app_error: "App error",
  perf_metric: "Performance",
  testing_report: "Testing report",
  chat_trace: "Chat trace",
  classes_iu: "IU Canvas step",
  classes_lms: "Other LMS step",
  classes_sync: "Morning sync prompt",
  ai: "AI setup",
  iu_credentials_saved: "IU credentials saved",
  reallms_sign_in: "IU REALLMS sign-in",
  reallms_signed_in: "IU REALLMS signed in",
  api_key_saved: "API key saved",
  api_key_cleared: "API key cleared",
  cli_import_ran: "CLI import ran",
  latex_compiled: "LaTeX compiled",
  latex_exported: "LaTeX exported",
  rpc_error: "RPC error",
  lms_connect: "Course site connect",
  lms_import: "Course import",
  lms_auto_sync: "Auto-sync run",
  cli_install: "CLI install",
  cli_sign_in: "CLI sign-in",
  api_key_check: "API key check",
  needs_duo: "Needs Duo",
  needs_signin: "Needs sign-in",
  reallms: "IU REALLMS",
  iu: "Indiana University",
};

export function eventName(name: string): string {
  if (LABELS[name]) return LABELS[name];
  return name.replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase());
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0 ms";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${(ms / 60_000).toFixed(1)} m`;
}

export function formatPct(part: number, total: number): string {
  if (!total || part <= 0) return "0%";
  return `${Math.min(100, Math.max(0, Math.round((part / total) * 100)))}%`;
}

export const formatCount = new Intl.NumberFormat().format;

export function formatDate(value: string): string {
  return new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}
