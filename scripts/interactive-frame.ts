// Builds the document an interactive figure runs in (src/shared/interactive.ts):
// one self-contained HTML file with the runtime (three.js, OrbitControls and the
// `viz` helpers, src/web/src/features/interactive/frame/) and its styles and
// font inlined. Nothing in it is fetched, so the frame's policy can forbid every
// request, the app's own origin included, and it works the same from Vite's dev
// server, the packaged app's app:// handler and the core's static server.
import fs from "node:fs";
import path from "node:path";
import { build } from "esbuild";
import type { Plugin } from "vite";
import { INTERACTIVE_FRAME_CSP, INTERACTIVE_FRAME_META_CSP, INTERACTIVE_FRAME_PATH } from "../src/shared/interactive.ts";

const root = path.resolve(import.meta.dirname, "..");
const frameDir = path.join(root, "src/web/src/features/interactive/frame");
const fontDir = path.join(root, "node_modules/@fontsource-variable/inter/files");

/** Inter as the app uses it, as data: URLs: the frame may load fonts from nowhere else. */
const FONTS = [
  { file: "inter-latin-wght-normal.woff2", range: "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD" },
  // Greek, for the letters mathematics is written in.
  { file: "inter-greek-wght-normal.woff2", range: "U+0370-0377,U+037A-037F,U+0384-038A,U+038C,U+038E-03A1,U+03A3-03FF" },
];

function fontFaces(): string {
  return FONTS.map(({ file, range }) => {
    const data = fs.readFileSync(path.join(fontDir, file)).toString("base64");
    return `@font-face{font-family:"Inter Variable";font-style:normal;font-display:swap;font-weight:100 900;src:url(data:font/woff2;base64,${data}) format("woff2-variations");unicode-range:${range}}`;
  }).join("\n");
}

/** The frame document, built from its sources. */
export async function buildInteractiveFrame(options: { minify?: boolean } = {}): Promise<string> {
  const result = await build({
    absWorkingDir: root,
    entryPoints: [path.join(frameDir, "index.ts")],
    bundle: true,
    write: false,
    // A classic script: the frame has an opaque origin, where a module would need CORS.
    format: "iife",
    platform: "browser",
    target: "chrome130",
    minify: options.minify ?? true,
    legalComments: "none",
    logLevel: "warning",
    banner: { js: "/* Includes three.js, MIT License, Copyright 2010-2026 three.js authors. See THIRD_PARTY_NOTICES.md. */" },
  });
  // esbuild writes "</script" in strings as "<\/script", so the bundle can sit inside a script element.
  const runtime = result.outputFiles[0]!.text;
  if (/<\/script/i.test(runtime)) throw new Error("The interactive runtime contains </script and can't be inlined.");
  const css = fs.readFileSync(path.join(frameDir, "frame.css"), "utf8").replace("/*FONTS*/", fontFaces);
  const template = fs.readFileSync(path.join(frameDir, "frame.html"), "utf8");
  // Function replacements: the bundle is full of "$&" and "$1", which a string replacement would expand.
  return template
    .replace("__CSP__", () => INTERACTIVE_FRAME_META_CSP)
    .replace("__CSS__", () => css)
    .replace("__RUNTIME__", () => runtime);
}

/**
 * Serves the frame from Vite's dev server (rebuilt when its sources change) and
 * adds it to the built UI, at the same path and with the same policy header
 * the app and the core send for it.
 */
export function interactiveFrame(): Plugin {
  let cached: Promise<string> | undefined;
  return {
    name: "interactive-frame",
    configureServer(server) {
      server.watcher.add(frameDir);
      server.watcher.on("all", (_event, file) => {
        if (file.startsWith(frameDir) || file.endsWith(path.join("interactive", "protocol.ts"))) cached = undefined;
      });
      server.middlewares.use((req, res, next) => {
        if (req.method !== "GET" || (req.url ?? "").split("?")[0] !== `/${INTERACTIVE_FRAME_PATH}`) return next();
        cached ??= buildInteractiveFrame({ minify: false });
        cached.then(
          (html) => {
            res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": INTERACTIVE_FRAME_CSP, "x-content-type-options": "nosniff", "cache-control": "no-store" });
            res.end(html);
          },
          (error: unknown) => {
            cached = undefined;
            res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
            res.end(String(error));
          },
        );
      });
    },
    async generateBundle() {
      this.emitFile({ type: "asset", fileName: INTERACTIVE_FRAME_PATH, source: await buildInteractiveFrame() });
    },
  };
}
