import { isIuServiceHost } from "../core/iu-credentials.ts";
import { applyImportEvent, endText, finishRun, newRun, type Run } from "#shared/course-import.ts";
import { notifyLater, publishCanvasSync } from "../background/background.ts";
import { vaultRoot } from "../core/vault.ts";
import { host } from "../host.ts";
import { messageOf, Refusal } from "../rpc/registry.ts";
import { readSettings, updateSettings } from "../settings/settings.ts";
import { telemetry } from "../telemetry/client.ts";
import { canvasSynced } from "./sync-notification.ts";
import { renewSession } from "./renewal.ts";
import { connections, importCourses, markSignedIn, setSiteResolverForTests, SIGNED_OUT, type ImportEvent } from "./service.ts";
import type { Site } from "./types.ts";
import { getConn, load } from "./store.ts";

/**
 * Automatic background syncing for imported Canvas courses, with silent
 * re-authentication when the persistent session or saved IU login can pass
 * without Duo interaction.
 */

export type SyncIntervalHours = 1 | 3 | 6 | 12 | 24;
export const SYNC_INTERVALS: readonly SyncIntervalHours[] = [1, 3, 6, 12, 24];

export type LmsSyncSettings = {
  autoSyncCanvas: boolean;
  intervalHours: SyncIntervalHours;
};

export const DEFAULT_LMS_SYNC_SETTINGS: Readonly<LmsSyncSettings> = Object.freeze({
  autoSyncCanvas: false,
  intervalHours: 6,
});

export const CANVAS_SYNC_JOB_ID = "canvas-sync";

/** Tests: allow an http local test server in place of an https Canvas site. */
export function setAutoSyncSiteResolverForTests(fn: ((address: string) => Site) | null): void {
  setSiteResolverForTests(fn ? (c) => fn(c.address) : null);
}

export function isSyncIntervalHours(value: unknown): value is SyncIntervalHours {
  return typeof value === "number" && (SYNC_INTERVALS as readonly number[]).includes(value);
}

export function parseLmsSyncSettings(raw: unknown): LmsSyncSettings {
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return {
    autoSyncCanvas: typeof o.autoSyncCanvas === "boolean" ? o.autoSyncCanvas : DEFAULT_LMS_SYNC_SETTINGS.autoSyncCanvas,
    intervalHours: isSyncIntervalHours(o.intervalHours) ? o.intervalHours : DEFAULT_LMS_SYNC_SETTINGS.intervalHours,
  };
}

export function readLmsSyncSettings(): LmsSyncSettings {
  return parseLmsSyncSettings(readSettings().lms);
}

export function writeLmsSyncSettings(patch: { autoSyncCanvas?: unknown; intervalHours?: unknown }): LmsSyncSettings {
  const cur = readLmsSyncSettings();
  let autoSyncCanvas = cur.autoSyncCanvas;
  if (patch.autoSyncCanvas !== undefined) {
    if (typeof patch.autoSyncCanvas !== "boolean") {
      throw new Refusal("Auto-sync setting must be true or false.");
    }
    autoSyncCanvas = patch.autoSyncCanvas;
  }
  let intervalHours = cur.intervalHours;
  if (patch.intervalHours !== undefined) {
    if (!isSyncIntervalHours(patch.intervalHours)) {
      throw new Refusal(`Sync interval must be one of: ${SYNC_INTERVALS.join(", ")} hours.`);
    }
    intervalHours = patch.intervalHours;
  }
  const next: LmsSyncSettings = { autoSyncCanvas, intervalHours };
  updateSettings({ lms: next });
  return next;
}

export function canvasSyncCron(intervalHours: SyncIntervalHours = readLmsSyncSettings().intervalHours): string {
  if (intervalHours === 1) return "0 * * * *";
  if (intervalHours === 24) return "0 7 * * *";
  return `0 */${intervalHours} * * *`;
}

type Sync = { key: number; abort: AbortController; result: Promise<string>; request: { notify: boolean } };
let active: Sync | undefined;
let lastKey = 0;

export function cancelCanvasSync(key: unknown): boolean {
  if (!active || active.key !== key) return false;
  active.abort.abort();
  return true;
}

export function runCanvasAutoSync(options: { signal?: AbortSignal; notify?: boolean } = {}): Promise<string> {
  if (!active) {
    const key = lastKey = Math.max(Date.now(), lastKey + 1);
    const abort = new AbortController();
    const request = { notify: options.notify !== false };
    if (options.signal?.aborted) abort.abort();
    const result = syncCanvas(key, abort.signal, request).finally(() => { active = undefined; });
    active = { key, abort, result, request };
  }
  const current = active;
  current.request.notify ||= options.notify !== false;
  const signal = options.signal;
  if (!signal) return current.result;
  const stop = () => current.abort.abort();
  if (signal.aborted) stop();
  else signal.addEventListener("abort", stop, { once: true });
  return current.result.finally(() => signal.removeEventListener("abort", stop));
}

async function syncCanvas(key: number, signal: AbortSignal, request: { notify: boolean }): Promise<string> {
  const canvasConnections = connections().filter((c) => c.kind === "canvas" && c.courses.length > 0);
  if (!canvasConnections.length) return "No imported Canvas courses to sync.";
  const started = performance.now();
  let needsDuoSignIn = false;
  const iu = (c: { address: string }) => { try { return isIuServiceHost(new URL(c.address).hostname); } catch { return false; } };
  const hasIu = canvasConnections.some(iu);
  const saved = load(vaultRoot());
  const sites = canvasConnections.map((connection) => ({
    connection,
    school: connection.schoolName || connection.address.replace(/^https?:\/\//i, "").replace(/\/+$/, ""),
    courses: connection.courses.map((id) => ({ id, name: getConn(saved, connection.id)?.courses[id]?.name ?? id })),
  }));
  const targets = sites.flatMap(({ connection, courses }) => courses.map((course) => ({ ...course, id: `${connection.id}/${course.id}` })));
  let run: Run = { ...newRun(key, "", [], sites[0].connection.id, sites.length === 1 ? sites[0].school : "", targets), update: true, autoSync: true };
  publishCanvasSync(run);

  let progressTimer: ReturnType<typeof setTimeout> | undefined;
  let syncedSites = 0;
  let needsSignInSites = 0;
  let offset = 0;
  try {
    for (const { connection, school, courses } of sites) {
      if (signal.aborted) break;
      let site: Run = { ...newRun(key, "", [], connection.id, school, courses), update: true };
      const previousNotes = run.notes ?? [];
      const updateSite = () => {
        const rows = run.courses.slice();
        rows.splice(offset, courses.length, ...site.courses.map((row) => ({ ...row, id: `${connection.id}/${row.id}` })));
        run = {
          ...run,
          connection: connection.id,
          courses: rows,
          notes: [...previousNotes, ...(site.notes ?? [])],
          error: run.error ?? site.error,
          signInConnection: run.signInConnection ?? site.signInConnection,
        };
        // Import can report hundreds of file counts in quick succession.
        progressTimer ??= setTimeout(() => {
          progressTimer = undefined;
          publishCanvasSync(run);
        }, 75);
      };
      let signedOut = false;
      const importRemaining = async () => {
        signedOut = false;
        const ids = site.courses.filter((row) => !row.result && !row.failed).map((row) => row.id);
        await importCourses(connection.id, ids, [], (event: ImportEvent) => {
          if (event.type === "done") return;
          if (event.type === "error" && event.message === SIGNED_OUT) {
            signedOut = true;
            return;
          }
          site = applyImportEvent(site, event).run;
          updateSite();
        }, true, { background: true, signal });
      };
      await importRemaining();
      if (signedOut && !signal.aborted && host().available) {
        const outcome = await renewSession(connection.id, { signal });
        if (outcome === "renewed" && !signal.aborted) await importRemaining();
        if (outcome === "needsInteraction") needsDuoSignIn = true;
      }
      if (signal.aborted) break;
      if (signedOut) {
        if (iu(connection)) needsDuoSignIn = true;
        markSignedIn(connection.id, false);
        needsSignInSites++;
        site = applyImportEvent(site, { type: "error", message: SIGNED_OUT }).run;
      } else {
        site = finishRun(site, "done");
        if (site.courses.some((row) => row.result)) syncedSites++;
      }
      updateSite();
      offset += courses.length;
    }
  } catch (error) {
    run = finishRun(run, "failed", messageOf(error));
    throw error;
  } finally {
    clearTimeout(progressTimer);
    run = signal.aborted
      ? finishRun(run, "cancelled", undefined, "Stopped")
      : finishRun(run, run.courses.every((row) => row.result) ? "done" : "failed", run.error);
    publishCanvasSync(run);
  }

  if (needsSignInSites > 0 && request.notify && !signal.aborted) {
    notifyLater({
      kind: "job",
      title: "Canvas needs sign-in",
      body: needsDuoSignIn ? "Approve Duo or sign in again so Canvas can keep syncing." : "Sign in again so Canvas can keep syncing.",
      target: { kind: "settings", section: "courses" },
    });
  }

  const totalUpdatedCourses = run.courses.filter((row) => row.result).length;
  const durationMs = Math.min(86_400_000, Math.round(performance.now() - started));
  const integrationOutcome = signal.aborted
    ? "cancelled"
    : needsDuoSignIn
      ? "needs_duo"
      : needsSignInSites > 0
        ? "needs_signin"
        : run.status === "failed"
          ? "failed"
          : "succeeded";
  telemetry.capture("usage", "integration_event", {
    kind: "lms_auto_sync",
    target: "canvas",
    outcome: integrationOutcome,
    count: Math.min(10_000, totalUpdatedCourses),
    durationMs,
    school: hasIu ? "iu" : "other",
  });
  telemetry.capture("diagnostics", "perf_metric", {
    metric: "lms_sync",
    durationMs,
    count: Math.min(10_000, totalUpdatedCourses),
    outcome: integrationOutcome === "succeeded" ? "succeeded" : integrationOutcome === "cancelled" ? "cancelled" : "failed",
  });

  // Only a complete pass qualifies. Sign-in prompts use the separate job
  // setting, so a manual check can stay quiet about sign-in as before.
  if (integrationOutcome === "succeeded") {
    canvasSynced(totalUpdatedCourses, canvasConnections.reduce((n, c) => n + c.courses.length, 0));
  }

  const signInPhrase = needsDuoSignIn ? "Canvas needs Duo sign-in." : "Canvas needs sign-in.";
  if (signal.aborted) return endText(run);
  if (needsSignInSites === 0 && run.status === "failed") return endText(run) + ". Canvas sync finished with errors.";
  if (totalUpdatedCourses > 0 && needsSignInSites === 0) {
    return `Updated ${totalUpdatedCourses} course${totalUpdatedCourses === 1 ? "" : "s"} across ${syncedSites} Canvas site${syncedSites === 1 ? "" : "s"}.`;
  }
  if (totalUpdatedCourses > 0 && needsSignInSites > 0) {
    return `Updated ${totalUpdatedCourses} course${totalUpdatedCourses === 1 ? "" : "s"}; ${signInPhrase}`;
  }
  if (needsSignInSites > 0) {
    return signInPhrase;
  }
  return "Canvas courses are up to date.";
}
