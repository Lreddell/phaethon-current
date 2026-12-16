import { nativeImage, nativeTheme, type NativeImage } from "electron";
import type { TrayState } from "../shared/host.ts";
import { TRAY_ICON_1X, TRAY_ICON_2X } from "./tray-icon.ts";

export type DesktopStatus = "sending" | "running" | "unread";
type Shape = "arrow" | "ring" | "dot";
type Rgb = [number, number, number];

/** Each status has its own shape, so it reads without colour: sending an arrow, running a ring, unread a dot. */
const shapes: Record<DesktopStatus, Shape> = { sending: "arrow", running: "ring", unread: "dot" };
/** The taskbar button's badge sits on the coloured app icon, so it keeps a colour as well. */
const colors: Record<DesktopStatus, Rgb> = {
  sending: [241, 166, 57],
  running: [80, 191, 247],
  unread: [107, 218, 150],
};

export function desktopStatus(state: TrayState): DesktopStatus | undefined {
  if (state.sending.length) return "sending";
  if (state.running || state.automations.runningTitle) return "running";
  if (state.unseen) return "unread";
}

export function describeStatus(state: TrayState): string {
  const parts: string[] = [];
  if (state.sending.length) parts.push(`${state.sending.length} ${state.sending.length === 1 ? "send" : "sends"} pending`);
  if (state.running) parts.push(`${state.running} ${state.running === 1 ? "reply" : "replies"} in progress`);
  if (state.automations.runningTitle) parts.push("automation in progress");
  if (state.unseen) parts.push(`${state.unseen} unread ${state.unseen === 1 ? "notification" : "notifications"}`);
  return parts.join(", ");
}

export type TrayLook = { ink: Rgb; marks: boolean };

/**
 * The tray glyph is one colour, as Windows' own are: white on a dark taskbar,
 * black on a light one. High contrast follows the contrast theme's background
 * and shows the plain glyph; the tooltip still says what's going on.
 */
export function trayLook(theme: { darkTaskbar: boolean; dark: boolean; highContrast: boolean }): TrayLook {
  const dark = theme.highContrast ? theme.dark : theme.darkTaskbar;
  return { ink: dark ? [255, 255, 255] : [0, 0, 0], marks: !theme.highContrast };
}

function currentLook(): TrayLook {
  return trayLook({ darkTaskbar: nativeTheme.shouldUseDarkColorsForSystemIntegratedUI, dark: nativeTheme.shouldUseDarkColors, highContrast: nativeTheme.shouldUseHighContrastColors });
}

/** Whether the pixel centred at (dx, dy) from the mark's centre is inside `shape` of radius r. */
function inside(shape: Shape, dx: number, dy: number, r: number): boolean {
  const d = Math.hypot(dx, dy);
  if (shape === "dot") return d <= r;
  if (shape === "ring") return d <= r && d >= r * 0.45;
  return dy >= -r && dy <= r && Math.abs(dx) <= (dy + r) / 2;
}

/**
 * Draws a status mark in the bottom-right corner of a BGRA bitmap with
 * premultiplied alpha: `gap` pixels around it are cleared so it never runs
 * into the glyph, and `border` pixels of `edge` outline it.
 */
export function drawMark(bitmap: Buffer, width: number, height: number, radius: number, status: DesktopStatus,
  paint: { fill: Rgb; edge?: Rgb; border?: number; gap?: number }): void {
  const shape = shapes[status];
  const gap = paint.gap ?? 0;
  const border = paint.edge ? (paint.border ?? 1) : 0;
  const cx = width - radius - gap;
  const cy = height - radius - gap;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      const at = (y * width + x) * 4;
      const color = inside(shape, dx, dy, radius - border) ? paint.fill : border && inside(shape, dx, dy, radius) ? paint.edge! : undefined;
      if (color) bitmap.set([color[2], color[1], color[0], 255], at);
      else if (gap && Math.hypot(dx, dy) <= radius + gap) bitmap.fill(0, at, at + 4);
    }
  }
}

export function windowsTrayImage(status?: DesktopStatus): NativeImage {
  const look = currentLook();
  const icon = nativeImage.createEmpty();
  const representations = [{ scaleFactor: 1, dataURL: TRAY_ICON_1X }, { scaleFactor: 2, dataURL: TRAY_ICON_2X }];
  for (const { scaleFactor, dataURL } of representations) {
    // A scaled NativeImage reports logical dimensions. Decode each PNG separately for its pixel size.
    const source = nativeImage.createFromDataURL(dataURL);
    const bitmap = source.toBitmap();
    const { width, height } = source.getSize();
    if (source.isEmpty() || bitmap.length !== width * height * 4) {
      icon.addRepresentation({ dataURL, scaleFactor });
      continue;
    }
    // The template glyph is black with alpha; ink it for this taskbar.
    for (let i = 0; i < bitmap.length; i += 4) {
      const alpha = bitmap[i + 3]! / 255;
      bitmap[i] = Math.round(look.ink[2] * alpha);
      bitmap[i + 1] = Math.round(look.ink[1] * alpha);
      bitmap[i + 2] = Math.round(look.ink[0] * alpha);
    }
    const radius = 4 * scaleFactor;
    if (status && look.marks && 2 * radius < Math.min(width, height)) drawMark(bitmap, width, height, radius, status, { fill: look.ink, gap: scaleFactor });
    icon.addRepresentation({ buffer: bitmap, width, height, scaleFactor });
  }
  return icon;
}

const overlays = new Map<DesktopStatus, NativeImage>();
export function windowsOverlay(status?: DesktopStatus): NativeImage | null {
  if (!status) return null;
  const existing = overlays.get(status);
  if (existing) return existing;
  const pixels = Buffer.alloc(16 * 16 * 4);
  drawMark(pixels, 16, 16, 7, status, { fill: colors[status], edge: [41, 33, 28], border: 2 });
  const icon = nativeImage.createFromBitmap(pixels, { width: 16, height: 16 });
  overlays.set(status, icon);
  return icon;
}
