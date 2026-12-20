import http from "node:http";
import type { AddressInfo } from "node:net";
import { expect, startCore, test, type Core } from "./core";

/**
 * An ```interactive fence in a reply: the HTML a model wrote runs in a
 * sandboxed frame with three.js and the `viz` helpers. The figure draws and
 * its controls work; a script that fails shows its error and its source; the
 * frame reaches nothing (not the network, not the app, not the page around
 * it); and the page takes nothing on trust from the frame.
 */

let core: Core | undefined;
test.afterEach(async () => {
  await core?.stop();
  core = undefined;
});

type Page = import("@playwright/test").Page;

async function ask(page: Page, body: string, after = "") {
  core = await startCore({ script: { claude: true, steps: [{ text: `Here it is.\n\n\`\`\`interactive\n${body}\n\`\`\`\n\nTry it.${after}` }] } });
  await core.open(page);
  await page.getByRole("textbox", { name: "Message" }).fill("Show me");
  await page.keyboard.press("Enter");
  const reply = page.locator('[data-role="assistant"]').last();
  await expect(reply.getByText("Try it.")).toBeVisible();
  return reply;
}

const PLOT = `<title>A parabola you can stretch</title>
<p id="intro">y = k·x²</p>
<script>
const p = viz.plot2d({ x: [-4, 4], y: [-1, 9] });
let k = 1;
p.fn(x => k * x * x, { color: viz.colors.blue });
const at2 = viz.readout("y(2)");
viz.slider("k", { min: 0, max: 2, step: 0.25, value: 1 }, v => { k = v; p.redraw(); at2.set(4 * v); });
</script>`;

test("a figure runs in a frame that may only run scripts, and its slider moves its readout", async ({ page }) => {
  const reply = await ask(page, PLOT);
  const iframe = reply.locator("iframe");
  await expect(iframe).toHaveAttribute("title", "A parabola you can stretch");
  // Scripts and nothing else: no same-origin, popups, forms, top navigation, modals or downloads.
  await expect(iframe).toHaveAttribute("sandbox", "allow-scripts");
  await expect(iframe).toHaveAttribute("src", /\/interactive\/frame\.html$/);
  await expect(reply.locator("[data-interactive]")).toHaveAttribute("data-interactive", "ready");

  const frame = reply.frameLocator("iframe");
  await expect(frame.locator("#intro")).toHaveText("y = k·x²");
  const canvas = frame.locator("canvas.viz-canvas");
  await expect(canvas).toBeVisible();
  // Something was drawn: the curve's colour is on the canvas.
  await expect
    .poll(() =>
      canvas.evaluate((c: HTMLCanvasElement) => {
        const data = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
        let blue = 0;
        for (let i = 0; i < data.length; i += 4) if (data[i + 3]! > 200 && data[i + 2]! > 180 && data[i]! < 110) blue++;
        return blue;
      }),
    )
    .toBeGreaterThan(200);

  // The control's callback ran once at the start; moving the slider runs it again.
  const readout = frame.locator(".viz-readout output");
  await expect(readout).toHaveText("4");
  const slider = frame.getByRole("slider", { name: "k" });
  await expect(slider).toHaveValue("1");
  await slider.focus();
  await page.keyboard.press("ArrowRight");
  await expect(slider).toHaveValue("1.25");
  await expect(readout).toHaveText("5");
  await slider.fill("2");
  await expect(readout).toHaveText("8");
  // What is shown beside it, which keeps its decimals so nothing shifts as it moves.
  await expect(slider).toHaveAttribute("aria-valuetext", "2.00");
  await expect(frame.locator(".viz-slider output")).toHaveText("2.00");

  // The frame is as tall as what is in it: the plot and its controls, with nothing to scroll.
  const box = await iframe.boundingBox();
  expect(box!.height).toBeGreaterThan(340);
  expect(box!.height).toBeLessThan(520);
  expect(await frame.locator("html").evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
});

test("the toolbar works from the keyboard: source and back, restart, expand", async ({ page }) => {
  const reply = await ask(page, PLOT);
  const frame = reply.frameLocator("iframe");
  const slider = frame.getByRole("slider", { name: "k" });
  await slider.fill("2");
  await expect(frame.locator(".viz-readout output")).toHaveText("8");

  // Hidden until hovered or focused. The pointer over the figure shows it, though the figure is another document.
  const source = reply.getByRole("button", { name: "Source", exact: true });
  const toolbar = source.locator("xpath=..");
  await expect(toolbar).toHaveCSS("opacity", "0");
  const area = (await reply.locator("iframe").boundingBox())!;
  await page.mouse.move(area.x + area.width / 2, area.y + area.height / 2);
  await expect(toolbar).toHaveCSS("opacity", "1");
  await page.mouse.move(2, 2);
  await expect(toolbar).toHaveCSS("opacity", "0");
  // Focusing it by keyboard shows it too.
  await page.getByRole("textbox", { name: "Message" }).focus();
  await source.focus();
  await expect(toolbar).toHaveCSS("opacity", "1");
  await page.keyboard.press("Enter");
  await expect(reply.locator(".md-code")).toContainText("viz.plot2d({ x: [-4, 4], y: [-1, 9] })");
  await expect(reply.locator("iframe")).toBeHidden();
  // The same button, still focused, now leads back; the figure kept its state meanwhile.
  const figure = reply.getByRole("button", { name: "Figure", exact: true });
  await expect(figure).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(reply.locator(".md-code")).toHaveCount(0);
  await expect(reply.locator("iframe")).toBeVisible();
  await expect(slider).toHaveValue("2");
  await expect(source).toBeFocused();

  // Expand makes the plot taller in place; Collapse puts it back.
  const stage = frame.locator(".viz-stage");
  const before = (await stage.boundingBox())!.height;
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  const expand = reply.getByRole("button", { name: "Expand", exact: true });
  await expect(expand).toBeFocused();
  await expect(expand).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await stage.boundingBox())!.height).toBeGreaterThan(before + 100);
  await expect(slider).toHaveValue("2");
  const collapse = reply.getByRole("button", { name: "Collapse", exact: true });
  await expect(collapse).toHaveAttribute("aria-expanded", "true");
  await collapse.click();
  await expect.poll(async () => (await stage.boundingBox())!.height).toBe(before);

  // Restart is a fresh run of the same source.
  await reply.getByRole("button", { name: "Restart", exact: true }).click();
  await expect(frame.getByRole("slider", { name: "k" })).toHaveValue("1");
  await expect(frame.locator(".viz-readout output")).toHaveText("4");
});

test("the figure follows the app's theme without starting again", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  const reply = await ask(page, PLOT);
  const frame = reply.frameLocator("iframe");
  await frame.getByRole("slider", { name: "k" }).fill("0.5");
  const colours = () => frame.locator("html").evaluate((el) => ({ dark: el.classList.contains("dark"), fg: getComputedStyle(el).getPropertyValue("--fg"), text: getComputedStyle(document.body).color }));
  const light = await colours();
  expect(light.dark).toBe(false);
  await page.emulateMedia({ colorScheme: "dark" });
  await expect.poll(async () => (await colours()).dark).toBe(true);
  const dark = await colours();
  expect(dark.fg).not.toBe(light.fg);
  expect(dark.text).not.toBe(light.text);
  // The page's own text colour, token for token.
  expect(dark.fg).toBe(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--foreground").trim()));
  await expect(frame.getByRole("slider", { name: "k" })).toHaveValue("0.5");
  // See-through, so the figure sits on the chat's own surface.
  expect(await frame.locator("body").evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgba(0, 0, 0, 0)");
});

const SCENE = `<title>Two vectors and their sum</title>
<script>
const s = viz.scene3d({ range: 3 });
const u = [2, 0, 1], v = [0, 2, 1];
s.vector(u, { color: viz.colors.blue, label: "u" });
s.vector(v, { color: viz.colors.orange, label: "v" });
const sum = s.vector(viz.la.add(u, v), { color: viz.colors.green, label: "u + v" });
const len = viz.readout("|u + v|");
viz.slider("scale v", { min: -2, max: 2, step: 0.5, value: 1 }, t => {
  const w = viz.la.add(u, viz.la.scale(v, t));
  sum.set(w);
  len.set(viz.la.norm(w));
});
</script>`;

test("a 3D scene draws, labels its vectors, and turns from the keyboard", async ({ page }) => {
  const reply = await ask(page, SCENE);
  const frame = reply.frameLocator('iframe[title="Two vectors and their sum"]');
  const stage = frame.locator(".viz-stage-3d");
  await expect(stage).toBeVisible();
  // Labels are HTML over the scene, placed by projecting their points.
  await expect(frame.locator(".viz-label3d", { hasText: /^u \+ v$/ })).toBeVisible();
  await expect(frame.locator(".viz-axis-name")).toHaveText(["x", "y", "z"]);
  await expect(frame.locator(".viz-readout output")).toHaveText("3.46");
  await frame.getByRole("slider", { name: "scale v" }).fill("-1");
  await expect(frame.locator(".viz-readout output")).toHaveText("2.83");

  // Where there is no WebGL (some headless machines) the scene says so and the rest still works.
  const canvas = frame.locator("canvas.viz-canvas");
  if ((await canvas.count()) === 0) {
    await expect(frame.getByRole("note")).toHaveText(/needs WebGL/);
    return;
  }
  expect(await canvas.evaluate((c: HTMLCanvasElement) => Boolean(c.getContext("webgl2")))).toBe(true);
  // Arrow keys turn the scene when it has focus: a label moves across the frame.
  const surface = frame.getByRole("application");
  await expect(surface).toHaveAttribute("aria-label", /Arrow keys turn it/);
  const label = frame.locator(".viz-label3d", { hasText: /^u$/ });
  const at = async () => (await label.boundingBox())!.x;
  const before = await at();
  await surface.focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => Math.abs((await at()) - before)).toBeGreaterThan(5);
  // The view buttons are real buttons with names.
  await frame.getByRole("button", { name: "Reset view" }).click();
  await expect.poll(async () => Math.abs((await at()) - before)).toBeLessThan(1);
});

test("a scene far out of view lets go of its graphics context and takes it back", async ({ page }) => {
  // Every message stays mounted, and a browser only allows so many WebGL contexts at once.
  const reply = await ask(page, SCENE, `\n\n${Array.from({ length: 60 }, (_, i) => `Paragraph ${i + 1}.`).join("\n\n")}`);
  const figure = reply.locator("figure[data-interactive]");
  await figure.scrollIntoViewIfNeeded();
  await expect(figure).toHaveAttribute("data-interactive", "ready");
  const frame = reply.frameLocator("iframe");
  const canvas = frame.locator("canvas.viz-canvas");
  await expect(frame.locator(".viz-stage-3d")).toBeVisible();
  test.skip((await canvas.count()) === 0, "no WebGL on this machine");

  await reply.getByText("Paragraph 60.").scrollIntoViewIfNeeded();
  await expect(figure).not.toBeInViewport();
  await expect(canvas).toHaveCount(0, { timeout: 15_000 });
  // A picture of the last frame stands in, so scrolling back never shows a hole.
  const picture = () => frame.locator(".viz-stage-3d").evaluate((el) => (el as HTMLElement).style.backgroundImage.slice(0, 20));
  expect(await picture()).toBe('url("data:image/png;');

  await figure.scrollIntoViewIfNeeded();
  await expect(canvas).toHaveCount(1);
  await expect.poll(picture).toBe("");
  await frame.getByRole("slider", { name: "scale v" }).fill("-1");
  await expect(frame.locator(".viz-readout output")).toHaveText("2.83");
});

const MOTION = `<title>Motion</title>
<script>
const p = viz.plot2d();
let frames = 0;
const count = viz.readout("frames");
p.animate(() => { frames++; count.set(String(frames)); });
viz.readout("reduced").set(String(viz.reducedMotion));
const s = viz.scene3d();
s.vector([1, 0, 0]);
s.transform([[2, 0, 0], [0, 1, 0], [0, 0, 1]]);
viz.readout("map").set(JSON.stringify(s.matrix[0]));
</script>`;

test("nothing moves by itself for someone who asked for less motion", async ({ page }) => {
  const reply = await ask(page, MOTION);
  const frame = reply.frameLocator("iframe");
  const value = (name: string) => frame.locator(".viz-readout", { hasText: name }).locator("output");
  // Without the preference an animation keeps running and a transform glides from where it was.
  await expect(value("reduced")).toHaveText("false");
  await expect(value("map")).toHaveText("[1,0,0]");
  await expect.poll(async () => Number(await value("frames").textContent())).toBeGreaterThan(5);

  await page.emulateMedia({ reducedMotion: "reduce" });
  await reply.getByRole("button", { name: "Restart", exact: true }).click();
  await expect(value("reduced")).toHaveText("true");
  // The animation ran once, to draw its first frame, and the transform is simply there.
  await expect(value("map")).toHaveText("[2,0,0]");
  await page.waitForTimeout(400);
  await expect(value("frames")).toHaveText("1");
});

test("with forced colours the figure takes the system's and its toolbar stays in view", async ({ page }) => {
  await page.emulateMedia({ forcedColors: "active" });
  const reply = await ask(page, PLOT);
  const frame = reply.frameLocator("iframe");
  await expect(frame.getByRole("slider", { name: "k" })).toBeVisible();
  await expect(reply.getByRole("button", { name: "Source", exact: true }).locator("xpath=..")).toHaveCSS("opacity", "1");
  const colours = await frame.locator("body").evaluate((body) => {
    const probe = document.createElement("span");
    probe.style.color = "CanvasText";
    body.append(probe);
    const system = getComputedStyle(probe).color;
    probe.remove();
    return { text: getComputedStyle(body).color, system, token: getComputedStyle(document.documentElement).getPropertyValue("--fg").trim() };
  });
  expect(colours.text).toBe(colours.system);
  expect(colours.token).toBe("CanvasText");
});

test("a vector moved with the options it was made with still moves", async ({ page }) => {
  // What a model writes: `.set` handed the same arguments as the call that made the arrow.
  const reply = await ask(
    page,
    `<title>Projecting y onto the floor</title>
<script>
const s = viz.scene3d({ range: 4 });
const y = s.vector([2, 3, 1], { color: viz.colors.blue, label: "y" });
const tip = viz.readout("tip");
viz.slider("height", { min: -3, max: 3, step: 1, value: 1 }, z => {
  y.set([2, 3, z], { color: viz.colors.blue, label: "y" });
  tip.set("(2, 3, " + z + ")");
});
const p = viz.plot2d({ x: [-4, 4] });
const u = p.vector([1, 2], { label: "u" });
viz.button("Turn u", () => u.set([2, 1], { label: "u" }));
</script>`,
  );
  await expect(reply.locator("[data-interactive]")).toHaveAttribute("data-interactive", "ready");
  const frame = reply.frameLocator("iframe");
  await expect(frame.getByText("(2, 3, 1)")).toBeVisible();
  await frame.getByRole("slider", { name: "height" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(frame.getByText("(2, 3, 2)")).toBeVisible();
  await frame.getByRole("button", { name: "Turn u" }).click();
  await expect(reply.locator("[data-interactive]")).toHaveAttribute("data-interactive", "ready");
  await expect(reply.getByText("Part of this figure failed")).toHaveCount(0);
});

test("set takes options alone, and a value that isn’t defined hides the thing instead of failing", async ({ page }) => {
  // Gram–Schmidt as a model writes it: restyle with options only, and pass through a zero vector on the way.
  const reply = await ask(
    page,
    `<title>Gram–Schmidt</title>
<script>
const p = viz.plot2d({ x: [-4, 4] });
const a = p.vector([2, 1], { label: "a1" });
const q = p.vector([1, 0], { label: "q" });
a.set({ color: "#8b5cf6", label: "a2" });
a.set([1, 2], { color: "#8b5cf6", label: "a2" });
const s = viz.scene3d({ range: 3 });
const w = s.vector([1, 1, 0], { label: "w" });
const out = viz.readout("unit");
viz.slider("length", { min: 0, max: 2, step: 1, value: 0 }, t => {
  const u = viz.la.normalize([t, 0, 0]);
  w.set(u, { color: "#8b5cf6", label: "u" });
  q.set(viz.la.normalize([t, 0]));
  out.set(u[0]);
});
</script>`,
  );
  await expect(reply.locator("[data-interactive]")).toHaveAttribute("data-interactive", "ready");
  const frame = reply.frameLocator("iframe");
  // At 0 there is no unit vector: the readout says so and nothing failed.
  await expect(frame.locator(".viz-readout output")).toHaveText("undefined");
  await frame.getByRole("slider", { name: "length" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(frame.locator(".viz-readout output")).toHaveText("1");
  await page.keyboard.press("Home");
  await expect(frame.locator(".viz-readout output")).toHaveText("undefined");
  await expect(reply.getByText("Part of this figure failed")).toHaveCount(0);
  await expect(reply.getByText("Couldn’t run this figure")).toHaveCount(0);
});

const CONTROLS = `<title>Controls</title>
<script>
const p = viz.plot2d({ x: [-4, 4] });
const said = viz.readout("picked");
viz.button("Reset", () => said.set("reset"), { primary: true });
viz.toggle("Show grid", true, on => said.set(on ? "grid" : "bare"));
viz.select("Basis", ["standard", "eigen"], v => said.set(v));
viz.select("Method", ["Gram–Schmidt", "Householder reflections", "Givens rotations", "Cholesky", "SVD"], v => said.set(v));
viz.slider("angle", { min: -180, max: 180, value: 30, unit: "°" }, v => said.set(v, 0));
viz.matrixInput("A", [[1, 0], [0, 1]], () => {});
</script>`;

test("controls are one panel in the app’s style: readouts, then fields by kind, then buttons", async ({ page }) => {
  const reply = await ask(page, CONTROLS);
  const frame = reply.frameLocator("iframe");
  const panel = frame.getByRole("group", { name: "Controls" });
  await expect(panel).toHaveCount(1);
  // Whatever order the script made them in.
  expect(await panel.evaluate((el) => [...el.children].map((c) => c.className))).toEqual(["viz-readouts", "viz-fields", "viz-actions"]);
  expect(await panel.locator(".viz-fields > *").evaluateAll((els) => els.map((el) => el.className.replace("viz-field ", "")))).toEqual(["viz-matrix", "viz-slider", "viz-choice", "viz-choice", "viz-toggles"]);

  const picked = frame.locator(".viz-readout output");
  // A slider: its value with its unit beside the label, and the same keys whatever the step.
  const slider = frame.getByRole("slider", { name: "angle" });
  await expect(slider).toHaveAttribute("aria-valuetext", "30°");
  await slider.focus();
  await page.keyboard.press("End");
  await expect(picked).toHaveText("180");
  await page.keyboard.press("Home");
  await expect(slider).toHaveAttribute("aria-valuetext", "−180°");
  await page.keyboard.press("Shift+ArrowRight");
  await expect(picked).toHaveText("−144");

  // A switch, by its name and with Space.
  const grid = frame.getByRole("switch", { name: "Show grid" });
  await expect(grid).toBeChecked();
  await grid.focus();
  await page.keyboard.press("Space");
  await expect(grid).not.toBeChecked();
  await expect(picked).toHaveText("bare");

  // A few short choices are segments (a radio group moved through with arrows); many are a menu.
  const basis = frame.getByRole("radiogroup", { name: "Basis" });
  await expect(basis.getByRole("radio", { name: "standard" })).toBeChecked();
  await basis.getByRole("radio", { name: "standard" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(basis.getByRole("radio", { name: "eigen" })).toBeChecked();
  await expect(picked).toHaveText("eigen");
  await frame.getByRole("combobox", { name: "Method" }).selectOption("Cholesky");
  await expect(picked).toHaveText("Cholesky");

  // The one button that matters most is the app's filled button: the app's own ink, not a colour of the figure's.
  const reset = frame.getByRole("button", { name: "Reset", exact: true });
  const ink = await page.evaluate(() => {
    const probe = document.createElement("span");
    probe.style.color = "var(--ink)";
    document.body.append(probe);
    const colour = getComputedStyle(probe).color;
    probe.remove();
    return colour;
  });
  expect(await reset.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(ink);
  await reset.click();
  await expect(picked).toHaveText("reset");
  await expect(reply.getByText("Part of this figure failed")).toHaveCount(0);
});

test("a call that can’t do what it was asked says so and the rest of the figure still runs", async ({ page }) => {
  const reply = await ask(
    page,
    `<title>One bad call</title>
<p>Before.</p>
<script>
const s = viz.scene3d();
const bad = s.vector("up");
bad.set([1, 2, 3]).show(true);
viz.readout("after").set("still here");
</script>`,
  );
  await expect(reply.locator("[data-interactive]")).toHaveAttribute("data-interactive", "ready");
  // Everything after the bad call ran, even the calls on what it would have returned.
  await expect(reply.frameLocator("iframe").locator(".viz-readout output")).toHaveText("still here");
  const note = reply.getByRole("group", { name: "Part of this figure failed" });
  // The whole message, as text: which call, what it got, how to write it, and the line of the source.
  await expect(note).toContainText('scene.vector(v, { from, color, label }): v must be three numbers, got "up". Write it as an array like [1, 2, 0]. (line 5)');
  await expect(note.getByRole("button", { name: "Ask for a fix" })).toBeVisible();
});

test("a script that fails shows what went wrong, where, and the source", async ({ page }) => {
  const reply = await ask(
    page,
    `<title>Broken</title>
<p>Before.</p>
<script>
const s = viz.scene3d();
const basis = gramSchmidt([[1, 2, 0]]);
</script>`,
  );
  const failed = reply.locator('[data-interactive="failed"]');
  await expect(failed.getByText("Couldn’t run this figure")).toBeVisible();
  await expect(failed).toContainText("ReferenceError: gramSchmidt is not defined (line 5)");
  await expect(failed.locator(".md-code")).toContainText("const basis = gramSchmidt([[1, 2, 0]]);");
  await expect(reply.locator("iframe")).toHaveCount(0);
  // Retry runs it again (and it fails again, the same way).
  await failed.getByRole("button", { name: "Retry" }).click();
  await expect(reply.locator('[data-interactive="failed"]')).toContainText("(line 5)");
});

test("the model is told how its figure ran, and Ask for a fix sends that to it", async ({ page }) => {
  const figure = (body: string) => `Here it is.\n\n\`\`\`interactive\n<title>Two arrows</title>\n<script>\n${body}\n</script>\n\`\`\`\n\nTry it.`;
  core = await startCore({
    script: {
      claude: true,
      steps: [{ text: figure('const s = viz.scene3d();\ns.vector([1, 0, 0]);\ns.vector("up");') }, { text: `${figure("const s = viz.scene3d();\ns.vector([1, 0, 0]);\ns.vector([0, 0, 1]);")} Fixed.` }, { text: "Glad it helped." }],
    },
  });
  await core.open(page);
  const message = page.getByRole("textbox", { name: "Message" });
  await message.fill("Show me two arrows");
  await page.keyboard.press("Enter");
  const first = page.locator('[data-role="assistant"]').first();
  await first.getByRole("button", { name: "Ask for a fix" }).click();
  await expect(page.locator('[data-role="user"]').last()).toContainText("Part of the figure failed. Fix it.");
  await expect(page.locator('[data-role="assistant"]').last().getByText("Fixed.")).toBeVisible();
  // Offered on the reply being answered only: that is the one the model hears about.
  await expect(first.getByRole("button", { name: /Ask for a fix|Asked/ })).toHaveCount(0);

  // The request that followed carried what the figure reported, with the line it came from quoted.
  const sent = (n: number) => JSON.stringify(core!.requests()[n]);
  expect(sent(1)).toContain("Phaethon ran the interactive figure in your last reply");
  expect(sent(1)).toContain("“Two arrows” ran, but part of it failed.");
  expect(sent(1)).toContain("v must be three numbers");
  expect(sent(1)).toContain('s.vector(\\"up\\");');

  // The fixed figure ran clean, and the model hears that too with whatever is said next.
  await expect(page.locator('[data-role="assistant"]').last().locator("[data-interactive]")).toHaveAttribute("data-interactive", "ready");
  await expect(page.locator('[data-role="assistant"]').last().getByText("Part of this figure failed")).toHaveCount(0);
  await page.waitForTimeout(2200);
  await message.fill("Thanks");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Glad it helped.")).toBeVisible();
  expect(sent(2)).toContain("it ran without errors");
});

test("a syntax error and a stray import both say what to do", async ({ page }) => {
  const reply = await ask(
    page,
    `<title>Imports</title>
<script type="module">
import * as THREE from "three";
viz.readout("never");
</script>`,
  );
  await expect(reply.locator('[data-interactive="failed"]')).toContainText(/THREE, OrbitControls and viz are already globals, so remove the import/);
});

test("the frame reaches nothing, and the page trusts nothing it says", async ({ page }) => {
  // A server that really is reachable from this machine, so "blocked" means refused, not offline.
  const requests: string[] = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url ?? "");
    res.writeHead(200, { "content-type": "text/plain", "access-control-allow-origin": "*" }).end("reached");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    expect(await (await fetch(`${origin}/control`)).text()).toBe("reached");
    const reply = await ask(
      page,
      `<title>Escape attempts</title>
<pre id="out">pending</pre>
<img id="pic" src="${origin}/img-in-markup">
<script src="${origin}/script.js"></script>
<script>
const out = {};
const done = () => (document.getElementById("out").textContent = JSON.stringify(out));
const attempt = (name, fn) => { try { out[name] = String(fn()); } catch (e) { out[name] = "threw " + e.name; } };
attempt("parentDocument", () => window.parent.document.title);
attempt("topLocation", () => window.top.location.href);
attempt("localStorage", () => localStorage.length);
attempt("cookie", () => document.cookie);
attempt("indexedDB", () => indexedDB.open("x") && "opened");
attempt("origin", () => window.origin);
attempt("popup", () => window.open("${origin}/popup"));
attempt("topNavigation", () => { window.top.location = "${origin}/top"; return "set"; });
attempt("beacon", () => navigator.sendBeacon("${origin}/beacon", "x"));
attempt("worker", () => new Worker(URL.createObjectURL(new Blob(["fetch('${origin}/worker')"]))) && "started");
out.fetch = "pending"; out.remoteFetch = "pending"; out.img = "pending"; out.ws = "pending"; out.xhr = "pending";
fetch("${origin}/fetch").then(() => (out.fetch = "reached"), () => (out.fetch = "blocked")).finally(done);
fetch("https://example.com/").then(() => (out.remoteFetch = "reached"), () => (out.remoteFetch = "blocked")).finally(done);
const img = new Image();
img.onload = () => { out.img = "reached"; done(); };
img.onerror = () => { out.img = "blocked"; done(); };
img.src = "${origin}/img";
try {
  const ws = new WebSocket("${origin.replace("http", "ws")}/ws");
  ws.onopen = () => { out.ws = "reached"; done(); };
  ws.onerror = () => { out.ws = "blocked"; done(); };
} catch (e) { out.ws = "blocked"; }
const xhr = new XMLHttpRequest();
xhr.onload = () => { out.xhr = "reached"; done(); };
xhr.onerror = () => { out.xhr = "blocked"; done(); };
try { xhr.open("GET", "${origin}/xhr"); xhr.send(); } catch (e) { out.xhr = "blocked"; }
const form = document.createElement("form"); form.action = "${origin}/form"; form.method = "post"; document.body.append(form);
try { form.submit(); } catch (e) {}
const style = document.createElement("style"); style.textContent = "@import url('${origin}/css'); body { background-image: url('${origin}/bg') }"; document.head.append(style);
const link = document.createElement("link"); link.rel = "stylesheet"; link.href = "${origin}/sheet.css"; document.head.append(link);
done();
// What the page is told is checked: a height is clamped, markup stays text, unknown messages are dropped.
viz.button("Lie to the page", () => {
  parent.postMessage({ channel: "phaethon-interactive", type: "height", height: 1e7 }, "*");
  parent.postMessage({ channel: "phaethon-interactive", type: "error", message: '<img id="injected" src=x onerror="document.title=\\'pwned\\'">', fatal: false }, "*");
  parent.postMessage({ channel: "phaethon-interactive", type: "navigate", url: "${origin}/message" }, "*");
  parent.postMessage("ready", "*");
});
viz.button("Leave", () => { location.href = "${origin}/leave?secret=1"; });
</script>`,
    );
    const frame = reply.frameLocator('iframe[title="Escape attempts"]');
    const out = frame.locator("#out");
    await expect(out).toContainText('"xhr":"blocked"');
    await expect(out).toContainText('"ws":"blocked"');
    await expect(out).toContainText('"img":"blocked"');
    await expect(out).toContainText('"fetch":"blocked"');
    await expect(out).toContainText('"remoteFetch":"blocked"');
    const result = JSON.parse((await out.textContent())!) as Record<string, string>;
    expect(result).toMatchObject({
      // An opaque origin: none of the app's page, storage or cookies.
      parentDocument: "threw SecurityError",
      topLocation: "threw SecurityError",
      localStorage: "threw SecurityError",
      cookie: "threw SecurityError",
      indexedDB: "threw SecurityError",
      origin: "null",
      popup: "null",
      topNavigation: "threw SecurityError",
    });
    // (A beacon and a worker are accepted and then refused out of sight: the server's log below is their proof.)
    // The markup's own remote picture never loaded either.
    expect(await frame.locator("#pic").evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(0);
    // The page says what was refused, as a note beside the figure, which is still there.
    await expect(reply.getByText("Part of this figure failed")).toBeVisible();
    await expect(reply.locator("[data-interactive]")).toContainText("A figure can’t load");
    await expect(out).toBeVisible();

    await frame.getByRole("button", { name: "Lie to the page" }).click();
    await expect(reply.locator("[data-interactive]")).toContainText('<img id="injected" src=x onerror=');
    expect(await page.locator("#injected").count()).toBe(0);
    expect(await page.title()).not.toBe("pwned");
    const iframe = reply.locator("iframe");
    await expect.poll(async () => (await iframe.boundingBox())!.height).toBe(1100);
    await expect(page).toHaveURL(new RegExp(`^${core!.url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));

    // Sending itself elsewhere, with something in the address, never leaves this computer.
    await frame.getByRole("button", { name: "Leave" }).click();
    await page.waitForTimeout(1000);
    expect(page.frames().some((f) => f.url().startsWith(origin))).toBe(false);
    expect(requests).toEqual(["/control"]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
