/**
 * What the chat page and an interactive figure's frame say to each other, and
 * the checks the page makes on what comes back. The frame runs whatever a
 * model wrote, so every message from it is untrusted: an unknown shape is
 * dropped, numbers are clamped, text is cut short and only ever shown as text.
 */

/** Marks our messages among anything else posted between the two windows. */
export const CHANNEL = "phaethon-interactive";

/** The frame's height in the chat, in CSS pixels. */
export const MIN_HEIGHT = 48;
export const MAX_HEIGHT = 1100;
export const MAX_HEIGHT_EXPANDED = 2200;
/** Shown until the frame has measured itself. */
export const DEFAULT_HEIGHT = 360;

/** How tall a 3D scene or a plot is drawn, unless the figure says otherwise. */
export const STAGE_HEIGHT = 340;
export const MIN_STAGE_HEIGHT = 200;
export const MAX_STAGE_HEIGHT = 900;

const MAX_TEXT = 600;
/** A fragment longer than this isn't run: nobody writes a megabyte of figure by hand. */
export const MAX_SOURCE = 400_000;

/** The app's colours, by the names a figure uses for them (`var(--fg)` and so on). */
export const THEME_KEYS = ["bg", "surface", "fg", "muted", "subtle", "border", "border-strong", "input", "accent", "accent-fg", "ink", "ink-fg", "hover", "code", "error", "success", "warning"] as const;
export type ThemeKey = (typeof THEME_KEYS)[number];
/** `fontSize` is the app's root font size in pixels, so the figure's text follows the interface scale. */
export type FrameTheme = { dark: boolean; colors: Partial<Record<ThemeKey, string>>; fontSize?: number };

export type Layout = { stage: number; scroll: boolean };

/** Page to frame. */
export type HostMessage =
  | { channel: typeof CHANNEL; type: "render"; source: string; theme: FrameTheme; layout: Layout }
  | { channel: typeof CHANNEL; type: "theme"; theme: FrameTheme }
  | { channel: typeof CHANNEL; type: "layout"; layout: Layout };

/** Frame to page. */
export type FrameMessage =
  | { type: "ready" }
  | { type: "rendered" }
  | { type: "height"; height: number }
  /** `fatal`: the figure's script failed while it was being set up, so there is nothing worth showing. */
  | { type: "error"; message: string; fatal: boolean };

function text(value: unknown): string {
  if (typeof value !== "string") return "";
  // One line of plain text: control characters would only garble the row it is shown in.
  const clean = value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim();
  return clean.length > MAX_TEXT ? `${clean.slice(0, MAX_TEXT - 1)}…` : clean;
}

export function clampHeight(value: unknown, max = MAX_HEIGHT): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.min(max, Math.max(MIN_HEIGHT, Math.ceil(value)));
}

export function clampStage(value: number): number {
  return Math.min(MAX_STAGE_HEIGHT, Math.max(MIN_STAGE_HEIGHT, Math.round(Number.isFinite(value) ? value : STAGE_HEIGHT)));
}

/** A frame's message, checked; null for anything that isn't one of ours. */
export function parseFrameMessage(data: unknown, maxHeight = MAX_HEIGHT): FrameMessage | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const m = data as Record<string, unknown>;
  if (m.channel !== CHANNEL) return null;
  switch (m.type) {
    case "ready":
      return { type: "ready" };
    case "rendered":
      return { type: "rendered" };
    case "height": {
      const height = clampHeight(m.height, maxHeight);
      return height === null ? null : { type: "height", height };
    }
    case "error": {
      const message = text(m.message);
      return { type: "error", message: message || "The figure’s script failed.", fatal: m.fatal === true };
    }
    default:
      return null;
  }
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** The fragment's `<title>` as plain text, for the frame's accessible name; empty when it has none. */
export function fragmentTitle(source: string): string {
  const match = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(source);
  if (!match) return "";
  const decoded = match[1]!
    .replace(/<[^>]*>/g, " ")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
      if (name[0] !== "#") return ENTITIES[name.toLowerCase()] ?? whole;
      const code = name[1] === "x" || name[1] === "X" ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    });
  const clean = text(decoded);
  return clean.length > 120 ? `${clean.slice(0, 119)}…` : clean;
}

/** A colour token read from the page's styles, kept only if it looks like one colour value. */
export function themeColor(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim();
  if (!v || v.length > 80 || /[;{}<>"'\\]|url\(|var\(/i.test(v)) return null;
  return v;
}
