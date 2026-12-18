import { THEME_KEYS, type FrameTheme } from "../protocol";
import { fail, show } from "./math";

/**
 * Colours inside the frame. The app's tokens arrive from the page and become
 * CSS variables (`--fg`, `--muted`, `--border`, `--accent`…), so plain HTML a
 * figure writes follows the app's theme by itself. Canvases and three.js need
 * numbers, so any CSS colour (a variable included) can be resolved to sRGB
 * here, and everything drawn with one is drawn again when the theme changes.
 */

/**
 * The series colours: told apart with the common colour-vision differences
 * (blue and orange first), and each at least 3:1 against both the light and
 * the dark chat surface, so one list serves both themes.
 */
export const SERIES = { blue: "#2f7fe6", orange: "#e2700f", green: "#14a37f", pink: "#d6409f", purple: "#8b5cf6", gold: "#b98900", red: "#e5484d", cyan: "#0f9fc0" } as const;
export type Palette = string[] & typeof SERIES;
export const colors = Object.freeze(Object.assign(Object.values(SERIES) as string[], SERIES)) as Palette;

export type Rgba = [number, number, number, number];
export type ThemeSnapshot = { dark: boolean; fg: string; bg: string; muted: string; subtle: string; border: string; accent: string; surface: string };

/** `viz.theme`: the app's colours as hex strings, kept current. */
export const theme: ThemeSnapshot = { dark: false, fg: "#1f1f1f", bg: "#ffffff", muted: "#6b6b6b", subtle: "#9a9a9a", border: "#e6e6e6", accent: "#2f7fe6", surface: "#ffffff" };

const listeners = new Set<(t: ThemeSnapshot) => void>();
const cache = new Map<string, Rgba>();
let probe: HTMLElement | undefined;
let pixel: CanvasRenderingContext2D | null | undefined;

function hex2(n: number): string {
  return Math.round(n).toString(16).padStart(2, "0");
}

export function toHex(c: Rgba): string {
  return `#${hex2(c[0])}${hex2(c[1])}${hex2(c[2])}`;
}

/** Any CSS colour as sRGB bytes and an alpha from 0 to 1. `call` names the viz call for the error. */
export function rgba(spec: unknown, call = "viz.color(c)"): Rgba {
  if (typeof spec === "number" && Number.isInteger(spec) && spec >= 0 && spec <= 0xffffff) return [(spec >> 16) & 255, (spec >> 8) & 255, spec & 255, 1];
  if (spec && typeof spec === "object" && "isColor" in spec) {
    const c = spec as { getHexString?: () => string };
    if (typeof c.getHexString === "function") return rgba(`#${c.getHexString()}`, call);
  }
  if (typeof spec !== "string" || !spec.trim()) {
    return fail(call, `a colour must be a CSS colour string, got ${show(spec)}`, 'Use viz.colors.blue (or orange, green, pink, purple, gold, red, cyan), a hex like "#e5484d", or a theme variable like "var(--fg)".');
  }
  const hit = cache.get(spec);
  if (hit) return hit;
  probe ??= document.body.appendChild(Object.assign(document.createElement("span"), { hidden: true }));
  probe.style.color = "";
  probe.style.color = spec;
  if (!probe.style.color) {
    return fail(call, `${show(spec)} isn't a CSS colour`, 'Use viz.colors.blue (or orange, green, pink, purple, gold, red, cyan), a hex like "#e5484d", or a theme variable like "var(--fg)".');
  }
  const computed = getComputedStyle(probe).color;
  if (pixel === undefined) pixel = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true });
  let out: Rgba = [128, 128, 128, 1];
  if (pixel) {
    // Painting one pixel turns any colour space (the app's tokens are oklch) into sRGB bytes.
    pixel.clearRect(0, 0, 1, 1);
    pixel.fillStyle = computed;
    pixel.fillRect(0, 0, 1, 1);
    const d = pixel.getImageData(0, 0, 1, 1).data;
    out = [d[0]!, d[1]!, d[2]!, Math.round((d[3]! / 255) * 100) / 100];
  }
  cache.set(spec, out);
  return out;
}

/** A colour with no transparency left: a see-through one (the app's dark borders are) laid over the page's background. */
export function opaque(spec: unknown, call = "viz.color(c)"): Rgba {
  const c = rgba(spec, call);
  if (c[3] >= 1) return c;
  const under = rgba("var(--bg)");
  return [c[0] * c[3] + under[0] * (1 - c[3]), c[1] * c[3] + under[1] * (1 - c[3]), c[2] * c[3] + under[2] * (1 - c[3]), 1];
}

/** `viz.color(c)`: a CSS colour as "#rrggbb", for three.js or anything else that needs a plain one. */
export function color(spec: unknown): string {
  return toHex(opaque(spec));
}

function snapshot(): void {
  theme.bg = toHex(rgba("var(--bg)"));
  theme.fg = toHex(opaque("var(--fg)"));
  theme.muted = toHex(opaque("var(--muted)"));
  theme.subtle = toHex(opaque("var(--subtle)"));
  theme.border = toHex(opaque("var(--border-strong)"));
  theme.accent = toHex(opaque("var(--accent)"));
  theme.surface = toHex(opaque("var(--surface)"));
}

function changed(): void {
  cache.clear();
  snapshot();
  for (const fn of [...listeners]) {
    try {
      fn(theme);
    } catch (e) {
      // One listener's mistake mustn't stop the others; it still reaches the page as an error.
      setTimeout(() => {
        throw e;
      });
    }
  }
}

/** Applies the app's theme as it arrives from the page. */
export function applyTheme(next: FrameTheme): void {
  const root = document.documentElement;
  root.classList.toggle("dark", next.dark);
  root.style.colorScheme = next.dark ? "dark" : "light";
  theme.dark = next.dark;
  if (typeof next.fontSize === "number" && next.fontSize >= 8 && next.fontSize <= 40) root.style.fontSize = `${next.fontSize}px`;
  for (const key of THEME_KEYS) {
    const value = next.colors[key];
    if (value) root.style.setProperty(`--${key}`, value);
  }
  changed();
}

/** `viz.onTheme(fn)`: runs `fn(viz.theme)` whenever the theme changes. Returns a function that stops it. */
export function onTheme(fn: (t: ThemeSnapshot) => void): () => void {
  if (typeof fn !== "function") fail("viz.onTheme(fn)", `expected a function, got ${show(fn)}`, "For example viz.onTheme(t => draw()).");
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Forced colours swap the variables for system colours in CSS; what was drawn from them is drawn again. */
export function watchSystemColors(): void {
  for (const query of ["(forced-colors: active)", "(prefers-contrast: more)"]) {
    window.matchMedia(query).addEventListener("change", changed);
  }
  snapshot();
}

const motion = typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
/** `viz.reducedMotion`: the person asked for less motion, so nothing moves by itself. */
export const reducedMotion = (): boolean => motion?.matches ?? false;
