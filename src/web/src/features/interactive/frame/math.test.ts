import { describe, expect, it } from "vitest";
import { bag, complex as C, complexResult, defined, ease, fmt, fmtComplex, fromOf, isOptions, la, mat2, mat3, niceStep, place3, range, splitArgs, vec2, vec3 } from "./math";

const close = (a: number[], b: number[], digits = 9) => {
  expect(a.length).toBe(b.length);
  a.forEach((x, i) => expect(x).toBeCloseTo(b[i]!, digits));
};

describe("argument checks", () => {
  it("read a vector's set(v, from) whether from is a point or the options the arrow was made with", () => {
    expect(fromOf([1, 2, 3])).toEqual([1, 2, 3]);
    expect(fromOf({ x: 1, y: 2 })).toEqual({ x: 1, y: 2 });
    expect(fromOf({ color: "#2f7fe6", label: "y" })).toBeUndefined();
    expect(fromOf({ from: [1, 0, 0], label: "y" })).toEqual([1, 0, 0]);
    expect(fromOf(undefined)).toBeUndefined();
  });

  it("accept the shapes a figure is likely to write", () => {
    expect(vec3([1, 2, 3], "f")).toEqual([1, 2, 3]);
    expect(vec3([1, 2], "f")).toEqual([1, 2, 0]);
    expect(vec3({ x: 1, y: 2, z: 3 }, "f")).toEqual([1, 2, 3]);
    expect(vec2([1, 2], "f")).toEqual([1, 2]);
    expect(mat3([[1, 2, 3], [4, 5, 6], [7, 8, 9]], "f")).toEqual([[1, 2, 3], [4, 5, 6], [7, 8, 9]]);
    expect(mat3([1, 2, 3, 4, 5, 6, 7, 8, 9], "f")).toEqual([[1, 2, 3], [4, 5, 6], [7, 8, 9]]);
    // A 2×2 matrix acts on x and y and leaves z alone.
    expect(mat3([[0, -1], [1, 0]], "f")).toEqual([[0, -1, 0], [1, 0, 0], [0, 0, 1]]);
    expect(mat2([[1, 2], [3, 4]], "f")).toEqual([[1, 2], [3, 4]]);
    expect(range(undefined, "f", "x", [-1, 1])).toEqual([-1, 1]);
  });
  it("say which call, what was wrong and how to fix it", () => {
    expect(() => vec3("up", "scene.vector(v)", "v")).toThrow('scene.vector(v): v must be three numbers, got "up". Write it as an array like [1, 2, 0]');
    expect(() => vec3([1, 2, 3, 4], "f")).toThrow(/three numbers/);
    expect(() => vec2([1, 2, 3], "plot.point(p)")).toThrow(/two numbers.*\[1, 2\]/);
    expect(() => place3([1, Number.NaN, 0], "scene.view(position)", "position")).toThrow(/position must be three finite numbers, got \[1,"NaN",0\]/);
    expect(() => mat3([[1, 2], [3]], "scene.transform(M)")).toThrow(/scene\.transform\(M\): the matrix must be 3×3.*\[\[a, b, c\]/);
    expect(() => mat2([[1, 2, 3], [4, 5, 6], [7, 8, 9]], "plot.gridTransform(M)")).toThrow(/2×2.*\[\[a, b\], \[c, d\]\]/);
    expect(() => range([3, 3], "plot.fn(f)", "domain")).toThrow(/domain must be \[min, max\] with min < max, got \[3,3\]/);
    expect(() => la.dot("u", [1, 2])).toThrow(/a vector must be 2 or 3 numbers, got "u"/);
    expect(() => C.mul("i", 2)).toThrow(/a complex number is \[re, im\] or a real number, got "i"/);
  });

  it("read what a figure is likely to write instead, rather than refuse it", () => {
    // A three.js vector, a typed array, a complex number, a point of the plane given in space.
    expect(vec3(new Float32Array([1, 2, 3]), "f")).toEqual([1, 2, 3]);
    expect(vec2({ re: 1, im: -2 }, "f")).toEqual([1, -2]);
    expect(vec2([1, 2, 0], "f")).toEqual([1, 2]);
    // A range the wrong way round, or a reach either side of zero.
    expect(range([3, 1], "f", "x")).toEqual([1, 3]);
    expect(range(4, "f", "x")).toEqual([-4, 4]);
  });

  it("let a point that isn't a number through, to be left out of the drawing", () => {
    // A slider at the one position where the figure divides by zero: nothing to refuse, nothing to draw.
    const p = vec3([1, Number.NaN, 0], "scene.point(p)");
    expect(defined(p)).toBe(false);
    expect(defined(vec3([1, 2, 3], "f"))).toBe(true);
    expect(defined(vec2([1 / 0, 0], "f"))).toBe(false);
  });

  it("tell a call's options from its positions, in whatever a .set is handed", () => {
    expect(isOptions({ color: "#8b5cf6", label: "a2" })).toBe(true);
    expect(isOptions({ x: 1, y: 2 })).toBe(false);
    expect(isOptions({ re: 1, im: 2 })).toBe(false);
    expect(isOptions([1, 2])).toBe(false);
    expect(isOptions(new Float32Array(3))).toBe(false);
    expect(isOptions(new (class Vector3 {})())).toBe(false);
    expect(isOptions(null)).toBe(false);
    // vector.set(v, { color, label }): what the arrow was made with.
    expect(splitArgs([[1, 2, 0], { color: "#8b5cf6", label: "a2" }])).toEqual({ pos: [[1, 2, 0]], opts: { color: "#8b5cf6", label: "a2" } });
    expect(splitArgs([[1, 2, 0], [0, 0, 1]])).toEqual({ pos: [[1, 2, 0], [0, 0, 1]], opts: {} });
    expect(splitArgs([{ color: "red" }])).toEqual({ pos: [], opts: { color: "red" } });
    expect(splitArgs([[1, 2], undefined])).toEqual({ pos: [[1, 2]], opts: {} });
    expect(bag(null)).toEqual({});
    expect(bag("red")).toEqual({});
    expect(bag({ size: 2 })).toEqual({ size: 2 });
  });
});

describe("viz.complex", () => {
  it("does arithmetic on [re, im] pairs, counting a number as real", () => {
    expect(C.add([1, 2], [3, -1], 2)).toEqual([6, 1]);
    expect(C.sub([1, 2], 1)).toEqual([0, 2]);
    expect(C.mul([0, 1], [0, 1])).toEqual([-1, 0]);
    expect(C.mul([1, 2], [3, 4], 2)).toEqual([-10, 20]);
    close(C.div([1, 2], [3, 4]), [0.44, 0.08]);
    close(C.inv([0, 2]), [0, -0.5]);
    expect(C.conj([1, 2])).toEqual([1, -2]);
    expect(C.abs([3, 4])).toBe(5);
    expect(C.arg([0, 1])).toBeCloseTo(Math.PI / 2);
    expect(C.of(2)).toEqual([2, 0]);
    close(C.polar(2, Math.PI / 2), [0, 2]);
    expect(C.re({ re: 4, im: 5 })).toBe(4);
  });
  it("knows the elementary functions", () => {
    close(C.exp([0, Math.PI]), [-1, 0]);
    close(C.log([-1, 0]), [0, Math.PI]);
    close(C.sqrt([-4, 0]), [0, 2]);
    close(C.sqrt([3, -4]), [2, -1]);
    close(C.pow([0, 1], 2), [-1, 0], 15);
    close(C.pow([1, 1], -2), [0, -0.5]);
    close(C.pow([0, 1], [0, 1]), [Math.exp(-Math.PI / 2), 0]);
    expect(C.pow(0, 3)).toEqual([0, 0]);
    close(C.sin([0, 1]), [0, Math.sinh(1)]);
    close(C.cos([0, 1]), [Math.cosh(1), 0]);
    // sin² + cos² = 1 away from the real line too.
    const z: [number, number] = [0.7, -1.3];
    close(C.add(C.mul(C.sin(z), C.sin(z)), C.mul(C.cos(z), C.cos(z))), [1, 0]);
    close(C.tan([0.3, 0]), [Math.tan(0.3), 0]);
  });
  it("reads what a map returned, and gives nothing at a pole", () => {
    expect(complexResult([1, 2])).toEqual([1, 2]);
    expect(complexResult(3)).toEqual([3, 0]);
    expect(complexResult(C.inv(0))).toBeNull();
    expect(complexResult("1+2i")).toBeNull();
    expect(complexResult(undefined)).toBeNull();
  });
  it("writes a complex number the way it is written by hand", () => {
    expect(fmtComplex([3, -2])).toBe("3 − 2i");
    expect(fmtComplex([0, 1])).toBe("i");
    expect(fmtComplex([0, -1])).toBe("−i");
    expect(fmtComplex([1.5, 0])).toBe("1.5");
    expect(fmtComplex([-1, 0.25])).toBe("−1 + 0.25i");
  });
});

describe("viz.la", () => {
  it("does vector arithmetic", () => {
    expect(la.add([1, 2, 3], [1, 1, 1])).toEqual([2, 3, 4]);
    expect(la.sub([1, 2], [3, 1])).toEqual([-2, 1]);
    expect(la.scale([1, -2, 0], 3)).toEqual([3, -6, 0]);
    expect(la.dot([1, 2, 3], [4, 5, 6])).toBe(32);
    expect(la.cross([1, 0, 0], [0, 1, 0])).toEqual([0, 0, 1]);
    expect(la.norm([3, 4])).toBe(5);
    close(la.normalize([0, 3, 4]), [0, 0.6, 0.8]);
    close(la.proj([2, 3], [1, 0]), [2, 0]);
    expect(la.angle([1, 0], [0, 2])).toBeCloseTo(Math.PI / 2);
    // A vector of the plane beside one of space has z = 0.
    expect(la.add([1, 2], [1, 2, 3])).toEqual([2, 4, 3]);
    expect(la.dot([1, 2, 3], [4, 5])).toBe(14);
  });
  it("answers NaN where there is no answer, so a figure dragged there keeps running", () => {
    // The Gram–Schmidt figure with a2 pulled onto a1: v2 is zero and has no direction.
    expect(la.normalize([0, 0, 0])).toEqual([Number.NaN, Number.NaN, Number.NaN]);
    expect(la.proj([1, 2], [0, 0])).toEqual([Number.NaN, Number.NaN]);
    expect(la.angle([1, 0], [0, 0])).toBeNaN();
    expect(la.inv([[1, 2], [2, 4]])).toEqual([[Number.NaN, Number.NaN], [Number.NaN, Number.NaN]]);
    expect(la.eig([[Number.NaN, 0], [0, 1]])).toEqual([]);
    // NaN goes in as easily as it comes out.
    expect(la.scale([Number.NaN, 1], 2)).toEqual([Number.NaN, 2]);
    expect(la.norm([Number.NaN, 1])).toBeNaN();
    expect(fmt(la.angle([1, 0], [0, 0]))).toBe("undefined");
    // A 2×2 matrix moves x and y of a vector in space; a 3×3 one takes a vector of the plane as z = 0.
    expect(la.apply([[0, -1], [1, 0]], [1, 2, 3])).toEqual([-2, 1, 3]);
    expect(la.apply([[1, 0, 0], [0, 1, 0], [1, 1, 1]], [2, 3])).toEqual([2, 3, 5]);
  });
  it("does matrix arithmetic", () => {
    expect(la.apply([[2, 0], [0, 3]], [1, 1])).toEqual([2, 3]);
    expect(la.apply([[1, 2, 3], [0, 1, 0], [0, 0, 1]], [1, 1, 1])).toEqual([6, 1, 1]);
    expect(la.mul([[1, 2], [3, 4]], [[0, 1], [1, 0]])).toEqual([[2, 1], [4, 3]]);
    expect(la.det([[1, 2], [3, 4]])).toBe(-2);
    expect(la.det([[2, 0, 0], [0, 3, 0], [0, 0, 4]])).toBe(24);
    expect(la.transpose([[1, 2], [3, 4]])).toEqual([[1, 3], [2, 4]]);
    expect(la.identity(2)).toEqual([[1, 0], [0, 1]]);
    const m = [[2, 1, 0], [0, 1, 0], [1, 0.5, 1.5]];
    la.mul(m, la.inv(m)).forEach((row, r) => close(row, la.identity(3)[r]!));
    close(la.inv([[4, 7], [2, 6]]).flat(), [0.6, -0.7, -0.2, 0.4]);
  });
  it("makes rotations", () => {
    close(la.rotation(Math.PI / 2).flat(), [0, -1, 1, 0]);
    close(la.apply(la.rotation(Math.PI / 2, "z"), [1, 0, 0]), [0, 1, 0]);
    close(la.apply(la.rotation(Math.PI / 2, [2, 0, 0]), [0, 1, 0]), [0, 0, 1]);
    expect(la.det(la.rotation(1.1, [1, 2, 3]))).toBeCloseTo(1);
  });
  it("finds real eigenvalues with unit eigenvectors, largest first", () => {
    const sym = la.eig([[2, 1], [1, 2]]);
    expect(sym.map((e) => e.value)).toEqual([3, 1]);
    close(sym[0]!.vector, [Math.SQRT1_2, Math.SQRT1_2]);
    close(sym[1]!.vector.map(Math.abs), [Math.SQRT1_2, Math.SQRT1_2]);
    for (const e of sym) close(la.apply([[2, 1], [1, 2]], e.vector), la.scale(e.vector, e.value));

    // A rotation of the plane turns every direction: no real eigenvalues.
    expect(la.eig([[0, -1], [1, 0]])).toEqual([]);
    // A shear has one eigenvalue and one direction; the identity has one eigenvalue and the whole plane.
    expect(la.eig([[1, 1], [0, 1]])).toHaveLength(1);
    expect(la.eig([[1, 0], [0, 1]]).map((e) => e.value)).toEqual([1, 1]);

    const a = [[2, 0, 0], [1, 3, 0], [4, 5, 6]];
    const three = la.eig(a);
    close(three.map((e) => e.value), [6, 3, 2], 6);
    for (const e of three) {
      expect(Math.hypot(...e.vector)).toBeCloseTo(1);
      close(la.apply(a, e.vector), la.scale(e.vector, e.value), 6);
    }
    // A rotation about z keeps only its axis.
    const turn = la.eig(la.rotation(1, "z"));
    expect(turn).toHaveLength(1);
    expect(turn[0]!.value).toBeCloseTo(1);
    close(turn[0]!.vector.map(Math.abs), [0, 0, 1], 6);
    // A projection onto the xy-plane: 1 twice (a plane of eigenvectors), then 0.
    expect(la.eig([[1, 0, 0], [0, 1, 0], [0, 0, 0]]).map((e) => e.value)).toEqual([1, 1, 0]);
    close(la.eig([[5, 0, 0], [0, 5, 0], [0, 0, 5]]).map((e) => e.value), [5, 5, 5]);
  });
});

describe("formatting", () => {
  it("writes numbers short, with a real minus sign", () => {
    expect(fmt(1.2345)).toBe("1.23");
    expect(fmt(2)).toBe("2");
    expect(fmt(2.5, 0)).toBe("3");
    expect(fmt(-0.004)).toBe("0");
    expect(fmt(-1.5)).toBe("−1.5");
    expect(fmt(1 / 3, 4)).toBe("0.3333");
    expect(fmt(Number.NaN)).toBe("undefined");
    expect(fmt(Number.POSITIVE_INFINITY)).toBe("∞");
    expect(fmt(100)).toBe("100");
  });
  it("writes vectors and matrices", () => {
    expect(fmt([1, -2.5, 0])).toBe("(1, −2.5, 0)");
    expect(fmt([[1, 2], [3, 4]])).toBe("[1 2; 3 4]");
    expect(fmt("text")).toBe("text");
  });
  it("picks round tick spacings", () => {
    expect(niceStep(10, 10)).toBe(1);
    expect(niceStep(8, 8)).toBe(1);
    expect(niceStep(6, 8)).toBe(1);
    expect(niceStep(100, 5)).toBe(20);
    expect(niceStep(0.9, 9)).toBeCloseTo(0.1);
    expect(niceStep(0)).toBe(1);
  });
  it("eases from 0 to 1 and stays inside", () => {
    expect(ease(-1)).toBe(0);
    expect(ease(0.5)).toBe(0.5);
    expect(ease(2)).toBe(1);
  });
});
