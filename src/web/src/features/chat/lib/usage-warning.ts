import type { Backend, ModelPick } from "../api";

/**
 * When a coding agent's plan is running out: which of its usage windows to
 * warn about, how to say it, when it resets, and what to switch to. Pure, so
 * the thresholds and the words are unit-tested.
 */

export type UsageWindow = { label: string; usedPercent: number; resetsAt: string | number | null };

/** "near": most of a window is used. "critical": a reply may not finish. */
export type UsageLevel = "near" | "critical";
export const NEAR_PERCENT = 80;
export const CRITICAL_PERCENT = 95;

export type UsageWarning = {
  level: UsageLevel;
  /** Whole percent used, 0 to 100. */
  percent: number;
  /** The window as the CLI names it ("5 hours", "Weekly"). */
  label: string;
  /** When the window starts over, in milliseconds, when the CLI says. */
  resetsAt: number | null;
};

/** A reset as the CLIs give it (an ISO time, or seconds or milliseconds since 1970) in milliseconds. */
export function resetMs(at: string | number | null): number | null {
  if (at === null) return null;
  const ms = typeof at === "number" ? (at < 1e12 ? at * 1000 : at) : Date.parse(at);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * The window to warn about: the fullest one at 80% or more. A window whose
 * reset time has passed has started over since it was read, so it is ignored.
 * Between equally full windows, the one that resets last (the longer wait).
 */
export function usageWarning(windows: UsageWindow[], now: number): UsageWarning | null {
  let worst: UsageWarning | null = null;
  for (const w of windows) {
    if (!Number.isFinite(w.usedPercent)) continue;
    const percent = Math.max(0, Math.min(100, Math.floor(w.usedPercent)));
    if (percent < NEAR_PERCENT) continue;
    const resetsAt = resetMs(w.resetsAt);
    if (resetsAt !== null && resetsAt <= now) continue;
    const next: UsageWarning = { level: percent >= CRITICAL_PERCENT ? "critical" : "near", percent, label: w.label, resetsAt };
    if (!worst || next.percent > worst.percent || (next.percent === worst.percent && (next.resetsAt ?? 0) > (worst.resetsAt ?? 0))) worst = next;
  }
  return worst;
}

/** "5 hours" → "5-hour", "7 days" → "weekly", "Sonnet · 7 days" → "weekly Sonnet": the window as an adjective for "limit". */
export function windowName(label: string): string {
  const parts = label.split("·").map((p) => p.trim()).filter(Boolean);
  const span = parts[parts.length - 1] ?? label;
  const who = parts.length > 1 ? parts.slice(0, -1).join(" ") : "";
  const word = /^5 hours$/i.test(span)
    ? "5-hour"
    : /^(7 days|weekly)$/i.test(span)
      ? "weekly"
      : /^monthly credit limit$/i.test(span)
        ? "monthly credit"
        : /^(session|daily|monthly)$/i.test(span)
          ? span.toLowerCase()
          : span.replace(/\s*limit$/i, "");
  return who ? `${word} ${who}` : word;
}

/**
 * "in 40 min", "at 3:40 PM" (later today), "Tuesday at 9:00 AM": when a
 * window resets, for after "resets". Null when the CLI didn't say.
 */
export function resetText(resetsAt: number | null, now: number, locale?: string): string | null {
  if (resetsAt === null) return null;
  const diff = resetsAt - now;
  if (diff <= 60_000) return "in a minute";
  if (diff < 3_600_000) return `in ${Math.round(diff / 60_000)} min`;
  const at = new Date(resetsAt);
  const time = new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" }).format(at);
  if (at.toDateString() === new Date(now).toDateString()) return `at ${time}`;
  if (diff < 6 * 86_400_000) return `${new Intl.DateTimeFormat(locale, { weekday: "long" }).format(at)} at ${time}`;
  return `on ${new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(at)}`;
}

/** The warning as one line: "Claude has used 82% of its 5-hour limit · resets at 3:40 PM". */
export function warningLine(assistant: string, w: UsageWarning, now: number, locale?: string): string {
  const limit = `its ${windowName(w.label)} limit`;
  const said = w.percent >= 100 ? `${assistant} has reached ${limit}` : w.level === "critical" ? `${assistant} has almost reached ${limit} (${w.percent}%)` : `${assistant} has used ${w.percent}% of ${limit}`;
  const reset = resetText(w.resetsAt, now, locale);
  return reset ? `${said} · resets ${reset}` : said;
}

/** One warning's identity until its window starts over: what "Send anyway" and Hide remember. */
export function warningKey(backend: string, w: UsageWarning): string {
  return `${backend}:${w.label}:${w.resetsAt ?? "?"}:${w.level}`;
}

/** The coding agent behind a backend, or null for Phaethon's own agent (which has no plan windows). */
export function cliOfBackend(backend: Backend | undefined): "claude" | "codex" | "gemini" | null {
  return backend === "claude-cli" ? "claude" : backend === "codex-cli" ? "codex" : backend === "gemini-cli" ? "gemini" : null;
}

type Group = { id: string; name: string; backend: Backend; ready: boolean; models: { model: string | null }[] };

/**
 * What one click switches to: the first other assistant that is ready to
 * answer, with its default model. A provider of Phaethon's own agent needs a
 * model chosen; one without is skipped.
 */
export function switchTarget(groups: Group[], currentGroup: string | undefined): { name: string; pick: ModelPick } | null {
  for (const g of groups) {
    if (!g.ready || g.id === currentGroup) continue;
    if (g.backend !== "phaethon") return { name: g.name, pick: { backend: g.backend, model: null, effort: null } };
    const model = g.models[0]?.model;
    if (model) return { name: g.name, pick: { backend: "phaethon", model, effort: null } };
  }
  return null;
}
