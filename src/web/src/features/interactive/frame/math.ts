/**
 * The arithmetic behind `viz`: argument checks whose errors say how to fix the
 * call, complex numbers (`viz.complex`), small-matrix linear algebra
 * (`viz.la`) and number formatting. Nothing here touches the page, so it is
 * tested on its own.
 */

export type Vec3 = [number, number, number];
export type Vec2 = [number, number];
export type Mat3 = [Vec3, Vec3, Vec3];
export type Mat2 = [Vec2, Vec2];
export type Complex = [number, number];

/** How a bad value reads in an error message. */
export function show(value: unknown): string {
  if (typeof value === "function") return "a function";
  if (typeof value === "string") return JSON.stringify(value.length > 40 ? `${value.slice(0, 40)}…` : value);
  if (typeof value === "number" || value === undefined || value === null) return String(value);
  try {
    const s = JSON.stringify(value, (_k, v: unknown) => (typeof v === "number" && !Number.isFinite(v) ? String(v) : v));
    return s === undefined ? typeof value : s.length > 60 ? `${s.slice(0, 60)}…` : s;
  } catch {
    return typeof value;
  }
}

/** Every `viz` error: which call, what was wrong with it, and what to write instead. */
export function fail(call: string, problem: string, fix: string): never {
  throw new Error(`${call}: ${problem}. ${fix}`);
}

const finite = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const numeric = (x: unknown): x is number => typeof x === "number";

/** The numbers of a point however it was written: an array, a typed array, `{ x, y, z }` (a three.js vector is one) or `{ re, im }`. */
function xyz(value: unknown): unknown[] | null {
  if (Array.isArray(value)) return value;
  if (ArrayBuffer.isView(value) && !(value instanceof DataView)) return Array.from(value as unknown as ArrayLike<number>);
  if (value && typeof value === "object") {
    if ("x" in value && "y" in value) {
      const o = value as { x: unknown; y: unknown; z?: unknown };
      return o.z === undefined ? [o.x, o.y] : [o.x, o.y, o.z];
    }
    if ("re" in value && "im" in value) return [(value as { re: unknown }).re, (value as { im: unknown }).im];
  }
  return null;
}

/**
 * Whether a value is a bag of options: a plain object that isn't a point
 * (`{ x, y }`, `{ re, im }`), a list, a typed array or an object of some class.
 */
export function isOptions(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || ArrayBuffer.isView(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return false;
  return !("x" in value && "y" in value) && !("re" in value && "im" in value);
}

/** The options a call was given, or none: `null`, a string or a list where options go is nothing to read. */
export function bag<T extends object>(value: unknown): T {
  return (isOptions(value) ? value : {}) as T;
}

/**
 * The arguments of a `.set(…)`, split into what comes before the options and
 * the options. A model hands `.set` what it handed the call that made the
 * thing (`arrow.set(v, { color, label })`), sometimes the options alone, so
 * every `.set` reads both.
 */
export function splitArgs(args: readonly unknown[]): { pos: unknown[]; opts: Record<string, unknown> } {
  const at = args.findIndex(isOptions);
  const pos = at < 0 ? [...args] : args.slice(0, at);
  while (pos.length && pos[pos.length - 1] === undefined) pos.pop();
  return { pos, opts: at < 0 ? {} : (args[at] as Record<string, unknown>) };
}

/**
 * The `from` that a vector's `.set(v, from)` was given. A model often hands `.set` what it handed the call
 * that made the arrow, options and all (`arrow.set(v, { color, label })`), so an options object is read as
 * one (its `from`, if it has any) and never as a point.
 */
export function fromOf(second: unknown): unknown {
  return isOptions(second) ? second.from : second;
}

/** Whether every coordinate is a real number: a point with a NaN in it is somewhere the mathematics isn't defined. */
export function defined(point: readonly number[]): boolean {
  return point.every(Number.isFinite);
}

/**
 * A point or vector in space: `[x, y, z]`, `[x, y]` (z = 0) or anything with
 * x, y, z. Its numbers may be NaN or infinite (a division by zero at one
 * position of a slider): whatever draws it leaves it out until they aren't.
 */
export function vec3(value: unknown, call: string, name = "the vector"): Vec3 {
  const a = xyz(value);
  if (!a || a.length < 2 || a.length > 3 || !a.every(numeric)) {
    fail(call, `${name} must be three numbers, got ${show(value)}`, "Write it as an array like [1, 2, 0].");
  }
  return [a[0] as number, a[1] as number, (a[2] as number | undefined) ?? 0];
}

/** A point or vector in the plane: `[x, y]` (a complex number is one too). A third number is dropped when it is 0. */
export function vec2(value: unknown, call: string, name = "the point"): Vec2 {
  const a = xyz(value);
  if (!a || !(a.length === 2 || (a.length === 3 && a[2] === 0)) || !a.every(numeric)) {
    fail(call, `${name} must be two numbers, got ${show(value)}`, "Write it as an array like [1, 2].");
  }
  return [a[0] as number, a[1] as number];
}

/** A point that has to be somewhere (a camera, a corner): `vec3` with every number finite. */
export function place3(value: unknown, call: string, name: string): Vec3 {
  const p = vec3(value, call, name);
  if (!defined(p)) fail(call, `${name} must be three finite numbers, got ${show(value)}`, "Check for NaN from a division or a square root.");
  return p;
}

/** `[min, max]`. Written the other way round it is turned; a positive number alone reaches that far either side of zero. */
export function range(value: unknown, call: string, name: string, fallback?: Vec2): Vec2 {
  if (value === undefined && fallback) return fallback;
  if (finite(value) && value > 0) return [-value, value];
  if (!Array.isArray(value) || value.length !== 2 || !value.every(finite) || value[0] === value[1]) {
    fail(call, `${name} must be [min, max] with min < max, got ${show(value)}`, `For example ${name}: [-3, 3].`);
  }
  return value[0] < value[1] ? [value[0] as number, value[1] as number] : [value[1] as number, value[0] as number];
}

export function fn(value: unknown, call: string, example: string): (...args: number[]) => unknown {
  if (typeof value !== "function") fail(call, `expected a function, got ${show(value)}`, `For example ${example}.`);
  return value as (...args: number[]) => unknown;
}

export function num(value: unknown, call: string, name: string): number {
  if (!finite(value)) fail(call, `${name} must be a finite number, got ${show(value)}`, "Check for NaN or a missing value.");
  return value;
}

function rows(value: unknown, n: number): number[][] | null {
  if (!Array.isArray(value)) return null;
  if (value.length === n * n && value.every(numeric)) return Array.from({ length: n }, (_, r) => (value as number[]).slice(r * n, r * n + n));
  if (value.length !== n) return null;
  const out: number[][] = [];
  for (const row of value) {
    if (!Array.isArray(row) || row.length !== n || !row.every(numeric)) return null;
    out.push([...(row as number[])]);
  }
  return out;
}

/** A 3×3 matrix as rows. A 2×2 one acts on x and y and leaves z alone. */
export function mat3(value: unknown, call: string): Mat3 {
  const three = rows(value, 3);
  if (three) return three as Mat3;
  const two = rows(value, 2);
  if (two) return [[two[0]![0]!, two[0]![1]!, 0], [two[1]![0]!, two[1]![1]!, 0], [0, 0, 1]];
  return fail(call, `the matrix must be 3×3 rows of numbers, got ${show(value)}`, "Write it as [[a, b, c], [d, e, f], [g, h, i]] (rows), or a 2×2 [[a, b], [c, d]].");
}

/** A 2×2 matrix as rows. */
export function mat2(value: unknown, call: string): Mat2 {
  const two = rows(value, 2);
  if (!two) fail(call, `the matrix must be 2×2 rows of numbers, got ${show(value)}`, "Write it as [[a, b], [c, d]] (rows).");
  return two as Mat2;
}

export const IDENTITY3: Mat3 = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];

export function apply3(m: Mat3, v: Vec3): Vec3 {
  return [m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2], m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2], m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2]];
}

export function lerp3(a: Mat3, b: Mat3, t: number): Mat3 {
  return a.map((row, r) => row.map((x, c) => x + (b[r]![c]! - x) * t)) as Mat3;
}

/** Ease in and out, for a map gliding from one matrix to the next. */
export function ease(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return x * x * (3 - 2 * x);
}

/* ---------- complex numbers: [re, im] ---------- */

function c(value: unknown, call: string): Complex {
  if (finite(value)) return [value, 0];
  if (Array.isArray(value) && value.length === 2 && typeof value[0] === "number" && typeof value[1] === "number") return [value[0], value[1]];
  if (value && typeof value === "object" && "re" in value && "im" in value) {
    const o = value as { re: unknown; im: unknown };
    if (typeof o.re === "number" && typeof o.im === "number") return [o.re, o.im];
  }
  return fail(call, `a complex number is [re, im] or a real number, got ${show(value)}`, "For example viz.complex.mul([0, 1], z).");
}

const cmul = (a: Complex, b: Complex): Complex => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
const cexp = (z: Complex): Complex => {
  const r = Math.exp(z[0]);
  return [r * Math.cos(z[1]), r * Math.sin(z[1])];
};
const clog = (z: Complex): Complex => [Math.log(Math.hypot(z[0], z[1])), Math.atan2(z[1], z[0])];
const cdiv = (a: Complex, b: Complex): Complex => {
  const d = b[0] * b[0] + b[1] * b[1];
  return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d];
};

/** Complex arithmetic on `[re, im]` pairs; a plain number counts as real. Results are `[re, im]`. */
export const complex = {
  i: [0, 1] as Complex,
  of: (re: number, im = 0): Complex => c([re, im], "viz.complex.of(re, im)"),
  polar: (r: number, theta: number): Complex => [r * Math.cos(theta), r * Math.sin(theta)],
  re: (z: unknown): number => c(z, "viz.complex.re(z)")[0],
  im: (z: unknown): number => c(z, "viz.complex.im(z)")[1],
  abs: (z: unknown): number => {
    const a = c(z, "viz.complex.abs(z)");
    return Math.hypot(a[0], a[1]);
  },
  arg: (z: unknown): number => {
    const a = c(z, "viz.complex.arg(z)");
    return Math.atan2(a[1], a[0]);
  },
  conj: (z: unknown): Complex => {
    const a = c(z, "viz.complex.conj(z)");
    return [a[0], -a[1]];
  },
  add: (...zs: unknown[]): Complex => zs.reduce<Complex>((sum, z) => { const a = c(z, "viz.complex.add(a, b)"); return [sum[0] + a[0], sum[1] + a[1]]; }, [0, 0]),
  sub: (a: unknown, b: unknown): Complex => {
    const x = c(a, "viz.complex.sub(a, b)");
    const y = c(b, "viz.complex.sub(a, b)");
    return [x[0] - y[0], x[1] - y[1]];
  },
  mul: (...zs: unknown[]): Complex => zs.reduce<Complex>((product, z) => cmul(product, c(z, "viz.complex.mul(a, b)")), [1, 0]),
  div: (a: unknown, b: unknown): Complex => cdiv(c(a, "viz.complex.div(a, b)"), c(b, "viz.complex.div(a, b)")),
  inv: (z: unknown): Complex => cdiv([1, 0], c(z, "viz.complex.inv(z)")),
  exp: (z: unknown): Complex => cexp(c(z, "viz.complex.exp(z)")),
  /** The principal logarithm: its imaginary part is in (−π, π]. */
  log: (z: unknown): Complex => clog(c(z, "viz.complex.log(z)")),
  /** z to the power w (principal value); 0 to any power is 0. */
  pow: (z: unknown, w: unknown): Complex => {
    const a = c(z, "viz.complex.pow(z, w)");
    const b = c(w, "viz.complex.pow(z, w)");
    if (a[0] === 0 && a[1] === 0) return b[0] === 0 && b[1] === 0 ? [1, 0] : [0, 0];
    if (b[1] === 0 && Number.isInteger(b[0]) && Math.abs(b[0]) <= 64) {
      // Repeated multiplication keeps whole powers exact where exp(w log z) would drift.
      let out: Complex = [1, 0];
      for (let k = 0; k < Math.abs(b[0]); k++) out = cmul(out, a);
      return b[0] < 0 ? cdiv([1, 0], out) : out;
    }
    return cexp(cmul(b, clog(a)));
  },
  sqrt: (z: unknown): Complex => {
    const a = c(z, "viz.complex.sqrt(z)");
    const r = Math.hypot(a[0], a[1]);
    const re = Math.sqrt((r + a[0]) / 2);
    const im = Math.sqrt(Math.max(0, (r - a[0]) / 2));
    return [re, a[1] < 0 ? -im : im];
  },
  sin: (z: unknown): Complex => {
    const a = c(z, "viz.complex.sin(z)");
    return [Math.sin(a[0]) * Math.cosh(a[1]), Math.cos(a[0]) * Math.sinh(a[1])];
  },
  cos: (z: unknown): Complex => {
    const a = c(z, "viz.complex.cos(z)");
    return [Math.cos(a[0]) * Math.cosh(a[1]), -Math.sin(a[0]) * Math.sinh(a[1])];
  },
  tan: (z: unknown): Complex => cdiv(complex.sin(z), complex.cos(z)),
  sinh: (z: unknown): Complex => {
    const a = c(z, "viz.complex.sinh(z)");
    return [Math.sinh(a[0]) * Math.cos(a[1]), Math.cosh(a[0]) * Math.sin(a[1])];
  },
  cosh: (z: unknown): Complex => {
    const a = c(z, "viz.complex.cosh(z)");
    return [Math.cosh(a[0]) * Math.cos(a[1]), Math.sinh(a[0]) * Math.sin(a[1])];
  },
};

/** What a map `z => w` returned, as a complex number; null where it isn't one (a pole, NaN). */
export function complexResult(value: unknown): Complex | null {
  if (finite(value)) return [value, 0];
  if (Array.isArray(value) && value.length === 2 && finite(value[0]) && finite(value[1])) return [value[0], value[1]];
  if (value && typeof value === "object" && "re" in value && "im" in value) {
    const o = value as { re: unknown; im: unknown };
    if (finite(o.re) && finite(o.im)) return [o.re, o.im];
  }
  return null;
}

/* ---------- linear algebra on small matrices ---------- */

/*
 * These helpers run inside a figure's own callbacks, on whatever the person
 * has dragged or typed: a vector pulled to zero, a matrix made singular. So
 * they refuse only what isn't a vector or a matrix at all. Where the
 * mathematics has no answer (the direction of the zero vector, the inverse
 * of a singular matrix) the answer is NaN, which draws as nothing and reads
 * as "undefined", and the rest of the callback carries on.
 */

function vector(value: unknown, call: string): number[] {
  const a = xyz(value);
  if (!a || a.length < 2 || a.length > 3 || !a.every(numeric)) fail(call, `a vector must be 2 or 3 numbers, got ${show(value)}`, "Write it as [x, y] or [x, y, z].");
  return a as number[];
}

/** Two vectors of the same length: one in the plane beside one in space gets z = 0. */
function pair(a: unknown, b: unknown, call: string): [number[], number[]] {
  const x = vector(a, call);
  const y = vector(b, call);
  if (x.length === y.length) return [x, y];
  return [x.length < y.length ? [...x, 0] : x, y.length < x.length ? [...y, 0] : y];
}

function anyNumber(value: unknown, call: string, name: string): number {
  if (typeof value !== "number") fail(call, `${name} must be a number, got ${show(value)}`, "Check for a missing value.");
  return value;
}

function square(value: unknown, call: string): number[][] {
  const m = rows(value, 3) ?? rows(value, 2);
  if (!m) fail(call, `the matrix must be 2×2 or 3×3 rows of numbers, got ${show(value)}`, "Write it as [[a, b], [c, d]] (rows).");
  return m;
}

function det(m: number[][]): number {
  if (m.length === 2) return m[0]![0]! * m[1]![1]! - m[0]![1]! * m[1]![0]!;
  const [a, b, d] = m as [number[], number[], number[]];
  return a[0]! * (b[1]! * d[2]! - b[2]! * d[1]!) - a[1]! * (b[0]! * d[2]! - b[2]! * d[0]!) + a[2]! * (b[0]! * d[1]! - b[1]! * d[0]!);
}

/** A basis of the null space of `m`, by elimination with a tolerance scaled to the matrix. */
function nullSpace(m: number[][], tolerance: number): number[][] {
  const n = m.length;
  const a = m.map((row) => [...row]);
  const pivots: number[] = [];
  let r = 0;
  for (let col = 0; col < n && r < n; col++) {
    let best = r;
    for (let i = r + 1; i < n; i++) if (Math.abs(a[i]![col]!) > Math.abs(a[best]![col]!)) best = i;
    if (Math.abs(a[best]![col]!) <= tolerance) continue;
    [a[r], a[best]] = [a[best]!, a[r]!];
    const p = a[r]![col]!;
    for (let j = 0; j < n; j++) a[r]![j]! /= p;
    for (let i = 0; i < n; i++) {
      if (i === r) continue;
      const f = a[i]![col]!;
      if (f !== 0) for (let j = 0; j < n; j++) a[i]![j]! -= f * a[r]![j]!;
    }
    pivots.push(col);
    r++;
  }
  const basis: number[][] = [];
  for (let free = 0; free < n; free++) {
    if (pivots.includes(free)) continue;
    const v = new Array<number>(n).fill(0);
    v[free] = 1;
    pivots.forEach((col, row) => {
      v[col] = -a[row]![free]!;
    });
    const length = Math.hypot(...v);
    // Unit length, pointing the way of its largest entry, so the same matrix always gives the same arrow.
    const lead = v.reduce((m2, x) => (Math.abs(x) > Math.abs(m2) + 1e-12 ? x : m2), 0);
    basis.push(v.map((x) => (x / length) * (lead < 0 ? -1 : 1) + 0));
  }
  return basis;
}

/** The real roots of the characteristic polynomial, largest first, each once. */
function realEigenvalues(m: number[][]): number[] {
  const scale = Math.max(1e-300, ...m.flat().map(Math.abs));
  let roots: number[];
  if (m.length === 2) {
    const tr = m[0]![0]! + m[1]![1]!;
    const disc = tr * tr - 4 * det(m);
    if (disc < -1e-12 * scale * scale) return [];
    const s = Math.sqrt(Math.max(0, disc));
    roots = [(tr + s) / 2, (tr - s) / 2];
  } else {
    // λ³ − tr λ² + k λ − det = 0, solved in its depressed form t³ + p t + q = 0 (λ = t + tr/3).
    const tr = m[0]![0]! + m[1]![1]! + m[2]![2]!;
    const k = m[0]![0]! * m[1]![1]! - m[0]![1]! * m[1]![0]! + m[0]![0]! * m[2]![2]! - m[0]![2]! * m[2]![0]! + m[1]![1]! * m[2]![2]! - m[1]![2]! * m[2]![1]!;
    const p = k - (tr * tr) / 3;
    const q = (-2 * tr * tr * tr) / 27 + (tr * k) / 3 - det(m);
    const disc = (q * q) / 4 + (p * p * p) / 27;
    const shift = tr / 3;
    if (disc > 1e-14 * scale ** 6 || p >= 0) {
      // One real root (or, at disc = 0 with p = 0, the same root three times).
      const s = Math.sqrt(Math.max(0, disc));
      roots = [Math.cbrt(-q / 2 + s) + Math.cbrt(-q / 2 - s) + shift];
    } else {
      const radius = 2 * Math.sqrt(-p / 3);
      const angle = Math.acos(Math.min(1, Math.max(-1, (3 * q) / (p * radius)))) / 3;
      roots = [0, 1, 2].map((j) => radius * Math.cos(angle - (2 * Math.PI * j) / 3) + shift);
    }
  }
  roots.sort((x, y) => y - x);
  const distinct: number[] = [];
  for (const root of roots) if (!distinct.some((x) => Math.abs(x - root) <= 1e-6 * scale)) distinct.push(root);
  return distinct;
}

/** Small-matrix linear algebra. Vectors are arrays, matrices are arrays of rows. */
export const la = {
  add: (a: unknown, b: unknown): number[] => {
    const [x, y] = pair(a, b, "viz.la.add(u, v)");
    return x.map((v, i) => v + y[i]!);
  },
  sub: (a: unknown, b: unknown): number[] => {
    const [x, y] = pair(a, b, "viz.la.sub(u, v)");
    return x.map((v, i) => v - y[i]!);
  },
  scale: (v: unknown, k: unknown): number[] => {
    const x = vector(v, "viz.la.scale(v, k)");
    const f = anyNumber(k, "viz.la.scale(v, k)", "k");
    return x.map((e) => e * f);
  },
  dot: (a: unknown, b: unknown): number => {
    const [x, y] = pair(a, b, "viz.la.dot(u, v)");
    return x.reduce((sum, v, i) => sum + v * y[i]!, 0);
  },
  cross: (a: unknown, b: unknown): Vec3 => {
    const x = vec3(a, "viz.la.cross(u, v)");
    const y = vec3(b, "viz.la.cross(u, v)");
    return [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]];
  },
  norm: (v: unknown): number => Math.hypot(...vector(v, "viz.la.norm(v)")),
  normalize: (v: unknown): number[] => {
    const x = vector(v, "viz.la.normalize(v)");
    const length = Math.hypot(...x);
    // The zero vector has no direction: NaN, so what is drawn from it isn't.
    return x.map((e) => (length === 0 ? Number.NaN : e / length));
  },
  /** The projection of u onto v. */
  proj: (u: unknown, v: unknown): number[] => {
    const [x, y] = pair(u, v, "viz.la.proj(u, v)");
    const d = y.reduce((sum, e) => sum + e * e, 0);
    const k = x.reduce((sum, e, i) => sum + e * y[i]!, 0) / d;
    // Onto the zero vector there is no projection.
    return y.map((e) => (d === 0 ? Number.NaN : e * k));
  },
  /** The angle between u and v, in radians. */
  angle: (u: unknown, v: unknown): number => {
    const [x, y] = pair(u, v, "viz.la.angle(u, v)");
    const d = Math.hypot(...x) * Math.hypot(...y);
    if (d === 0) return Number.NaN;
    return Math.acos(Math.min(1, Math.max(-1, x.reduce((sum, e, i) => sum + e * y[i]!, 0) / d)));
  },
  apply: (m: unknown, v: unknown): number[] => {
    const a = square(m, "viz.la.apply(M, v)");
    const x = vector(v, "viz.la.apply(M, v)");
    // A 2×2 matrix moves x and y of a vector in space and leaves z; a 3×3 one takes a vector in the plane as z = 0.
    if (a.length === 2 && x.length === 3) return [a[0]![0]! * x[0]! + a[0]![1]! * x[1]!, a[1]![0]! * x[0]! + a[1]![1]! * x[1]!, x[2]!];
    const full = x.length < a.length ? [...x, 0] : x;
    return a.map((row) => row.reduce((sum, e, i) => sum + e * full[i]!, 0));
  },
  mul: (a: unknown, b: unknown): number[][] => {
    const x = square(a, "viz.la.mul(A, B)");
    const y = square(b, "viz.la.mul(A, B)");
    if (x.length !== y.length) fail("viz.la.mul(A, B)", `the matrices are ${x.length}×${x.length} and ${y.length}×${y.length}`, "Multiply matrices of the same size.");
    return x.map((row) => y[0]!.map((_, col) => row.reduce((sum, e, i) => sum + e * y[i]![col]!, 0)));
  },
  det: (m: unknown): number => det(square(m, "viz.la.det(M)")),
  transpose: (m: unknown): number[][] => {
    const a = square(m, "viz.la.transpose(M)");
    return a.map((_, r) => a.map((row) => row[r]!));
  },
  inv: (m: unknown): number[][] => {
    const a = square(m, "viz.la.inv(M)");
    const d = det(a);
    // A singular matrix has no inverse.
    if (Math.abs(d) < 1e-12 * Math.max(1, ...a.flat().map(Math.abs)) ** a.length) return a.map((row) => row.map(() => Number.NaN));
    if (a.length === 2) return [[a[1]![1]! / d, -a[0]![1]! / d], [-a[1]![0]! / d, a[0]![0]! / d]];
    const cof = (r: number, col: number) => {
      const sub = a.filter((_, i) => i !== r).map((row) => row.filter((_, j) => j !== col));
      return ((r + col) % 2 ? -1 : 1) * det(sub);
    };
    return a.map((_, r) => a.map((_row, col) => cof(col, r) / d));
  },
  identity: (n = 3): number[][] => Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_x, col) => (r === col ? 1 : 0))),
  /** A rotation by `angle` radians: 2×2 with no axis, 3×3 about `axis` ("x", "y", "z" or a vector). */
  rotation: (angle: unknown, axis?: unknown): number[][] => {
    const t = anyNumber(angle, "viz.la.rotation(angle, axis)", "angle");
    const cs = Math.cos(t);
    const sn = Math.sin(t);
    if (axis === undefined) return [[cs, -sn], [sn, cs]];
    const named: Record<string, Vec3> = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
    const raw = typeof axis === "string" && named[axis] ? named[axis]! : vec3(axis, "viz.la.rotation(angle, axis)", "axis");
    const length = Math.hypot(...raw);
    const [x, y, z] = raw.map((e) => e / length) as Vec3;
    const k = 1 - cs;
    return [
      [cs + x * x * k, x * y * k - z * sn, x * z * k + y * sn],
      [y * x * k + z * sn, cs + y * y * k, y * z * k - x * sn],
      [z * x * k - y * sn, z * y * k + x * sn, cs + z * z * k],
    ];
  },
  /**
   * The real eigenvalues, largest first, each with a unit eigenvector (one
   * entry per independent eigenvector, so a repeated eigenvalue may appear
   * twice). Complex eigenvalues are left out: a rotation has none.
   */
  eig: (m: unknown): Array<{ value: number; vector: number[] }> => {
    const a = square(m, "viz.la.eig(M)");
    if (!a.flat().every(Number.isFinite)) return [];
    const scale = Math.max(1e-300, ...a.flat().map(Math.abs));
    const out: Array<{ value: number; vector: number[] }> = [];
    for (const value of realEigenvalues(a)) {
      const shifted = a.map((row, r) => row.map((e, col) => (r === col ? e - value : e)));
      for (const vec of nullSpace(shifted, 1e-5 * scale)) out.push({ value: Math.abs(value) < 1e-12 * scale ? 0 : value, vector: vec });
    }
    return out;
  },
};

/* ---------- formatting ---------- */

function one(x: number, digits: number): string {
  if (Number.isNaN(x)) return "undefined";
  if (!Number.isFinite(x)) return x > 0 ? "∞" : "−∞";
  const s = x.toFixed(digits).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
  // Typographic minus; a rounded-away negative is plain zero.
  return /^-0*$/.test(s) || s === "-0" ? "0" : s.replace(/^-/, "−");
}

/** A number, vector, complex number or matrix as short text: `viz.fmt(1.2345)` is "1.23". */
export function fmt(value: unknown, digits = 2): string {
  const d = Number.isInteger(digits) && digits >= 0 && digits <= 12 ? digits : 2;
  if (typeof value === "number") return one(value, d);
  if (Array.isArray(value)) {
    if (value.length > 0 && value.every(Array.isArray)) return `[${(value as unknown[][]).map((row) => row.map((x) => fmt(x, d)).join(" ")).join("; ")}]`;
    return `(${value.map((x) => fmt(x, d)).join(", ")})`;
  }
  return String(value);
}

/** A complex number as text: `3 − 2i`. */
export function fmtComplex(z: unknown, digits = 2): string {
  const [re, im] = c(z, "viz.complex.fmt(z)");
  const a = one(re, digits);
  const b = one(Math.abs(im), digits);
  if (b === "0") return a;
  const imag = b === "1" ? "i" : `${b}i`;
  if (a === "0") return im < 0 ? `−${imag}` : imag;
  return `${a} ${im < 0 ? "−" : "+"} ${imag}`;
}

/** A tick spacing of 1, 2 or 5 times a power of ten that gives about `target` ticks over `span`. */
export function niceStep(span: number, target = 8): number {
  if (!(span > 0) || !Number.isFinite(span)) return 1;
  const raw = span / Math.max(1, target);
  const power = 10 ** Math.floor(Math.log10(raw));
  const f = raw / power;
  return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * power;
}
