import { canvasSynced } from "./sync-notification.ts";
import { isIuServiceHost } from "../core/iu-credentials.ts";
import { spaceDir, vaultName } from "../core/vault.ts";
import { canTrash } from "../files/manage.ts";
import { allJobs, setJobEnabled } from "../jobs/scheduler.ts";
import { onStart } from "../lifecycle.ts";
import { log } from "../log.ts";
import type { Channel } from "../rpc/channel.ts";
import { commands, Refusal } from "../rpc/registry.ts";
import { readSettings, updateSettings } from "../settings/settings.ts";
import { telemetry } from "../telemetry/client.ts";
import { allCourses, parsePart, set as setAccess, view as accessView, visible, type Part } from "./access.ts";
import { CANVAS_SYNC_JOB_ID, cancelCanvasSync, readLmsSyncSettings, runCanvasAutoSync, writeLmsSyncSettings } from "./auto-sync.ts";
import { courseContent } from "./browse.ts";
import { partitionFor, signIn, type InteractionReason } from "./login.ts";
import { run as migrate } from "./migrate.ts";
import { siteIcon } from "./icon.ts";
import { check as probe } from "./probe.ts";
import { subscribeRenewals, withSessionRenewal, yieldToPerson, type RenewalEvent } from "./renewal.ts";
import {
  cancelImport,
  connections,
  courses,
  deleteCourse,
  disconnect,
  finishSignIn,
  grades,
  gradesRefresh,
  importCourses,
  schools,
  type GradesEvent,
  type ImportEvent,
} from "./service.ts";
import { siteAt } from "./site-at.ts";
import { isKind, type Kind } from "./types.ts";

/** The `lms_*` and `course_access_*` commands, as the Tauri app had them. */

function kindOf(k: unknown): Kind {
  if (!isKind(k)) throw new Refusal("That isn’t a course site Phaethon knows.");
  return k;
}

function schoolOfAddress(address?: string): "iu" | "other" {
  if (!address) return "other";
  try {
    return isIuServiceHost(new URL(address).hostname) ? "iu" : "other";
  } catch {
    return "other";
  }
}

/** What a course-site sign-in the person started tells them while it runs: the hidden window was shown to them. */
export type ConnectEvent = { state: "needsYou"; reason: InteractionReason };

/** The course-site sign-in the person started, while it runs: `lms_connect_cancel` stops it. */
let connecting: { abort: AbortController; done: Promise<unknown> } | null = null;

/** Stops the sign-in the person started earlier and waits until its window is gone. */
async function stopConnecting(): Promise<void> {
  const before = connecting;
  if (!before) return;
  before.abort.abort();
  await before.done.catch(() => {});
}

function str(v: unknown, what: string): string {
  if (typeof v !== "string") throw new Refusal(`${what} is missing.`);
  return v;
}

function strings(v: unknown, what: string): string[] {
  if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) throw new Refusal(`${what} is missing.`);
  return v;
}

commands({
  lms_schools: (a: { kind: unknown; query: unknown }) => schools(kindOf(a.kind), str(a.query, "The search")),

  lms_connect: async (a: {
    kind: unknown;
    address: unknown;
    schoolName?: unknown;
    useSavedCredentials?: unknown;
    onEvent?: Channel<ConnectEvent>;
  }) => {
    const lmsKind = kindOf(a.kind);
    const site = siteAt(lmsKind, str(a.address, "The address"));
    const schoolTag = isIuServiceHost(site.base.hostname) ? "iu" : "other";
    const started = performance.now();
    const given = typeof a.schoolName === "string" && a.schoolName.trim() ? a.schoolName : null;
    const school = given ?? (site.base.hostname || "your school");
    const abort = new AbortController();
    try {
      await probe(site);
      const signInOpts =
        a.useSavedCredentials === false
          ? { useSavedIuCredentials: false }
          : a.useSavedCredentials === true
            ? { useSavedIuCredentials: true, forceSavedIuCredentials: true }
            : {};
      // A hidden renewal mustn't hold the sign-in window against the person.
      await yieldToPerson();
      await stopConnecting();
      // Out of sight while it signs in by itself (a session the school still
      // knows, the saved IU login filled in and sent); shown only when the
      // school waits for the person: a password nobody saved, Duo, a page that stops.
      const signingIn = signIn(site, `Sign in to ${school}`, partitionFor(vaultName()), {
        ...signInOpts,
        show: false,
        signal: abort.signal,
        reveal: () => true,
        onReveal: (reason) => a.onEvent?.send({ state: "needsYou", reason }),
      });
      connecting = { abort, done: signingIn };
      const credential = await signingIn;
      const conn = await finishSignIn(site, credential, given);
      if (isIuServiceHost(site.base.hostname) && !readSettings().school) {
        try {
          updateSettings({ school: "iu" });
        } catch {
          // non-fatal
        }
      }
      telemetry.capture("usage", "integration_event", {
        kind: "lms_connect",
        target: lmsKind,
        outcome: "succeeded",
        durationMs: Math.min(86_400_000, Math.round(performance.now() - started)),
        school: schoolTag,
      });
      return conn;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      telemetry.capture("usage", "integration_event", {
        kind: "lms_connect",
        target: lmsKind,
        outcome: msg.trim().toLowerCase() === "cancelled" ? "cancelled" : "failed",
        durationMs: Math.min(86_400_000, Math.round(performance.now() - started)),
        school: schoolTag,
      });
      throw e;
    } finally {
      if (connecting?.abort === abort) connecting = null;
    }
  },

  /** Stops the course-site sign-in the person started, hidden or shown, and closes its window. */
  lms_connect_cancel: async () => {
    await stopConnecting();
    return null;
  },

  lms_sync_settings_get: () => readLmsSyncSettings(),

  lms_sync_settings_set: (a: { autoSyncCanvas?: unknown; intervalHours?: unknown }) => {
    const prev = readLmsSyncSettings();
    const next = writeLmsSyncSettings(a);
    if (allJobs().some((j) => j.id === CANVAS_SYNC_JOB_ID)) {
      setJobEnabled(CANVAS_SYNC_JOB_ID, next.autoSyncCanvas);
    }
    if (next.autoSyncCanvas !== prev.autoSyncCanvas) {
      telemetry.capture("usage", "action_completed", {
        action: next.autoSyncCanvas ? "canvas_auto_sync_enabled" : "canvas_auto_sync_disabled",
        target: "canvas",
      });
    }
    return next;
  },

  // `started` says whether a pass ran, so the UI needn't read the summary's words.
  lms_auto_sync_now: async () => {
    const started = connections().some((c) => c.kind === "canvas" && c.courses.length > 0);
    return { summary: await runCanvasAutoSync({ notify: false }), started };
  },
  lms_auto_sync_cancel: (a: { key: unknown }) => cancelCanvasSync(a.key),

  lms_connections: () => connections(),

  lms_site_icon: (a: { connection: unknown }) => siteIcon(str(a.connection, "The connection")),

  // The person is waiting on these, so a sign-in that needs them is shown to them (see renewal.ts).
  lms_courses: (a: { connection: unknown }) => {
    const connection = str(a.connection, "The connection");
    return withSessionRenewal(connection, () => courses(connection), { interactive: true });
  },

  lms_renewal_events: (a: { onEvent?: Channel<RenewalEvent> }) => {
    if (a.onEvent) subscribeRenewals(a.onEvent);
    return null;
  },

  lms_import: async (a: { connection: unknown; courseIds: unknown; spaces: unknown; update?: unknown; onEvent?: Channel<ImportEvent> }) => {
    let importedCourses = 0;
    let sawCancel = false;
    let sawError = false;
    const started = performance.now();
    const send = (e: ImportEvent) => {
      if (e.type === "course") importedCourses++;
      else if (e.type === "cancelled") sawCancel = true;
      else if (e.type === "error") sawError = true;
      a.onEvent?.send(e);
    };
    let connection: string;
    let ids: string[];
    let spaces: string[];
    try {
      connection = str(a.connection, "The connection");
      ids = strings(a.courseIds, "The courses");
      spaces = strings(a.spaces, "The spaces");
    } catch (e) {
      send({ type: "error", message: (e as Error).message });
      send({ type: "done" });
      return null;
    }
    const matched = connections().find((c) => c.id === connection);
    const target = matched?.kind ?? "canvas";
    const schoolTag = schoolOfAddress(matched?.address);
    try {
      await withSessionRenewal(connection, () => importCourses(connection, ids, spaces, send, a.update === true), { interactive: true });
      if (matched?.kind === "canvas" && !sawCancel && !sawError) canvasSynced(importedCourses, new Set(ids).size);
    } finally {
      const durationMs = Math.min(86_400_000, Math.round(performance.now() - started));
      const outcome = sawCancel ? "cancelled" : sawError && importedCourses === 0 ? "failed" : "succeeded";
      telemetry.capture("usage", "integration_event", {
        kind: "lms_import",
        target,
        outcome,
        count: Math.min(10_000, importedCourses),
        durationMs,
        school: schoolTag,
      });
      telemetry.capture("diagnostics", "perf_metric", {
        metric: "lms_import",
        durationMs,
        count: Math.min(10_000, importedCourses),
        outcome,
      });
    }
    return null;
  },

  lms_import_cancel: (a: { connection: unknown }) => cancelImport(str(a.connection, "The connection")),

  lms_course_content: (a: { space: unknown; course: unknown }) => courseContent(str(a.space, "The space"), str(a.course, "The course")),

  lms_course_can_trash: () => canTrash(),

  lms_course_delete: (a: { connection: unknown; courseId: unknown }) =>
    deleteCourse(str(a.connection, "The connection"), str(a.courseId, "The course")),

  lms_disconnect: (a: { connection: unknown }) => {
    disconnect(str(a.connection, "The connection"));
    return null;
  },

  lms_grades: (a: { space: unknown }) => {
    const space = str(a.space, "The space");
    spaceDir(space);
    return grades(visible(space));
  },

  lms_grades_refresh: async (a: { space: unknown; connection: unknown; onEvent?: Channel<GradesEvent> }) => {
    const send = (e: GradesEvent) => a.onEvent?.send(e);
    try {
      spaceDir(a.space);
    } catch (e) {
      send({ type: "error", message: (e as Error).message });
      send({ type: "done" });
      return null;
    }
    const connId = str(a.connection, "The connection");
    const matched = connections().find((c) => c.id === connId);
    telemetry.capture("usage", "action_completed", { action: "grades_refreshed", target: matched?.kind ?? "canvas" });
    await withSessionRenewal(connId, () => gradesRefresh(visible(a.space as string), connId, send), { interactive: true });
    return null;
  },

  course_access_get: (a: { space?: unknown }) => accessView(typeof a.space === "string" ? a.space : null),

  course_access_set: (a: { space: unknown; course: unknown; parts: unknown }) => {
    const course = str(a.course, "The course");
    if (!allCourses().some((c) => c.key === course)) throw new Refusal("That course isn’t imported.");
    const raw = Array.isArray(a.parts) ? a.parts : [];
    const parts: Part[] = [];
    for (const p of raw) {
      const part = parsePart(p);
      if (!part) throw new Refusal(`${JSON.stringify(p)} isn’t a part of a course.`);
      parts.push(part);
    }
    setAccess(str(a.space, "The space"), course, parts);
    return null;
  },
});

onStart("move course sites to the vault", () => {
  // In the background, as the Rust app did: startup doesn't wait on the keychain.
  setTimeout(() => {
    try {
      const report = migrate();
      for (const line of [...report.moved, ...report.notes]) log.info(`course sites: ${line}`);
    } catch (e) {
      log.warn("course sites: the move to the vault failed", e);
    }
  }, 0);
});
