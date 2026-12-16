/**
 * Choosing between the user's run and the Canvas sync run, and scoping a run
 * to what one chat can see. Pure, so the store and the views share them.
 */
import type { Run } from "#shared/course-import.ts";

/** Prefer the work the user started, then the live or newest background result. */
export function selectCourseRun({ run, syncRun }: { run: Run | null; syncRun: Run | null }): Run | null {
  if (run?.status === "running") return run;
  if (syncRun?.status === "running") return syncRun;
  return syncRun && (!run || syncRun.key > run.key) ? syncRun : run;
}

/** Why course work can't start now, or null: the run that holds the core's one import at a time. */
export function busyText(run: Run | null): string | null {
  if (run?.status !== "running") return null;
  return run.autoSync ? "Canvas is syncing" : run.update ? "An update is running" : "An import is running";
}

/**
 * The sync run after the core publishes `run`, or null to ignore it: an older
 * run than the one shown, or one the user dismissed. A running run keeps the
 * Stop the user pressed, which only this side knows about.
 */
export function nextSyncRun(prior: Run | null, run: Run, dismissed: number): Run | null {
  if (run.key <= dismissed || (prior && run.key < prior.key)) return null;
  if (run.status === "running" && prior?.key === run.key) return { ...run, cancelling: prior.cancelling, cancelError: prior.cancelError };
  return run;
}

/**
 * The part of an update run a chat in `space` should show, or null. A Canvas
 * sync covers every space's courses, so it keeps only the rows this space sees
 * and ends as these rows did. The user's own update shows only in the space it
 * ran from, and only when it covered no course this space can't see.
 */
export function scopeRun(run: Run | null, space: string, visible: ReadonlySet<string>): Run | null {
  if (!run?.update) return null;
  const rows = run.courses.filter((row) => visible.has(row.id));
  if (!rows.length) return null;
  if (!run.autoSync) return run.space === space && rows.length === run.courses.length ? run : null;
  const failed = rows.find((row) => row.failed);
  const signedOut = run.signInConnection && rows.some((row) => row.failed && row.id.startsWith(`${run.signInConnection}/`));
  return {
    ...run,
    courses: rows,
    notes: [],
    school: "",
    status: run.status === "running" || run.status === "cancelled" ? run.status : failed ? "failed" : "done",
    error: failed?.failed,
    signInConnection: signedOut ? run.signInConnection : undefined,
  };
}
