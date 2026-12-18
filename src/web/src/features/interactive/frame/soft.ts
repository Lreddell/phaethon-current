import { caught } from "./problems";

/**
 * What makes `viz` safe to call wrongly. Every method a figure can reach is
 * wrapped: if it throws (an argument it can't read, or the figure's own
 * function failing inside it), the problem is reported and the call returns
 * something the rest of the script can keep using, so one mistake costs the
 * figure one arrow instead of everything written after it.
 */

/**
 * What a failed call returns in place of a handle: any property of it, and
 * calling it, give the same thing back, so `.set(…)`, `.show(…)` or
 * `.el.style.color = …` on it do nothing and stop nothing. As a number it is
 * NaN, which draws as nothing.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const INERT: any = new Proxy(function inert() {}, {
  get: (_target, key) => (key === Symbol.toPrimitive ? () => Number.NaN : key === "then" ? undefined : INERT),
  apply: () => INERT,
  construct: () => INERT,
  set: () => true,
  has: () => false,
  deleteProperty: () => true,
});

type Fallback = "inert" | "self";
const softened = new WeakMap<object, object>();

function isHandle(value: unknown): value is object {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  if (Object.getPrototypeOf(value) !== Object.prototype) return false;
  return Object.values(Object.getOwnPropertyDescriptors(value)).some((d) => typeof d.value === "function");
}

/**
 * `target` with its own methods made safe. A method that fails returns INERT
 * ("inert": it was making something) or the object itself ("self": it was
 * changing something that exists, and what follows may chain on it). Handles
 * the methods return are made safe the same way.
 */
export function soften<T extends object>(target: T, fallback: Fallback = "inert"): T {
  const known = softened.get(target);
  if (known) return known as T;
  const wrapped = new Map<PropertyKey, { raw: unknown; safe: unknown }>();
  const proxy: T = new Proxy(target, {
    get(obj, key, receiver) {
      const value: unknown = Reflect.get(obj, key, receiver);
      if (typeof value !== "function" || !Object.prototype.hasOwnProperty.call(obj, key)) return value;
      const hit = wrapped.get(key);
      if (hit && hit.raw === value) return hit.safe;
      const safe = function (this: unknown, ...args: unknown[]) {
        try {
          const result: unknown = (value as (...a: unknown[]) => unknown).apply(proxy, args);
          if (result === obj) return proxy;
          return isHandle(result) ? soften(result, "self") : result;
        } catch (error) {
          caught(error);
          return fallback === "self" ? proxy : INERT;
        }
      };
      wrapped.set(key, { raw: value, safe });
      return safe;
    },
  });
  softened.set(target, proxy);
  softened.set(proxy, proxy);
  return proxy;
}

/** The arithmetic helpers (`viz.la`, `viz.complex`): a call that can't read its arguments reports it and answers NaN. */
export function softenMath<T extends object>(target: T): T {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(target)) {
    out[key] =
      typeof value !== "function"
        ? value
        : (...args: unknown[]) => {
            try {
              return (value as (...a: unknown[]) => unknown)(...args);
            } catch (error) {
              caught(error);
              return Number.NaN;
            }
          };
  }
  return out as T;
}
