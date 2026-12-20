import { afterSetup, announceSoon, controlsPanel, h } from "./dom";
import { fail, fmt, isOptions, show } from "./math";
import { warn } from "./problems";

/**
 * The controls a figure asks for, drawn like the app's own (frame.css): a
 * slider with its value beside its name, a switch, a segmented choice or a
 * menu, buttons, a matrix to type into, and readouts. They sit in one panel
 * under the figure: readouts first, then the things to change, then the
 * buttons, whatever order the script made them in.
 *
 * Arguments are read by what they are (the text is the label, the function is
 * the callback, the object is the options), so a call written in another
 * order, or with its options left out, still makes the control. What can't be
 * used is reported and replaced with something sensible; a control is never
 * the reason a figure doesn't run. Each onChange also runs once when the
 * figure is set up, so what is drawn always starts from what the controls say.
 */

let ids = 0;
const nextId = (kind: string) => `viz-${kind}-${++ids}`;

/**
 * Puts a field in the panel with its own kind: matrices, then sliders, then
 * choices, then switches, each kind in the order the script made them. Like
 * things line up in the grid, and the tab order is the order on screen.
 * Switches share one row under the rest, side by side: each is a line of
 * text, and a grid cell apiece would leave them stranded among taller fields.
 */
const RANK = ["viz-matrix", "viz-slider", "viz-choice", "viz-toggles"];
function place(field: HTMLElement): void {
  const fields = controlsPanel("fields");
  if (field.classList.contains("viz-toggle")) {
    const row = fields.querySelector(":scope > .viz-toggles") ?? fields.appendChild(h("div", { class: "viz-toggles" }));
    row.append(field);
    return;
  }
  const rank = (el: Element) => RANK.findIndex((name) => el.classList.contains(name));
  const mine = rank(field);
  fields.insertBefore(field, [...fields.children].find((other) => rank(other) > mine) ?? null);
}

type Read = { text?: string; fn?: (...args: never[]) => unknown; options: Record<string, unknown>; list?: unknown[]; numbers: number[]; flags: boolean[]; rest: unknown[] };

/** A call's arguments, sorted by kind. */
function read(args: unknown[]): Read {
  const out: Read = { options: {}, numbers: [], flags: [], rest: [] };
  for (const arg of args) {
    if (arg === undefined || arg === null) continue;
    if (typeof arg === "function") out.fn ??= arg as Read["fn"];
    else if (typeof arg === "string") out.text === undefined ? (out.text = arg) : out.rest.push(arg);
    else if (typeof arg === "number") out.numbers.push(arg);
    else if (typeof arg === "boolean") out.flags.push(arg);
    else if (Array.isArray(arg)) out.list === undefined ? (out.list = arg) : out.rest.push(arg);
    else if (isOptions(arg)) out.options = { ...arg, ...out.options };
    else out.rest.push(arg);
  }
  const o = out.options;
  if (out.text === undefined && (typeof o.label === "string" || typeof o.label === "number")) out.text = String(o.label);
  for (const key of ["onChange", "onInput", "onClick", "onchange", "oninput", "onclick", "change", "callback"]) {
    if (!out.fn && typeof o[key] === "function") out.fn = o[key] as Read["fn"];
  }
  return out;
}

function named(text: string | undefined, call: string, example: string, fallback: string): string {
  if (text !== undefined && text.trim()) return text.trim();
  warn(call, "it has no label", `The label comes first, for example ${example}.`);
  return fallback;
}

const finite = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

function decimals(x: number): number {
  const s = String(x);
  const e = /e-(\d+)$/.exec(s);
  if (e) return Number(e[1]);
  return s.includes(".") ? s.split(".")[1]!.length : 0;
}

export function slider(...args: unknown[]) {
  const call = "viz.slider(label, { min, max, step, value }, onChange)";
  const given = read(args);
  const name = named(given.text, call, 'viz.slider("k", { min: 0, max: 2, value: 1 }, k => draw(k))', "Value");
  const o = given.options;
  // viz.slider("k", 0, 2, 1, fn) says the same thing without the braces.
  let min: unknown = o.min ?? given.numbers[0];
  let max: unknown = o.max ?? given.numbers[1];
  const start: unknown = o.value ?? o.initial ?? o.default ?? given.numbers[2];
  if (finite(min) && finite(max) && min > max) [min, max] = [max, min];
  if (!finite(min) || !finite(max) || min === max) {
    if (min !== undefined || max !== undefined) warn(call, `min and max must be two different numbers, got min ${show(min)} and max ${show(max)}`, "For example { min: -2, max: 2 }.");
    min = finite(min) ? min : 0;
    max = (min as number) + 1;
  }
  const lo = min as number;
  const hi = max as number;
  let step: number | null = null;
  if (o.step !== undefined && o.step !== "any") {
    if (finite(o.step) && o.step > 0 && o.step <= hi - lo) step = o.step;
    else warn(call, `step must be a positive number no larger than max − min, got ${show(o.step)}`, "For example step: 0.1, or leave it out for a smooth slider.");
  }
  if (start !== undefined && !finite(start)) warn(call, `value must be a number, got ${show(start)}`, "Give a starting value between min and max.");
  // With a step, the digits it has; without one, about three figures of the range.
  const digits = step !== null ? Math.max(Math.min(decimals(step), Math.max(0, 1 - Math.floor(Math.log10(step)))), Math.min(2, decimals(lo))) : Math.min(4, Math.max(0, 2 - Math.floor(Math.log10(hi - lo))));
  const unit = typeof o.unit === "string" ? o.unit : "";
  // Always the same number of decimals (1.20, then 1.25), with a typographic minus and no "−0".
  const text = (v: number) => {
    const s = v.toFixed(digits);
    return `${/^-0(\.0*)?$/.test(s) ? s.slice(1) : s.replace(/^-/, "−")}${unit}`;
  };
  const fit = (v: number) => {
    const inside = Math.min(hi, Math.max(lo, v));
    return step === null ? inside : Math.min(hi, Number((lo + Math.round((inside - lo) / step) * step).toFixed(10)));
  };
  const id = nextId("slider");
  const input = h("input", { type: "range", class: "viz-range", id, min: lo, max: hi, step: step ?? "any" });
  const output = h("output", { for: id, class: "viz-value" });
  // As wide as its widest value, so nothing beside it shifts while it moves.
  output.style.minWidth = `${Math.max(text(lo).length, text(hi).length)}ch`;
  let value = fit(finite(start) ? start : lo);
  const paint = () => {
    input.value = String(value);
    output.textContent = text(value);
    input.setAttribute("aria-valuetext", text(value));
    input.style.setProperty("--viz-fill", `${((value - lo) / (hi - lo)) * 100}%`);
  };
  paint();
  const fn = given.fn as ((v: number) => void) | undefined;
  const move = (next: number) => {
    const v = fit(next);
    if (v === value) return paint();
    value = v;
    paint();
    fn?.(value);
  };
  input.addEventListener("input", () => move(input.valueAsNumber));
  // The same keys whatever the step: arrows one notch, with Shift or Page ten, Home and End the ends.
  input.addEventListener("keydown", (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const notch = step ?? (hi - lo) / 100;
    const by: Record<string, number> = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -10, PageUp: 10 };
    const target = event.key === "Home" ? lo : event.key === "End" ? hi : event.key in by ? value + by[event.key]! * notch * (event.shiftKey ? 10 : 1) : null;
    if (target === null) return;
    event.preventDefault();
    move(target);
  });
  place(h("div", { class: "viz-field viz-slider" }, h("div", { class: "viz-head" }, h("label", { for: id, class: "viz-label" }, name), output), input));
  if (fn) afterSetup(() => fn(value));
  return {
    el: input,
    min: lo,
    max: hi,
    get value() {
      return value;
    },
    set value(v: number) {
      this.set(v);
    },
    /** Moves the slider without calling onChange. A value that isn't a number leaves it where it is. */
    set(v: unknown) {
      if (finite(v)) value = fit(v);
      paint();
      return this;
    },
  };
}

export function toggle(...args: unknown[]) {
  const call = "viz.toggle(label, on, onChange)";
  const given = read(args);
  const name = named(given.text, call, 'viz.toggle("Show grid", true, on => grid.show(on))', "Show");
  const start = given.flags[0] ?? Boolean(given.options.value ?? given.options.checked ?? given.options.on ?? false);
  const fn = given.fn as ((on: boolean) => void) | undefined;
  const id = nextId("toggle");
  const input = h("input", { type: "checkbox", role: "switch", class: "viz-switch", id });
  input.checked = start;
  input.addEventListener("change", () => fn?.(input.checked));
  place(h("div", { class: "viz-field viz-toggle" }, input, h("label", { for: id }, name)));
  if (fn) afterSetup(() => fn(input.checked));
  return {
    el: input,
    get value() {
      return input.checked;
    },
    set value(v: boolean) {
      input.checked = Boolean(v);
    },
    /** Flips the switch without calling onChange. */
    set(v: unknown) {
      input.checked = Boolean(v);
      return this;
    },
  };
}

type Choice = { label: string; value: unknown };

export function select(...args: unknown[]) {
  const call = "viz.select(label, options, onChange)";
  const given = read(args);
  const name = named(given.text, call, 'viz.select("Map", ["z²", "1/z", "exp z"], name => draw(name))', "Choose");
  const o = given.options;
  const raw = given.list ?? (Array.isArray(o.options) ? o.options : Array.isArray(o.choices) ? o.choices : null);
  if (!raw || raw.length === 0) fail(call, `options must be a list with at least one choice, got ${show(args[1])}`, 'For example viz.select("Map", ["z²", "1/z", "exp z"], name => draw(name)).');
  const choices: Choice[] = raw.map((c) => (c && typeof c === "object" && "label" in c ? { label: String((c as Choice).label), value: "value" in c ? (c as Choice).value : (c as Choice).label } : { label: String(c), value: c }));
  // The choice to start on: a fourth argument, or `value` in the options; the first otherwise.
  const first = given.rest[0] ?? given.numbers[0] ?? o.value ?? o.initial;
  const find = (v: unknown) => choices.findIndex((choice) => choice.value === v || choice.label === v);
  let at = Math.max(0, find(first));
  const fn = given.fn as ((v: unknown) => void) | undefined;
  const id = nextId("select");
  const pick = (i: number, tell: boolean) => {
    at = i;
    if (tell) fn?.(choices[at]!.value);
  };
  let el: HTMLElement;
  let show2: () => void;
  // A few short choices are all on show, one press each; more, or longer ones, go in a menu.
  const few = choices.length <= 4 && choices.reduce((n, choice) => n + choice.label.length, 0) <= 28;
  const caption = h(few ? "span" : "label", { class: "viz-label", id: `${id}-name`, ...(few ? {} : { for: id }) }, name);
  if (few) {
    const radios = choices.map((_choice, i) => {
      const radio = h("input", { type: "radio", name: id, value: i });
      radio.addEventListener("change", () => radio.checked && pick(i, true));
      return radio;
    });
    el = h("div", { class: "viz-segments", role: "radiogroup", "aria-labelledby": `${id}-name`, id }, ...choices.map((choice, i) => h("label", { class: "viz-segment" }, radios[i]!, h("span", {}, choice.label))));
    show2 = () => radios.forEach((radio, i) => (radio.checked = i === at));
  } else {
    const menu = h("select", { id });
    choices.forEach((choice, i) => menu.append(h("option", { value: i }, choice.label)));
    menu.addEventListener("change", () => pick(menu.selectedIndex, true));
    el = h("span", { class: "viz-menu" }, menu);
    show2 = () => (menu.selectedIndex = at);
  }
  show2();
  place(h("div", { class: "viz-field viz-choice" }, caption, el));
  if (fn) afterSetup(() => fn(choices[at]!.value));
  return {
    el,
    get value() {
      return choices[at]!.value;
    },
    set value(v: unknown) {
      this.set(v);
    },
    /** Picks a choice, by its value or its label, without calling onChange. One that isn't there changes nothing. */
    set(v: unknown) {
      const i = find(v);
      if (i < 0) warn("select.set(value)", `${show(v)} isn't one of the choices`, `Use one of: ${choices.map((choice) => choice.label).join(", ")}.`);
      else pick(i, false);
      show2();
      return this;
    },
  };
}

export function button(...args: unknown[]) {
  const call = "viz.button(label, onClick)";
  const given = read(args);
  const name = named(given.text, call, 'viz.button("Reset", () => reset())', "Run");
  const el = h("button", { type: "button", class: given.options.primary === true ? "primary" : undefined }, name);
  const fn = given.fn as (() => void) | undefined;
  if (fn) el.addEventListener("click", () => fn());
  controlsPanel("actions").append(el);
  const says = (text: unknown) => void (el.textContent = String(text));
  return {
    el,
    /** Changes what the button says ("Play" to "Pause"). */
    label(text: unknown) {
      says(text);
      return this;
    },
    set(text: unknown) {
      says(text);
      return this;
    },
  };
}

export function readout(...args: unknown[]) {
  const [labelText, initial] = args;
  const name = named(typeof labelText === "string" || typeof labelText === "number" ? String(labelText) : undefined, "viz.readout(label)", 'const det = viz.readout("det A")', "Value");
  const value = h("output", { class: "viz-value", "aria-live": "off" });
  const text = (v: unknown, digits?: unknown) => (typeof v === "number" || Array.isArray(v) || ArrayBuffer.isView(v) ? fmt(Array.isArray(v) || typeof v === "number" ? v : Array.from(v as unknown as ArrayLike<number>), finite(digits) ? digits : undefined) : v === undefined || v === null ? "" : typeof v === "object" ? show(v) : String(v));
  value.textContent = text(initial);
  const key = {};
  controlsPanel("readouts").append(h("div", { class: "viz-readout" }, h("span", { class: "viz-label" }, name), value));
  return {
    el: value,
    /** Shows a value: text as it is, a number or a vector through viz.fmt (with `digits` decimals if given). */
    set(v: unknown, digits?: unknown) {
      const next = text(v, digits);
      if (next === value.textContent) return this;
      value.textContent = next;
      announceSoon(key, () => `${name} ${value.textContent}`);
      return this;
    },
  };
}

export function matrixInput(...args: unknown[]) {
  const call = "viz.matrixInput(label, [[a, b], [c, d]], onChange)";
  const given = read(args);
  const name = named(given.text, call, 'viz.matrixInput("A", [[2, 1], [1, 3]], A => draw(A))', "Matrix");
  const initial = given.list ?? given.options.value;
  const ok = Array.isArray(initial) && initial.length >= 1 && initial.length <= 4 && initial.every((row) => Array.isArray(row) && row.length === (initial[0] as unknown[]).length && row.length >= 1 && row.length <= 4 && row.every(finite));
  if (!ok) fail(call, `the matrix must be rows of numbers, at most 4×4, got ${show(initial)}`, "For example [[2, 1], [1, 3]].");
  const start = initial as number[][];
  const fn = given.fn as ((m: number[][]) => void) | undefined;
  const step = finite(given.options.step) && given.options.step > 0 ? given.options.step : 0.1;
  const legend = nextId("matrix");
  const grid = h("div", { class: "viz-matrix-grid", style: `grid-template-columns: repeat(${start[0]!.length}, auto)` });
  const inputs = start.map((row, r) =>
    row.map((x, col) => {
      const input = h("input", { type: "number", step, value: x, "aria-label": `${name}, row ${r + 1}, column ${col + 1}`, inputmode: "decimal" });
      // Typing replaces the entry, which is nearly always what editing one number of a matrix means.
      input.addEventListener("focus", () => input.select());
      grid.append(input);
      return input;
    }),
  );
  // A cell being typed in ("-", "1.") isn't a number yet: the last full matrix stands until it is.
  let last = start.map((row) => [...row]);
  const current = () => {
    const next = inputs.map((row) => row.map((input) => input.valueAsNumber));
    if (next.every((row) => row.every(Number.isFinite))) last = next;
    return last.map((row) => [...row]);
  };
  grid.addEventListener("input", () => {
    const before = last;
    const now = current();
    if (last !== before) fn?.(now);
  });
  const group = h("div", { class: "viz-field viz-matrix", role: "group", "aria-labelledby": legend, "data-wide": start[0]!.length > 3 }, h("span", { class: "viz-label", id: legend }, name), grid);
  place(group);
  if (fn) afterSetup(() => fn(current()));
  return {
    el: group,
    get value() {
      return current();
    },
    set value(m: number[][]) {
      this.set(m);
    },
    /** Fills the cells without calling onChange. A matrix of another size changes nothing. */
    set(m: unknown) {
      const fits = Array.isArray(m) && m.length === inputs.length && m.every((row, r) => Array.isArray(row) && row.length === inputs[r]!.length && row.every(finite));
      if (!fits) {
        warn("matrixInput.set(matrix)", `the matrix must be ${inputs.length}×${inputs[0]!.length} rows of numbers, got ${show(m)}`, "Keep the size it was made with.");
        return this;
      }
      (m as number[][]).forEach((row, r) => row.forEach((x, col) => (inputs[r]![col]!.value = String(x))));
      last = (m as number[][]).map((row) => [...row]);
      return this;
    },
  };
}
