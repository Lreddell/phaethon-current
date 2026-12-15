import type { LmsConnection } from "@/features/courses/lib/types";
import type { Settings } from "@/features/settings/providers/api";
import type { IuCredentialsStatus } from "./iu-credentials";

export const IU_SCHOOL_ID = "iu" as const;
export const IU_CANVAS_NAME = "Indiana University";
export const IU_CANVAS_ADDRESS = "https://iu.instructure.com";

export function isIuHost(raw: string | null | undefined): boolean {
  if (!raw) return false;
  let host = raw.trim().toLowerCase();
  try {
    host = new URL(/^https?:\/\//i.test(host) ? host : `https://${host}`).hostname.toLowerCase();
  } catch {
    host = host.replace(/^https?:\/\//, "").split(/[/?#]/)[0] ?? "";
  }
  return (
    host === "iu.instructure.com" ||
    host === "indiana.instructure.com" ||
    host === "iu.edu" ||
    host.endsWith(".iu.edu")
  );
}

export function isIuConnection(c: Pick<LmsConnection, "address" | "schoolName">): boolean {
  if (isIuHost(c.address)) return true;
  return (c.schoolName ?? "").toLowerCase().includes("indiana university");
}

/** True when the user has opted into IU setup, connected IU Canvas/REALLMS, or saved IU credentials. */
export function isIuProfile(opts: {
  settings?: Pick<Settings, "school" | "providers"> | null;
  connections?: readonly Pick<LmsConnection, "address" | "schoolName">[] | null;
  iuCreds?: Pick<IuCredentialsStatus, "saved"> | null;
}): boolean {
  if (opts.settings?.school === IU_SCHOOL_ID) return true;
  if (opts.settings?.providers.some((p) => p.id === "reallms" && p.hasKey)) return true;
  if (opts.connections?.some(isIuConnection)) return true;
  if (opts.iuCreds?.saved) return true;
  return false;
}
