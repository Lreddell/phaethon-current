import { describe, expect, it } from "vitest";
import { CHANNEL, clampHeight, clampStage, fragmentTitle, MAX_HEIGHT, MAX_HEIGHT_EXPANDED, MAX_STAGE_HEIGHT, MIN_HEIGHT, MIN_STAGE_HEIGHT, parseFrameMessage, STAGE_HEIGHT, themeColor } from "./protocol";

describe("a figure's title", () => {
  it("is the text of its <title>, whatever its case or attributes", () => {
    expect(fragmentTitle("<title>Vectors in the plane</title><script>1</script>")).toBe("Vectors in the plane");
    expect(fragmentTitle('<TITLE lang="en">\n  A saddle\n  point\n</TITLE >')).toBe("A saddle point");
  });
  it("is plain text: entities are decoded and markup is dropped", () => {
    expect(fragmentTitle("<title>u &amp; v &lt; w &#955; &#x3bb; &nbsp;x</title>")).toBe("u & v < w λ λ x");
    expect(fragmentTitle("<title>The <b>span</b> of u</title>")).toBe("The span of u");
    expect(fragmentTitle("<title>&bogus; &#0; stay</title>")).toBe("&bogus; &#0; stay");
  });
  it("is empty when there is none, and cut short when it runs on", () => {
    expect(fragmentTitle("<h1>No title</h1>")).toBe("");
    expect(fragmentTitle("<title></title>")).toBe("");
    const long = fragmentTitle(`<title>${"word ".repeat(80)}</title>`);
    expect(long.length).toBe(120);
    expect(long.endsWith("…")).toBe(true);
  });
  it("takes the first title only", () => {
    expect(fragmentTitle("<title>One</title><title>Two</title>")).toBe("One");
  });
});

describe("messages from a figure's frame", () => {
  const from = (message: Record<string, unknown>) => parseFrameMessage({ channel: CHANNEL, ...message });

  it("drops anything that isn't one of ours", () => {
    for (const data of [null, undefined, "ready", 7, [], {}, { type: "ready" }, { channel: "other", type: "ready" }, { channel: CHANNEL }, { channel: CHANNEL, type: "navigate", url: "https://example.com" }]) {
      expect(parseFrameMessage(data)).toBeNull();
    }
  });
  it("keeps only the fields it knows", () => {
    expect(from({ type: "ready", html: "<img src=x>" })).toEqual({ type: "ready" });
    expect(from({ type: "rendered", title: "<b>x</b>" })).toEqual({ type: "rendered" });
  });
  it("clamps a height and refuses one that isn't a number", () => {
    expect(from({ type: "height", height: 412.2 })).toEqual({ type: "height", height: 413 });
    expect(from({ type: "height", height: -50 })).toEqual({ type: "height", height: MIN_HEIGHT });
    expect(from({ type: "height", height: 1e9 })).toEqual({ type: "height", height: MAX_HEIGHT });
    expect(parseFrameMessage({ channel: CHANNEL, type: "height", height: 1e9 }, MAX_HEIGHT_EXPANDED)).toEqual({ type: "height", height: MAX_HEIGHT_EXPANDED });
    for (const height of ["400", null, Number.NaN, Number.POSITIVE_INFINITY, { valueOf: () => 400 }]) expect(from({ type: "height", height })).toBeNull();
  });
  it("turns an error into one line of plain text of bounded length", () => {
    expect(from({ type: "error", message: "scene.vector(v): bad\n\tthing\u0000 here", fatal: true })).toEqual({ type: "error", message: "scene.vector(v): bad thing here", fatal: true });
    expect(from({ type: "error", message: { toString: () => "<script>" } })).toEqual({ type: "error", message: "The figure’s script failed.", fatal: false });
    const long = from({ type: "error", message: "x".repeat(5000), fatal: "yes" });
    expect(long).toMatchObject({ type: "error", fatal: false });
    expect(long && long.type === "error" && long.message.length).toBe(600);
  });
});

describe("sizes and colours handed to the frame", () => {
  it("clamps heights and stage heights", () => {
    expect(clampHeight(300.4)).toBe(301);
    expect(clampHeight(3000, 2200)).toBe(2200);
    expect(clampHeight("300")).toBeNull();
    expect(clampStage(50)).toBe(MIN_STAGE_HEIGHT);
    expect(clampStage(5000)).toBe(MAX_STAGE_HEIGHT);
    expect(clampStage(Number.NaN)).toBe(STAGE_HEIGHT);
    expect(clampStage(512.6)).toBe(513);
  });
  it("passes a colour value and refuses anything else", () => {
    expect(themeColor(" oklch(61.5% 0.205 254) ")).toBe("oklch(61.5% 0.205 254)");
    expect(themeColor("oklch(100% 0 0 / 6%)")).toBe("oklch(100% 0 0 / 6%)");
    for (const value of ["", "   ", 7, null, "red; background: url(https://example.com)", "url(x)", "var(--x)", "</style>", "x".repeat(81), 'a"b']) expect(themeColor(value)).toBeNull();
  });
});
