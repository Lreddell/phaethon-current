import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { serve } from "../src/server/rpc/server.ts";
import { INTERACTIVE_FRAME_CSP, INTERACTIVE_FRAME_META_CSP, INTERACTIVE_FRAME_PATH, isInteractiveFramePath } from "../src/shared/interactive.ts";

/**
 * The frame an interactive figure runs in must reach nothing: its policy names
 * no origin at all (not even the app's own), and whatever serves the UI sends
 * that policy for the frame's document in place of the app's.
 */
describe("the interactive frame's policy", () => {
  const directives = (csp: string) => new Map(csp.split("; ").map((d) => [d.split(" ")[0]!, d.split(" ").slice(1)]));

  it("allows no origin, only inline code and data: or blob: pictures, fonts and media", () => {
    for (const csp of [INTERACTIVE_FRAME_META_CSP, INTERACTIVE_FRAME_CSP]) {
      const d = directives(csp);
      expect(d.get("default-src")).toEqual(["'none'"]);
      for (const name of ["connect-src", "worker-src", "child-src", "frame-src", "object-src", "manifest-src", "base-uri", "form-action"]) expect(d.get(name), name).toEqual(["'none'"]);
      expect(d.get("script-src")).toEqual(["'unsafe-inline'", "'unsafe-eval'"]);
      expect(d.get("style-src")).toEqual(["'unsafe-inline'"]);
      expect(d.get("img-src")).toEqual(["data:", "blob:"]);
      expect(d.get("media-src")).toEqual(["data:", "blob:"]);
      expect(d.get("font-src")).toEqual(["data:"]);
      // No source list may name the app, a host, a network scheme or a wildcard ('self' is only who may frame it).
      for (const [name, sources] of d) if (name !== "frame-ancestors") expect(sources.join(" "), name).not.toMatch(/'self'|\*|https?:|wss?:|app:|filesystem:/);
    }
  });
  it("as a header also sandboxes the document and limits who may frame it", () => {
    const d = directives(INTERACTIVE_FRAME_CSP);
    expect(d.get("sandbox")).toEqual(["allow-scripts"]);
    expect(d.get("frame-ancestors")).toEqual(["'self'"]);
    // Neither works from a <meta>, where browsers ignore them.
    expect(INTERACTIVE_FRAME_META_CSP).not.toMatch(/sandbox|frame-ancestors/);
  });
  it("applies to the frame document's path alone", () => {
    expect(isInteractiveFramePath(`/${INTERACTIVE_FRAME_PATH}`)).toBe(true);
    for (const other of ["/", "/index.html", "/interactive/", "/interactive/frame.html/", "/interactive/Frame.html", "/x/interactive/frame.html", INTERACTIVE_FRAME_PATH]) expect(isInteractiveFramePath(other), other).toBe(false);
  });

  it("is what the core's own server sends for the frame, and only for the frame", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "phaethon-frame-test-"));
    fs.mkdirSync(path.join(root, "interactive"));
    fs.writeFileSync(path.join(root, "index.html"), "<h1>Phaethon</h1>");
    fs.writeFileSync(path.join(root, INTERACTIVE_FRAME_PATH), "<p>frame</p>");
    const web = await serve({ host: "127.0.0.1", port: 0, token: "t".repeat(64), origins: [], webRoot: root });
    const get = (target: string) =>
      new Promise<{ csp: string; body: string }>((resolve, reject) => {
        http
          .get({ host: "127.0.0.1", port: web.port, path: target }, (response) => {
            let body = "";
            response.setEncoding("utf8");
            response.on("data", (chunk) => (body += chunk));
            response.on("end", () => resolve({ csp: String(response.headers["content-security-policy"]), body }));
          })
          .on("error", reject);
      });
    try {
      expect(await get(`/${INTERACTIVE_FRAME_PATH}`)).toEqual({ csp: INTERACTIVE_FRAME_CSP, body: "<p>frame</p>" });
      expect(await get(`/${INTERACTIVE_FRAME_PATH}?x=1`)).toEqual({ csp: INTERACTIVE_FRAME_CSP, body: "<p>frame</p>" });
      const page = await get("/index.html");
      expect(page.body).toBe("<h1>Phaethon</h1>");
      expect(page.csp).toContain("script-src 'self' 'wasm-unsafe-eval'");
      expect(page.csp).toContain("frame-src 'self' blob:");
      expect(page.csp).not.toMatch(/'unsafe-eval'|sandbox/);
    } finally {
      await web.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
