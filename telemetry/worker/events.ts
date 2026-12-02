import {
  isTelemetryCategory,
  isTelemetryTimestamp,
  TELEMETRY_CATEGORIES,
  TELEMETRY_ERROR_CODES,
  TELEMETRY_ONBOARDING_STEPS,
  TELEMETRY_PROVIDERS,
  TELEMETRY_SCHOOLS,
  TELEMETRY_UUID,
  type TelemetryCategory,
} from "../../src/shared/telemetry.ts";
import { findEvent, readArchivedEvent, type EventRow } from "./archive.ts";
import type { Env } from "./bindings.ts";
import { HttpError, json } from "./http.ts";
import { DAY_MS } from "./settings.ts";

const PAGE_SIZE = 50;
const EXPORT_PAGE_BYTES = 4 * 1024 * 1024;
const OVERVIEW_DAYS = ["7", "30", "90"];
const MAX_DAYS = 3650;
const encoder = new TextEncoder();

/** The overview offers fixed ranges; event lists and exports accept any range up to MAX_DAYS. */
function daysParam(url: URL, anyRange: boolean): number {
  const value = url.searchParams.get("days") ?? "7";
  const valid = anyRange
    ? /^\d{1,4}$/.test(value) && Number(value) >= 1 && Number(value) <= MAX_DAYS
    : OVERVIEW_DAYS.includes(value);
  if (!valid) throw new HttpError(400);
  return Number(value);
}

function categoryParam(url: URL): TelemetryCategory | null {
  const value = url.searchParams.get("category");
  if (value !== null && !isTelemetryCategory(value)) throw new HttpError(400);
  return value;
}

interface Cursor {
  time: string;
  id: string;
}

/** Cursors are base64url JSON `[received_at, id]` of the last row on the previous page. */
function encodeCursor(row: EventRow): string {
  return Buffer.from(JSON.stringify([row.received_at, row.id])).toString("base64url");
}

function isCursorPair(value: unknown): value is [string, string] {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    isTelemetryTimestamp(value[0]) &&
    typeof value[1] === "string" &&
    TELEMETRY_UUID.test(value[1])
  );
}

function cursorParam(url: URL): Cursor | null {
  const value = url.searchParams.get("before");
  if (value === null) return null;
  if (value.length > 200) throw new HttpError(400);
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
  } catch {
    throw new HttpError(400);
  }
  if (!isCursorPair(decoded)) throw new HttpError(400);
  return { time: decoded[0], id: decoded[1] };
}

function metadata(row: EventRow): object {
  const out: Record<string, unknown> = {
    id: row.id,
    category: row.category,
    event: row.event,
    receivedAt: row.received_at,
    sentAt: row.sent_at,
    appVersion: row.app_version,
    platform: row.platform,
  };
  if (row.outcome !== null && row.outcome !== undefined) out.outcome = row.outcome;
  if (row.provider !== null && row.provider !== undefined) out.provider = row.provider;
  if (row.model !== null && row.model !== undefined) out.model = row.model;
  if (row.error_code !== null && row.error_code !== undefined) out.errorCode = row.error_code;
  if (row.school !== null && row.school !== undefined) out.school = row.school;
  if (row.action_name !== null && row.action_name !== undefined) out.actionName = row.action_name;
  if (row.step_name !== null && row.step_name !== undefined) out.stepName = row.step_name;
  if (row.step_status !== null && row.step_status !== undefined) out.stepStatus = row.step_status;
  if (row.integration_kind !== null && row.integration_kind !== undefined) out.integrationKind = row.integration_kind;
  if (row.target !== null && row.target !== undefined) out.target = row.target;
  if (row.is_fallback === 1) out.isFallback = true;
  if (row.duration_ms !== null && row.duration_ms !== undefined) out.durationMs = row.duration_ms;
  if (row.session_id !== null && row.session_id !== undefined) out.sessionId = row.session_id;
  return out;
}

/** Counts & breakdowns of archived, unexpired events plus cookieless site funnel data. */
export async function overview(url: URL, env: Env): Promise<Response> {
  const since = new Date(Date.now() - daysParam(url, false) * DAY_MS).toISOString();
  const now = Date.now();
  const countBy = async <T>(column: string): Promise<T[]> => {
    const { results } = await env.DB.prepare(
      `SELECT ${column}, COUNT(*) AS count FROM events
       WHERE archived = 1 AND received_at >= ? AND expires_at > ?
       GROUP BY ${column}`,
    )
      .bind(since, now)
      .all<T>();
    return results;
  };
  // received_at is server time in ISO 8601, so its first ten characters are the UTC date.
  const countByDay = async () => {
    const { results } = await env.DB.prepare(
      `SELECT substr(received_at, 1, 10) AS day, COUNT(*) AS count,
         COUNT(DISTINCT cohort_id) AS cohorts, COUNT(DISTINCT session_id) AS sessions,
         SUM(CASE WHEN event = 'turn_completed' THEN 1 ELSE 0 END) AS turns
       FROM events
       WHERE archived = 1 AND received_at >= ? AND expires_at > ?
       GROUP BY day ORDER BY day`,
    )
      .bind(since, now)
      .all<{ day: string; count: number; cohorts: number; sessions: number; turns: number | null }>();
    return results;
  };

  const [
    categories,
    dayRows,
    events,
    outcomes,
    engagementRow,
    onboardingRows,
    providerRows,
    modelRows,
    errorRows,
    actionRows,
    viewRows,
    integrationRows,
    versionRows,
    platformRows,
    schoolRows,
    siteSummary,
    siteByPath,
    siteByTarget,
    siteReferrers,
  ] = await Promise.all([
    countBy<{ category: TelemetryCategory; count: number }>("category"),
    countByDay(),
    countBy<{ event: string; count: number }>("event"),
    env.DB.prepare(
      `SELECT outcome, COUNT(*) AS count FROM events
       WHERE archived = 1 AND event = 'turn_completed' AND outcome IS NOT NULL AND received_at >= ? AND expires_at > ?
       GROUP BY outcome`,
    )
      .bind(since, now)
      .all<{ outcome: string; count: number }>(),
    env.DB.prepare(
      `SELECT COUNT(DISTINCT cohort_id) AS activeCohorts,
         COUNT(DISTINCT session_id) AS activeSessions,
         COUNT(DISTINCT CASE WHEN school = 'iu' THEN cohort_id END) AS iuCohorts,
         SUM(CASE WHEN event = 'turn_completed' THEN 1 ELSE 0 END) AS totalTurns,
         SUM(CASE WHEN event = 'turn_completed' AND outcome = 'completed' THEN 1 ELSE 0 END) AS completedTurns,
         SUM(CASE WHEN event = 'turn_completed' AND is_fallback = 1 THEN 1 ELSE 0 END) AS fallbackTurns,
         SUM(CASE WHEN event = 'turn_completed' AND outcome = 'failed' THEN 1 ELSE 0 END) AS failedTurns,
         SUM(CASE WHEN event = 'app_error' THEN 1 ELSE 0 END) AS errorEvents
       FROM events WHERE archived = 1 AND received_at >= ? AND expires_at > ?`,
    )
      .bind(since, now)
      .first<{
        activeCohorts: number | null;
        activeSessions: number | null;
        iuCohorts: number | null;
        totalTurns: number | null;
        completedTurns: number | null;
        fallbackTurns: number | null;
        failedTurns: number | null;
        errorEvents: number | null;
      }>(),
    env.DB.prepare(
      `SELECT step_name AS step,
         SUM(CASE WHEN step_status = 'viewed' THEN 1 ELSE 0 END) AS viewed,
         SUM(CASE WHEN step_status = 'completed' THEN 1 ELSE 0 END) AS completed,
         SUM(CASE WHEN step_status = 'skipped' THEN 1 ELSE 0 END) AS skipped,
         SUM(CASE WHEN step_status = 'completed' AND school = 'iu' THEN 1 ELSE 0 END) AS iuCompleted
       FROM events
       WHERE archived = 1 AND event = 'onboarding_step' AND step_name IS NOT NULL AND received_at >= ? AND expires_at > ?
       GROUP BY step_name`,
    )
      .bind(since, now)
      .all<{ step: string; viewed: number | null; completed: number | null; skipped: number | null; iuCompleted: number | null }>(),
    env.DB.prepare(
      `SELECT COALESCE(provider, 'unknown') AS provider, COUNT(*) AS turns,
         SUM(CASE WHEN outcome = 'completed' THEN 1 ELSE 0 END) AS completed,
         SUM(CASE WHEN outcome = 'failed' THEN 1 ELSE 0 END) AS failed,
         SUM(CASE WHEN is_fallback = 1 THEN 1 ELSE 0 END) AS fallbacks,
         AVG(duration_ms) AS avgDurationMs
       FROM events
       WHERE archived = 1 AND event = 'turn_completed' AND received_at >= ? AND expires_at > ?
       GROUP BY provider ORDER BY turns DESC LIMIT 12`,
    )
      .bind(since, now)
      .all<{ provider: string; turns: number; completed: number | null; failed: number | null; fallbacks: number | null; avgDurationMs: number | null }>(),
    env.DB.prepare(
      `SELECT COALESCE(provider, 'unknown') AS provider, model, COUNT(*) AS turns,
         SUM(CASE WHEN outcome = 'failed' THEN 1 ELSE 0 END) AS failed,
         AVG(duration_ms) AS avgDurationMs
       FROM events
       WHERE archived = 1 AND event = 'turn_completed' AND model IS NOT NULL AND received_at >= ? AND expires_at > ?
       GROUP BY provider, model ORDER BY turns DESC LIMIT 15`,
    )
      .bind(since, now)
      .all<{ provider: string; model: string; turns: number; failed: number | null; avgDurationMs: number | null }>(),
    env.DB.prepare(
      `SELECT error_code AS errorCode,
         COALESCE(CASE WHEN event = 'app_error' THEN action_name WHEN event = 'integration_event' THEN target ELSE provider END, event) AS source,
         COUNT(*) AS count
       FROM events
       WHERE archived = 1 AND error_code IS NOT NULL AND received_at >= ? AND expires_at > ?
       GROUP BY error_code, source ORDER BY count DESC LIMIT 15`,
    )
      .bind(since, now)
      .all<{ errorCode: string; source: string; count: number }>(),
    env.DB.prepare(
      `SELECT action_name AS action, COUNT(*) AS count
       FROM events
       WHERE archived = 1 AND event = 'action_completed' AND action_name IS NOT NULL AND received_at >= ? AND expires_at > ?
       GROUP BY action_name ORDER BY count DESC LIMIT 20`,
    )
      .bind(since, now)
      .all<{ action: string; count: number }>(),
    env.DB.prepare(
      `SELECT action_name AS view, COUNT(*) AS count
       FROM events
       WHERE archived = 1 AND event = 'view_opened' AND action_name IS NOT NULL AND received_at >= ? AND expires_at > ?
       GROUP BY action_name ORDER BY count DESC LIMIT 12`,
    )
      .bind(since, now)
      .all<{ view: string; count: number }>(),
    env.DB.prepare(
      `SELECT integration_kind AS kind, COALESCE(target, 'unknown') AS target, COALESCE(outcome, 'unknown') AS outcome,
         COUNT(*) AS count, AVG(duration_ms) AS avgDurationMs
       FROM events
       WHERE archived = 1 AND event = 'integration_event' AND integration_kind IS NOT NULL AND received_at >= ? AND expires_at > ?
       GROUP BY integration_kind, target, outcome ORDER BY count DESC LIMIT 25`,
    )
      .bind(since, now)
      .all<{ kind: string; target: string; outcome: string; count: number; avgDurationMs: number | null }>(),
    env.DB.prepare(
      `SELECT app_version AS appVersion, COUNT(*) AS count, COUNT(DISTINCT cohort_id) AS cohorts
       FROM events WHERE archived = 1 AND received_at >= ? AND expires_at > ?
       GROUP BY app_version ORDER BY count DESC LIMIT 10`,
    )
      .bind(since, now)
      .all<{ appVersion: string; count: number; cohorts: number }>(),
    env.DB.prepare(
      `SELECT platform, COUNT(*) AS count, COUNT(DISTINCT cohort_id) AS cohorts
       FROM events WHERE archived = 1 AND received_at >= ? AND expires_at > ?
       GROUP BY platform ORDER BY count DESC`,
    )
      .bind(since, now)
      .all<{ platform: string; count: number; cohorts: number }>(),
    env.DB.prepare(
      `SELECT school, COUNT(*) AS count, COUNT(DISTINCT cohort_id) AS cohorts
       FROM events WHERE archived = 1 AND school IS NOT NULL AND received_at >= ? AND expires_at > ?
       GROUP BY school ORDER BY count DESC`,
    )
      .bind(since, now)
      .all<{ school: string; count: number; cohorts: number }>(),
    env.DB.prepare(
      `SELECT SUM(CASE WHEN event = 'page_view' THEN 1 ELSE 0 END) AS pageViews,
         COUNT(DISTINCT session_id) AS uniqueSessions,
         SUM(CASE WHEN event = 'download_click' THEN 1 ELSE 0 END) AS downloadClicks,
         SUM(CASE WHEN event = 'page_view' AND path = '/iu' THEN 1 ELSE 0 END) AS iuPageViews,
         SUM(CASE WHEN event = 'download_click' AND path = '/iu' THEN 1 ELSE 0 END) AS iuDownloadClicks
       FROM site_events WHERE received_at >= ? AND expires_at > ?`,
    )
      .bind(since, now)
      .first<{
        pageViews: number | null;
        uniqueSessions: number | null;
        downloadClicks: number | null;
        iuPageViews: number | null;
        iuDownloadClicks: number | null;
      }>(),
    env.DB.prepare(
      `SELECT path,
         SUM(CASE WHEN event = 'page_view' THEN 1 ELSE 0 END) AS views,
         SUM(CASE WHEN event = 'download_click' THEN 1 ELSE 0 END) AS clicks,
         COUNT(DISTINCT session_id) AS sessions
       FROM site_events WHERE received_at >= ? AND expires_at > ?
       GROUP BY path ORDER BY views DESC`,
    )
      .bind(since, now)
      .all<{ path: string; views: number | null; clicks: number | null; sessions: number }>(),
    env.DB.prepare(
      `SELECT COALESCE(target, 'unknown') AS target, COALESCE(platform, 'unknown') AS platform, COUNT(*) AS count
       FROM site_events WHERE event = 'download_click' AND received_at >= ? AND expires_at > ?
       GROUP BY target, platform ORDER BY count DESC LIMIT 12`,
    )
      .bind(since, now)
      .all<{ target: string; platform: string; count: number }>(),
    env.DB.prepare(
      `SELECT referrer_host AS host, COUNT(*) AS count
       FROM site_events WHERE referrer_host IS NOT NULL AND received_at >= ? AND expires_at > ?
       GROUP BY referrer_host ORDER BY count DESC LIMIT 10`,
    )
      .bind(since, now)
      .all<{ host: string; count: number }>(),
  ]);

  const totals = Object.fromEntries(TELEMETRY_CATEGORIES.map(category => [category, 0]));
  for (const row of categories) totals[row.category] = row.count;

  const onboardingMap = new Map(onboardingRows.results.map(r => [r.step, r]));
  const onboardingFunnel = TELEMETRY_ONBOARDING_STEPS.map(step => {
    const r = onboardingMap.get(step);
    return {
      step,
      viewed: Number(r?.viewed ?? 0),
      completed: Number(r?.completed ?? 0),
      skipped: Number(r?.skipped ?? 0),
      iuCompleted: Number(r?.iuCompleted ?? 0),
    };
  }).filter(row => row.viewed > 0 || row.completed > 0 || row.skipped > 0);

  return json({
    totals,
    days: dayRows.map(d => ({ day: d.day, count: d.count })),
    dailyActive: dayRows.map(d => ({
      day: d.day,
      cohorts: Number(d.cohorts ?? 0),
      sessions: Number(d.sessions ?? 0),
      turns: Number(d.turns ?? 0),
    })),
    events,
    outcomes: outcomes.results,
    engagement: {
      activeCohorts: Number(engagementRow?.activeCohorts ?? 0),
      activeSessions: Number(engagementRow?.activeSessions ?? 0),
      iuCohorts: Number(engagementRow?.iuCohorts ?? 0),
      totalTurns: Number(engagementRow?.totalTurns ?? 0),
      completedTurns: Number(engagementRow?.completedTurns ?? 0),
      fallbackTurns: Number(engagementRow?.fallbackTurns ?? 0),
      failedTurns: Number(engagementRow?.failedTurns ?? 0),
      errorEvents: Number(engagementRow?.errorEvents ?? 0),
    },
    onboardingFunnel,
    providers: providerRows.results.map(r => ({
      provider: r.provider,
      turns: r.turns,
      completed: Number(r.completed ?? 0),
      failed: Number(r.failed ?? 0),
      fallbacks: Number(r.fallbacks ?? 0),
      avgDurationMs: r.avgDurationMs !== null ? Math.round(r.avgDurationMs) : 0,
    })),
    models: modelRows.results.map(r => ({
      provider: r.provider,
      model: r.model,
      turns: r.turns,
      failed: Number(r.failed ?? 0),
      avgDurationMs: r.avgDurationMs !== null ? Math.round(r.avgDurationMs) : 0,
    })),
    errors: errorRows.results,
    actions: actionRows.results,
    views: viewRows.results,
    integrations: integrationRows.results.map(r => ({
      kind: r.kind,
      target: r.target,
      outcome: r.outcome,
      count: r.count,
      avgDurationMs: r.avgDurationMs !== null ? Math.round(r.avgDurationMs) : 0,
    })),
    versions: versionRows.results,
    platforms: platformRows.results,
    schools: schoolRows.results,
    site: {
      pageViews: Number(siteSummary?.pageViews ?? 0),
      uniqueSessions: Number(siteSummary?.uniqueSessions ?? 0),
      downloadClicks: Number(siteSummary?.downloadClicks ?? 0),
      iuPageViews: Number(siteSummary?.iuPageViews ?? 0),
      iuDownloadClicks: Number(siteSummary?.iuDownloadClicks ?? 0),
      byPath: siteByPath.results.map(r => ({
        path: r.path,
        views: Number(r.views ?? 0),
        clicks: Number(r.clicks ?? 0),
        sessions: r.sessions,
      })),
      byTarget: siteByTarget.results,
      referrers: siteReferrers.results,
    },
  });
}

function optionalChoiceParam(url: URL, key: string, choices: readonly string[]): string | null {
  const value = url.searchParams.get(key);
  if (value !== null && !choices.includes(value)) throw new HttpError(400);
  return value;
}

function optionalUuidParam(url: URL, key: string): string | null {
  const value = url.searchParams.get(key);
  if (value !== null && !TELEMETRY_UUID.test(value)) throw new HttpError(400);
  return value;
}

/** One page of archived, unexpired events, newest first. */
async function eventPage(url: URL, env: Env): Promise<{ rows: EventRow[]; hasMore: boolean }> {
  const category = categoryParam(url);
  const provider = optionalChoiceParam(url, "provider", TELEMETRY_PROVIDERS);
  const errorCode = optionalChoiceParam(url, "errorCode", TELEMETRY_ERROR_CODES);
  const school = optionalChoiceParam(url, "school", TELEMETRY_SCHOOLS);
  const sessionId = optionalUuidParam(url, "sessionId");
  const cohortId = optionalUuidParam(url, "cohortId");
  const before = cursorParam(url);
  const since = new Date(Date.now() - daysParam(url, true) * DAY_MS).toISOString();

  const clauses = ["archived = 1", "expires_at > ?"];
  const values: unknown[] = [Date.now()];
  if (category) {
    clauses.push("category = ?");
    values.push(category);
  }
  if (provider) {
    clauses.push("provider = ?");
    values.push(provider);
  }
  if (errorCode) {
    clauses.push("error_code = ?");
    values.push(errorCode);
  }
  if (school) {
    clauses.push("school = ?");
    values.push(school);
  }
  if (sessionId) {
    clauses.push("session_id = ?");
    values.push(sessionId);
  }
  if (cohortId) {
    clauses.push("cohort_id = ?");
    values.push(cohortId);
  }
  clauses.push("received_at >= ?");
  values.push(since);
  if (before) {
    clauses.push("(received_at < ? OR (received_at = ? AND id < ?))");
    values.push(before.time, before.time, before.id);
  }

  const { results } = await env.DB.prepare(
    `SELECT * FROM events WHERE ${clauses.join(" AND ")}
     ORDER BY received_at DESC, id DESC LIMIT ?`,
  )
    .bind(...values, PAGE_SIZE + 1)
    .all<EventRow>();
  return { rows: results.slice(0, PAGE_SIZE), hasMore: results.length > PAGE_SIZE };
}

export async function listEvents(url: URL, env: Env): Promise<Response> {
  const { rows, hasMore } = await eventPage(url, env);
  const nextCursor = hasMore ? encodeCursor(rows[rows.length - 1]) : null;
  return json({ items: rows.map(metadata), nextCursor });
}

/** NDJSON of full, verified events with their receipts. */
export async function exportEvents(url: URL, env: Env): Promise<Response> {
  const { rows, hasMore } = await eventPage(url, env);
  // Pages are capped by size as well as count, so large traces get shorter pages. Every line is
  // read and verified before the response starts, so a tampered archive fails the whole page.
  const lines: string[] = [];
  let bytes = 0;
  for (const row of rows) {
    const event = await readArchivedEvent(env, row);
    const line = JSON.stringify({ ...event, receipt: JSON.parse(row.receipt_json) });
    const size = encoder.encode(line).byteLength + 1;
    if (bytes + size > EXPORT_PAGE_BYTES && lines.length > 0) break;
    lines.push(line);
    bytes += size;
  }

  const truncated = lines.length < rows.length || hasMore;
  const nextCursor = truncated ? encodeCursor(rows[lines.length - 1]) : null;
  const headers: Record<string, string> = {
    "Content-Type": "application/x-ndjson; charset=utf-8",
    "Content-Disposition": 'attachment; filename="phaethon-telemetry.ndjson"',
    "X-Result-Count": String(lines.length),
    "X-Has-More": String(nextCursor !== null),
  };
  if (nextCursor) headers["X-Next-Cursor"] = nextCursor;
  const body = lines.length > 0 ? `${lines.join("\n")}\n` : "";
  return new Response(body, { headers });
}

export async function eventDetail(env: Env, id: string): Promise<Response> {
  const row = await findEvent(env, id);
  if (!row || !row.archived || row.expires_at <= Date.now()) throw new HttpError(404);
  const event = await readArchivedEvent(env, row);
  const receipt = Buffer.from(row.receipt_json).toString("base64url");
  return json(event, 200, { "X-Archive-Receipt": receipt });
}
