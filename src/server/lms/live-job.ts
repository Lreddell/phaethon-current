import { notifyLater } from "../background/background.ts";
import type { JobDef } from "../jobs/scheduler.ts";
import { refreshAllAnnouncements, spaceSeeingAnnouncements, type RefreshAll } from "./live.ts";
import { connections } from "./service.ts";

/**
 * A light background check of every imported Canvas course's announcements,
 * between full syncs: new ones are merged into each course's announcements.md
 * and announced with a notification. Off until turned on in Settings ›
 * Automations.
 */

export const ANNOUNCEMENTS_JOB_ID = "course-announcements";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** One notification per run: the announcement itself when there is one, a count when there are more. */
export function notifyNewAnnouncements(r: RefreshAll): void {
  const first = r.fresh[0];
  if (!first) return;
  const space = spaceSeeingAnnouncements(first.key);
  const courses = new Set(r.fresh.map((a) => a.course));
  notifyLater({
    kind: "job",
    title: r.fresh.length === 1 ? `New announcement in ${first.course}` : `${r.fresh.length} new announcements`,
    body: r.fresh.length === 1 ? first.title : `${first.course}: ${first.title}${courses.size > 1 ? `, and more in ${plural(courses.size - 1, "other course", "other courses")}` : `, and ${r.fresh.length - 1} more`}`.slice(0, 200),
    target: space ? { kind: "space", space, view: "files" } : { kind: "settings", section: "courses" },
  });
}

export async function runAnnouncementsCheck(signal: AbortSignal): Promise<string> {
  const r = await refreshAllAnnouncements({ signal });
  notifyNewAnnouncements(r);
  if (!r.courses && r.problems.length) throw new Error(`Couldn’t check for announcements: ${r.problems[0]}.`);
  const found = r.fresh.length ? `${plural(r.fresh.length, "new announcement", "new announcements")}` : "nothing new";
  return `Checked ${plural(r.courses, "course", "courses")}: ${found}.${r.problems.length ? ` Some weren’t checked: ${r.problems[0]}.` : ""}`;
}

export const ANNOUNCEMENTS_JOB: JobDef = {
  id: ANNOUNCEMENTS_JOB_ID,
  title: "Check for new announcements",
  description: "Every 20 minutes, reads the announcements of your imported Canvas courses, adds new ones to each course’s announcements.md and tells you about them. Much lighter than a full sync. No model.",
  cron: () => "*/20 * * * *",
  defaultOn: false,
  optional: true,
  model: false,
  ready: () => {
    const canvas = connections().filter((c) => c.kind === "canvas" && c.courses.length > 0);
    if (!canvas.length) return { ok: false, reason: "No imported Canvas courses to check yet." };
    return canvas.some((c) => c.signedIn) ? { ok: true } : { ok: false, reason: "Sign in to your course site again in Courses." };
  },
  run: (signal) => runAnnouncementsCheck(signal),
};
