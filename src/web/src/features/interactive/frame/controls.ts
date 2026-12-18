import { afterSetup, announceSoon, controlsPanel, h } from "./dom";
import { fail, fmt, show } from "./math";

/**
 * The controls a figure asks for: native inputs with visible labels, laid out
 * in one panel under the figure. Each onChange also runs once when the figure
 * is set up, so what is drawn always starts from what the controls say.
 */

let ids = 0;
const nextId = (kind: string) => `viz-${kind}-${++ids}`;

function label(value: unknown, call: string): string {
  if (typeof value !== "string" || !value.trim()) fail(call, `the label must be a short piece of text, got ${show(value)}`, 'The label comes first, for example viz.slider("k", { min: 0, max: 2 }, k => draw(k)).');
  return value.trim();
}

function callback<T>(value: unknown, call: string): ((v: T) => void) | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "function") fail(call, `onChange must be a function, got ${show(value)}`, "Pass a function that redraws from the new value, or leave it out and read .value later.");
  return value as (v: T) => void;
}

function decimals(step: number): number {
  const s = String(step);
  const e = /e-(\d+)$/.exec(s);
  if (e) return Math.min(8, Number(e[1]));
  return Math.min(8, s.includes(".") ? s.split(".")[1]!.length : 0);
}

export type SliderOptions = { min?: number; max?: number; step?: number; value?: number; unit?: string };

export function slider(labelText: unknown, options: SliderOptions = {}, onChange?: unknown) {
  const call = "viz.slider(label, { min, max, step, value }, onChange)";
  const name = label(labelText, call);
  if (typeof options === "function" && onChange === undefined) fail(call, "the second argument must be the options", 'For example viz.slider("k", { min: 0, max: 2, value: 1 }, k => draw(k)).');
  if (!options || typeof options !== "object") fail(call, `the options must be an object, got ${show(options)}`, "For example { min: 0, max: 2, step: 0.1, value: 1 }.");
  const min = options.min ?? 0;
  const max = options.max ?? 1;
  if (![min, max].every(Number.isFinite) || min >= max) fail(call, `min and max must be numbers with min < max, got min ${show(options.min)} and max ${show(options.max)}`, "For example { min: -2, max: 2 }.");
  const step = options.step ?? (max - min) / 100;
  if (!(step > 0) || !Number.isFinite(step)) fail(call, `step must be a positive number, got ${show(options.step)}`, "For example step: 0.1.");
  const start = options.value ?? min;
  if (!Number.isFinite(start)) fail(call, `value must be a number, got ${show(options.value)}`, "Give a starting value between min and max.");
  const fn = callback<number>(onChange, call);
  const digits = Math.max(decimals(step), decimals(min));
  const unit = typeof options.unit === "string" ? options.unit : "";
  const id = nextId("slider");
  const input = h("input", { type: "range", id, min, max, step, value: Math.min(max, Math.max(min, start)) });
  const output = h("output", { for: id, class: "viz-value" });
  const show2 = () => {
    const text = `${fmt(input.valueAsNumber, digits)}${unit}`;
    output.textContent = text;
    input.setAttribute("aria-valuetext", text);
  };
  show2();
  input.addEventListener("input", () => {
    show2();
    fn?.(input.valueAsNumber);
  });
  controlsPanel().append(h("div", { class: "viz-field" }, h("label", { for: id, class: "viz-label" }, name), input, output));
  if (fn) afterSetup(() => fn(input.valueAsNumber));
  return {
    el: input,
    get value() {
      return input.valueAsNumber;
    },
    set value(v: number) {
      this.set(v);
    },
    /** Moves the slider without calling onChange. */
    set(v: number) {
      if (!Number.isFinite(v)) fail("slider.set(value)", `the value must be a number, got ${show(v)}`, "Pass a number between min and max.");
      input.value = String(v);
      show2();
    },
  };
}

export function toggle(labelText: unknown, value?: unknown, onChange?: unknown) {
  const call = "viz.toggle(label, value, onChange)";
  const name = label(labelText, call);
  // viz.toggle("Show grid", on => …) reads naturally too.
  if (typeof value === "function" && onChange === undefined) [value, onChange] = [false, value];
  const fn = callback<boolean>(onChange, call);
  const id = nextId("toggle");
  const input = h("input", { type: "checkbox", id, checked: Boolean(value) });
  input.checked = Boolean(value);
  input.addEventListener("change", () => fn?.(input.checked));
  controlsPanel().append(h("div", { class: "viz-field viz-check" }, input, h("label", { for: id }, name)));
  if (fn) afterSetup(() => fn(input.checked));
  return {
    el: input,
    get value() {
      return input.checked;
    },
    set value(v: boolean) {
      input.checked = Boolean(v);
    },
    set(v: boolean) {
      input.checked = Boolean(v);
    },
  };
}

type Choice = { label: string; value: unknown };

export function select(labelText: unknown, options: unknown, onChange?: unknown, initial?: unknown) {
  const call = "viz.select(label, options, onChange)";
  const name = label(labelText, call);
  const raw = Array.isArray(options) ? options : options && typeof options === "object" && Array.isArray((options as { options?: unknown }).options) ? (options as { options: unknown[] }).options : null;
  if (!raw || raw.length === 0) fail(call, `options must be a list with at least one choice, got ${show(options)}`, 'For example viz.select("Map", ["z²", "1/z", "exp z"], name => draw(name)).');
  const choices: Choice[] = raw.map((o) => (o && typeof o === "object" && "label" in o ? { label: String((o as Choice).label), value: "value" in o ? (o as Choice).value : (o as Choice).label } : { label: String(o), value: o }));
  const first = initial ?? (!Array.isArray(options) ? (options as { value?: unknown }).value : undefined);
  const fn = callback<unknown>(onChange, call);
  const id = nextId("select");
  const el = h("select", { id });
  choices.forEach((choice, i) => el.append(h("option", { value: i }, choice.label)));
  const at = choices.findIndex((choice) => choice.value === first || choice.label === first);
  el.selectedIndex = at < 0 ? 0 : at;
  const current = () => choices[el.selectedIndex]!.value;
  el.addEventListener("change", () => fn?.(current()));
  controlsPanel().append(h("div", { class: "viz-field" }, h("label", { for: id, class: "viz-label" }, name), el));
  if (fn) afterSetup(() => fn(current()));
  return {
    el,
    get value() {
      return current();
    },
    set value(v: unknown) {
      this.set(v);
    },
    set(v: unknown) {
      const i = choices.findIndex((choice) => choice.value === v || choice.label === v);
      if (i < 0) fail("select.set(value)", `${show(v)} isn't one of the choices`, `Use one of: ${choices.map((choice) => choice.label).join(", ")}.`);
      el.selectedIndex = i;
    },
  };
}

export function button(labelText: unknown, onClick?: unknown) {
  const call = "viz.button(label, onClick)";
  const name = label(labelText, call);
  if (typeof onClick !== "function") fail(call, `onClick must be a function, got ${show(onClick)}`, 'For example viz.button("Reset", () => reset()).');
  const el = h("button", { type: "button" }, name);
  el.addEventListener("click", () => (onClick as () => void)());
  controlsPanel().append(el);
  return {
    el,
    /** Changes what the button says ("Play" to "Pause"). */
    label(text: string) {
      el.textContent = String(text);
    },
  };
}

export function readout(labelText: unknown, initial?: unknown) {
  const name = label(labelText, "viz.readout(label)");
  const value = h("output", { class: "viz-value", "aria-live": "off" });
  const text = (v: unknown) => (typeof v === "number" || Array.isArray(v) ? fmt(v) : v === undefined || v === null ? "" : String(v));
  value.textContent = text(initial);
  const key = {};
  controlsPanel().append(h("div", { class: "viz-field viz-readout" }, h("span", { class: "viz-label" }, name), value));
  return {
    el: value,
    /** Shows a value: text as it is, a number or a vector through viz.fmt. */
    set(v: unknown) {
      const next = text(v);
      if (next === value.textContent) return;
      value.textContent = next;
      announceSoon(key, () => `${name} ${value.textContent}`);
    },
  };
}

export function matrixInput(labelText: unknown, initial: unknown, onChange?: unknown, options: { step?: number } = {}) {
  const call = "viz.matrixInput(label, [[a, b], [c, d]], onChange)";
  const name = label(labelText, call);
  const ok = Array.isArray(initial) && initial.length >= 1 && initial.length <= 4 && initial.every((row) => Array.isArray(row) && row.length === (initial[0] as unknown[]).length && row.length >= 1 && row.length <= 4 && row.every((x) => typeof x === "number" && Number.isFinite(x)));
  if (!ok) fail(call, `the matrix must be rows of numbers, at most 4×4, got ${show(initial)}`, "For example [[2, 1], [1, 3]].");
  const start = initial as number[][];
  const fn = callback<number[][]>(onChange, call);
  const step = options?.step && options.step > 0 ? options.step : 0.1;
  const legend = nextId("matrix");
  const group = h("div", { class: "viz-field viz-matrix", role: "group", "aria-labelledby": legend }, h("span", { class: "viz-label", id: legend }, name));
  const grid = h("div", { class: "viz-matrix-grid", style: `grid-template-columns: repeat(${start[0]!.length}, auto)` });
  const inputs = start.map((row, r) =>
    row.map((x, col) => {
      const input = h("input", { type: "number", step, value: x, "aria-label": `${name}, row ${r + 1}, column ${col + 1}`, inputmode: "decimal" });
      grid.append(input);
      return input;
    }),
  );
  // A cell being typed in ("-", "1.") isn't a number yet: the last full matrix stands until it is.
  let last = start.map((row) => [...row]);
  const read = () => {
    const next = inputs.map((row) => row.map((input) => input.valueAsNumber));
    if (next.every((row) => row.every(Number.isFinite))) last = next;
    return last.map((row) => [...row]);
  };
  grid.addEventListener("input", () => {
    const before = last;
    const now = read();
    if (last !== before) fn?.(now);
  });
  group.append(grid);
  controlsPanel().append(group);
  if (fn) afterSetup(() => fn(read()));
  return {
    el: group,
    get value() {
      return read();
    },
    set value(m: number[][]) {
      this.set(m);
    },
    /** Fills the cells without calling onChange. */
    set(m: number[][]) {
      const fits = Array.isArray(m) && m.length === inputs.length && m.every((row, r) => Array.isArray(row) && row.length === inputs[r]!.length && row.every((x) => typeof x === "number" && Number.isFinite(x)));
      if (!fits) fail("matrixInput.set(matrix)", `the matrix must be ${inputs.length}×${inputs[0]!.length} rows of numbers, got ${show(m)}`, "Keep the size it was made with.");
      m.forEach((row, r) => row.forEach((x, col) => (inputs[r]![col]!.value = String(x))));
      last = m.map((row) => [...row]);
    },
  };
}
