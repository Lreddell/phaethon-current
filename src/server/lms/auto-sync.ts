import { applyImportEvent, endText, finishRun, newRun, type Run } from "#shared/course-import.ts";
import { notifyLater, publishCanvasSync } from "../background/background.ts";
import { isSignInWindowBusy, partitionFor } from "../core/sign-in-window.ts";
import { vaultName, vaultRoot } from "../core/vault.ts";
import { host } from "../host.ts";
import { log } from "../log.ts";
import { messageOf, Refusal } from "../rpc/registry.ts";
import { readSettings, updateSettings } from "../settings/settings.ts";
import { signIn } from "./login.ts";
import { connections, finishSignIn, importCourses, markSignedIn, SIGNED_OUT, type ImportEvent } from "./service.ts";
import { getConn, load } from "./store.ts";
import { Site } from "./types.ts";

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

const SILENT_TIMEOUT_MS = 22_000;

let siteResolver: (address: string) => Site = (address) => Site.create("canvas", address);

/** Tests: allow an http local test server in place of an https Canvas site. */
export function setAutoSyncSiteResolverForTests(fn: ((address: string) => Site) | null): void {
  siteResolver = fn ?? ((address) => Site.create("canvas", address));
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

let active: { key: number; abort: AbortController; result: Promise<string> } | undefined;
let lastKey = 0;

export function cancelCanvasSync(key: unknown): boolean {
  if (!active || active.key !== key) return false;
  active.abort.abort();
  return true;
}

export function runCanvasAutoSync(options: { signal?: AbortSignal; notify?: boolean } = {}): Promise<string> {
  if (active) return active.result;
  const key = lastKey = Math.max(Date.now(), lastKey + 1);
  const abort = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, abort.signal]) : abort.signal;
  const result = syncCanvas(key, signal, options.notify !== false).finally(() => { active = undefined; });
  active = { key, abort, result };
  return result;
}

async function syncCanvas(key: number, signal: AbortSignal, notify: boolean): Promise<string> {
  const canvasConnections = connections().filter((c) => c.kind === "canvas" && c.courses.length > 0);
  if (!canvasConnections.length) return "No imported Canvas courses to sync.";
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
      if (signedOut && !signal.aborted && await renewCanvasSession(connection, signal)) await importRemaining();
      if (signal.aborted) break;
      if (signedOut) {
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

  if (signal.aborted) return endText(run);
  if (needsSignInSites > 0 && notify) {
    notifyLater({
      kind: "job",
      title: "Canvas needs sign-in",
      body: "Approve Duo or sign in again so Canvas can keep syncing.",
      target: { kind: "settings", section: "courses" },
    });
  }

  const totalUpdatedCourses = run.courses.filter((row) => row.result).length;
  if (needsSignInSites === 0 && run.status === "failed") return "Canvas sync finished with errors.";
  if (totalUpdatedCourses > 0 && needsSignInSites === 0) {
    return `Updated ${totalUpdatedCourses} course${totalUpdatedCourses === 1 ? "" : "s"} across ${syncedSites} Canvas site${syncedSites === 1 ? "" : "s"}.`;
  }
  if (totalUpdatedCourses > 0 && needsSignInSites > 0) {
    return `Updated ${totalUpdatedCourses} course${totalUpdatedCourses === 1 ? "" : "s"}; Canvas needs Duo sign-in.`;
  }
  if (needsSignInSites > 0) {
    return "Canvas needs Duo sign-in.";
  }
  return "Canvas courses are up to date.";
}

async function renewCanvasSession(connection: { address: string; schoolName?: string }, signal: AbortSignal): Promise<boolean> {
  if (!host().available || isSignInWindowBusy()) return false;
  try {
    const site = siteResolver(connection.address);
    const credential = await signIn(
      site,
      `Refresh ${connection.schoolName || "Canvas"}`,
      partitionFor(vaultName()),
      { show: false, timeoutMs: SILENT_TIMEOUT_MS, signal, useSavedIuCredentials: true },
    );
    if (signal.aborted) return false;
    await finishSignIn(site, credential, connection.schoolName ?? null);
    return !signal.aborted;
  } catch (error) {
    log.debug("[lms-auto-sync] silent re-auth did not complete", { reason: messageOf(error) });
    return false;
  }
}
