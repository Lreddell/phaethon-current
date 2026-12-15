// The social previews (site/public/og.jpg and site/public/og-iu.jpg): the live
// page's hero art and app window, recomposed at 1200x630 with the headline.
// Usage (after `pnpm site:build`):
//   node site/scripts/og.mjs          # builds site/public/og.png
//   node site/scripts/og.mjs --iu     # builds site/public/og-iu.png
// Then convert: sips -s format jpeg -s formatOptions 90 site/public/og-iu.png --out site/public/og-iu.jpg
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { chromium } from "@playwright/test";

const iu = process.argv.includes("--iu");
const explicitUrl = process.argv.slice(2).find((a) => !a.startsWith("--"));
const out = path.resolve(import.meta.dirname, iu ? "../public/og-iu.png" : "../public/og.png");

let server;
let url = explicitUrl;
if (!url) {
  const dist = path.resolve(import.meta.dirname, "../dist");
  const mime = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp", ".woff2": "font/woff2", ".json": "application/json" };
  server = http.createServer((req, res) => {
    const clean = (req.url || "/").split("?")[0];
    const f = path.join(dist, clean === "/" ? "index.html" : clean === "/iu" ? "iu.html" : clean);
    if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "content-type": mime[path.extname(f)] || "application/octet-stream" });
    fs.createReadStream(f).pipe(res);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${server.address().port}${iu ? "/iu" : "/"}`;
}

const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
try {
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 2, colorScheme: "light", reducedMotion: "reduce" });
  const page = await ctx.newPage();
  await page.goto(url, { waitUntil: "networkidle" });
  await page.evaluate((isIu) => {
    const art = document.querySelector("[data-stage]");
    const card = document.createElement("div");
    card.style.cssText = "position:fixed;inset:0;z-index:999;background:var(--background)";
    art.style.cssText = "position:absolute;inset:0;height:auto;mask-image:none;z-index:auto";
    const win = document.querySelector("[data-window]");
    win.style.cssText = "position:absolute;left:47%;top:15%;width:86%;margin:0;border-radius:12px 0 0 0";
    art.append(win);

    const text = document.createElement("div");
    text.style.cssText = "position:absolute;z-index:2;left:60px;top:56px;bottom:52px;width:460px;display:flex;flex-direction:column;justify-content:space-between";

    const top = document.createElement("div");
    top.style.cssText = "display:flex;flex-direction:column;gap:32px";

    if (isIu) {
      const lockup = document.createElement("div");
      lockup.style.cssText = "display:flex;align-items:center;gap:14px";
      const mark = document.querySelector("header a").cloneNode(true);
      mark.style.cssText = "zoom:1.55;display:inline-flex;align-items:center";
      const sep = document.createElement("span");
      sep.textContent = "×";
      sep.style.cssText = "font-size:24px;line-height:1;color:oklch(30% 0 0 / 35%);font-weight:400";
      const iuSvg = document.querySelector("#iu-hero-title")?.parentElement?.querySelector("svg")?.cloneNode(true);
      if (iuSvg) {
        iuSvg.setAttribute("class", "");
        iuSvg.style.cssText = "height:34px;width:auto;border-radius:5px;box-shadow:0 2px 8px rgba(0,0,0,0.12)";
      }
      lockup.append(mark, sep, ...(iuSvg ? [iuSvg] : []));

      const h = document.createElement("h1");
      h.textContent = "Your IU classes and free campus AI, in one app.";
      h.style.cssText = "margin:0;font-size:50px;font-weight:500;line-height:1.04;letter-spacing:-0.04em;color:var(--foreground);text-wrap:balance";

      const logos = document.querySelector("#iu-works-title")?.parentElement?.querySelector("ul")?.cloneNode(true);
      if (logos) {
        logos.setAttribute("class", "");
        logos.style.cssText = "display:flex;flex-wrap:wrap;justify-content:flex-start;align-items:center;gap:18px;padding:0;margin:2px 0 0;list-style:none";
        for (const li of logos.querySelectorAll("li")) {
          li.removeAttribute("data-reveal");
          li.style.cssText = "display:flex;align-items:center;gap:8px;font-size:15px;font-weight:500;color:oklch(24% 0 0 / 88%);opacity:1;transform:none;filter:none";
          if (li.textContent?.trim() === "IU Login") li.remove();
        }
      }
      top.append(lockup, h, ...(logos ? [logos] : []));
    } else {
      const mark = document.querySelector("header a").cloneNode(true);
      mark.style.cssText = "zoom:1.7;align-self:flex-start";
      const h = document.createElement("h1");
      h.textContent = "The AI you choose, in a workspace you own.";
      h.style.cssText = "margin:0;font-size:54px;font-weight:500;line-height:1.04;letter-spacing:-0.04em;color:var(--foreground);text-wrap:balance";
      top.append(mark, h);
    }

    const foot = document.createElement("p");
    foot.textContent = isIu ? "Free for IU students · phaethon.app/iu" : "Open source · macOS, Windows, Linux · phaethon.app";
    foot.style.cssText = "margin:0;white-space:nowrap;font-size:18px;color:oklch(28% 0 0 / 72%)";

    text.append(top, foot);
    art.append(text);
    card.append(art);
    document.body.append(card);
  }, iu);
  await page.waitForTimeout(1500);
  await page.screenshot({ path: out, scale: "css" });
} finally {
  await browser.close();
  server?.close();
}
