import { beforeEach, describe, expect, it } from "vitest";
import { onProblem, warn } from "./problems";
import { INERT, soften, softenMath } from "./soft";

let problems: string[] = [];
beforeEach(() => {
  problems = [];
  onProblem((message) => problems.push(message));
});

/** A stand-in for a scene: one method makes a handle, one fails on a bad argument. */
function scene() {
  let at = 0;
  const api = {
    made: 0,
    vector(v: unknown) {
      if (!Array.isArray(v)) throw new Error(`scene.vector(v): v must be three numbers, got ${JSON.stringify(v)}. Write it as an array like [1, 2, 0].`);
      api.made++;
      return {
        get value() {
          return at;
        },
        set(next: unknown) {
          if (typeof next !== "number") throw new TypeError("next is not a number");
          at = next;
          return this;
        },
        show() {
          return this;
        },
      };
    },
    clear() {
      return api;
    },
    el: { tagName: "DIV" },
  };
  return api;
}

describe("a viz call that fails", () => {
  it("is reported and returns something the rest of the script can go on using", () => {
    const s = soften(scene());
    // The line that would have stopped the figure: now it costs the figure this one arrow.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const bad: any = s.vector("up");
    expect(problems).toEqual(['scene.vector(v): v must be three numbers, got "up". Write it as an array like [1, 2, 0].']);
    expect(bad).toBe(INERT);
    expect(() => bad.set(3).show(false)).not.toThrow();
    expect(() => (bad.el.style.color = "red")).not.toThrow();
    expect(Number(bad)).toBeNaN();
    // What was written after it still runs.
    const good = s.vector([1, 2, 0]);
    expect(s.made).toBe(1);
    expect(good.set(4).value).toBe(4);
  });

  it("leaves a handle usable when one change to it fails, and keeps its getters current", () => {
    const v = soften(scene()).vector([1, 0, 0]);
    expect(v.set(2).value).toBe(2);
    // A callback's bad .set: said once here, and the calls chained after it still happen.
    expect(v.set("far").show()).toBe(v);
    expect(problems).toEqual(["TypeError: next is not a number"]);
    expect(v.value).toBe(2);
    v.set(5);
    expect(v.value).toBe(5);
  });

  it("gives back the same safe object for the scene itself and passes plain values through", () => {
    const s = soften(scene());
    expect(s.clear()).toBe(s);
    expect(soften(s)).toBe(s);
    expect(s.vector).toBe(s.vector);
    expect(s.el).toEqual({ tagName: "DIV" });
  });

  it("answers NaN from an arithmetic helper handed something that isn't a vector", () => {
    const la = softenMath({
      norm: (v: unknown) => {
        if (!Array.isArray(v)) throw new Error("viz.la.norm(v): a vector must be 2 or 3 numbers");
        return Math.hypot(...(v as number[]));
      },
      i: [0, 1],
    });
    expect(la.norm([3, 4])).toBe(5);
    expect(la.norm("v")).toBeNaN();
    expect(la.i).toEqual([0, 1]);
    expect(problems).toEqual(["viz.la.norm(v): a vector must be 2 or 3 numbers"]);
  });

  it("can be said without failing at all", () => {
    warn("viz.slider(label, { min, max })", "min and max must be two different numbers", "For example { min: -2, max: 2 }.");
    expect(problems).toEqual(["viz.slider(label, { min, max }): min and max must be two different numbers. For example { min: -2, max: 2 }."]);
  });
});
