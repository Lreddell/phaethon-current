import { CHANNEL, MAX_SOURCE, STAGE_HEIGHT, type FrameTheme, type Layout } from "../protocol";
import { button, matrixInput, readout, select, slider, toggle } from "./controls";
import { finishSetup, root, watchInput } from "./dom";
import { complex, fmt, fmtComplex, la } from "./math";
import { plot2d } from "./plot2d";
import { onProblem } from "./problems";
import { OrbitControls, scene3d, THREE } from "./scene3d";
import { soften, softenMath } from "./soft";
import { applyTheme, color, colors, onTheme, reducedMotion, theme, watchSystemColors } from "./theme";

/**
 * The runtime inside an interactive figure's frame. It tells the page it is
 * ready, takes the figure's HTML in one message, puts the markup in the
 * document and runs its scripts in order with `THREE`, `OrbitControls` and
 * `viz` as globals. Whatever goes wrong in those scripts is sent back as plain
 * text. The frame has no network and no way to reach the app (see
 * src/shared/interactive.ts); the only thing it can do to the page is post
 * these messages, and the page checks each one.
 */

/*
 * Everything a figure calls goes through `soften`: a call that can't do what
 * it was asked reports why and returns something harmless, and the script
 * carries on to draw the rest (soft.ts).
 */
const viz = soften({
  scene3d: (...args: Parameters<typeof scene3d>) => soften(scene3d(...args)),
  plot2d: (...args: Parameters<typeof plot2d>) => soften(plot2d(...args)),
  slider,
  toggle,
  select,
  button,
  readout,
  matrixInput,
  colors,
  color,
  theme,
  onTheme,
  get reducedMotion() {
    return reducedMotion();
  },
  complex: softenMath({ ...complex, fmt: fmtComplex }),
  la: softenMath(la),
  fmt,
});
Object.assign(window, { THREE, OrbitControls, viz });

function post(message: Record<string, unknown>): void {
  // An opaque origin can't be named as a target; nothing here is worth keeping from another window anyway.
  window.parent.postMessage({ channel: CHANNEL, ...message }, "*");
}

/* ---------- errors, as text for the page ---------- */

type Script = { name: string; offset: number };
const scripts: Script[] = [];
let settled = false;
let reported = 0;

/** The line of the figure's source an error came from, read from the names its scripts were given. */
function sourceLine(stack: string | undefined, file: string | undefined, line: number | undefined): number | null {
  for (const script of scripts) {
    if (file === script.name && line) return script.offset + line;
  }
  for (const frame of (stack ?? "").split("\n")) {
    const hit = /(figure(?:-\d+)?\.js):(\d+)/.exec(frame);
    const script = hit && scripts.find((s) => s.name === hit[1]);
    if (script) return script.offset + Number(hit![2]);
  }
  return null;
}

const said = new Set<string>();

function report(message: string, fatal: boolean): void {
  // A callback that fails on every move of a slider says so once, and a figure full of mistakes names five.
  if (said.has(message) || ++reported > 5) return;
  said.add(message);
  post({ type: "error", message, fatal });
}

function describe(error: unknown, fallback: string): string {
  const text = error instanceof Error ? error.message : typeof error === "string" ? error : fallback;
  const clean = (text || fallback).replace(/^Uncaught\s+/, "").replace(/^Error:\s*/, "");
  // Importing three.js is the habit from everywhere else; here it is already loaded.
  if (/module specifier|import statement outside a module|Cannot use import/i.test(clean)) return `${clean} Nothing can be imported in a figure: THREE, OrbitControls and viz are already globals, so remove the import.`;
  return clean;
}

window.addEventListener("error", (event) => {
  const stack = event.error instanceof Error ? event.error.stack : undefined;
  const line = sourceLine(stack, event.filename, event.lineno);
  const name = event.error instanceof Error && event.error.name !== "Error" ? `${event.error.name}: ` : "";
  const message = `${name}${describe(event.error ?? event.message, "The figure’s script failed.")}`;
  report(line ? `${message} (line ${line})` : message, !settled);
});
window.addEventListener("unhandledrejection", (event) => {
  const reason: unknown = event.reason;
  const line = sourceLine(reason instanceof Error ? reason.stack : undefined, undefined, undefined);
  const message = describe(reason, "A promise in the figure’s script was rejected.");
  report(line ? `${message} (line ${line})` : message, !settled);
});
// What `viz` reports without stopping: the figure still runs, short of whatever the call was for.
onProblem((message, stack) => {
  const line = sourceLine(stack, undefined, undefined);
  report(line ? `${message} (line ${line})` : message, false);
});
document.addEventListener("securitypolicyviolation", (event) => {
  const what = event.blockedURI && !["inline", "eval"].includes(event.blockedURI) ? event.blockedURI.slice(0, 120) : "something";
  report(`A figure can’t load anything from the network or from files, so ${what} was blocked. Draw it with viz or inline it.`, false);
});

/* ---------- layout ---------- */

function applyLayout(layout: Layout): void {
  const style = document.documentElement.style;
  style.setProperty("--viz-stage-h", `${layout.stage}px`);
  style.setProperty("--viz-stage-k", String(layout.stage / STAGE_HEIGHT));
  // The page only lets the frame scroll once the figure is taller than the frame may grow.
  style.overflowY = layout.scroll ? "auto" : "hidden";
}

function reportHeight(): void {
  post({ type: "height", height: Math.ceil(document.body.getBoundingClientRect().height) });
}

/* ---------- the figure ---------- */

/** Where each script's text starts in the source, as a line count, so an error can name a line of what the model wrote. */
function scriptOffsets(source: string): number[] {
  const out: number[] = [];
  const open = /<script\b[^>]*>/gi;
  for (let match = open.exec(source); match; match = open.exec(source)) {
    out.push(source.slice(0, match.index + match[0].length).split("\n").length - 1);
  }
  return out;
}

/** A script tag for a library that is already here (three.js from a CDN, by habit) is skipped without a word. */
function alreadyLoaded(src: string): boolean {
  return /three|orbitcontrols/i.test(src);
}

function render(source: string): void {
  const template = document.createElement("template");
  template.innerHTML = source;
  const fragment = template.content;
  const title = fragment.querySelector("title");
  if (title) {
    document.title = title.textContent?.trim() || document.title;
    title.remove();
  }
  // Markup first, so a script can reach elements written after it; then the scripts, in order.
  const parsed = [...fragment.querySelectorAll("script")];
  const offsets = scriptOffsets(source);
  const target = root();
  target.append(fragment);
  parsed.forEach((old, i) => {
    const src = old.getAttribute("src");
    if (src !== null) {
      old.remove();
      if (!alreadyLoaded(src)) report(`A figure can’t load scripts (${src.slice(0, 80)}): there is no network. three.js is already here as THREE; put any other code in the <script> itself.`, false);
      return;
    }
    const type = (old.getAttribute("type") ?? "").trim().toLowerCase();
    const runs = type === "" || type === "module" || /^(text|application)\/(java|ecma)script$/.test(type);
    if (!runs) return;
    const name = scripts.length === 0 ? "figure.js" : `figure-${scripts.length + 1}.js`;
    scripts.push({ name, offset: offsets[i] ?? 0 });
    const fresh = document.createElement("script");
    if (type === "module") fresh.type = "module";
    fresh.textContent = `${old.textContent ?? ""}\n//# sourceURL=${name}`;
    // A script made by the parser of innerHTML never runs; this one does, here and now.
    old.replaceWith(fresh);
  });
  finishSetup();
  post({ type: "rendered" });
  new ResizeObserver(reportHeight).observe(document.body);
  reportHeight();
  // What fails while the figure draws its first frames still counts as failing to set up.
  let frames = 0;
  const settle = () => (++frames >= 3 ? (settled = true) : requestAnimationFrame(settle));
  requestAnimationFrame(settle);
  setTimeout(() => (settled = true), 1500);
}

// A link would take the frame away from the figure (and the page refuses the navigation anyway).
document.addEventListener(
  "click",
  (event) => {
    const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
    if (link && !link.getAttribute("href")!.startsWith("#")) event.preventDefault();
  },
  true,
);

let started = false;
window.addEventListener("message", (event) => {
  if (event.source !== window.parent) return;
  const message = event.data as { channel?: unknown; type?: unknown; source?: unknown; theme?: FrameTheme; layout?: Layout } | null;
  if (!message || message.channel !== CHANNEL) return;
  if (message.theme) applyTheme(message.theme);
  if (message.layout) applyLayout(message.layout);
  if (message.type !== "render" || started) return;
  started = true;
  if (typeof message.source !== "string" || message.source.length > MAX_SOURCE) {
    report("This figure is too large to run.", true);
    return;
  }
  try {
    render(message.source);
  } catch (e) {
    report(describe(e, "The figure couldn’t be set up."), true);
  }
});

watchInput();
watchSystemColors();
post({ type: "ready" });
