import {
  MAX_TELEMETRY_BODY_BYTES,
  parseSiteTelemetryEvent,
  parseTelemetryEnvelope,
  parseTelemetryPayload,
  type TelemetryEnvelope,
  type TelemetryPayload,
} from "../../src/shared/telemetry.ts";
import { archiveEvent, archiveKey, canonicalEnvelope, findEvent } from "./archive.ts";
import { rateLimit } from "./auth.ts";
import type { Env } from "./bindings.ts";
import { makeReceipt, randomToken, sha256, verifyEnvelope } from "./crypto.ts";
import { HttpError, json, readJSON } from "./http.ts";
import { DAY_MS, retentionDays } from "./settings.ts";

const SITE_MAX_BODY_BYTES = 2048;

function extractIndexFields(payload: TelemetryPayload) {
  let provider: string | null = null;
  let model: string | null = null;
  let errorCode: string | null = null;
  let school: string | null = null;
  let actionName: string | null = null;
  let stepName: string | null = null;
  let stepStatus: string | null = null;
  let integrationKind: string | null = null;
  let target: string | null = null;
  let isFallback: number | null = null;
  let durationMs: number | null = null;

  if (payload.category === "usage") {
    switch (payload.event) {
      case "app_opened":
        school = payload.data.school ?? null;
        break;
      case "view_opened":
        actionName = payload.data.view;
        break;
      case "action_completed":
        actionName = payload.data.action;
        provider = payload.data.provider ?? null;
        model = payload.data.model ?? null;
        school = payload.data.school ?? null;
        target = payload.data.target ?? null;
        break;
      case "onboarding_step":
        stepName = payload.data.step;
        stepStatus = payload.data.status;
        school = payload.data.school ?? null;
        target = payload.data.method ?? null;
        break;
      case "integration_event":
        integrationKind = payload.data.kind;
        target = payload.data.target;
        errorCode = payload.data.errorCode ?? null;
        school = payload.data.school ?? null;
        durationMs = payload.data.durationMs ?? null;
        break;
      case "session_summary":
        durationMs = payload.data.durationMs;
        break;
    }
  } else if (payload.category === "diagnostics") {
    switch (payload.event) {
      case "turn_completed":
        provider = payload.data.provider ?? payload.data.backend;
        model = payload.data.model ?? null;
        errorCode = payload.data.errorCode ?? null;
        school = payload.data.school ?? null;
        isFallback = payload.data.isFallback ? 1 : 0;
        durationMs = payload.data.durationMs;
        break;
      case "app_error":
        actionName = payload.data.source;
        errorCode = payload.data.code;
        target = payload.data.command ?? null;
        break;
      case "perf_metric":
        actionName = payload.data.metric;
        durationMs = payload.data.durationMs;
        break;
    }
  }

  const outcome =
    payload.category === "diagnostics"
      ? payload.event === "turn_completed"
        ? payload.data.outcome
        : payload.event === "perf_metric"
          ? payload.data.outcome ?? null
          : "failed"
      : payload.category === "usage" && payload.event === "integration_event"
        ? payload.data.outcome
        : null;

  const sessionId =
    payload.category === "usage" || payload.category === "diagnostics" ? payload.sessionId ?? null : null;
  const cohortId =
    payload.category === "usage" || payload.category === "diagnostics" ? payload.cohortId ?? null : null;

  return {
    outcome,
    provider,
    model,
    errorCode,
    school,
    actionName,
    stepName,
    stepStatus,
    integrationKind,
    target,
    isFallback,
    durationMs,
    sessionId,
    cohortId,
  };
}

async function readEnvelope(request: Request): Promise<TelemetryEnvelope> {
  const body = await readJSON(request, MAX_TELEMETRY_BODY_BYTES);
  try {
    return parseTelemetryEnvelope(body);
  } catch {
    throw new HttpError(400);
  }
}

/**
 * Accepts one signed envelope. Retrying the same envelope is idempotent and returns the same
 * receipt (200 once already archived); reusing its UUID for different content is a 409.
 */
export async function ingest(request: Request, env: Env): Promise<Response> {
  await rateLimit(request, env, "ingest");
  const envelope = await readEnvelope(request);
  if (!(await verifyEnvelope(envelope))) throw new HttpError(400);

  const payload = parseTelemetryPayload(envelope.payload);
  const encoded = canonicalEnvelope(envelope);
  const hash = await sha256(encoded);
  const now = Date.now();
  const receivedAt = new Date(now).toISOString();
  const expiresAt = now + retentionDays(env, payload.category) * DAY_MS;
  const receipt = await makeReceipt(env.ARCHIVE_RECEIPT_KEY, envelope.id, receivedAt, hash);
  const fields = extractIndexFields(payload);
  const reservation = randomToken();

  // The batch is atomic, and the event insert requires this request's reservation, so when the
  // same UUID arrives concurrently only the request that claimed the replay row installs the outbox.
  // The replay row outlives the envelope's 24-hour freshness window even under short retention,
  // so a deleted event can't be submitted again.
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO replays(id, envelope_hash, reservation_token, expires_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO NOTHING`,
    ).bind(envelope.id, hash, reservation, Math.max(expiresAt, now + 2 * DAY_MS)),
    env.DB.prepare(
      `INSERT INTO events(id, category, event, received_at, sent_at, app_version, platform, outcome,
         expires_at, archive_key, envelope_hash, receipt_json, pending_json,
         provider, model, error_code, school, action_name, step_name, step_status,
         integration_kind, target, is_fallback, duration_ms, session_id, cohort_id)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
       WHERE EXISTS (SELECT 1 FROM replays WHERE id = ? AND envelope_hash = ? AND reservation_token = ?)
       ON CONFLICT(id) DO NOTHING`,
    ).bind(
      envelope.id,
      payload.category,
      payload.event,
      receivedAt,
      envelope.sentAt,
      payload.appVersion,
      payload.platform,
      fields.outcome,
      expiresAt,
      archiveKey(payload.category, expiresAt, envelope.id),
      hash,
      JSON.stringify(receipt),
      encoded,
      fields.provider,
      fields.model,
      fields.errorCode,
      fields.school,
      fields.actionName,
      fields.stepName,
      fields.stepStatus,
      fields.integrationKind,
      fields.target,
      fields.isFallback,
      fields.durationMs,
      fields.sessionId,
      fields.cohortId,
      envelope.id,
      hash,
      reservation,
    ),
  ]);

  const replay = await env.DB.prepare("SELECT envelope_hash FROM replays WHERE id = ?")
    .bind(envelope.id)
    .first<{ envelope_hash: string }>();
  if (!replay || replay.envelope_hash !== hash) throw new HttpError(409);
  const row = await findEvent(env, envelope.id);
  if (!row || row.expires_at <= now) throw new HttpError(410);
  await archiveEvent(env, row);
  return json({ id: envelope.id, receipt: JSON.parse(row.receipt_json) }, row.archived ? 200 : 201);
}

export function siteCorsHeaders(request: Request, env: Env): Record<string, string> | null {
  const origin = request.headers.get("Origin");
  if (!origin) return null;
  const allowed = new Set(["https://phaethon.app", "https://www.phaethon.app"]);
  if (env.CONSOLE_ORIGIN) allowed.add(env.CONSOLE_ORIGIN);
  if (!allowed.has(origin)) return null;
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

/** Handles preflight CORS requests for cookieless website funnel events. */
export function sitePreflight(request: Request, env: Env): Response {
  const cors = siteCorsHeaders(request, env);
  if (!cors) throw new HttpError(403);
  return new Response(null, { status: 204, headers: cors });
}

/** Accepts one cookieless marketing site funnel event (page view or download CTA click). */
export async function ingestSite(request: Request, env: Env): Promise<Response> {
  const cors = siteCorsHeaders(request, env);
  if (!cors) throw new HttpError(403);
  await rateLimit(request, env, "site");
  const raw = await readJSON(request, SITE_MAX_BODY_BYTES, true);
  let event;
  try {
    event = parseSiteTelemetryEvent(raw);
  } catch {
    throw new HttpError(400);
  }
  const now = Date.now();
  const receivedAt = new Date(now).toISOString();
  const expiresAt = now + retentionDays(env, "usage") * DAY_MS;
  await env.DB.prepare(
    `INSERT INTO site_events(id, event, path, platform, target, referrer_host, utm_source, utm_campaign, session_id, received_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      crypto.randomUUID(),
      event.event,
      event.path,
      event.platform ?? null,
      event.target ?? null,
      event.referrerHost ?? null,
      event.utmSource ?? null,
      event.utmCampaign ?? null,
      event.sessionId ?? null,
      receivedAt,
      expiresAt,
    )
    .run();
  return new Response(null, { status: 204, headers: cors });
}
