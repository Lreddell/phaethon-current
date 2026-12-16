/**
 * The telemetry wire format, shared by the app (which builds and signs
 * envelopes) and the collector (which verifies them). Preferences and anything
 * that could identify an installation never belong here.
 */

export const TELEMETRY_CATEGORIES = ["usage", "diagnostics", "reports", "traces"] as const;
export type TelemetryCategory = (typeof TELEMETRY_CATEGORIES)[number];
export type TelemetryChoices = Record<TelemetryCategory, boolean>;

export const TELEMETRY_BACKENDS = ["phaethon", "claude-cli", "codex-cli", "gemini-cli"] as const;
export type TelemetryBackend = (typeof TELEMETRY_BACKENDS)[number];

export const TELEMETRY_VIEWS = ["chat", "files", "study", "grades", "plan", "courses", "record", "settings", "onboarding"] as const;
export type TelemetryView = (typeof TELEMETRY_VIEWS)[number];

export const TELEMETRY_ACTIONS = [
  "chat_sent",
  "space_created",
  "file_opened",
  "search_used",
  "study_started",
  "space_switched",
  "thread_created",
  "attachment_added",
  "model_switched",
  "quiz_generated",
  "quiz_completed",
  "flashcard_reviewed",
  "deck_created",
  "grades_refreshed",
  "plan_generated",
  "plan_saved",
  "latex_compiled",
  "latex_exported",
  "mail_connected",
  "mail_sent",
  "messages_connected",
  "message_sent",
  "schedule_created",
  "automation_ran",
  "update_checked",
  "update_downloaded",
  "update_installed",
  "iu_credentials_saved",
  "canvas_auto_sync_enabled",
  "canvas_auto_sync_disabled",
  "reallms_signed_in",
  "api_key_saved",
  "api_key_cleared",
  "cli_import_ran",
] as const;
export type TelemetryAction = (typeof TELEMETRY_ACTIONS)[number];

export const TELEMETRY_PROVIDERS = [
  "anthropic",
  "openai",
  "google",
  "openrouter",
  "groq",
  "together",
  "mistral",
  "deepseek",
  "xai",
  "reallms",
  "ollama",
  "lmstudio",
  "custom",
  "claude-cli",
  "codex-cli",
  "gemini-cli",
] as const;
export type TelemetryProvider = (typeof TELEMETRY_PROVIDERS)[number];

export const TELEMETRY_SCHOOLS = ["iu", "other", "none"] as const;
export type TelemetrySchool = (typeof TELEMETRY_SCHOOLS)[number];

export const TELEMETRY_ERROR_CODES = [
  "missingCli",
  "notLoggedIn",
  "busy",
  "invalidSpace",
  "cli",
  "noApiKey",
  "apiKey",
  "provider",
  "billing",
  "rateLimit",
  "unavailable",
  "badRequest",
  "network",
  "declined",
  "storage",
  "attachment",
  "unknown",
  "cancelled",
  "timeout",
  "needs_duo",
  "needs_signin",
  "auth",
  "install_failed",
  "render_crash",
  "unhandled",
  "rpc_error",
] as const;
export type TelemetryErrorCode = (typeof TELEMETRY_ERROR_CODES)[number];

export const TELEMETRY_ONBOARDING_STEPS = [
  "welcome",
  "spaces",
  "classes",
  "classes_iu",
  "classes_lms",
  "classes_sync",
  "ai",
  "done",
] as const;
export type TelemetryOnboardingStep = (typeof TELEMETRY_ONBOARDING_STEPS)[number];

export const TELEMETRY_ONBOARDING_STATUSES = ["viewed", "completed", "skipped", "back"] as const;
export type TelemetryOnboardingStatus = (typeof TELEMETRY_ONBOARDING_STATUSES)[number];

export const TELEMETRY_INTEGRATION_KINDS = [
  "lms_connect",
  "lms_import",
  "lms_auto_sync",
  "cli_install",
  "cli_sign_in",
  "reallms_sign_in",
  "api_key_check",
  "updater",
] as const;
export type TelemetryIntegrationKind = (typeof TELEMETRY_INTEGRATION_KINDS)[number];

export const TELEMETRY_INTEGRATION_TARGETS = [
  "canvas",
  "brightspace",
  "moodle",
  "blackboard",
  "claude",
  "codex",
  "gemini",
  "reallms",
  "anthropic",
  "openai",
  "google",
  "openrouter",
  "groq",
  "together",
  "mistral",
  "deepseek",
  "xai",
  "ollama",
  "lmstudio",
  "custom",
  "app",
] as const;
export type TelemetryIntegrationTarget = (typeof TELEMETRY_INTEGRATION_TARGETS)[number];

export const TELEMETRY_INTEGRATION_OUTCOMES = [
  "started",
  "succeeded",
  "failed",
  "cancelled",
  "needs_duo",
  "needs_signin",
] as const;
export type TelemetryIntegrationOutcome = (typeof TELEMETRY_INTEGRATION_OUTCOMES)[number];

export const TELEMETRY_ERROR_SOURCES = ["main", "renderer", "rpc", "provider", "lms", "cli", "updater"] as const;
export type TelemetryErrorSource = (typeof TELEMETRY_ERROR_SOURCES)[number];

export const TELEMETRY_PERF_METRICS = ["lms_import", "lms_sync", "latex_compile", "search_query"] as const;
export type TelemetryPerfMetric = (typeof TELEMETRY_PERF_METRICS)[number];

const PLATFORMS = ["darwin", "win32", "linux", "other"] as const;
const OUTCOMES = ["completed", "failed", "cancelled"] as const;
const PERF_OUTCOMES = ["succeeded", "failed", "cancelled"] as const;

export const MAX_REPORT_CHARS = 4000;
export const MAX_TRACE_MESSAGE_CHARS = 8000;
export const MAX_TELEMETRY_BODY_BYTES = 256 * 1024;
export const MAX_TELEMETRY_PAYLOAD_BYTES = 192 * 1024;
export const TELEMETRY_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const TELEMETRY_MAX_FUTURE_MS = 5 * 60 * 1000;
export const TELEMETRY_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export type TelemetryPayload = {
  appVersion: string;
  platform: (typeof PLATFORMS)[number];
} & (
  | {
      category: "usage";
      sessionId?: string;
      cohortId?: string;
      event: "app_opened";
      data: {
        count?: number;
        school?: TelemetrySchool;
        spaceCount?: number;
        lmsCount?: number;
        readyProviders?: number;
        onboardingCompleted?: boolean;
        bootMs?: number;
      };
    }
  | {
      category: "usage";
      sessionId?: string;
      cohortId?: string;
      event: "view_opened";
      data: { view: TelemetryView };
    }
  | {
      category: "usage";
      sessionId?: string;
      cohortId?: string;
      event: "action_completed";
      data: {
        action: TelemetryAction;
        count?: number;
        provider?: TelemetryProvider;
        model?: string;
        school?: TelemetrySchool;
        target?: TelemetryIntegrationTarget;
      };
    }
  | {
      category: "usage";
      sessionId?: string;
      cohortId?: string;
      event: "onboarding_step";
      data: {
        step: TelemetryOnboardingStep;
        status: TelemetryOnboardingStatus;
        school?: TelemetrySchool;
        method?: TelemetryIntegrationTarget;
      };
    }
  | {
      category: "usage";
      sessionId?: string;
      cohortId?: string;
      event: "integration_event";
      data: {
        kind: TelemetryIntegrationKind;
        target: TelemetryIntegrationTarget;
        outcome: TelemetryIntegrationOutcome;
        count?: number;
        durationMs?: number;
        errorCode?: TelemetryErrorCode;
        school?: TelemetrySchool;
      };
    }
  | {
      category: "usage";
      sessionId?: string;
      cohortId?: string;
      event: "session_summary";
      data: {
        durationMs: number;
        viewsVisited: number;
        chatsSent: number;
        actionsCount: number;
      };
    }
  | {
      category: "diagnostics";
      sessionId?: string;
      cohortId?: string;
      event: "turn_completed";
      data: {
        backend: TelemetryBackend;
        outcome: (typeof OUTCOMES)[number];
        durationMs: number;
        steps: number;
        provider?: TelemetryProvider;
        model?: string;
        errorCode?: TelemetryErrorCode;
        isFallback?: boolean;
        fallbackFromBackend?: TelemetryBackend;
        fallbackFromProvider?: TelemetryProvider;
        firstTokenMs?: number;
        attachmentCount?: number;
        toolCount?: number;
        school?: TelemetrySchool;
      };
    }
  | {
      category: "diagnostics";
      sessionId?: string;
      cohortId?: string;
      event: "app_error";
      data: {
        source: TelemetryErrorSource;
        code: TelemetryErrorCode;
        command?: string;
        fatal?: boolean;
      };
    }
  | {
      category: "diagnostics";
      sessionId?: string;
      cohortId?: string;
      event: "perf_metric";
      data: {
        metric: TelemetryPerfMetric;
        durationMs: number;
        count?: number;
        outcome?: (typeof PERF_OUTCOMES)[number];
      };
    }
  | { category: "reports"; event: "testing_report"; data: { text: string } }
  | {
      category: "traces";
      event: "chat_trace";
      data: { backend: TelemetryBackend; messages: Array<{ role: "user" | "assistant"; text: string }> };
    }
);

export interface TelemetryEnvelope {
  v: 1;
  id: string;
  sentAt: string;
  /** Base64 DER SPKI of a fresh Ed25519 key, used for this envelope only. */
  publicKey: string;
  /** The payload as JSON text; the signature covers these exact characters. */
  payload: string;
  signature: string;
}

function invalid(): never {
  throw new TypeError("Invalid telemetry");
}

/** A plain object with no keys outside `allowed`. */
function record(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  const object = value as Record<string, unknown>;
  if (Object.keys(object).some((key) => !allowed.includes(key))) invalid();
  return object;
}

function text(value: unknown, max: number, min = 0): string {
  if (typeof value !== "string" || value.length < min || value.length > max) invalid();
  return value;
}

function oneOf(value: unknown, choices: readonly string[]): void {
  if (typeof value !== "string" || !choices.includes(value)) invalid();
}

function count(value: unknown, max: number): void {
  if (!Number.isSafeInteger(value) || (value as number) < 0 || (value as number) > max) invalid();
}

function bool(value: unknown): void {
  if (typeof value !== "boolean") invalid();
}

export function isTelemetryUuid(value: unknown): value is string {
  return typeof value === "string" && TELEMETRY_UUID.test(value);
}

export function isSafeTelemetryModel(value: unknown): value is string {
  if (typeof value !== "string" || value.length < 1 || value.length > 120) return false;
  if (value.includes("://") || value.includes("..") || value.startsWith("/") || value.includes("~")) return false;
  return /^[A-Za-z0-9][A-Za-z0-9._:@/+-]{0,119}$/.test(value);
}

export function isSafeTelemetryCommand(value: unknown): value is string {
  return typeof value === "string" && /^[a-z][a-z0-9_]{1,63}$/.test(value);
}

export function isTelemetryCategory(value: unknown): value is TelemetryCategory {
  return typeof value === "string" && (TELEMETRY_CATEGORIES as readonly string[]).includes(value);
}

/** A canonical UTC ISO timestamp with 0-3 fractional digits. */
export function isTelemetryTimestamp(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?Z$/.exec(value);
  if (!match) return false;
  const millis = Date.parse(value);
  if (!Number.isFinite(millis)) return false;
  // Rejects dates that parse but roll over, like February 30th.
  return new Date(millis).toISOString() === `${match[1]}.${(match[2] ?? "").padEnd(3, "0")}Z`;
}

/** Strict: every allowed value is listed here, and unknown keys are rejected at every level. */
export function parseTelemetryPayload(value: unknown): TelemetryPayload {
  if (typeof value === "string") {
    if (new TextEncoder().encode(value).byteLength > MAX_TELEMETRY_PAYLOAD_BYTES) invalid();
    value = JSON.parse(value) as unknown;
  }
  const payload = record(value, ["category", "event", "appVersion", "platform", "sessionId", "cohortId", "data"]);
  if (!/^[A-Za-z0-9][A-Za-z0-9.+_-]*$/.test(text(payload.appVersion, 64, 1))) invalid();
  oneOf(payload.platform, PLATFORMS);

  if (payload.category === "reports" || payload.category === "traces") {
    if (payload.sessionId !== undefined || payload.cohortId !== undefined) invalid();
  } else {
    if (payload.sessionId !== undefined && !isTelemetryUuid(payload.sessionId)) invalid();
    if (payload.cohortId !== undefined && !isTelemetryUuid(payload.cohortId)) invalid();
  }

  switch (payload.category) {
    case "usage": {
      oneOf(payload.event, [
        "app_opened",
        "view_opened",
        "action_completed",
        "onboarding_step",
        "integration_event",
        "session_summary",
      ]);
      switch (payload.event) {
        case "app_opened": {
          const data = record(payload.data, [
            "count",
            "school",
            "spaceCount",
            "lmsCount",
            "readyProviders",
            "onboardingCompleted",
            "bootMs",
          ]);
          if (data.count !== undefined) count(data.count, 10_000);
          if (data.school !== undefined) oneOf(data.school, TELEMETRY_SCHOOLS);
          if (data.spaceCount !== undefined) count(data.spaceCount, 10_000);
          if (data.lmsCount !== undefined) count(data.lmsCount, 10_000);
          if (data.readyProviders !== undefined) count(data.readyProviders, 100);
          if (data.onboardingCompleted !== undefined) bool(data.onboardingCompleted);
          if (data.bootMs !== undefined) count(data.bootMs, 300_000);
          break;
        }
        case "view_opened": {
          const data = record(payload.data, ["view"]);
          oneOf(data.view, TELEMETRY_VIEWS);
          break;
        }
        case "action_completed": {
          const data = record(payload.data, ["action", "count", "provider", "model", "school", "target"]);
          oneOf(data.action, TELEMETRY_ACTIONS);
          if (data.count !== undefined) count(data.count, 10_000);
          if (data.provider !== undefined) oneOf(data.provider, TELEMETRY_PROVIDERS);
          if (data.model !== undefined && !isSafeTelemetryModel(data.model)) invalid();
          if (data.school !== undefined) oneOf(data.school, TELEMETRY_SCHOOLS);
          if (data.target !== undefined) oneOf(data.target, TELEMETRY_INTEGRATION_TARGETS);
          break;
        }
        case "onboarding_step": {
          const data = record(payload.data, ["step", "status", "school", "method"]);
          oneOf(data.step, TELEMETRY_ONBOARDING_STEPS);
          oneOf(data.status, TELEMETRY_ONBOARDING_STATUSES);
          if (data.school !== undefined) oneOf(data.school, TELEMETRY_SCHOOLS);
          if (data.method !== undefined) oneOf(data.method, TELEMETRY_INTEGRATION_TARGETS);
          break;
        }
        case "integration_event": {
          const data = record(payload.data, ["kind", "target", "outcome", "count", "durationMs", "errorCode", "school"]);
          oneOf(data.kind, TELEMETRY_INTEGRATION_KINDS);
          oneOf(data.target, TELEMETRY_INTEGRATION_TARGETS);
          oneOf(data.outcome, TELEMETRY_INTEGRATION_OUTCOMES);
          if (data.count !== undefined) count(data.count, 10_000);
          if (data.durationMs !== undefined) count(data.durationMs, 86_400_000);
          if (data.errorCode !== undefined) oneOf(data.errorCode, TELEMETRY_ERROR_CODES);
          if (data.school !== undefined) oneOf(data.school, TELEMETRY_SCHOOLS);
          break;
        }
        case "session_summary": {
          const data = record(payload.data, ["durationMs", "viewsVisited", "chatsSent", "actionsCount"]);
          count(data.durationMs, 86_400_000);
          count(data.viewsVisited, 1_000);
          count(data.chatsSent, 10_000);
          count(data.actionsCount, 100_000);
          break;
        }
      }
      break;
    }
    case "diagnostics": {
      oneOf(payload.event, ["turn_completed", "app_error", "perf_metric"]);
      switch (payload.event) {
        case "turn_completed": {
          const data = record(payload.data, [
            "backend",
            "outcome",
            "durationMs",
            "steps",
            "provider",
            "model",
            "errorCode",
            "isFallback",
            "fallbackFromBackend",
            "fallbackFromProvider",
            "firstTokenMs",
            "attachmentCount",
            "toolCount",
            "school",
          ]);
          oneOf(data.backend, TELEMETRY_BACKENDS);
          oneOf(data.outcome, OUTCOMES);
          count(data.durationMs, 86_400_000);
          count(data.steps, 10_000);
          if (data.provider !== undefined) oneOf(data.provider, TELEMETRY_PROVIDERS);
          if (data.model !== undefined && !isSafeTelemetryModel(data.model)) invalid();
          if (data.errorCode !== undefined) oneOf(data.errorCode, TELEMETRY_ERROR_CODES);
          if (data.isFallback !== undefined) bool(data.isFallback);
          if (data.fallbackFromBackend !== undefined) oneOf(data.fallbackFromBackend, TELEMETRY_BACKENDS);
          if (data.fallbackFromProvider !== undefined) oneOf(data.fallbackFromProvider, TELEMETRY_PROVIDERS);
          if (data.firstTokenMs !== undefined) count(data.firstTokenMs, 86_400_000);
          if (data.attachmentCount !== undefined) count(data.attachmentCount, 1_000);
          if (data.toolCount !== undefined) count(data.toolCount, 10_000);
          if (data.school !== undefined) oneOf(data.school, TELEMETRY_SCHOOLS);
          break;
        }
        case "app_error": {
          const data = record(payload.data, ["source", "code", "command", "fatal"]);
          oneOf(data.source, TELEMETRY_ERROR_SOURCES);
          oneOf(data.code, TELEMETRY_ERROR_CODES);
          if (data.command !== undefined && !isSafeTelemetryCommand(data.command)) invalid();
          if (data.fatal !== undefined) bool(data.fatal);
          break;
        }
        case "perf_metric": {
          const data = record(payload.data, ["metric", "durationMs", "count", "outcome"]);
          oneOf(data.metric, TELEMETRY_PERF_METRICS);
          count(data.durationMs, 86_400_000);
          if (data.count !== undefined) count(data.count, 10_000);
          if (data.outcome !== undefined) oneOf(data.outcome, PERF_OUTCOMES);
          break;
        }
      }
      break;
    }
    case "reports": {
      oneOf(payload.event, ["testing_report"]);
      const data = record(payload.data, ["text"]);
      if (!text(data.text, MAX_REPORT_CHARS, 1).trim()) invalid();
      break;
    }
    case "traces": {
      oneOf(payload.event, ["chat_trace"]);
      const data = record(payload.data, ["messages", "backend"]);
      oneOf(data.backend, TELEMETRY_BACKENDS);
      if (!Array.isArray(data.messages) || data.messages.length < 1 || data.messages.length > 20) invalid();
      for (const message of data.messages) {
        const m = record(message, ["role", "text"]);
        oneOf(m.role, ["user", "assistant"]);
        text(m.text, MAX_TRACE_MESSAGE_CHARS);
      }
      break;
    }
    default:
      invalid();
  }
  return payload as TelemetryPayload;
}

/**
 * Checks an envelope's shape without its age, for records already archived.
 * Ingestion must use `parseTelemetryEnvelope`, which also rejects stale events.
 */
export function parseStoredTelemetryEnvelope(value: unknown): TelemetryEnvelope {
  if (typeof value === "string") {
    if (new TextEncoder().encode(value).byteLength > MAX_TELEMETRY_BODY_BYTES) invalid();
    value = JSON.parse(value) as unknown;
  }
  const envelope = record(value, ["v", "id", "sentAt", "publicKey", "payload", "signature"]);
  if (envelope.v !== 1 || typeof envelope.id !== "string" || !TELEMETRY_UUID.test(envelope.id)) invalid();
  if (!isTelemetryTimestamp(envelope.sentAt)) invalid();
  // Exactly one encoding each: a 44-byte Ed25519 SPKI key and a 64-byte signature, no trailing data.
  if (!/^MCowBQYDK2VwAyEA[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/.test(text(envelope.publicKey, 60, 60))) invalid();
  if (!/^[A-Za-z0-9+/]{85}[AQgw]==$/.test(text(envelope.signature, 88, 88))) invalid();
  parseTelemetryPayload(text(envelope.payload, MAX_TELEMETRY_PAYLOAD_BYTES, 1));
  return envelope as unknown as TelemetryEnvelope;
}

export function parseTelemetryEnvelope(value: unknown, now = Date.now()): TelemetryEnvelope {
  const envelope = parseStoredTelemetryEnvelope(value);
  const age = now - Date.parse(envelope.sentAt);
  if (age > TELEMETRY_MAX_AGE_MS || age < -TELEMETRY_MAX_FUTURE_MS) invalid();
  return envelope;
}

/**
 * The bytes each envelope's signature covers. The key is fresh per envelope, so
 * a valid signature proves the payload wasn't altered, not which app sent it.
 */
export function telemetrySignatureMessage(e: Pick<TelemetryEnvelope, "id" | "sentAt" | "payload">): string {
  return `phaethon.telemetry.v1\n${e.id}\n${e.sentAt}\n${e.payload}`;
}

export const SITE_EVENTS = ["page_view", "download_click", "cta_click", "outbound_click"] as const;
export type SiteTelemetryEventName = (typeof SITE_EVENTS)[number];
export const SITE_PATHS = ["/", "/iu", "/download", "/status"] as const;
export type SiteTelemetryPath = (typeof SITE_PATHS)[number];
export const SITE_PLATFORMS = ["mac", "windows", "linux", "unknown"] as const;
export type SiteTelemetryPlatform = (typeof SITE_PLATFORMS)[number];

export interface SiteTelemetryEvent {
  event: SiteTelemetryEventName;
  path: SiteTelemetryPath;
  platform?: SiteTelemetryPlatform;
  target?: string;
  referrerHost?: string;
  utmSource?: string;
  utmCampaign?: string;
  sessionId?: string;
}

/** Strictly validates cookieless website funnel events posted from phaethon.app. */
export function parseSiteTelemetryEvent(value: unknown): SiteTelemetryEvent {
  const obj = record(value, [
    "event",
    "path",
    "platform",
    "target",
    "referrerHost",
    "utmSource",
    "utmCampaign",
    "sessionId",
  ]);
  oneOf(obj.event, SITE_EVENTS);
  oneOf(obj.path, SITE_PATHS);
  if (obj.platform !== undefined) oneOf(obj.platform, SITE_PLATFORMS);
  if (obj.target !== undefined) {
    const t = text(obj.target, 64, 1);
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(t)) invalid();
  }
  if (obj.referrerHost !== undefined) {
    const host = text(obj.referrerHost, 100, 1);
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(host)) {
      invalid();
    }
  }
  if (obj.utmSource !== undefined) {
    const s = text(obj.utmSource, 48, 1);
    if (!/^[A-Za-z0-9._-]{1,48}$/.test(s)) invalid();
  }
  if (obj.utmCampaign !== undefined) {
    const c = text(obj.utmCampaign, 48, 1);
    if (!/^[A-Za-z0-9._-]{1,48}$/.test(c)) invalid();
  }
  if (obj.sessionId !== undefined && !isTelemetryUuid(obj.sessionId)) invalid();
  return obj as unknown as SiteTelemetryEvent;
}
