import { h, mountPoint } from "./dom";
import { fail, show } from "./math";
import { reducedMotion } from "./theme";

/** What a 3D scene and a 2D plot share: the box they draw in, its view buttons, and when the wheel zooms. */

export type Stage = {
  /** The box, sized by the page (taller when the figure is expanded). */
  box: HTMLElement;
  /** Takes the pointer and the keyboard: focusable, named, drawn over the canvas. */
  surface: HTMLElement;
  /** Shows a note in place of the drawing (no WebGL, say). */
  note(text: string): void;
};

export function createStage(options: { el?: unknown; height?: unknown }, call: string, kind: "3d" | "2d", label: string, view: { zoom(factor: number): void; reset(): void }): Stage {
  const box = mountPoint(options.el, call, `viz-stage viz-stage-${kind}`);
  if (options.height !== undefined) {
    const height = options.height;
    if (typeof height !== "number" || !(height >= 80) || !(height <= 2000)) fail(call, `height must be a number of pixels from 80 to 2000, got ${show(height)}`, "For example height: 300, or leave it out.");
    // Still grows when the person expands the figure.
    box.style.height = `calc(${height}px * var(--viz-stage-k, 1))`;
  }
  const surface = h("div", { class: "viz-surface", tabindex: 0, role: "application", "aria-roledescription": kind === "3d" ? "3D figure" : "plot", "aria-label": label });
  const button = (icon: string, name: string, run: () => void) => {
    const b = h("button", { type: "button", class: "viz-tool", "aria-label": name, title: name });
    // Our own markup, never a figure's: three small line icons.
    b.innerHTML = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icon}</svg>`;
    b.addEventListener("click", run);
    return b;
  };
  const tools = h(
    "div",
    { class: "viz-tools", role: "group", "aria-label": "View" },
    button('<path d="M3.5 8h9"/>', "Zoom out", () => view.zoom(1.25)),
    button('<path d="M3.5 8h9M8 3.5v9"/>', "Zoom in", () => view.zoom(0.8)),
    button('<path d="M3 8a5 5 0 1 0 1.6-3.7"/><path d="M3 3v3h3"/>', "Reset view", () => view.reset()),
  );
  box.append(surface, tools);
  return {
    box,
    surface,
    note(text) {
      box.querySelector(".viz-note")?.remove();
      box.append(h("p", { class: "viz-note", role: "note" }, text));
    },
  };
}

/**
 * The wheel zooms a figure only once the person is working in it (they
 * clicked or tabbed into it) or pinches; otherwise it scrolls the chat, so
 * reading down a conversation never gets caught in a figure.
 */
export function wheelZooms(event: WheelEvent, surface: HTMLElement): boolean {
  return event.ctrlKey || event.metaKey || (document.hasFocus() && document.activeElement === surface);
}

/** Runs an animation only when the person hasn't asked for less motion, or started it themselves. */
export function mayAnimate(): boolean {
  if (!reducedMotion()) return true;
  return navigator.userActivation?.isActive ?? false;
}

/** Calls `fn(visible)` as the stage scrolls in and out of view. */
export function watchVisible(box: HTMLElement, fn: (visible: boolean) => void): () => void {
  if (typeof IntersectionObserver !== "function") return () => {};
  const observer = new IntersectionObserver((entries) => {
    const last = entries[entries.length - 1];
    if (last) fn(last.isIntersecting);
  });
  observer.observe(box);
  return () => observer.disconnect();
}
