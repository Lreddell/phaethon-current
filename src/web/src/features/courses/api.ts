/** Typed calls for course sites, course access and course content (the old Tauri commands, one to one). */
import { Channel, invoke } from "@/lib/core";

import { untilTerminal, type StreamEnd } from "./lib/stream";
import type {
  CourseAccessView,
  CourseContent,
  CoursePart,
  LmsConnection,
  LmsCourse,
  LmsImportEvent,
  LmsKind,
  LmsSchool,
  SpaceSummary,
} from "./lib/types";

export type LmsSyncIntervalHours = 1 | 3 | 6 | 12 | 24;
export type LmsSyncSettings = {
  autoSyncCanvas: boolean;
  intervalHours: LmsSyncIntervalHours;
};

export const lmsSchools = (kind: LmsKind, query: string) => invoke<LmsSchool[]>("lms_schools", { kind, query });
/** What a sign-in says while it runs: the hidden window was shown, for the person to finish in. */
export type LmsConnectEvent = { state: "needsYou"; reason: "password" | "duo" | "stalled" | "timeout" };

/**
 * Signs in to a course site in a window of the core's own, kept out of sight
 * while it signs in by itself (the saved IU login included) and shown only when
 * the school waits for the person (`onShown`). Rejects "cancelled" when the
 * window is closed or `lmsConnectCancel` stops it.
 */
export function lmsConnect(
  kind: LmsKind,
  address: string,
  schoolName?: string,
  useSavedCredentials?: boolean,
  onShown?: (e: LmsConnectEvent) => void,
): Promise<LmsConnection> {
  const onEvent = new Channel<LmsConnectEvent>((e) => onShown?.(e));
  return invoke<LmsConnection>("lms_connect", {
    kind,
    address,
    ...(schoolName ? { schoolName } : {}),
    ...(useSavedCredentials !== undefined ? { useSavedCredentials } : {}),
    onEvent,
  }).finally(() => onEvent.close());
}
/** Stops the course-site sign-in under way and closes its window, shown or not. */
export const lmsConnectCancel = () => invoke<null>("lms_connect_cancel");
export const lmsSyncSettingsGet = () => invoke<LmsSyncSettings>("lms_sync_settings_get");
export const lmsSyncSettingsSet = (patch: Partial<LmsSyncSettings>) => invoke<LmsSyncSettings>("lms_sync_settings_set", patch);
export const lmsAutoSyncNow = () => invoke<{ summary: string; started: boolean }>("lms_auto_sync_now");
export const lmsAutoSyncCancel = (key: number) => invoke<boolean>("lms_auto_sync_cancel", { key });
export const lmsConnections = () => invoke<LmsConnection[]>("lms_connections");
export const lmsSiteIcon = (connection: string) => invoke<{ dataUrl: string | null }>("lms_site_icon", { connection });
export const lmsCourses = (connection: string) => invoke<LmsCourse[]>("lms_courses", { connection });
export const lmsImportCancel = (connection: string) => invoke<boolean>("lms_import_cancel", { connection });
export const lmsDisconnect = (connection: string) => invoke<void>("lms_disconnect", { connection });
export const courseAccessGet = (space?: string) => invoke<CourseAccessView>("course_access_get", space ? { space } : {});
export const courseAccessSet = (space: string, course: string, parts: CoursePart[]) => invoke<void>("course_access_set", { space, course, parts });
export const lmsCourseContent = (space: string, course: string) => invoke<CourseContent>("lms_course_content", { space, course });
export const lmsCourseCanTrash = () => invoke<boolean>("lms_course_can_trash", {});
export const lmsCourseDelete = (connection: string, courseId: string) => invoke<void>("lms_course_delete", { connection, courseId });
export const spacesList = () => invoke<SpaceSummary[]>("spaces_list");

/** Import the chosen courses; ends on the stream's terminal event (see lib/stream.ts). */
export function lmsImport(connection: string, courseIds: string[], spaces: string[], onEvent: (e: LmsImportEvent) => void, update = false): Promise<StreamEnd> {
  return untilTerminal<LmsImportEvent>(
    (on) => {
      const channel = new Channel<LmsImportEvent>(on);
      return invoke<void>("lms_import", { connection, courseIds, spaces, update, onEvent: channel });
    },
    onEvent,
    (e) => e.type === "done" || e.type === "cancelled",
  );
}
