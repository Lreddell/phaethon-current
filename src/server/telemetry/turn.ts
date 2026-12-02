import type { AgentEvent } from "../../shared/agent.ts";
import {
  isSafeTelemetryModel,
  TELEMETRY_ERROR_CODES,
  TELEMETRY_PROVIDERS,
  type TelemetryBackend,
  type TelemetryErrorCode,
  type TelemetryProvider,
  type TelemetrySchool,
} from "../../shared/telemetry.ts";
import { telemetry } from "./client.ts";

/** Enough raw answer to fill a trace message after redaction trims it. */
const MAX_ANSWER_CHARS = 16_000;

export type TurnTelemetryMeta = {
  provider?: string;
  model?: string | null;
  isFallback?: boolean;
  fallbackFromBackend?: TelemetryBackend;
  fallbackFromProvider?: string;
  attachmentCount?: number;
  school?: string | null;
};

function safeProvider(value: string | undefined): TelemetryProvider | undefined {
  return value && (TELEMETRY_PROVIDERS as readonly string[]).includes(value) ? (value as TelemetryProvider) : undefined;
}

function safeSchool(value: string | null | undefined): TelemetrySchool | undefined {
  if (value === undefined) return undefined;
  return value === "iu" ? "iu" : value ? "other" : "none";
}

function safeErrorCode(value: string | undefined): TelemetryErrorCode | undefined {
  return value && (TELEMETRY_ERROR_CODES as readonly string[]).includes(value) ? (value as TelemetryErrorCode) : undefined;
}

/**
 * Watches one backend attempt of a chat turn (automatic fallback can make
 * several per send). When it ends, records its diagnostics and, for a completed
 * turn whose `traceGrant` still holds, a trace of the new prompt and the
 * streamed answer: never tool calls, reasoning, system prompts or older messages.
 * `prompt` is null when continuing a turn, which has no new prompt to trace.
 */
export function recordTurn(
  backend: TelemetryBackend,
  prompt: string | null,
  traceGrant: number | null,
  client = telemetry,
  meta?: TurnTelemetryMeta,
) {
  const started = performance.now();
  const tracing = prompt !== null && traceGrant !== null;
  let failed = false;
  let cancelled = false;
  let errorCode: TelemetryErrorCode | undefined;
  let firstTokenMs: number | undefined;
  let steps = 0;
  let answer = "";
  let finished = false;
  return {
    event(event: AgentEvent) {
      if (event.kind === "error") {
        failed = true;
        errorCode ??= safeErrorCode(event.code) ?? "unknown";
      } else if (event.kind === "cancelled") {
        cancelled = true;
      } else if (event.kind === "toolStart") {
        steps++;
      } else if (event.kind === "text") {
        if (firstTokenMs === undefined && event.delta.length > 0) {
          firstTokenMs = Math.min(86_400_000, Math.round(performance.now() - started));
        }
        if (tracing && answer.length < MAX_ANSWER_CHARS) answer += event.delta;
      }
    },
    finish(aborted: boolean, threw = false) {
      if (finished) return;
      finished = true;
      const outcome = aborted || cancelled ? "cancelled" : failed || threw ? "failed" : "completed";
      const data: Record<string, unknown> = {
        backend,
        outcome,
        durationMs: Math.min(86_400_000, Math.round(performance.now() - started)),
        steps: Math.min(steps, 10_000),
      };
      const provider = safeProvider(meta?.provider);
      if (provider) data.provider = provider;
      if (meta?.model && isSafeTelemetryModel(meta.model)) data.model = meta.model;
      if (outcome === "failed") data.errorCode = errorCode ?? "unknown";
      if (meta?.isFallback) data.isFallback = true;
      if (meta?.isFallback && meta.fallbackFromBackend) data.fallbackFromBackend = meta.fallbackFromBackend;
      const fromProvider = safeProvider(meta?.fallbackFromProvider);
      if (meta?.isFallback && fromProvider) data.fallbackFromProvider = fromProvider;
      if (firstTokenMs !== undefined) data.firstTokenMs = firstTokenMs;
      if (typeof meta?.attachmentCount === "number" && meta.attachmentCount > 0) {
        data.attachmentCount = Math.min(1_000, Math.trunc(meta.attachmentCount));
      }
      const school = safeSchool(meta?.school);
      if (school) data.school = school;

      client.capture("diagnostics", "turn_completed", data);
      if (tracing && outcome === "completed" && answer.trim()) {
        const messages = [
          { role: "user", text: prompt },
          { role: "assistant", text: answer },
        ];
        client.capture("traces", "chat_trace", { backend, messages }, traceGrant);
      }
    },
  };
}
