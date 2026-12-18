import { guarded, h, isSettingUp } from "./dom";
import { bag, complexResult, defined, ease, fail, fmt, fn as checkFn, mat2, type Mat2, niceStep, range as checkRange, show, splitArgs, vec2, type Vec2 } from "./math";
import { caught, warn } from "./problems";
import { createStage, mayAnimate, watchVisible, wheelZooms } from "./stage";
import { colors, onTheme, rgba, type Rgba } from "./theme";

/**
 * `viz.plot2d()`: a plot on a 2D canvas with axes and a grid. Drag pans it,
 * the wheel or a pinch zooms, arrow keys pan when it has focus. Things are
 * added in plot coordinates and stay put as the view moves; each returns a
 * handle whose `set` changes it. Points and vectors made with `drag` can be
 * moved with the pointer or, focused, with the arrow keys.
 */

type View = { x0: number; x1: number; y0: number; y1: number };
type Layer = { z: number; visible: boolean; draw(g: Painter): void; /** Its drawing threw: left out until a `.set` gives it something else to draw. */ failed?: boolean };
type Painter = {
  ctx: CanvasRenderingContext2D;
  view: View;
  width: number;
  height: number;
  sx(x: number): number;
  sy(y: number): number;
  css(spec: unknown, alpha?: number): string;
};
type Style = { color?: unknown; width?: number; dashed?: boolean; opacity?: number };

const FONT = '"Inter Variable", system-ui, sans-serif';

function css(c: Rgba, alpha = 1): string {
  return `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${Math.round(c[3] * alpha * 1000) / 1000})`;
}

/** Hue for the argument, light and dark bands for the modulus (one band per doubling). */
function domainColor(re: number, im: number, out: Uint8ClampedArray, at: number, dark: boolean): void {
  const modulus = Math.hypot(re, im);
  if (!Number.isFinite(modulus)) {
    out[at] = out[at + 1] = out[at + 2] = dark ? 235 : 255;
    out[at + 3] = 255;
    return;
  }
  const hue = (Math.atan2(im, re) / (2 * Math.PI) + 1) % 1;
  const band = modulus > 0 ? Math.log2(modulus) - Math.floor(Math.log2(modulus)) : 0;
  const light = modulus === 0 ? 0.08 : 0.42 + 0.2 * band;
  const sat = 0.78;
  // HSL to RGB.
  const q = light < 0.5 ? light * (1 + sat) : light + sat - light * sat;
  const p = 2 * light - q;
  const channel = (t: number) => {
    const x = (t + 1) % 1;
    return x < 1 / 6 ? p + (q - p) * 6 * x : x < 1 / 2 ? q : x < 2 / 3 ? p + (q - p) * (2 / 3 - x) * 6 : p;
  };
  out[at] = channel(hue + 1 / 3) * 255;
  out[at + 1] = channel(hue) * 255;
  out[at + 2] = channel(hue - 1 / 3) * 255;
  out[at + 3] = 255;
}

export type Plot2DOptions = { el?: unknown; height?: unknown; x?: unknown; y?: unknown; grid?: boolean; axes?: boolean; labels?: unknown; pan?: boolean; label?: unknown };

export function plot2d(options: Plot2DOptions = {}) {
  const call = "viz.plot2d({ x: [a, b], y: [c, d], labels })";
  options = bag<Plot2DOptions>(options);
  // What can't be used falls back to what the plot would have had, and says so: a plot always appears.
  const span = (name: "x" | "y", fallback: Vec2 | null): Vec2 | null => {
    let value: unknown = options[name];
    if (value === undefined) return fallback;
    // A number alone reaches that far either side of zero.
    if (typeof value === "number" && value > 0) value = [-value, value];
    if (Array.isArray(value) && value.length === 2 && value.every((v) => typeof v === "number" && Number.isFinite(v)) && value[0] !== value[1]) return value[0] < value[1] ? [value[0], value[1]] : [value[1], value[0]];
    warn(call, `${name} must be [min, max], got ${show(options[name])}`, `For example ${name}: [-3, 3], or leave it out.`);
    return fallback;
  };
  const xr = span("x", [-5, 5])!;
  const yr = span("y", null);
  let names: unknown[] = ["x", "y"];
  if (Array.isArray(options.labels) && options.labels.length === 2) names = options.labels;
  else if (options.labels !== undefined) warn(call, `labels must be two names, got ${show(options.labels)}`, 'For example labels: ["Re", "Im"].');
  const movable = options.pan !== false;

  const stage = createStage(options, call, "2d", typeof options.label === "string" && options.label ? options.label : movable ? "Plot. Arrow keys pan it, plus and minus zoom, Home resets the view." : "Plot.", {
    zoom: (factor) => zoomBy(factor),
    reset: () => resetView(),
  });
  if (!movable) stage.box.classList.add("viz-static");
  const canvas = h("canvas", { class: "viz-canvas", "aria-hidden": "true" });
  const handles = h("div", { class: "viz-handles" });
  stage.box.insertBefore(canvas, stage.box.firstChild);
  stage.box.append(handles);
  const ctx = canvas.getContext("2d");

  let width = 0;
  let height = 0;
  let view: View = { x0: xr[0], x1: xr[1], y0: yr?.[0] ?? -1, y1: yr?.[1] ?? 1 };
  let frame = 0;
  let visible = true;
  let last = 0;
  const layers: Layer[] = [];
  const animations = new Set<(t: number, dt: number) => void>();
  const dragHandles = new Set<{ place(): void }>();

  /** With no y range given, one unit is the same length both ways and y is centred on 0. */
  function fit(): void {
    if (yr || !width || !height) return;
    const half = ((view.x1 - view.x0) * height) / width / 2;
    const mid = (view.y0 + view.y1) / 2;
    view = { ...view, y0: (first ? 0 : mid) - half, y1: (first ? 0 : mid) + half };
    first = false;
  }
  let first = true;

  const painter: Painter = {
    ctx: ctx!,
    get view() {
      return view;
    },
    get width() {
      return width;
    },
    get height() {
      return height;
    },
    sx: (x) => ((x - view.x0) / (view.x1 - view.x0)) * width,
    sy: (y) => height - ((y - view.y0) / (view.y1 - view.y0)) * height,
    css: (spec, alpha = 1) => css(rgba(spec, "plot colour"), alpha),
  };
  const toPlot = (px: number, py: number): Vec2 => [view.x0 + (px / width) * (view.x1 - view.x0), view.y0 + ((height - py) / height) * (view.y1 - view.y0)];

  function size(): void {
    const w = stage.box.clientWidth;
    const hh = stage.box.clientHeight;
    if (!w || !hh || !ctx) return;
    const old = width && height ? { w: width, h: height } : null;
    width = w;
    height = hh;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(hh * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (!yr) {
      // Keep one unit square as the box changes shape (expanding the figure, say).
      if (old) {
        const mid = (view.y0 + view.y1) / 2;
        const half = ((view.x1 - view.x0) * hh) / w / 2;
        view = { ...view, y0: mid - half, y1: mid + half };
      } else fit();
    }
    redraw();
  }

  function drawFrame(g: Painter): void {
    const c = g.ctx;
    const stepX = niceStep(view.x1 - view.x0, Math.max(2, width / 70));
    const stepY = niceStep(view.y1 - view.y0, Math.max(2, height / 50));
    const digits = (step: number) => Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
    c.lineWidth = 1;
    if (options.grid !== false) {
      c.strokeStyle = g.css("var(--border-strong)");
      c.beginPath();
      for (let x = Math.ceil(view.x0 / stepX) * stepX; x <= view.x1; x += stepX) {
        const px = Math.round(g.sx(x)) + 0.5;
        c.moveTo(px, 0);
        c.lineTo(px, height);
      }
      for (let y = Math.ceil(view.y0 / stepY) * stepY; y <= view.y1; y += stepY) {
        const py = Math.round(g.sy(y)) + 0.5;
        c.moveTo(0, py);
        c.lineTo(width, py);
      }
      c.stroke();
    }
    if (options.axes === false) return;
    // Each axis sits on zero, or along the nearest edge when zero is out of view.
    const ax = Math.min(width - 0.5, Math.max(0.5, Math.round(g.sx(0)) + 0.5));
    const ay = Math.min(height - 0.5, Math.max(0.5, Math.round(g.sy(0)) + 0.5));
    c.strokeStyle = g.css("var(--muted)");
    c.lineWidth = 1.25;
    c.beginPath();
    c.moveTo(0, ay);
    c.lineTo(width, ay);
    c.moveTo(ax, 0);
    c.lineTo(ax, height);
    c.stroke();
    c.font = `11px ${FONT}`;
    c.fillStyle = g.css("var(--muted)");
    c.strokeStyle = g.css("var(--bg)");
    c.lineWidth = 3;
    c.lineJoin = "round";
    const text = (s: string, x: number, y: number) => {
      c.strokeText(s, x, y);
      c.fillText(s, x, y);
    };
    const below = ay < height - 18;
    c.textAlign = "center";
    c.textBaseline = below ? "top" : "bottom";
    for (let x = Math.ceil(view.x0 / stepX) * stepX; x <= view.x1; x += stepX) {
      if (Math.abs(x) < stepX / 2) continue;
      const px = g.sx(x);
      if (px < 14 || px > width - 14) continue;
      text(fmt(x, digits(stepX)), px, below ? ay + 4 : ay - 4);
    }
    const leftOf = ax > 30;
    c.textAlign = leftOf ? "right" : "left";
    c.textBaseline = "middle";
    for (let y = Math.ceil(view.y0 / stepY) * stepY; y <= view.y1; y += stepY) {
      if (Math.abs(y) < stepY / 2) continue;
      const py = g.sy(y);
      if (py < 10 || py > height - 10) continue;
      text(fmt(y, digits(stepY)), leftOf ? ax - 5 : ax + 5, py);
    }
    c.font = `italic 12px ${FONT}`;
    c.textAlign = "right";
    c.textBaseline = below ? "bottom" : "top";
    text(String(names[0]), width - 6, below ? ay - 4 : ay + 4);
    c.textAlign = leftOf ? "left" : "right";
    c.textBaseline = "top";
    text(String(names[1]), leftOf ? ax + 6 : ax - 6, 5);
  }

  function paint(): void {
    frame = 0;
    if (!ctx || !width || !height) return;
    ctx.clearRect(0, 0, width, height);
    const sorted = [...layers].sort((a, b) => a.z - b.z);
    // Pictures that fill the plot (a domain colouring) go under the grid; everything else over it.
    for (const layer of sorted) if (layer.z < 0 && layer.visible && !layer.failed) guardedDraw(layer);
    drawFrame(painter);
    for (const layer of sorted) if (layer.z >= 0 && layer.visible && !layer.failed) guardedDraw(layer);
    for (const handle of dragHandles) handle.place();
  }

  function guardedDraw(layer: Layer): void {
    ctx!.save();
    try {
      layer.draw(painter);
    } catch (e) {
      // A layer that can't draw would fail on every frame: leave it out and say why. A `.set` on it tries again.
      layer.failed = true;
      caught(e);
    } finally {
      ctx!.restore();
    }
  }

  function redraw(): void {
    if (!frame && visible) frame = requestAnimationFrame(tick);
  }

  function tick(now: number): void {
    const dt = last ? Math.min(0.1, (now - last) / 1000) : 0;
    last = now;
    for (const fn of [...animations]) {
      try {
        fn(now / 1000, dt);
      } catch (e) {
        animations.delete(fn);
        caught(e);
      }
    }
    paint();
    if (animations.size && visible) frame = requestAnimationFrame(tick);
    else last = 0;
  }

  /* ---------- moving the view ---------- */

  function zoomBy(factor: number, about?: Vec2): void {
    if (!movable) return;
    const [cx, cy] = about ?? [(view.x0 + view.x1) / 2, (view.y0 + view.y1) / 2];
    const span = (view.x1 - view.x0) * factor;
    if (span < 1e-9 || span > 1e9) return;
    view = { x0: cx + (view.x0 - cx) * factor, x1: cx + (view.x1 - cx) * factor, y0: cy + (view.y0 - cy) * factor, y1: cy + (view.y1 - cy) * factor };
    redraw();
  }

  function panBy(dx: number, dy: number): void {
    if (!movable) return;
    view = { x0: view.x0 + dx, x1: view.x1 + dx, y0: view.y0 + dy, y1: view.y1 + dy };
    redraw();
  }

  function resetView(): void {
    view = { x0: xr[0], x1: xr[1], y0: yr?.[0] ?? -1, y1: yr?.[1] ?? 1 };
    first = true;
    fit();
    redraw();
  }

  if (movable) {
    let grab: { x: number; y: number } | null = null;
    stage.surface.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      grab = { x: event.clientX, y: event.clientY };
      stage.surface.setPointerCapture(event.pointerId);
      stage.surface.classList.add("viz-grabbing");
    });
    stage.surface.addEventListener("pointermove", (event) => {
      if (!grab) return;
      panBy((-(event.clientX - grab.x) / width) * (view.x1 - view.x0), ((event.clientY - grab.y) / height) * (view.y1 - view.y0));
      grab = { x: event.clientX, y: event.clientY };
    });
    const release = () => {
      grab = null;
      stage.surface.classList.remove("viz-grabbing");
    };
    stage.surface.addEventListener("pointerup", release);
    stage.surface.addEventListener("pointercancel", release);
    stage.surface.addEventListener(
      "wheel",
      (event) => {
        if (!wheelZooms(event, stage.surface)) return;
        event.preventDefault();
        const rect = stage.surface.getBoundingClientRect();
        zoomBy(Math.exp(Math.min(60, Math.max(-60, event.deltaY)) * (event.ctrlKey ? 0.01 : 0.0025)), toPlot(event.clientX - rect.left, event.clientY - rect.top));
      },
      { passive: false },
    );
    stage.surface.addEventListener("keydown", (event) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const dx = (view.x1 - view.x0) / 10;
      const dy = (view.y1 - view.y0) / 10;
      const keys: Record<string, () => void> = {
        ArrowLeft: () => panBy(-dx, 0),
        ArrowRight: () => panBy(dx, 0),
        ArrowUp: () => panBy(0, dy),
        ArrowDown: () => panBy(0, -dy),
        "+": () => zoomBy(0.8),
        "=": () => zoomBy(0.8),
        "-": () => zoomBy(1.25),
        Home: resetView,
        "0": resetView,
      };
      const run = keys[event.key];
      if (!run) return;
      event.preventDefault();
      run();
    });
  } else {
    stage.surface.removeAttribute("tabindex");
    stage.surface.setAttribute("role", "img");
    stage.surface.removeAttribute("aria-roledescription");
  }

  new ResizeObserver(size).observe(stage.box);
  watchVisible(stage.box, (now) => {
    visible = now;
    if (now) redraw();
  });
  onTheme(redraw);
  void document.fonts?.ready.then(redraw);
  if (!ctx) stage.note("This plot can’t be drawn here.");

  /* ---------- the things a plot can hold ---------- */

  function add<T extends object>(layer: Layer, extra: T, cleanup?: () => void) {
    layers.push(layer);
    redraw();
    const base = {
      /** Hides or shows it without removing it. */
      show(on: unknown = true) {
        layer.visible = Boolean(on);
        redraw();
        return this;
      },
      remove() {
        const i = layers.indexOf(layer);
        if (i >= 0) layers.splice(i, 1);
        cleanup?.();
        redraw();
      },
    };
    // Descriptors, not a spread: `.value` and `.matrix` are getters and have to stay current.
    const out = Object.defineProperties(base, Object.getOwnPropertyDescriptors(extra)) as typeof base & T;
    const settable = out as unknown as { set?: (...args: unknown[]) => unknown };
    const set = settable.set;
    if (typeof set === "function") {
      settable.set = function (this: unknown, ...args: unknown[]) {
        layer.failed = false;
        return set.apply(this, args);
      };
    }
    return out;
  }

  /** What a `.set` gave besides positions (a colour, a label, a width), kept for the next drawing. */
  function restyle(style: object, o: Record<string, unknown>, where: string): void {
    if (o.color !== undefined) rgba(o.color, where);
    for (const [key, value] of Object.entries(o)) if (value !== undefined && key !== "from" && key !== "drag") (style as Record<string, unknown>)[key] = value;
  }

  /** While the figure is being set up, a thing with no numbers to draw from is worth a word: later it is the mathematics. */
  function undefinedAtStart(at: string, parts: Array<[string, readonly number[]]>): void {
    if (!isSettingUp()) return;
    const bad = parts.find(([, value]) => !defined(value));
    if (bad) warn(at, `${bad[0]} is ${show([...bad[1]])}, so it isn't drawn until it is given numbers`, "Check for a division by zero or the square root of a negative number.");
  }

  /** Says one thing about a function that returns the wrong kind of value, however many points it is sampled at. */
  function once(at: string): (problem: string, fix: string) => void {
    let told = false;
    return (problem, fix) => {
      if (!told) warn(at, problem, fix);
      told = true;
    };
  }

  function stroke(g: Painter, style: Style, fallback: unknown, width2 = 2): void {
    const c = g.ctx;
    c.strokeStyle = g.css(style.color ?? fallback, style.opacity ?? 1);
    c.lineWidth = style.width ?? width2;
    c.lineJoin = "round";
    c.lineCap = "round";
    c.setLineDash(style.dashed ? [6, 5] : []);
  }

  /** Draws a path through plot points, lifting the pen over gaps and, with `jumps`, across leaps that leave the plot (an asymptote). */
  function path(g: Painter, points: Array<Vec2 | null>, jumps = false): void {
    const c = g.ctx;
    c.beginPath();
    let pen = false;
    let py = 0;
    for (const p of points) {
      if (!p || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) {
        pen = false;
        continue;
      }
      const x = g.sx(p[0]);
      const y = Math.min(1e5, Math.max(-1e5, g.sy(p[1])));
      const outside = (v: number) => v < -height || v > 2 * height;
      if (jumps && pen && Math.abs(y - py) > height && (outside(y) || outside(py))) pen = false;
      if (pen) c.lineTo(x, y);
      else c.moveTo(x, y);
      pen = true;
      py = y;
    }
    c.stroke();
  }

  function text(g: Painter, s: string, x: number, y: number, spec: unknown, align: CanvasTextAlign = "center", baseline: CanvasTextBaseline = "middle", sizePx = 13): void {
    const c = g.ctx;
    c.font = `500 ${sizePx}px ${FONT}`;
    c.textAlign = align;
    c.textBaseline = baseline;
    c.lineJoin = "round";
    c.lineWidth = 3.5;
    c.strokeStyle = g.css("var(--bg)");
    c.strokeText(s, x, y);
    c.fillStyle = g.css(spec);
    c.fillText(s, x, y);
  }

  function arrowHead(g: Painter, from: Vec2, to: Vec2, spec: unknown, width2: number): void {
    const c = g.ctx;
    const ax = g.sx(from[0]);
    const ay = g.sy(from[1]);
    const bx = g.sx(to[0]);
    const by = g.sy(to[1]);
    const length = Math.hypot(bx - ax, by - ay);
    if (length < 0.5) return;
    const ux = (bx - ax) / length;
    const uy = (by - ay) / length;
    const head = Math.min(11 + width2, length * 0.5);
    c.strokeStyle = g.css(spec);
    c.fillStyle = g.css(spec);
    c.lineWidth = width2;
    c.lineCap = "round";
    c.setLineDash([]);
    c.beginPath();
    c.moveTo(ax, ay);
    c.lineTo(bx - ux * head * 0.8, by - uy * head * 0.8);
    c.stroke();
    c.beginPath();
    c.moveTo(bx, by);
    c.lineTo(bx - ux * head - uy * head * 0.38, by - uy * head + ux * head * 0.38);
    c.lineTo(bx - ux * head + uy * head * 0.38, by - uy * head - ux * head * 0.38);
    c.closePath();
    c.fill();
  }

  function pointList(value: unknown, where: string): Vec2[] {
    if (!Array.isArray(value)) fail(where, `expected a list of points, got ${show(value)}`, "For example [[0, 0], [1, 2], [2, 1]].");
    return value.map((p, i) => vec2(p, where, `point ${i}`));
  }

  /**
   * A handle the person can move: a real button over the canvas, so it takes
   * focus, has a name, and moves with the arrow keys as well as the pointer.
   */
  function draggable(name: string, get: () => Vec2, moved: (p: Vec2) => void, spec: unknown) {
    const el = h("button", { type: "button", class: "viz-handle", "aria-roledescription": "movable point" });
    el.style.setProperty("--handle", String(spec));
    const describe = () => el.setAttribute("aria-label", `${name} at ${fmt(get())}. Arrow keys move it.`);
    let dragging = false;
    el.addEventListener("pointerdown", (event) => {
      dragging = true;
      el.setPointerCapture(event.pointerId);
      event.preventDefault();
      el.focus();
    });
    el.addEventListener("pointermove", (event) => {
      if (!dragging) return;
      const rect = stage.box.getBoundingClientRect();
      moved(toPlot(event.clientX - rect.left, event.clientY - rect.top));
      describe();
      redraw();
    });
    const stop = () => (dragging = false);
    el.addEventListener("pointerup", stop);
    el.addEventListener("pointercancel", stop);
    el.addEventListener("keydown", (event) => {
      const step = niceStep(view.x1 - view.x0, 8) / (event.shiftKey ? 20 : 4);
      const move: Record<string, Vec2> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
      const d = move[event.key];
      if (!d) return;
      event.preventDefault();
      event.stopPropagation();
      const p = get();
      // Land on round numbers, which is what someone exploring by keyboard wants to try.
      const snap = (v: number) => Math.round(v / step) * step;
      moved([snap(p[0] + d[0]), snap(p[1] + d[1])]);
      describe();
      redraw();
    });
    handles.append(el);
    const record = {
      place() {
        const p = get();
        const x = painter.sx(p[0]);
        const y = painter.sy(p[1]);
        const inside = x >= -8 && x <= width + 8 && y >= -8 && y <= height + 8;
        el.style.display = inside ? "" : "none";
        el.style.transform = `translate(-50%, -50%) translate(${x}px, ${y}px)`;
      },
    };
    dragHandles.add(record);
    describe();
    return {
      el,
      describe,
      recolor: (next: unknown) => el.style.setProperty("--handle", String(next)),
      remove() {
        el.remove();
        dragHandles.delete(record);
      },
    };
  }

  function dragCallback(value: unknown, where: string): ((p: Vec2) => void) | null {
    if (value === undefined || value === false || value === null) return null;
    if (value === true) return () => {};
    if (typeof value !== "function") fail(where, `drag must be true or a function, got ${show(value)}`, "For example drag: p => update(p).");
    return value as (p: Vec2) => void;
  }

  const api = {
    el: stage.box,
    canvas,

    /** Draws the plot again: needed only after changing something the plot can't see (a variable a function reads). */
    redraw() {
      redraw();
      return api;
    },

    /** The visible ranges, `{ x: [a, b], y: [c, d] }`; pass the same shape to set them. */
    view(next?: { x?: unknown; y?: unknown }) {
      if (next) {
        const x = next.x === undefined ? ([view.x0, view.x1] as Vec2) : checkRange(next.x, "plot.view({ x, y })", "x");
        const y = next.y === undefined ? ([view.y0, view.y1] as Vec2) : checkRange(next.y, "plot.view({ x, y })", "y");
        view = { x0: x[0], x1: x[1], y0: y[0], y1: y[1] };
        redraw();
      }
      return { x: [view.x0, view.x1], y: [view.y0, view.y1] };
    },

    /** The graph of `x => y`. `.set(f)` replaces the function. */
    fn(f: unknown, options: Style & { domain?: unknown; label?: unknown } = {}) {
      const at = "plot.fn(x => y, { color, domain })";
      const opts = { ...bag<typeof options>(options) };
      let func = checkFn(f, at, "x => Math.sin(x)");
      const domain = opts.domain === undefined ? null : checkRange(opts.domain, at, "domain");
      const said = once(at);
      return add(
        {
          z: 1,
          visible: true,
          draw(g) {
            stroke(g, opts, colors.blue, 2.25);
            const a = Math.max(view.x0, domain?.[0] ?? -Infinity);
            const b = Math.min(view.x1, domain?.[1] ?? Infinity);
            if (!(b > a)) return;
            const n = Math.max(2, Math.ceil(((b - a) / (view.x1 - view.x0)) * width));
            const pts: Array<Vec2 | null> = [];
            for (let i = 0; i <= n; i++) {
              const x = a + ((b - a) * i) / n;
              const y = func(x);
              // Anything but a number is a gap in the graph, said once.
              if (typeof y !== "number") said(`the function must return a number, but at x = ${fmt(x, 4)} it returned ${show(y)}`, "Return y for every x; for a curve use plot.parametric(t => [x, y], [t0, t1]).");
              pts.push(typeof y === "number" && Number.isFinite(y) ? [x, y] : null);
            }
            path(g, pts, true);
            if (opts.label !== undefined) {
              const lx = a + (b - a) * 0.86;
              const ly = func(lx);
              if (typeof ly === "number" && Number.isFinite(ly)) text(g, String(opts.label), g.sx(lx), Math.min(height - 12, Math.max(12, g.sy(ly) - 12)), opts.color ?? colors.blue);
            }
          },
        },
        {
          /** `set(f)` draws another function, `set(f, { color, label })` restyles it too; with no argument the plot is drawn again. */
          set(...args: unknown[]) {
            const where = "fn.set(f)";
            const { pos, opts: o } = splitArgs(args);
            if (pos[0] !== undefined) func = checkFn(pos[0], where, "x => Math.sin(x)");
            restyle(opts, o, where);
            redraw();
            return this;
          },
        },
      );
    },

    /** The curve `t => [x, y]` for t from t0 to t1. `.set(f, [t0, t1])` replaces it. */
    parametric(f: unknown, tRange?: unknown, options: Style & { steps?: number; closed?: boolean } = {}) {
      const at = "plot.parametric(t => [x, y], [t0, t1], { color })";
      // plot.parametric(f, { color }) leaves the range out.
      const opts = { ...bag<typeof options>(Array.isArray(tRange) || tRange === undefined ? options : tRange) };
      let func = checkFn(f, at, "t => [Math.cos(t), Math.sin(t)]");
      let span = checkRange(Array.isArray(tRange) ? tRange : (opts as { t?: unknown }).t, at, "the range", [0, 1]);
      const steps = Math.min(8000, Math.max(2, Math.round(Number.isFinite(opts.steps) ? opts.steps! : 400)));
      const said = once(at);
      return add(
        {
          z: 1,
          visible: true,
          draw(g) {
            stroke(g, opts, colors.blue, 2.25);
            const pts: Array<Vec2 | null> = [];
            for (let i = 0; i <= steps; i++) {
              const t = span[0] + ((span[1] - span[0]) * i) / steps;
              const p = complexResult(func(t));
              pts.push(p);
            }
            if (pts.every((p) => p === null)) said(`the function must return [x, y], but at t = ${fmt(span[0], 4)} it returned ${show(func(span[0]))}`, "Return an array of two numbers for every t in the range.");
            path(g, pts);
          },
        },
        {
          /** `set(f)`, `set(f, [t0, t1])` or `set([t0, t1])`. */
          set(...args: unknown[]) {
            const where = "parametric.set(f, [t0, t1])";
            const { pos, opts: o } = splitArgs(args);
            for (const value of pos) {
              if (typeof value === "function") func = checkFn(value, where, "t => [Math.cos(t), Math.sin(t)]");
              else if (value !== undefined) span = checkRange(value, where, "the range");
            }
            restyle(opts, o, where);
            redraw();
            return this;
          },
        },
      );
    },

    /** Dots at each of `points`. `.set(points)` replaces them. */
    points(points: unknown, options: { color?: unknown; size?: number; labels?: unknown } = {}) {
      const at = "plot.points([[x, y], …], { color, size })";
      const opts = { ...bag<typeof options>(options) };
      let pts = pointList(points, at);
      return add(
        {
          z: 3,
          visible: true,
          draw(g) {
            const c = g.ctx;
            c.fillStyle = g.css(opts.color ?? colors.orange);
            const r = typeof opts.size === "number" && opts.size > 0 ? opts.size : 3.5;
            pts.forEach((p, i) => {
              if (!defined(p)) return;
              c.beginPath();
              c.arc(g.sx(p[0]), g.sy(p[1]), r, 0, Math.PI * 2);
              c.fill();
              const name = Array.isArray(opts.labels) ? opts.labels[i] : undefined;
              if (name !== undefined) text(g, String(name), g.sx(p[0]), g.sy(p[1]) - r - 9, opts.color ?? colors.orange);
            });
          },
        },
        {
          set(...args: unknown[]) {
            const where = "points.set(points)";
            const { pos, opts: o } = splitArgs(args);
            if (pos[0] !== undefined) pts = pointList(pos[0], where);
            restyle(opts, o, where);
            redraw();
            return this;
          },
        },
      );
    },

    /** One dot, labelled if asked. With `drag` the person can move it; `.value` is where it is, `.set(p)` moves it. */
    point(p: unknown, options: { color?: unknown; size?: number; label?: unknown; drag?: unknown } = {}) {
      const at = "plot.point([x, y], { color, label, drag })";
      const opts = { ...bag<typeof options>(options) };
      let pos = vec2(p, at);
      rgba(opts.color ?? colors.orange, at);
      const spec = () => opts.color ?? colors.orange;
      const onDrag = dragCallback(opts.drag, at);
      const grip = onDrag
        ? draggable(
            opts.label === undefined ? "Point" : String(opts.label),
            () => pos,
            (next) => {
              pos = next;
              onDrag(pos);
            },
            spec(),
          )
        : null;
      undefinedAtStart(at, [["the point", pos]]);
      return add(
        {
          z: 3,
          visible: true,
          draw(g) {
            if (!defined(pos)) return;
            const c = g.ctx;
            const r = typeof opts.size === "number" && opts.size > 0 ? opts.size : grip ? 5 : 4;
            if (!grip) {
              c.fillStyle = g.css(spec());
              c.beginPath();
              c.arc(g.sx(pos[0]), g.sy(pos[1]), r, 0, Math.PI * 2);
              c.fill();
            }
            if (opts.label !== undefined) text(g, String(opts.label), g.sx(pos[0]), g.sy(pos[1]) - r - (grip ? 15 : 10), spec());
          },
        },
        {
          get value(): Vec2 {
            return [pos[0], pos[1]];
          },
          /** `set(p)`, or with what the point was made with: `set(p, { color, label })`. */
          set(...args: unknown[]) {
            const where = "point.set([x, y], { color, label })";
            const { pos: given, opts: o } = splitArgs(args);
            if (given[0] !== undefined) pos = vec2(given[0], where);
            restyle(opts, o, where);
            grip?.recolor(spec());
            grip?.describe();
            redraw();
            return this;
          },
        },
        () => grip?.remove(),
      );
    },

    /** An arrow for the vector `v`, from the origin unless `from` is given. With `drag` its tip can be moved. `.set(v, { from, color, label })` changes it. */
    vector(v: unknown, options: { from?: unknown; color?: unknown; label?: unknown; width?: number; drag?: unknown } = {}) {
      const at = "plot.vector([x, y], { from, color, label, drag })";
      const opts = { ...bag<typeof options>(options) };
      let vec = vec2(v, at, "v");
      let from = opts.from === undefined ? ([0, 0] as Vec2) : vec2(opts.from, at, "from");
      rgba(opts.color ?? colors.blue, at);
      const spec = () => opts.color ?? colors.blue;
      const tip = (): Vec2 => [from[0] + vec[0], from[1] + vec[1]];
      const onDrag = dragCallback(opts.drag, at);
      const grip = onDrag
        ? draggable(
            opts.label === undefined ? "Vector" : `Vector ${String(opts.label)}`,
            tip,
            (next) => {
              vec = [next[0] - from[0], next[1] - from[1]];
              onDrag(vec);
            },
            spec(),
          )
        : null;
      undefinedAtStart(at, [["v", vec], ["from", from]]);
      return add(
        {
          z: 2,
          visible: true,
          draw(g) {
            const end = tip();
            if (!defined(from) || !defined(end)) return;
            arrowHead(g, from, end, spec(), typeof opts.width === "number" && opts.width > 0 ? opts.width : 2.5);
            if (opts.label === undefined) return;
            const ax = g.sx(from[0]);
            const ay = g.sy(from[1]);
            const bx = g.sx(end[0]);
            const by = g.sy(end[1]);
            const length = Math.hypot(bx - ax, by - ay) || 1;
            const gap = grip ? 22 : 14;
            text(g, String(opts.label), bx + ((bx - ax) / length) * gap, by + ((by - ay) / length) * gap, spec());
          },
        },
        {
          get value(): Vec2 {
            return [vec[0], vec[1]];
          },
          /** `set(v)`, `set(v, from)`, or with what the vector was made with: `set(v, { from, color, label })`. */
          set(...args: unknown[]) {
            const where = "vector.set(v, { from, color, label })";
            const { pos, opts: o } = splitArgs(args);
            if (pos[0] !== undefined) vec = vec2(pos[0], where, "v");
            const origin = o.from ?? pos[1];
            if (origin !== undefined) from = vec2(origin, where, "from");
            restyle(opts, o, where);
            grip?.recolor(spec());
            grip?.describe();
            redraw();
            return this;
          },
        },
        () => grip?.remove(),
      );
    },

    /** The segment from `a` to `b`. `.set(a, b)` moves it. */
    segment(a: unknown, b: unknown, options: Style = {}) {
      const at = "plot.segment(a, b, { color, dashed })";
      const opts = { ...bag<Style>(options) };
      let p = vec2(a, at, "a");
      let q = vec2(b, at, "b");
      return add(
        {
          z: 1,
          visible: true,
          draw(g) {
            stroke(g, opts, colors.blue);
            path(g, [p, q]);
          },
        },
        {
          set(...args: unknown[]) {
            const where = "segment.set(a, b)";
            const { pos, opts: o } = splitArgs(args);
            if (pos[0] !== undefined) p = vec2(pos[0], where, "a");
            if (pos[1] !== undefined) q = vec2(pos[1], where, "b");
            restyle(opts, o, where);
            redraw();
            return this;
          },
        },
      );
    },

    /** The whole line through `a` and `b`, however far the view is moved. `.set(a, b)` moves it. */
    line(a: unknown, b: unknown, options: Style = {}) {
      const at = "plot.line(a, b, { color, dashed })";
      const opts = { ...bag<Style>(options) };
      let p = vec2(a, at, "a");
      let q = vec2(b, at, "b");
      return add(
        {
          z: 1,
          visible: true,
          draw(g) {
            const dx = q[0] - p[0];
            const dy = q[1] - p[1];
            const length = Math.hypot(dx, dy);
            // Two points that are one point, or not points at all, give no line.
            if (!(length > 0) || !Number.isFinite(length)) return;
            // Far enough both ways to cross the whole view from wherever the two points are.
            const reach = (Math.hypot(view.x1 - view.x0, view.y1 - view.y0) + Math.hypot(p[0] - (view.x0 + view.x1) / 2, p[1] - (view.y0 + view.y1) / 2)) / length;
            stroke(g, opts, colors.blue);
            path(g, [[p[0] - dx * reach, p[1] - dy * reach], [p[0] + dx * reach, p[1] + dy * reach]]);
          },
        },
        {
          set(...args: unknown[]) {
            const where = "line.set(a, b)";
            const { pos, opts: o } = splitArgs(args);
            if (pos[0] !== undefined) p = vec2(pos[0], where, "a");
            if (pos[1] !== undefined) q = vec2(pos[1], where, "b");
            restyle(opts, o, where);
            redraw();
            return this;
          },
        },
      );
    },

    /** A filled polygon. `.set(points)` replaces its corners. */
    polygon(points: unknown, options: Style & { fill?: unknown } = {}) {
      const at = "plot.polygon([[x, y], …], { color, fill })";
      const opts = { ...bag<typeof options>(options) };
      let pts = pointList(points, at);
      return add(
        {
          z: 0,
          visible: true,
          draw(g) {
            // A corner that isn't a point leaves no polygon to draw.
            if (pts.length < 2 || !pts.every(defined)) return;
            const c = g.ctx;
            c.beginPath();
            pts.forEach((p, i) => (i ? c.lineTo(g.sx(p[0]), g.sy(p[1])) : c.moveTo(g.sx(p[0]), g.sy(p[1]))));
            c.closePath();
            if (opts.fill !== false) {
              c.fillStyle = opts.fill === undefined || opts.fill === true ? g.css(opts.color ?? colors.blue, 0.18) : g.css(opts.fill);
              c.fill();
            }
            stroke(g, opts, colors.blue, 1.75);
            c.stroke();
          },
        },
        {
          set(...args: unknown[]) {
            const where = "polygon.set(points)";
            const { pos, opts: o } = splitArgs(args);
            if (pos[0] !== undefined) pts = pointList(pos[0], where);
            restyle(opts, o, where);
            redraw();
            return this;
          },
        },
      );
    },

    /** A circle of radius `r` about `center`. `.set(center, r)` changes it. */
    circle(center: unknown, r: unknown, options: Style & { fill?: unknown } = {}) {
      const at = "plot.circle(center, r, { color, fill })";
      const opts = { ...bag<typeof options>(options) };
      const size2 = (value: unknown, where: string): number => {
        if (typeof value !== "number") fail(where, `r must be a number, got ${show(value)}`, "For example plot.circle([0, 0], 1).");
        return value;
      };
      let mid = vec2(center, at, "center");
      let radius = size2(r ?? 1, at);
      return add(
        {
          z: 1,
          visible: true,
          draw(g) {
            if (!defined(mid) || !Number.isFinite(radius)) return;
            const c = g.ctx;
            c.beginPath();
            c.ellipse(g.sx(mid[0]), g.sy(mid[1]), Math.abs(radius / (view.x1 - view.x0)) * width, Math.abs(radius / (view.y1 - view.y0)) * height, 0, 0, Math.PI * 2);
            if (opts.fill !== undefined && opts.fill !== false) {
              c.fillStyle = opts.fill === true ? g.css(opts.color ?? colors.blue, 0.18) : g.css(opts.fill);
              c.fill();
            }
            stroke(g, opts, colors.blue);
            c.stroke();
          },
        },
        {
          /** `set(center, r)`, `set(center)` or, with a number alone, `set(r)`. */
          set(...args: unknown[]) {
            const where = "circle.set(center, r)";
            const { pos, opts: o } = splitArgs(args);
            for (const value of pos) {
              if (typeof value === "number") radius = value;
              else if (value !== undefined) mid = vec2(value, where, "center");
            }
            restyle(opts, o, where);
            redraw();
            return this;
          },
        },
      );
    },

    /** Text at a point of the plot. `.set(text, position)` changes it. */
    label(textValue: unknown, position: unknown, options: { color?: unknown; align?: CanvasTextAlign; size?: number } = {}) {
      const at = "plot.label(text, [x, y], { color })";
      const opts = { ...bag<typeof options>(options) };
      // plot.label([1, 2], "minimum") is the same label.
      if (typeof position === "string" || typeof position === "number") [textValue, position] = [position, textValue];
      if (textValue === undefined || textValue === null || typeof textValue === "object") fail(at, `the text must be a string, got ${show(textValue)}`, 'For example plot.label("minimum", [1, -2]).');
      let s = String(textValue);
      let pos = vec2(position, at, "the position");
      return add(
        { z: 4, visible: true, draw: (g) => void (defined(pos) && text(g, s, g.sx(pos[0]), g.sy(pos[1]), opts.color ?? "var(--fg)", opts.align ?? "center", "middle", opts.size ?? 13)) },
        {
          /** `set(text, position)`, or just one of them: a string is the text, an array the position. */
          set(...args: unknown[]) {
            const where = "label.set(text, [x, y])";
            const { pos: given, opts: o } = splitArgs(args);
            for (const value of given) {
              if (typeof value === "string" || typeof value === "number") s = String(value);
              else if (value !== undefined && value !== null) pos = vec2(value, where, "the position");
            }
            restyle(opts, o, where);
            redraw();
            return this;
          },
          text(next: unknown) {
            s = String(next);
            redraw();
            return this;
          },
        },
      );
    },

    /**
     * The picture of a linear map: the grid as `M` moves it, the images of î
     * and ĵ, and the unit square's image (its area is |det M|). `.set(M)`
     * glides to another matrix; `{ animate: false }` jumps.
     */
    gridTransform(matrix: unknown, options: { animate?: boolean; color?: unknown; extent?: number; duration?: number; basis?: boolean } = {}) {
      const at = "plot.gridTransform([[a, b], [c, d]], { animate })";
      const opts = bag<typeof options>(options);
      const identity: Mat2 = [[1, 0], [0, 1]];
      let current: Mat2 = identity;
      let target = mat2(matrix, at);
      let stop: (() => void) | null = null;
      const spec = opts.color ?? colors.blue;
      const glide = (to: Mat2, animate: boolean, seconds: number) => {
        stop?.();
        stop = null;
        target = to;
        if (!animate || seconds <= 0 || !mayAnimate()) {
          current = to;
          redraw();
          return;
        }
        const from = current;
        let t = 0;
        const step = (_now: number, dt: number) => {
          t += dt / seconds;
          const k = ease(t);
          current = from.map((row, r) => row.map((x, col) => x + (to[r]![col]! - x) * k)) as Mat2;
          if (t >= 1) {
            current = to;
            animations.delete(step);
            stop = null;
          }
        };
        animations.add(step);
        stop = () => void animations.delete(step);
        redraw();
      };
      const handle = add(
        {
          z: 0,
          visible: true,
          draw(g) {
            const m = current;
            if (!m.every(defined)) return;
            const map = (p: Vec2): Vec2 => [m[0][0] * p[0] + m[0][1] * p[1], m[1][0] * p[0] + m[1][1] * p[1]];
            const n = Math.min(60, Math.max(2, Math.round(opts.extent ?? Math.ceil(Math.max(Math.abs(xr[0]), Math.abs(xr[1]), 4) * 1.5))));
            const c = g.ctx;
            c.lineWidth = 1;
            c.strokeStyle = g.css(spec, 0.6);
            c.beginPath();
            for (let k = -n; k <= n; k++) {
              for (const [a, b] of [[[k, -n], [k, n]], [[-n, k], [n, k]]] as Array<[Vec2, Vec2]>) {
                const p = map(a);
                const q = map(b);
                c.moveTo(g.sx(p[0]), g.sy(p[1]));
                c.lineTo(g.sx(q[0]), g.sy(q[1]));
              }
            }
            c.stroke();
            if (opts.basis === false) return;
            const i = map([1, 0]);
            const j = map([0, 1]);
            c.fillStyle = g.css(colors.gold, 0.22);
            c.beginPath();
            for (const [k, p] of [[0, [0, 0]], [1, i], [2, [i[0] + j[0], i[1] + j[1]]], [3, j]] as Array<[number, Vec2]>) {
              if (k) c.lineTo(g.sx(p[0]), g.sy(p[1]));
              else c.moveTo(g.sx(p[0]), g.sy(p[1]));
            }
            c.closePath();
            c.fill();
            for (const [p, name, colour] of [[i, "î", colors.green], [j, "ĵ", colors.red]] as Array<[Vec2, string, string]>) {
              arrowHead(g, [0, 0], p, colour, 2.75);
              const length = Math.hypot(g.sx(p[0]) - g.sx(0), g.sy(p[1]) - g.sy(0)) || 1;
              text(g, name, g.sx(p[0]) + ((g.sx(p[0]) - g.sx(0)) / length) * 13, g.sy(p[1]) + ((g.sy(p[1]) - g.sy(0)) / length) * 13, colour);
            }
          },
        },
        {
          /** The matrix it is showing or gliding to. */
          get matrix(): number[][] {
            return target.map((row) => [...row]);
          },
          set(next: unknown, given?: unknown) {
            const o = bag<{ animate?: boolean; duration?: number }>(given);
            glide(mat2(next, "gridTransform.set(M, { animate })"), o.animate !== false, typeof o.duration === "number" ? o.duration : (opts.duration ?? 0.9));
            return this;
          },
        },
        () => stop?.(),
      );
      glide(target, opts.animate !== false, opts.duration ?? 0.9);
      return handle;
    },

    /**
     * A complex map `z => w` on `[re, im]` pairs. `mode: "color"` (the
     * default) colours each point z by w: hue is the argument of w, and the
     * shading repeats each time |w| doubles. `mode: "grid"` draws where a
     * grid of the square `x`, `y` lands (lines of constant Re in blue, of
     * constant Im in orange); `morph` from 0 to 1 slides it from the grid
     * itself to its image. `.set(f)` replaces the map, `.morph(t)` slides.
     */
    complexMap(f: unknown, options: { mode?: unknown; x?: unknown; y?: unknown; lines?: number; morph?: number; steps?: number; opacity?: number } = {}) {
      const at = 'plot.complexMap(z => w, { mode: "color" | "grid" })';
      const opts = bag<typeof options>(options);
      let func = checkFn(f, at, "z => viz.complex.mul(z, z)");
      let mode = opts.mode ?? "color";
      if (mode === "colour" || mode === "domain") mode = "color";
      if (mode !== "color" && mode !== "grid") {
        warn(at, `mode must be "color" or "grid", got ${show(opts.mode)}`, 'Use mode: "color" for a domain colouring or mode: "grid" for the image of a grid.');
        mode = "color";
      }
      const said = once(at);
      const evaluate = (z: Vec2) => {
        const w = func(z as unknown as number);
        if (w !== null && w !== undefined && typeof w !== "number" && !Array.isArray(w) && !(typeof w === "object" && "re" in w)) {
          said(`the map must return a complex number [re, im], but at z = ${fmt(z)} it returned ${show(w)}`, "Build the result with viz.complex, for example z => viz.complex.exp(z).");
          return null;
        }
        return complexResult(w);
      };
      if (mode === "color") {
        const buffer = document.createElement("canvas");
        const bctx = buffer.getContext("2d");
        let key = "";
        let version = 0;
        return add(
          {
            z: -1,
            visible: true,
            draw(g) {
              if (!bctx) return;
              // One sample for every two pixels, drawn smoothed; recomputed only when the view or the map changes.
              const cols = Math.max(2, Math.ceil(width / 2));
              const rows = Math.max(2, Math.ceil(height / 2));
              const now = `${version}|${cols}|${rows}|${view.x0}|${view.x1}|${view.y0}|${view.y1}|${document.documentElement.classList.contains("dark")}`;
              if (now !== key) {
                key = now;
                buffer.width = cols;
                buffer.height = rows;
                const image = bctx.createImageData(cols, rows);
                const dark = document.documentElement.classList.contains("dark");
                for (let j = 0; j < rows; j++) {
                  const y = view.y1 - ((j + 0.5) / rows) * (view.y1 - view.y0);
                  for (let i = 0; i < cols; i++) {
                    const x = view.x0 + ((i + 0.5) / cols) * (view.x1 - view.x0);
                    const w = evaluate([x, y]);
                    domainColor(w ? w[0] : NaN, w ? w[1] : NaN, image.data, (j * cols + i) * 4, dark);
                  }
                }
                bctx.putImageData(image, 0, 0);
              }
              g.ctx.globalAlpha = opts.opacity ?? 0.9;
              g.ctx.imageSmoothingEnabled = true;
              g.ctx.drawImage(buffer, 0, 0, width, height);
            },
          },
          {
            set(next: unknown) {
              func = checkFn(next, "complexMap.set(f)", "z => viz.complex.mul(z, z)");
              version++;
              redraw();
              return this;
            },
            morph() {
              warn("complexMap.morph(t)", "only a grid map can morph", 'Make it with plot.complexMap(f, { mode: "grid" }).');
              return this;
            },
          },
        );
      }
      const gx = checkRange(opts.x, at, "x", [-2, 2]);
      const gy = checkRange(opts.y, at, "y", [-2, 2]);
      const count = Math.min(81, Math.max(2, Math.round(opts.lines ?? 17)));
      const steps = Math.min(600, Math.max(8, Math.round(opts.steps ?? 120)));
      const amount = (t: unknown, fallback: number) => (typeof t === "number" && Number.isFinite(t) ? Math.min(1, Math.max(0, t)) : fallback);
      let morph = amount(opts.morph, 1);
      return add(
        {
          z: 0,
          visible: true,
          draw(g) {
            const image = (z: Vec2): Vec2 | null => {
              if (morph === 0) return z;
              const w = evaluate(z);
              return w ? [z[0] + (w[0] - z[0]) * morph, z[1] + (w[1] - z[1]) * morph] : null;
            };
            for (const vertical of [true, false]) {
              stroke(g, { color: vertical ? colors.blue : colors.orange, width: 1.4, opacity: 0.9 }, colors.blue);
              for (let k = 0; k < count; k++) {
                const fixedAt = k / (count - 1);
                const pts: Array<Vec2 | null> = [];
                for (let i = 0; i <= steps; i++) {
                  const t = i / steps;
                  const z: Vec2 = vertical ? [gx[0] + (gx[1] - gx[0]) * fixedAt, gy[0] + (gy[1] - gy[0]) * t] : [gx[0] + (gx[1] - gx[0]) * t, gy[0] + (gy[1] - gy[0]) * fixedAt];
                  pts.push(image(z));
                }
                path(g, pts);
              }
            }
          },
        },
        {
          set(next: unknown) {
            func = checkFn(next, "complexMap.set(f)", "z => viz.complex.mul(z, z)");
            redraw();
            return this;
          },
          /** 0 is the grid itself, 1 its image, anything between a blend of the two. */
          morph(t: unknown) {
            morph = amount(t, morph);
            redraw();
            return this;
          },
        },
      );
    },

    /**
     * Calls `fn(t, dt)` before every frame and draws the plot again. Returns
     * a function that stops it. When the person has asked for less motion it
     * runs once, unless a button of theirs started it.
     */
    animate(f: unknown) {
      const run = checkFn(f, "plot.animate((t, dt) => …)", "(t) => p.set([Math.cos(t), Math.sin(t)])") as (t: number, dt: number) => void;
      if (!mayAnimate()) {
        guarded(() => run(0, 0));
        redraw();
        return () => {};
      }
      let t = 0;
      const step = (_now: number, dt: number) => {
        t += dt;
        run(t, dt);
      };
      animations.add(step);
      redraw();
      return () => void animations.delete(step);
    },

    /** Removes one thing a plot method returned. */
    remove(target: unknown) {
      if (target === undefined || target === null) return api;
      if (typeof (target as { remove?: unknown }).remove !== "function") fail("plot.remove(handle)", `expected something a plot method returned, got ${show(target)}`, "Keep what plot.fn(…) returns and pass that, or call its own .remove().");
      (target as { remove(): void }).remove();
      return api;
    },

    /** Removes everything but the axes and the grid. */
    clear() {
      layers.length = 0;
      animations.clear();
      for (const handle of [...dragHandles]) dragHandles.delete(handle);
      handles.replaceChildren();
      redraw();
      return api;
    },
  };
  return api;
}
