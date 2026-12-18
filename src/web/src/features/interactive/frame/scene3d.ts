import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import { guarded, h } from "./dom";
import { apply3, ease, fail, fmt, fromOf, fn as checkFn, IDENTITY3, lerp3, mat3, type Mat3, niceStep, num, range as checkRange, show, vec3, type Vec3 } from "./math";
import { createStage, mayAnimate, watchVisible, wheelZooms } from "./stage";
import { colors, onTheme, opaque, reducedMotion, rgba } from "./theme";

/**
 * `viz.scene3d()`: a three.js scene for mathematics. Right-handed with z up;
 * drag turns it, the wheel or a pinch zooms, arrow keys turn it when it has
 * focus. Everything added is described by its mathematics (a vector, a
 * function, a normal), and `transform(M)` shows all of it under a linear map,
 * so an arrow stays an arrow instead of being squashed like a mesh.
 *
 * It draws only when something changed or an animation is running, and lets
 * go of its WebGL context while scrolled out of view: a long conversation can
 * hold more figures than a browser allows contexts.
 */

THREE.Object3D.DEFAULT_UP.set(0, 0, 1);

type Common = { color?: unknown; fixed?: boolean };
type Item = {
  object: THREE.Object3D;
  fixed: boolean;
  /** Draws the item again from its mathematics, under the scene's current map. */
  rebuild(): void;
  recolor(): void;
  dispose(): void;
};
type Label = { el: HTMLElement; at: Vec3; fixed: boolean; dx: number; dy: number; visible: boolean };

const UP = new THREE.Vector3(0, 1, 0);
const tmp = new THREE.Vector3();

function threeColor(spec: unknown, call: string): THREE.Color {
  const c = opaque(spec, call);
  return new THREE.Color().setRGB(c[0] / 255, c[1] / 255, c[2] / 255, THREE.SRGBColorSpace);
}

/** Low to high: blue through green to yellow, all mid-light so it reads on a light or a dark page. */
const RAMP: Vec3[] = [[59, 91, 219], [47, 155, 214], [20, 163, 127], [155, 197, 61], [242, 194, 48]];
function ramp(t: number, out: THREE.Color): THREE.Color {
  const x = Math.min(1, Math.max(0, Number.isFinite(t) ? t : 0)) * (RAMP.length - 1);
  const i = Math.min(RAMP.length - 2, Math.floor(x));
  const f = x - i;
  const a = RAMP[i]!;
  const b = RAMP[i + 1]!;
  return out.setRGB((a[0] + (b[0] - a[0]) * f) / 255, (a[1] + (b[1] - a[1]) * f) / 255, (a[2] + (b[2] - a[2]) * f) / 255, THREE.SRGBColorSpace);
}

/** Segment pairs for a path through `points` (the fat-line geometry takes pairs). */
function pairs(points: Vec3[], closed = false): Float32Array {
  const n = closed ? points.length : points.length - 1;
  const out = new Float32Array(Math.max(0, n) * 6);
  for (let i = 0; i < n; i++) {
    const a = points[i]!;
    const b = points[(i + 1) % points.length]!;
    out.set(a, i * 6);
    out.set(b, i * 6 + 3);
  }
  return out;
}

/** Puts new positions in a fat line, in place when the count is unchanged (a fresh buffer each frame would leak). */
function setSegments(line: LineSegments2, positions: Float32Array): void {
  const start = line.geometry.getAttribute("instanceStart") as THREE.InterleavedBufferAttribute | undefined;
  if (start && start.data.array.length === positions.length && positions.length > 0) {
    (start.data.array as Float32Array).set(positions);
    start.data.needsUpdate = true;
    line.geometry.computeBoundingBox();
    line.geometry.computeBoundingSphere();
  } else {
    line.geometry.dispose();
    line.geometry = new LineSegmentsGeometry();
    // Nothing to draw is a single point, which the geometry accepts and shows nothing for.
    line.geometry.setPositions(positions.length > 0 ? positions : new Float32Array(6));
  }
  line.visible = positions.length > 0;
  if (line.material.dashed) line.computeLineDistances();
}

export type Scene3DOptions = { el?: unknown; height?: unknown; range?: unknown; camera?: unknown; target?: unknown; axes?: boolean; grid?: boolean; rotate?: boolean; label?: unknown };

export function scene3d(options: Scene3DOptions = {}) {
  const call = "viz.scene3d({ range, camera, axes, grid, rotate })";
  if (!options || typeof options !== "object") fail(call, `the options must be an object, got ${show(options)}`, "For example viz.scene3d({ range: 3 }), or no argument at all.");
  const R = options.range === undefined ? 4 : num(options.range, call, "range");
  if (!(R > 0)) fail(call, `range must be positive, got ${show(options.range)}`, "range is how far the axes reach from the origin, for example range: 3.");
  const home = options.camera === undefined ? ([R * 2.65, R * 1.6, R * 1.35] as Vec3) : vec3(options.camera, call, "camera");
  const homeTarget = options.target === undefined ? ([0, 0, 0] as Vec3) : vec3(options.target, call, "target");

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(38, 2, R / 100, R * 200);
  camera.up.set(0, 0, 1);
  camera.position.set(...home);
  scene.add(camera);
  // Light travels with the camera, so a surface is shaded the same from every side.
  const sun = new THREE.DirectionalLight(0xffffff, 1.9);
  sun.position.set(-1, 2, 3);
  camera.add(sun);
  scene.add(new THREE.AmbientLight(0xffffff, 1.5));
  const reference = new THREE.Group();
  const content = new THREE.Group();
  scene.add(reference, content);

  const stage = createStage(options, call, "3d", typeof options.label === "string" && options.label ? options.label : "3D figure. Arrow keys turn it, plus and minus zoom, Home resets the view.", {
    zoom: (factor) => zoom(factor),
    reset: () => resetView(),
  });
  const labelLayer = h("div", { class: "viz-labels", "aria-hidden": "true" });
  stage.box.insertBefore(labelLayer, stage.surface);

  const controls = new OrbitControls(camera, stage.surface);
  controls.target.set(...homeTarget);
  controls.minDistance = R * 0.3;
  controls.maxDistance = R * 30;
  controls.update();

  const items = new Set<Item>();
  const referenceItems = new Set<Item>();
  const labels = new Set<Label>();
  const animations = new Set<(t: number, dt: number) => void>();
  let map: Mat3 = IDENTITY3;
  let tween: { from: Mat3; to: Mat3; start: number; duration: number } | null = null;
  let renderer: THREE.WebGLRenderer | null = null;
  let canvas: HTMLCanvasElement | null = null;
  let unavailable = false;
  let visible = true;
  let frame = 0;
  let dirty = true;
  let last = 0;
  let clock = 0;
  let width = 0;
  let height = 0;
  let suspendTimer: ReturnType<typeof setTimeout> | undefined;
  let spinning = options.rotate === true && !reducedMotion();
  controls.autoRotate = spinning;
  controls.autoRotateSpeed = 1.2;

  /* ---------- drawing ---------- */

  function mount(): void {
    if (renderer || unavailable) return;
    canvas = h("canvas", { class: "viz-canvas", "aria-hidden": "true" });
    try {
      renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    } catch {
      unavailable = true;
      canvas = null;
      stage.note("This 3D figure needs WebGL, which isn’t available on this computer.");
      return;
    }
    renderer.setClearColor(0x000000, 0);
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    canvas.addEventListener("webglcontextlost", (event) => {
      event.preventDefault();
      release(false);
    });
    stage.box.insertBefore(canvas, stage.box.firstChild);
    size();
  }

  /** Lets go of the WebGL context, leaving a picture of the last frame in its place. */
  function release(keepPicture: boolean): void {
    if (!renderer || !canvas) return;
    if (keepPicture) {
      try {
        renderer.render(scene, camera);
        stage.box.style.backgroundImage = `url(${canvas.toDataURL("image/png")})`;
      } catch {
        // No picture then: the scene is drawn again as soon as it is back in view.
      }
    }
    renderer.dispose();
    renderer.forceContextLoss();
    canvas.remove();
    renderer = null;
    canvas = null;
  }

  function size(): void {
    width = stage.box.clientWidth;
    height = stage.box.clientHeight;
    if (!width || !height) return;
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer?.setSize(width, height, false);
    invalidate();
  }

  function placeLabels(): void {
    for (const label of labels) {
      if (!label.visible) {
        label.el.style.display = "none";
        continue;
      }
      const p = label.fixed ? label.at : apply3(map, label.at);
      tmp.set(p[0], p[1], p[2]).project(camera);
      const shown = tmp.z > -1 && tmp.z < 1 && Math.abs(tmp.x) < 1.1 && Math.abs(tmp.y) < 1.1;
      label.el.style.display = shown ? "" : "none";
      if (shown) label.el.style.transform = `translate(-50%, -50%) translate(${((tmp.x + 1) / 2) * width + label.dx}px, ${((1 - tmp.y) / 2) * height + label.dy}px)`;
    }
  }

  function draw(): void {
    dirty = false;
    if (!width || !height) return;
    camera.updateMatrixWorld();
    placeLabels();
    if (!renderer) return;
    renderer.render(scene, camera);
    if (stage.box.style.backgroundImage) stage.box.style.backgroundImage = "";
  }

  function invalidate(): void {
    dirty = true;
    if (!frame && visible) frame = requestAnimationFrame(tick);
  }

  function tick(now: number): void {
    frame = 0;
    const dt = last ? Math.min(0.1, (now - last) / 1000) : 0;
    last = now;
    clock += dt;
    for (const fn of [...animations]) {
      try {
        fn(clock, dt);
      } catch (e) {
        // A loop that throws would throw sixty times a second: stop it and say why.
        animations.delete(fn);
        reportError(e);
      }
    }
    if (tween) {
      const t = (now - tween.start) / tween.duration;
      map = t >= 1 ? tween.to : lerp3(tween.from, tween.to, ease(t));
      if (t >= 1) tween = null;
      rebuildAll();
    }
    if (spinning) controls.update(dt);
    if (dirty || animations.size || tween || spinning) draw();
    if ((animations.size || tween || spinning) && visible) frame = requestAnimationFrame(tick);
    else last = 0;
  }

  function rebuildAll(): void {
    for (const item of items) if (!item.fixed) item.rebuild();
    dirty = true;
  }

  controls.addEventListener("change", invalidate);
  controls.addEventListener("start", () => {
    // The person took over: the scene stops turning by itself for good.
    spinning = false;
    controls.autoRotate = false;
  });
  stage.surface.addEventListener(
    "wheel",
    (event) => {
      controls.enableZoom = wheelZooms(event, stage.surface);
    },
    { capture: true, passive: true },
  );

  function orbit(dAzimuth: number, dPolar: number): void {
    const offset = camera.position.clone().sub(controls.target);
    const r = offset.length();
    const azimuth = Math.atan2(offset.y, offset.x) + dAzimuth;
    const polar = Math.min(Math.PI - 0.05, Math.max(0.05, Math.acos(Math.min(1, Math.max(-1, offset.z / r))) + dPolar));
    camera.position.set(controls.target.x + r * Math.sin(polar) * Math.cos(azimuth), controls.target.y + r * Math.sin(polar) * Math.sin(azimuth), controls.target.z + r * Math.cos(polar));
    controls.update();
    invalidate();
  }

  function zoom(factor: number): void {
    const offset = camera.position.clone().sub(controls.target);
    const r = Math.min(controls.maxDistance, Math.max(controls.minDistance, offset.length() * factor));
    camera.position.copy(controls.target).add(offset.setLength(r));
    controls.update();
    invalidate();
  }

  function resetView(): void {
    camera.position.set(...home);
    controls.target.set(...homeTarget);
    controls.update();
    invalidate();
  }

  stage.surface.addEventListener("keydown", (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const step = Math.PI / 18;
    const keys: Record<string, () => void> = {
      ArrowLeft: () => orbit(-step, 0),
      ArrowRight: () => orbit(step, 0),
      ArrowUp: () => orbit(0, -step),
      ArrowDown: () => orbit(0, step),
      "+": () => zoom(0.8),
      "=": () => zoom(0.8),
      "-": () => zoom(1.25),
      Home: resetView,
      "0": resetView,
    };
    const run = keys[event.key];
    if (!run) return;
    event.preventDefault();
    spinning = false;
    controls.autoRotate = false;
    run();
  });

  new ResizeObserver(size).observe(stage.box);
  watchVisible(stage.box, (now) => {
    visible = now;
    clearTimeout(suspendTimer);
    if (now) {
      mount();
      invalidate();
    } else {
      suspendTimer = setTimeout(() => release(true), 4000);
    }
  });
  onTheme(() => {
    for (const item of [...referenceItems, ...items]) item.recolor();
    invalidate();
  });
  mount();

  /* ---------- the things a scene can hold ---------- */

  const P = (p: Vec3, fixed: boolean): Vec3 => (fixed ? p : apply3(map, p));
  const unit = R;

  function lineMaterial(spec: unknown, at: string, width2 = 2, dashed = false, opacity = 1): LineMaterial {
    return new LineMaterial({ color: threeColor(spec, at), linewidth: width2, dashed, dashSize: unit * 0.045, gapSize: unit * 0.035, transparent: opacity < 1, opacity, depthWrite: opacity >= 1 });
  }

  function makeLabel(text: unknown, at: Vec3, fixed: boolean, spec: unknown, where: string, dx = 0, dy = 0): Label & { remove(): void } {
    const el = h("div", { class: "viz-label3d" }, String(text));
    if (spec !== undefined) {
      rgba(spec, where);
      el.style.color = String(spec);
    }
    labelLayer.append(el);
    const label = { el, at, fixed, dx, dy, visible: true, remove: () => (el.remove(), void labels.delete(label)) };
    labels.add(label);
    return label;
  }

  function register<T extends Item>(item: T, into = items, parent = content): T {
    into.add(item);
    parent.add(item.object);
    item.rebuild();
    invalidate();
    return item;
  }

  /** What every handle offers besides its own `set`. */
  function handle<T extends object>(item: Item, extra: T, label?: Label & { remove(): void }) {
    return {
      object: item.object,
      ...extra,
      /** Hides or shows it without removing it. */
      show(on = true) {
        item.object.visible = Boolean(on);
        if (label) label.visible = Boolean(on);
        invalidate();
        return this;
      },
      remove() {
        if (!items.delete(item)) referenceItems.delete(item);
        item.object.removeFromParent();
        item.dispose();
        label?.remove();
        invalidate();
      },
    };
  }

  function arrow(opts: Common & { width?: number }, at: string) {
    const material = new THREE.MeshBasicMaterial({ color: threeColor(opts.color ?? colors.blue, at) });
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 12), material);
    const head = new THREE.Mesh(new THREE.ConeGeometry(1, 1, 20), material);
    const object = new THREE.Group().add(shaft, head);
    const w = opts.width ?? 1;
    return {
      object,
      material,
      place(from: Vec3, to: Vec3) {
        const dir = new THREE.Vector3(to[0] - from[0], to[1] - from[1], to[2] - from[2]);
        const length = dir.length();
        object.visible = length > unit * 1e-6;
        if (!object.visible) return;
        dir.divideScalar(length);
        const headLength = Math.min(unit * 0.11 * Math.sqrt(w), length * 0.45);
        const body = length - headLength;
        const q = new THREE.Quaternion().setFromUnitVectors(UP, dir);
        shaft.quaternion.copy(q);
        head.quaternion.copy(q);
        shaft.scale.set(unit * 0.011 * w, body, unit * 0.011 * w);
        shaft.position.set(from[0], from[1], from[2]).addScaledVector(dir, body / 2);
        head.scale.set(headLength * 0.36, headLength, headLength * 0.36);
        head.position.set(to[0], to[1], to[2]).addScaledVector(dir, -headLength / 2);
      },
      dispose() {
        shaft.geometry.dispose();
        head.geometry.dispose();
        material.dispose();
      },
    };
  }

  const api = {
    THREE,
    /** The three.js scene, camera and controls, for anything the helpers don't cover. Call `render()` after changing them. */
    scene,
    camera,
    controls,
    el: stage.box,

    /** Asks for a new frame: needed only after changing three.js objects directly. */
    render() {
      invalidate();
      return api;
    },

    /** Moves the camera to `position`, looking at `target` (the origin unless given). */
    view(position: unknown, target?: unknown) {
      camera.position.set(...vec3(position, "scene.view(position, target)", "position"));
      if (target !== undefined) controls.target.set(...vec3(target, "scene.view(position, target)", "target"));
      controls.update();
      invalidate();
      return api;
    },

    /** The x, y and z axes with ticks; called for you unless the scene was made with `axes: false`. */
    axes(opts: { size?: unknown; labels?: unknown; step?: unknown; numbers?: boolean; color?: unknown } = {}) {
      const at = "scene.axes({ size, labels, step })";
      axesHandle?.remove();
      const size2 = opts.size === undefined ? R : num(opts.size, at, "size");
      const given = opts.labels === undefined ? ["x", "y", "z"] : opts.labels;
      if (!Array.isArray(given) || given.length !== 3) fail(at, `labels must be three names, got ${show(opts.labels)}`, 'For example labels: ["x", "y", "z"].');
      const names = given as unknown[];
      const step = opts.step === undefined ? niceStep(size2 * 2, 8) : num(opts.step, at, "step");
      if (!(step > 0)) fail(at, `step must be positive, got ${show(opts.step)}`, "For example step: 1.");
      const spec = opts.color ?? "color-mix(in oklab, var(--fg) 55%, var(--bg))";
      const lines: Vec3[] = [];
      const tick = size2 * 0.018;
      const made: Array<Label & { remove(): void }> = [];
      const dirs: Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
      const count = Math.floor(size2 / step + 1e-9);
      dirs.forEach((d, axis) => {
        lines.push([-d[0] * size2, -d[1] * size2, -d[2] * size2], [d[0] * size2, d[1] * size2, d[2] * size2]);
        // Ticks stick out along a neighbouring axis: sideways for x and y, toward x for z.
        const side = dirs[axis === 2 ? 0 : axis === 0 ? 1 : 0]!;
        for (let k = -count; k <= count; k++) {
          if (k === 0) continue;
          const c: Vec3 = [d[0] * k * step, d[1] * k * step, d[2] * k * step];
          lines.push([c[0] - side[0] * tick, c[1] - side[1] * tick, c[2] - side[2] * tick], [c[0] + side[0] * tick, c[1] + side[1] * tick, c[2] + side[2] * tick]);
          // Numbers on the positive side only, thinned so they never crowd.
          if (opts.numbers !== false && k > 0 && (count <= 3 || k % 2 === 0)) {
            const label = makeLabel(fmt(k * step, 6), [c[0] - side[0] * tick * 3.2, c[1] - side[1] * tick * 3.2, c[2] - side[2] * tick * 3.2], true, undefined, at);
            label.el.classList.add("viz-tick");
            made.push(label);
          }
        }
        const name = makeLabel(names[axis], [d[0] * size2 * 1.07, d[1] * size2 * 1.07, d[2] * size2 * 1.07], true, undefined, at);
        name.el.classList.add("viz-axis-name");
        made.push(name);
      });
      const flat = new Float32Array(lines.length * 3);
      lines.forEach((p, i) => flat.set(p, i * 3));
      const geometry = new LineSegmentsGeometry();
      geometry.setPositions(flat);
      const material = lineMaterial(spec, at, 1.4);
      const object = new LineSegments2(geometry, material);
      const item: Item = {
        object,
        fixed: true,
        rebuild() {},
        recolor: () => void material.color.copy(threeColor(spec, at)),
        dispose() {
          geometry.dispose();
          material.dispose();
          for (const label of made) label.remove();
        },
      };
      register(item, referenceItems, reference);
      axesHandle = handle(item, {});
      return axesHandle;
    },

    /** A grid on the xy-plane; called for you unless the scene was made with `grid: false`. */
    grid(opts: { size?: unknown; step?: unknown; color?: unknown } = {}) {
      const at = "scene.grid({ size, step })";
      gridHandle?.remove();
      const size2 = opts.size === undefined ? R : num(opts.size, at, "size");
      const step = opts.step === undefined ? niceStep(size2 * 2, 8) : num(opts.step, at, "step");
      if (!(step > 0) || size2 / step > 200) fail(at, `step must be positive and no finer than size / 200, got ${show(opts.step)}`, "For example step: 1.");
      // A fixed share of the text colour, so the grid is as faint on a dark page as on a light one.
      const spec = opts.color ?? "color-mix(in oklab, var(--fg) 15%, var(--bg))";
      const count = Math.floor(size2 / step + 1e-9);
      const reach = count * step;
      const positions: number[] = [];
      for (let k = -count; k <= count; k++) {
        if (k === 0) continue;
        positions.push(k * step, -reach, 0, k * step, reach, 0, -reach, k * step, 0, reach, k * step, 0);
      }
      const geometry = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
      const material = new THREE.LineBasicMaterial({ color: threeColor(spec, at), depthWrite: false });
      const item: Item = {
        object: new THREE.LineSegments(geometry, material),
        fixed: true,
        rebuild() {},
        recolor: () => void material.color.copy(threeColor(spec, at)),
        dispose() {
          geometry.dispose();
          material.dispose();
        },
      };
      register(item, referenceItems, reference);
      gridHandle = handle(item, {});
      return gridHandle;
    },

    /** An arrow for the vector `v`, from the origin unless `from` is given. `.set(v, from)` moves it. */
    vector(v: unknown, opts: Common & { from?: unknown; label?: unknown; width?: number } = {}) {
      const at = "scene.vector(v, { from, color, label })";
      let vec = vec3(v, at, "v");
      let from = opts.from === undefined ? ([0, 0, 0] as Vec3) : vec3(opts.from, at, "from");
      const fixed = opts.fixed === true;
      const shape = arrow(opts, at);
      const label = opts.label === undefined ? undefined : makeLabel(opts.label, [0, 0, 0], true, opts.color ?? colors.blue, at);
      const item: Item = {
        object: shape.object,
        fixed,
        rebuild() {
          const a = P(from, fixed);
          const b = P([from[0] + vec[0], from[1] + vec[1], from[2] + vec[2]], fixed);
          shape.place(a, b);
          if (label) {
            const length = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) || 1;
            const push = unit * 0.07;
            label.at = [b[0] + ((b[0] - a[0]) / length) * push, b[1] + ((b[1] - a[1]) / length) * push, b[2] + ((b[2] - a[2]) / length) * push];
          }
        },
        recolor: () => void shape.material.color.copy(threeColor(opts.color ?? colors.blue, at)),
        dispose: shape.dispose,
      };
      register(item);
      return handle(
        item,
        {
          set(next: unknown, nextFrom?: unknown) {
            vec = vec3(next, "vector.set(v, from)", "v");
            const origin = fromOf(nextFrom);
            if (origin !== undefined) from = vec3(origin, "vector.set(v, from)", "from");
            item.rebuild();
            invalidate();
            return this;
          },
        },
        label,
      );
    },

    /** A dot at `p`. `.set(p)` moves it. */
    point(p: unknown, opts: Common & { label?: unknown; size?: number } = {}) {
      const at = "scene.point(p, { color, label, size })";
      let pos = vec3(p, at, "p");
      const fixed = opts.fixed === true;
      const material = new THREE.MeshBasicMaterial({ color: threeColor(opts.color ?? colors.orange, at) });
      const geometry = new THREE.SphereGeometry(unit * 0.028 * (opts.size ?? 1), 20, 14);
      const object = new THREE.Mesh(geometry, material);
      const label = opts.label === undefined ? undefined : makeLabel(opts.label, pos, true, opts.color ?? colors.orange, at, 0, -14);
      const item: Item = {
        object,
        fixed,
        rebuild() {
          const q = P(pos, fixed);
          object.position.set(q[0], q[1], q[2]);
          if (label) label.at = q;
        },
        recolor: () => void material.color.copy(threeColor(opts.color ?? colors.orange, at)),
        dispose() {
          geometry.dispose();
          material.dispose();
        },
      };
      register(item);
      return handle(
        item,
        {
          set(next: unknown) {
            pos = vec3(next, "point.set(p)", "p");
            item.rebuild();
            invalidate();
            return this;
          },
        },
        label,
      );
    },

    /** A path through `points`. `.set(points)` replaces them. */
    polyline(points: unknown, opts: Common & { width?: number; dashed?: boolean; closed?: boolean; opacity?: number } = {}) {
      const at = "scene.polyline(points, { color, width, dashed, closed })";
      const read = (value: unknown, where: string): Vec3[] => {
        if (!Array.isArray(value) || value.length < 2) fail(where, `points must be a list of at least two points, got ${show(value)}`, "For example [[0, 0, 0], [1, 0, 0], [1, 1, 1]].");
        return value.map((q, i) => vec3(q, where, `point ${i}`));
      };
      let pts = read(points, at);
      const fixed = opts.fixed === true;
      const spec = opts.color ?? colors.blue;
      const material = lineMaterial(spec, at, opts.width ?? 2, opts.dashed === true, opts.opacity ?? 1);
      const object = new LineSegments2(new LineSegmentsGeometry(), material);
      const item: Item = {
        object,
        fixed,
        rebuild: () => setSegments(object, pairs(pts.map((q) => P(q, fixed)), opts.closed === true)),
        recolor: () => void material.color.copy(threeColor(spec, at)),
        dispose() {
          object.geometry.dispose();
          material.dispose();
        },
      };
      register(item);
      return handle(item, {
        set(next: unknown) {
          pts = read(next, "polyline.set(points)");
          item.rebuild();
          invalidate();
          return this;
        },
      });
    },

    /** The segment from `a` to `b`. `.set(a, b)` moves it. */
    line(a: unknown, b: unknown, opts: Common & { width?: number; dashed?: boolean; opacity?: number } = {}) {
      const at = "scene.line(a, b, { color, width, dashed })";
      const line = api.polyline([vec3(a, at, "a"), vec3(b, at, "b")], opts);
      const { set, ...rest } = line;
      return {
        ...rest,
        set(a2: unknown, b2: unknown) {
          set.call(line, [vec3(a2, "line.set(a, b)", "a"), vec3(b2, "line.set(a, b)", "b")]);
          return this;
        },
      };
    },

    /** The curve `t => [x, y, z]` for t from t0 to t1. `.set(fn, [t0, t1])` redraws it. */
    curve(f: unknown, tRange?: unknown, opts: Common & { width?: number; dashed?: boolean; steps?: number; opacity?: number } = {}) {
      const at = "scene.curve(t => [x, y, z], [t0, t1], { color, steps })";
      let func = checkFn(f, at, "t => [Math.cos(t), Math.sin(t), t / 4]");
      let span = checkRange(tRange, at, "the range", [0, 1]);
      const steps = Math.min(4000, Math.max(2, Math.round(opts.steps ?? 240)));
      const fixed = opts.fixed === true;
      const spec = opts.color ?? colors.blue;
      const material = lineMaterial(spec, at, opts.width ?? 2.5, opts.dashed === true, opts.opacity ?? 1);
      const object = new LineSegments2(new LineSegmentsGeometry(), material);
      let base: Array<Vec3 | null> = [];
      const sample = () => {
        base = [];
        for (let i = 0; i <= steps; i++) {
          const t = span[0] + ((span[1] - span[0]) * i) / steps;
          const q = func(t);
          const ok = Array.isArray(q) && q.length >= 2 && q.length <= 3 && q.every((x) => typeof x === "number");
          if (!ok) fail(at, `the function must return [x, y, z], but at t = ${fmt(t, 4)} it returned ${show(q)}`, "Return an array of three numbers for every t in the range.");
          const pt: Vec3 = [q[0] as number, q[1] as number, (q[2] as number | undefined) ?? 0];
          base.push(pt.every(Number.isFinite) ? pt : null);
        }
      };
      const item: Item = {
        object,
        fixed,
        rebuild() {
          // A gap where the curve isn't defined, rather than a line across it.
          const out: number[] = [];
          for (let i = 0; i < base.length - 1; i++) {
            const a = base[i];
            const b = base[i + 1];
            if (a && b) out.push(...P(a, fixed), ...P(b, fixed));
          }
          setSegments(object, new Float32Array(out));
        },
        recolor: () => void material.color.copy(threeColor(spec, at)),
        dispose() {
          object.geometry.dispose();
          material.dispose();
        },
      };
      sample();
      register(item);
      return handle(item, {
        set(nextFn?: unknown, nextRange?: unknown) {
          if (nextFn !== undefined) func = checkFn(nextFn, "curve.set(fn, [t0, t1])", "t => [Math.cos(t), Math.sin(t), t / 4]");
          if (nextRange !== undefined) span = checkRange(nextRange, "curve.set(fn, [t0, t1])", "the range");
          sample();
          item.rebuild();
          invalidate();
          return this;
        },
      });
    },

    /** The plane through `point` with the given `normal`, drawn as a patch. `.set({ normal, point })` moves it. */
    plane(opts: Common & { normal?: unknown; point?: unknown; size?: unknown; opacity?: number } = {}) {
      const at = "scene.plane({ normal, point, size, color })";
      const half = opts.size === undefined ? R * 0.85 : num(opts.size, at, "size");
      const corners = (normal: unknown, point: unknown): Vec3[] => {
        const n = new THREE.Vector3(...vec3(normal ?? [0, 0, 1], at, "normal"));
        if (n.lengthSq() === 0) fail(at, "the normal is the zero vector", "Give a non-zero normal such as [0, 0, 1].");
        n.normalize();
        const p = vec3(point ?? [0, 0, 0], at, "point");
        // Two directions in the plane; start from whichever axis is least like the normal.
        const seed = Math.abs(n.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
        const u = new THREE.Vector3().crossVectors(seed, n).normalize().multiplyScalar(half);
        const w = new THREE.Vector3().crossVectors(n, u).normalize().multiplyScalar(half);
        return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => [p[0] + u.x * i! + w.x * j!, p[1] + u.y * i! + w.y * j!, p[2] + u.z * i! + w.z * j!]);
      };
      return patch(corners(opts.normal, opts.point), opts, at, (set) => ({
        set(next: { normal?: unknown; point?: unknown } = {}) {
          set(corners(next.normal ?? opts.normal, next.point ?? opts.point));
          return this;
        },
      }));
    },

    /** The parallelogram on `u` and `v`, and faintly the plane they span. `.set(u, v)` redraws it. */
    span(u: unknown, v: unknown, opts: Common & { plane?: boolean; opacity?: number } = {}) {
      const at = "scene.span(u, v, { color, plane })";
      const fixed = opts.fixed === true;
      const spec = opts.color ?? colors.purple;
      const corners = (a: Vec3, b: Vec3): Vec3[] => [[0, 0, 0], a, [a[0] + b[0], a[1] + b[1], a[2] + b[2]], b];
      // The plane itself: a patch through the origin, far wider than the parallelogram.
      const wide = (a: Vec3, b: Vec3): Vec3[] | null => {
        const x = new THREE.Vector3(...a);
        const y = new THREE.Vector3(...b);
        const n = new THREE.Vector3().crossVectors(x, y);
        if (n.length() < 1e-9 * Math.max(1, x.length() * y.length())) return null;
        x.normalize();
        y.crossVectors(n, x).normalize();
        const s = R * 0.95;
        return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => [(x.x * i! + y.x * j!) * s, (x.y * i! + y.y * j!) * s, (x.z * i! + y.z * j!) * s]);
      };
      let a = vec3(u, at, "u");
      let b = vec3(v, at, "v");
      const near = patch(corners(a, b), { ...opts, color: spec, opacity: opts.opacity ?? 0.32 }, at, () => ({}));
      const far = opts.plane === false ? null : patch(wide(a, b) ?? corners(a, b), { color: spec, fixed, opacity: 0.09, outline: false }, at, () => ({}));
      far?.show(wide(a, b) !== null);
      return {
        object: near.object,
        set(nextU: unknown, nextV: unknown) {
          a = vec3(nextU, "span.set(u, v)", "u");
          b = vec3(nextV, "span.set(u, v)", "v");
          near.points(corners(a, b));
          const w = wide(a, b);
          if (far && w) far.points(w);
          far?.show(w !== null);
          return this;
        },
        show(on = true) {
          near.show(on);
          far?.show(on && wide(a, b) !== null);
          return this;
        },
        remove() {
          near.remove();
          far?.remove();
        },
      };
    },

    /** The unit cube (or one of side `size` at `corner`), as edges and faint faces: the thing to watch under `transform`. */
    cube(opts: Common & { size?: unknown; corner?: unknown; opacity?: number } = {}) {
      const at = "scene.cube({ size, corner, color })";
      const s = opts.size === undefined ? 1 : num(opts.size, at, "size");
      const o = opts.corner === undefined ? ([0, 0, 0] as Vec3) : vec3(opts.corner, at, "corner");
      const fixed = opts.fixed === true;
      const spec = opts.color ?? colors.blue;
      const base: Vec3[] = [];
      for (const k of [0, 1]) for (const j of [0, 1]) for (const i of [0, 1]) base.push([o[0] + i * s, o[1] + j * s, o[2] + k * s]);
      const edges = [0, 1, 2, 3, 4, 5, 6, 7, 0, 2, 1, 3, 4, 6, 5, 7, 0, 4, 1, 5, 2, 6, 3, 7];
      const faces = [0, 1, 3, 0, 3, 2, 4, 5, 7, 4, 7, 6, 0, 1, 5, 0, 5, 4, 2, 3, 7, 2, 7, 6, 0, 2, 6, 0, 6, 4, 1, 3, 7, 1, 7, 5];
      const fill = new THREE.Mesh(new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(new Float32Array(24), 3)).setIndex(faces), new THREE.MeshBasicMaterial({ color: threeColor(spec, at), transparent: true, opacity: opts.opacity ?? 0.12, side: THREE.DoubleSide, depthWrite: false }));
      const outline = new LineSegments2(new LineSegmentsGeometry(), lineMaterial(spec, at, 2));
      const object = new THREE.Group().add(fill, outline);
      const item: Item = {
        object,
        fixed,
        rebuild() {
          const pts = base.map((q) => P(q, fixed));
          const position = fill.geometry.getAttribute("position") as THREE.BufferAttribute;
          pts.forEach((q, i) => position.setXYZ(i, q[0], q[1], q[2]));
          position.needsUpdate = true;
          fill.geometry.computeBoundingSphere();
          const flat = new Float32Array(edges.length * 3);
          edges.forEach((e, i) => flat.set(pts[e]!, i * 3));
          setSegments(outline, flat);
        },
        recolor() {
          fill.material.color.copy(threeColor(spec, at));
          outline.material.color.copy(threeColor(spec, at));
        },
        dispose() {
          fill.geometry.dispose();
          fill.material.dispose();
          outline.geometry.dispose();
          outline.material.dispose();
        },
      };
      register(item);
      return handle(item, {});
    },

    /** The graph z = f(x, y) over a rectangle. `.set(f)` redraws it. */
    surface(f: unknown, opts: Common & { x?: unknown; y?: unknown; z?: unknown; steps?: number; wire?: boolean; opacity?: number } = {}) {
      const at = "scene.surface((x, y) => z, { x: [a, b], y: [c, d] })";
      let func = checkFn(f, at, "(x, y) => x * x - y * y");
      const xs = checkRange(opts.x, at, "x", [-R, R]);
      const ys = checkRange(opts.y, at, "y", [-R, R]);
      // Heights far outside the scene (near a pole) are left out rather than drawn as spikes.
      const zs = checkRange(opts.z, at, "z", [-R * 2.5, R * 2.5]);
      return sheet(
        (i, j) => {
          const x = xs[0] + (xs[1] - xs[0]) * i;
          const y = ys[0] + (ys[1] - ys[0]) * j;
          const z = func(x, y);
          if (typeof z !== "number") fail(at, `the function must return a number, but at (${fmt(x)}, ${fmt(y)}) it returned ${show(z)}`, "Return the height z for every x and y; for a parametric surface use scene.parametric((u, v) => [x, y, z]).");
          return Number.isFinite(z) && z >= zs[0] && z <= zs[1] ? [x, y, z] : null;
        },
        opts,
        at,
        (next: unknown) => (func = checkFn(next, "surface.set(f)", "(x, y) => x * x - y * y")),
      );
    },

    /** The surface `(u, v) => [x, y, z]`, u and v from 0 to 1 unless given. `.set(f)` redraws it. */
    parametric(f: unknown, opts: Common & { u?: unknown; v?: unknown; steps?: number; wire?: boolean; opacity?: number } = {}) {
      const at = "scene.parametric((u, v) => [x, y, z], { u: [a, b], v: [c, d] })";
      let func = checkFn(f, at, "(u, v) => [Math.cos(u) * Math.sin(v), Math.sin(u) * Math.sin(v), Math.cos(v)]");
      const us = checkRange(opts.u, at, "u", [0, 1]);
      const vs = checkRange(opts.v, at, "v", [0, 1]);
      return sheet(
        (i, j) => {
          const u = us[0] + (us[1] - us[0]) * i;
          const v = vs[0] + (vs[1] - vs[0]) * j;
          const q = func(u, v);
          const ok = Array.isArray(q) && q.length === 3 && q.every((x) => typeof x === "number");
          if (!ok) fail(at, `the function must return [x, y, z], but at (${fmt(u)}, ${fmt(v)}) it returned ${show(q)}`, "Return an array of three numbers for every u and v.");
          return (q as number[]).every(Number.isFinite) ? (q as Vec3) : null;
        },
        opts,
        at,
        (next: unknown) => (func = checkFn(next, "parametric.set(f)", "(u, v) => [u, v, u * v]")),
      );
    },

    /** Text that stays at a point in space as the scene turns. `.set(text, position)` changes it. */
    label(text: unknown, position: unknown, opts: Common & { offset?: [number, number] } = {}) {
      const at = "scene.label(text, position, { color })";
      if (text === undefined || text === null || typeof text === "object") fail(at, `the text must be a string, got ${show(text)}`, 'For example scene.label("v", [1, 2, 0]).');
      const label = makeLabel(text, vec3(position, at, "position"), opts.fixed === true, opts.color, at, opts.offset?.[0] ?? 0, opts.offset?.[1] ?? 0);
      invalidate();
      return {
        el: label.el,
        /** `set(text, position)`, or just one of them: a string is the text, an array the position. */
        set(a: unknown, b?: unknown) {
          const position = b !== undefined ? b : typeof a === "string" || typeof a === "number" ? undefined : a;
          if (b !== undefined || position === undefined) label.el.textContent = String(a);
          if (position !== undefined) label.at = vec3(position, "label.set(text, position)", "position");
          invalidate();
          return this;
        },
        text(next: unknown) {
          label.el.textContent = String(next);
          return this;
        },
        show(on = true) {
          label.visible = Boolean(on);
          invalidate();
          return this;
        },
        remove() {
          label.remove();
          invalidate();
        },
      };
    },

    /**
     * Shows everything in the scene (but the axes, the grid and anything made
     * with `fixed: true`) under the linear map `M`, gliding there from the map
     * it had (the identity at first). `animate: false` jumps.
     */
    transform(matrix: unknown, opts: { animate?: boolean; duration?: number } = {}) {
      const at = "scene.transform(M, { animate, duration })";
      const to = mat3(matrix, at);
      const seconds = opts.duration === undefined ? 1.2 : num(opts.duration, at, "duration");
      if (opts.animate === false || seconds <= 0 || !mayAnimate()) {
        tween = null;
        map = to;
        rebuildAll();
      } else {
        tween = { from: map, to, start: performance.now(), duration: seconds * 1000 };
      }
      invalidate();
      return api;
    },

    /** The map the scene is showing now, as rows. */
    get matrix(): number[][] {
      return map.map((row) => [...row]);
    },

    /**
     * Calls `fn(t, dt)` every frame (seconds since it started, seconds since
     * the last frame). Returns a function that stops it. When the person has
     * asked for less motion it runs once, unless a button of theirs started it.
     */
    animate(f: unknown) {
      const run = checkFn(f, "scene.animate((t, dt) => …)", "(t) => v.set([Math.cos(t), Math.sin(t), 0])") as (t: number, dt: number) => void;
      if (!mayAnimate()) {
        guarded(() => run(0, 0));
        invalidate();
        return () => {};
      }
      let t = 0;
      const step = (_clock: number, dt: number) => {
        t += dt;
        run(t, dt);
      };
      animations.add(step);
      invalidate();
      return () => void animations.delete(step);
    },

    /** Removes one thing a scene method returned. */
    remove(target: unknown) {
      if (!target || typeof (target as { remove?: unknown }).remove !== "function") fail("scene.remove(handle)", `expected something a scene method returned, got ${show(target)}`, "Keep what scene.vector(…) returns and pass that, or call its own .remove().");
      (target as { remove(): void }).remove();
      return api;
    },

    /** Removes everything but the axes and the grid, and goes back to the identity map. */
    clear() {
      for (const item of [...items]) {
        item.object.removeFromParent();
        item.dispose();
      }
      items.clear();
      for (const label of [...labels]) if (!label.el.classList.contains("viz-tick") && !label.el.classList.contains("viz-axis-name")) label.el.remove(), labels.delete(label);
      animations.clear();
      tween = null;
      map = IDENTITY3;
      invalidate();
      return api;
    },
  };

  /** A flat four-cornered patch: translucent, outlined, shown under the map by mapping its corners. */
  function patch<T extends object>(start: Vec3[], opts: Common & { opacity?: number; outline?: boolean }, at: string, extra: (set: (corners: Vec3[]) => void) => T) {
    let corners = start;
    const fixed = opts.fixed === true;
    const spec = opts.color ?? colors.green;
    const fill = new THREE.Mesh(new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(new Float32Array(12), 3)).setIndex([0, 1, 2, 0, 2, 3]), new THREE.MeshBasicMaterial({ color: threeColor(spec, at), transparent: true, opacity: opts.opacity ?? 0.22, side: THREE.DoubleSide, depthWrite: false }));
    const outline = opts.outline === false ? null : new LineSegments2(new LineSegmentsGeometry(), lineMaterial(spec, at, 1.5, false, 0.8));
    const object = new THREE.Group().add(fill);
    if (outline) object.add(outline);
    const item: Item = {
      object,
      fixed,
      rebuild() {
        const pts = corners.map((q) => P(q, fixed));
        const position = fill.geometry.getAttribute("position") as THREE.BufferAttribute;
        pts.forEach((q, i) => position.setXYZ(i, q[0], q[1], q[2]));
        position.needsUpdate = true;
        fill.geometry.computeBoundingSphere();
        if (outline) setSegments(outline, pairs(pts, true));
      },
      recolor() {
        fill.material.color.copy(threeColor(spec, at));
        outline?.material.color.copy(threeColor(spec, at));
      },
      dispose() {
        fill.geometry.dispose();
        fill.material.dispose();
        outline?.geometry.dispose();
        outline?.material.dispose();
      },
    };
    register(item);
    const points = (next: Vec3[]) => {
      corners = next;
      item.rebuild();
      invalidate();
    };
    return { ...handle(item, extra(points)), points };
  }

  /** A surface sampled on a grid of the unit square: shaded, coloured by height unless given a colour, with a few grid lines to show its shape. */
  function sheet(sample: (i: number, j: number) => Vec3 | null, opts: Common & { steps?: number; wire?: boolean; opacity?: number }, at: string, replace: (next: unknown) => void) {
    const n = Math.min(160, Math.max(4, Math.round(opts.steps ?? 48)));
    const fixed = opts.fixed === true;
    const side = n + 1;
    const base = new Float32Array(side * side * 3);
    const valid = new Uint8Array(side * side);
    const position = new THREE.BufferAttribute(new Float32Array(side * side * 3), 3);
    const colour = new THREE.BufferAttribute(new Float32Array(side * side * 3), 3);
    const geometry = new THREE.BufferGeometry().setAttribute("position", position).setAttribute("color", colour);
    const opacity = opts.opacity ?? 0.92;
    const material = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, transparent: opacity < 1, opacity, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
    const mesh = new THREE.Mesh(geometry, material);
    const object = new THREE.Group().add(mesh);
    const wireMaterial = new THREE.LineBasicMaterial({ color: threeColor("var(--fg)", at), transparent: true, opacity: 0.28 });
    const wire = opts.wire === false ? null : new THREE.LineSegments(new THREE.BufferGeometry(), wireMaterial);
    if (wire) object.add(wire);
    const every = Math.max(1, Math.round(n / 12));
    const c = new THREE.Color();

    const evaluate = () => {
      let low = Infinity;
      let high = -Infinity;
      for (let j = 0; j < side; j++) {
        for (let i = 0; i < side; i++) {
          const k = j * side + i;
          const q = sample(i / n, j / n);
          valid[k] = q ? 1 : 0;
          if (!q) continue;
          base.set(q, k * 3);
          low = Math.min(low, q[2]);
          high = Math.max(high, q[2]);
        }
      }
      const index: number[] = [];
      for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) {
          const a = j * side + i;
          const b = a + 1;
          const d = a + side;
          const e = d + 1;
          // A cell with a corner missing is left open: that is where the function isn't defined.
          if (valid[a] && valid[b] && valid[d] && valid[e]) index.push(a, b, e, a, e, d);
        }
      }
      geometry.setIndex(index);
      const fixedColour = opts.color === undefined ? null : threeColor(opts.color, at);
      for (let k = 0; k < side * side; k++) {
        if (fixedColour) c.copy(fixedColour);
        else ramp(high > low ? (base[k * 3 + 2]! - low) / (high - low) : 0.5, c);
        colour.setXYZ(k, c.r, c.g, c.b);
      }
      colour.needsUpdate = true;
    };

    const item: Item = {
      object,
      fixed,
      rebuild() {
        for (let k = 0; k < side * side; k++) {
          if (!valid[k]) {
            position.setXYZ(k, 0, 0, 0);
            continue;
          }
          const q = P([base[k * 3]!, base[k * 3 + 1]!, base[k * 3 + 2]!], fixed);
          position.setXYZ(k, q[0], q[1], q[2]);
        }
        position.needsUpdate = true;
        geometry.computeVertexNormals();
        geometry.computeBoundingSphere();
        if (wire) {
          const out: number[] = [];
          const push = (a: number, b: number) => {
            if (valid[a] && valid[b]) out.push(position.getX(a), position.getY(a), position.getZ(a), position.getX(b), position.getY(b), position.getZ(b));
          };
          for (let j = 0; j < side; j += every) for (let i = 0; i < n; i++) push(j * side + i, j * side + i + 1);
          for (let i = 0; i < side; i += every) for (let j = 0; j < n; j++) push(j * side + i, (j + 1) * side + i);
          wire.geometry.dispose();
          wire.geometry = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(out, 3));
        }
      },
      recolor() {
        wireMaterial.color.copy(threeColor("var(--fg)", at));
        if (opts.color !== undefined) {
          evaluate();
        }
      },
      dispose() {
        geometry.dispose();
        material.dispose();
        wire?.geometry.dispose();
        wireMaterial.dispose();
      },
    };
    evaluate();
    register(item);
    return handle(item, {
      set(next: unknown) {
        replace(next);
        evaluate();
        item.rebuild();
        invalidate();
        return this;
      },
    });
  }

  let axesHandle: { remove(): void } | undefined;
  let gridHandle: { remove(): void } | undefined;
  if (options.grid !== false) api.grid();
  if (options.axes !== false) api.axes();
  return api;
}

export { OrbitControls, THREE };
