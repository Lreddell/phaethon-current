import { fail, show } from "./math";
import { caught } from "./problems";

/** The page furniture `viz` builds on: where things mount, what runs once the figure is set up, what is read aloud. */

type Attrs = Record<string, string | number | boolean | undefined>;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: Array<Node | string>): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === false) continue;
    el.setAttribute(key, value === true ? "" : String(value));
  }
  el.append(...children);
  return el;
}

/** Where the figure's markup, stages and controls live. */
export function root(): HTMLElement {
  return document.getElementById("viz-root") ?? document.body;
}

let panel: HTMLElement | undefined;

/** The panel's parts, in the order they are shown whatever order the script made them in. */
export type PanelPart = "readouts" | "fields" | "actions";
const PARTS: PanelPart[] = ["readouts", "fields", "actions"];
const parts = new Map<PanelPart, HTMLElement>();

/**
 * The one panel under the figure: what it reads out, then the things to
 * change, then the buttons. Each part is made when the first thing goes in.
 */
export function controlsPanel(part: PanelPart): HTMLElement {
  if (!panel || !panel.isConnected) {
    panel = h("div", { class: "viz-panel", role: "group", "aria-label": "Controls" });
    parts.clear();
    root().append(panel);
  }
  let el = parts.get(part);
  if (!el || !el.isConnected) {
    el = h("div", { class: `viz-${part}` });
    parts.set(part, el);
    const next = PARTS.slice(PARTS.indexOf(part) + 1).map((name) => parts.get(name)).find((other) => other?.isConnected);
    panel.insertBefore(el, next ?? null);
  }
  return el;
}

/** An element the figure named (`el: "#plot"` or the element itself), or a new block above the controls. */
export function mountPoint(el: unknown, call: string, className: string): HTMLElement {
  const box = h("div", { class: className });
  if (el === undefined || el === null) {
    if (panel?.isConnected && panel.parentElement === root()) root().insertBefore(box, panel);
    else root().append(box);
    return box;
  }
  const target = typeof el === "string" ? document.querySelector(el) : el;
  if (!(target instanceof HTMLElement)) {
    fail(call, `el must be an element or a selector that matches one, got ${show(el)}`, 'Put <div id="fig"></div> in the markup before the script and pass el: "#fig", or leave el out.');
  }
  target.append(box);
  return box;
}

/* ---------- running things once the whole figure is set up ---------- */

let settingUp = true;
const pending: Array<() => void> = [];

/**
 * Runs `fn` once every script of the figure has run: a control's first
 * onChange may use things the script defines further down.
 */
export function afterSetup(fn: () => void): void {
  if (settingUp) pending.push(fn);
  else queueMicrotask(() => guarded(fn));
}

/**
 * Runs something the figure wrote (a control's callback). If it throws, the
 * figure is still there with everything drawn so far, so the failure is said
 * beside it rather than in its place.
 */
export function guarded(fn: () => void): void {
  try {
    fn();
  } catch (e) {
    caught(e);
  }
}

/** Whether the figure's scripts are still running for the first time. */
export function isSettingUp(): boolean {
  return settingUp;
}

export function finishSetup(): void {
  settingUp = false;
  for (const fn of pending.splice(0)) guarded(fn);
}

/* ---------- reading results aloud ---------- */

let live: HTMLElement | undefined;
let lastInput = -Infinity;
let timer: ReturnType<typeof setTimeout> | undefined;
const changed = new Map<object, () => string>();

export function watchInput(): void {
  for (const type of ["input", "change", "click", "keydown"]) {
    document.addEventListener(type, () => (lastInput = performance.now()), { capture: true, passive: true });
  }
}

/**
 * A readout changed. If the person just moved a control, its new value is read
 * aloud once things settle; a value an animation keeps changing is not.
 */
export function announceSoon(key: object, text: () => string): void {
  if (performance.now() - lastInput > 1500) return;
  changed.set(key, text);
  clearTimeout(timer);
  timer = setTimeout(() => {
    if (!live || !live.isConnected) {
      live = h("div", { class: "viz-sr", role: "status", "aria-live": "polite" });
      document.body.append(live);
    }
    live.textContent = [...changed.values()].map((t) => t()).filter(Boolean).join(". ");
    changed.clear();
  }, 700);
}
