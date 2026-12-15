import { notifyLater } from "../background/background.ts";
import { isIuServiceHost } from "../core/iu-credentials.ts";
import { host } from "../host.ts";
import { log } from "../log.ts";
import { Refusal } from "../rpc/registry.ts";
import { readSettings, updateSettings } from "../settings/settings.ts";
import { telemetry } from "../telemetry/client.ts";
import { canvasSynced } from "./sync-notification.ts";
import { renewSession } from "./renewal.ts";
import { cancelImport, connections, importCourses, markSignedIn, setSiteResolverForTests, SIGNED_OUT, type ImportEvent } from "./service.ts";
import type { Site } from "./types.ts";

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

type PassResult = {
  signedOut: boolean;
  updatedCourses: number;
  errors: string[];
};

async function runImportPass(connectionId: string, courseIds: string[], signal?: AbortSignal): Promise<PassResult> {
  let signedOut = false;
  let updatedCourses = 0;
  const errors: string[] = [];
  const onAbort = () => {
    cancelImport(connectionId);
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const onEvent = (ev: ImportEvent) => {
      if (ev.type === "course") {
        updatedCourses++;
      } else if (ev.type === "error") {
        if (ev.message === SIGNED_OUT) signedOut = true;
        else errors.push(ev.message);
      }
    };
    await importCourses(connectionId, courseIds, [], onEvent, true);
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
  return { signedOut, updatedCourses, errors };
}

export async function runCanvasAutoSync(options: { signal?: AbortSignal; notify?: boolean } = {}): Promise<string> {
  const canvasConnections = connections().filter((c) => c.kind === "canvas" && c.courses.length > 0);
  if (canvasConnections.length === 0) {
    return "No imported Canvas courses to sync.";
  }

  const started = performance.now();
  let totalUpdatedCourses = 0;
  let syncedSites = 0;
  let needsSignInSites = 0;
  let needsDuoSignIn = false;
  let hasIu = false;
  let errorCount = 0;

  for (const conn of canvasConnections) {
    if (options.signal?.aborted) break;
    let isIuSite = false;
    try {
      isIuSite = isIuServiceHost(new URL(conn.address).hostname);
    } catch {
      isIuSite = false;
    }
    if (isIuSite) hasIu = true;
    const courseIds = [...conn.courses];
    let pass = await runImportPass(conn.id, courseIds, options.signal);

    if (pass.signedOut) {
      if (host().available && !options.signal?.aborted) {
        // The import already tried to sign back in; this says how that went (and tries once more if it didn't).
        const outcome = await renewSession(conn.id, { signal: options.signal });
        const reauthed = outcome === "renewed";
        if (!reauthed) {
          if (isIuSite || outcome === "needsInteraction") needsDuoSignIn = true;
          log.debug("[lms-auto-sync] silent re-auth did not complete", { connection: conn.id, outcome });
          markSignedIn(conn.id, false);
        }

        if (reauthed && !options.signal?.aborted) {
          pass = await runImportPass(conn.id, courseIds, options.signal);
          if (pass.signedOut) {
            markSignedIn(conn.id, false);
            if (isIuSite) needsDuoSignIn = true;
            needsSignInSites++;
          }
        } else if (!options.signal?.aborted) {
          if (isIuSite) needsDuoSignIn = true;
          needsSignInSites++;
        }
      } else if (!options.signal?.aborted) {
        markSignedIn(conn.id, false);
        if (isIuSite) needsDuoSignIn = true;
        needsSignInSites++;
      }
    }

    totalUpdatedCourses += pass.updatedCourses;
    errorCount += pass.errors.length;
    if (!pass.signedOut && (pass.updatedCourses > 0 || pass.errors.length === 0)) {
      syncedSites++;
    }
  }

  if (needsSignInSites > 0 && options.notify !== false) {
    notifyLater({
      kind: "job",
      title: "Canvas needs sign-in",
      body: needsDuoSignIn ? "Approve Duo or sign in again so Canvas can keep syncing." : "Sign in again so Canvas can keep syncing.",
      target: { kind: "settings", section: "courses" },
    });
  }

  const durationMs = Math.min(86_400_000, Math.round(performance.now() - started));
  const integrationOutcome = options.signal?.aborted
    ? "cancelled"
    : needsDuoSignIn
      ? "needs_duo"
      : needsSignInSites > 0
        ? "needs_signin"
        : errorCount > 0 && totalUpdatedCourses === 0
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
  if (totalUpdatedCourses > 0 && needsSignInSites === 0) {
    return `Updated ${totalUpdatedCourses} course${totalUpdatedCourses === 1 ? "" : "s"} across ${syncedSites} Canvas site${syncedSites === 1 ? "" : "s"}.`;
  }
  if (totalUpdatedCourses > 0 && needsSignInSites > 0) {
    return `Updated ${totalUpdatedCourses} course${totalUpdatedCourses === 1 ? "" : "s"}; ${signInPhrase}`;
  }
  if (needsSignInSites > 0) {
    return signInPhrase;
  }
  if (errorCount > 0) {
    return "Canvas sync finished with errors.";
  }
  return "Canvas courses are up to date.";
}
