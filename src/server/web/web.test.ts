import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AgentEvent } from "../../shared/agent.ts";
import { call, channel, tempHome } from "../../../tests/harness.ts";
import { keychainSet, providerAccount, resetMemoryKeychain } from "../core/secrets.ts";
import { save } from "../core/thread.ts";
import { ensureVault } from "../core/vault.ts";
import { updateSpaceMeta } from "../spaces/meta.ts";
import { host, setHost, type Host } from "../host.ts";
import { bindCustomKey } from "../providers/presets.ts";
import { fakeServer, openaiReply } from "../providers/testing.ts";
import { updateSettings } from "../settings/settings.ts";
import "../agent/commands.ts";
import { toolHost } from "../cli/phaethon-tools.ts";
import { clearWebFetchCache, fetchWebPage } from "./fetch.ts";
import { extractHtml } from "./html.ts";
import { assertPublicUrl, isPrivateIp, parsePublicUrl } from "./safety.ts";
import { clearWebSearchCache, parseExaMcpText, searchWeb } from "./search.ts";
import { runWebTool, webDetail, webLabel, webTarget } from "./tools.ts";

const env = tempHome("phaethon-web-test-");
let servers: { close: () => Promise<void> }[] = [];
let realHost: Host;

async function startHttp(handler: http.RequestListener): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer(handler);
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const { port } = server.address() as AddressInfo;
  const handle = { url: `http://127.0.0.1:${port}`, close: () => new Promise<void>((ok) => server.close(() => ok())) };
  servers.push(handle);
  return handle;
}

beforeAll(() => {
  ensureVault();
  realHost = host();
});

afterAll(() => {
  setHost(realHost);
  delete process.env.PHAETHON_TEST;
  delete process.env.PHAETHON_WEB_ALLOW_LOOPBACK;
  env.cleanup();
});

beforeEach(() => {
  process.env.PHAETHON_TEST = "1";
  process.env.PHAETHON_WEB_ALLOW_LOOPBACK = "1";
  clearWebFetchCache();
  clearWebSearchCache();
  setHost(realHost);
  resetMemoryKeychain();
  save("school", "3000", []);
  updateSpaceMeta("school", { model: null, tutorMode: null });
});

afterEach(async () => {
  delete process.env.PHAETHON_EXA_MCP_URL;
  delete process.env.PHAETHON_WIKIPEDIA_API_URL;
  delete process.env.PHAETHON_SEARXNG_URL;
  delete process.env.PHAETHON_WEB_SEARCH_ENDPOINT;
  setHost(realHost);
  for (const s of servers) await s.close();
  servers = [];
});

describe("web URL & SSRF safety", () => {
  it("blocks private, loopback, link-local metadata, IPv6-mapped, and non-http targets", async () => {
    delete process.env.PHAETHON_WEB_ALLOW_LOOPBACK;

    for (const ip of ["127.0.0.1", "10.0.0.1", "172.16.5.1", "192.168.1.20", "169.254.169.254", "100.64.0.1", "::1", "fe80::1", "fc00::1", "::ffff:127.0.0.1", "::ffff:169.254.169.254"]) {
      expect(isPrivateIp(ip), ip).toBe(true);
    }
    expect(isPrivateIp("8.8.8.8")).toBe(false);
    expect(isPrivateIp("2606:4700:4700::1111")).toBe(false);

    for (const bad of [
      "file:///etc/passwd",
      "ftp://example.com/a",
      "http://user:pass@example.com/",
      "http://localhost:8080/",
      "http://127.0.0.1:8080/",
      "http://169.254.169.254/latest/meta-data/",
      "http://printer.local/status",
      "http://db.internal/admin",
      "http://[::1]:3000/",
    ]) {
      expect(() => parsePublicUrl(bad), bad).toThrow();
    }

    await expect(assertPublicUrl("http://[::ffff:127.0.0.1]/")).rejects.toThrow();
    expect(parsePublicUrl("https://parking.indiana.edu/permits/index.html").hostname).toBe("parking.indiana.edu");
  });

  it("blocks HTTP redirects targeting cloud metadata or non-public IPs", async () => {
    const srv = await startHttp((_req, res) => {
      res.writeHead(302, { Location: "http://169.254.169.254/latest/meta-data/" });
      res.end();
    });
    await expect(fetchWebPage({ url: `${srv.url}/trap` })).rejects.toThrow(/non-public host/i);
  });
});

describe("HTML extraction", () => {
  it("converts main content, tables, and headings into clean Markdown while resolving outgoing links", () => {
    const html = `
      <!doctype html>
      <html>
        <head>
          <title>Evening &amp; Weekend Parking - IU Bloomington</title>
          <meta name="description" content="Where permits park after 5 p.m.">
          <style>.hidden { display: none; }</style>
        </head>
        <body>
          <nav><a href="/about">About</a></nav>
          <main>
            <h1>Evening and Weekend Rules</h1>
            <p>Student permits park in <strong>non-24-hour</strong> garages after 5:00 p.m. See <a href="/permits/garages.html">Garage list</a> and <a href="https://maps.iu.edu/#top">Campus Map</a>.</p>
            <table>
              <tr><th>Garage</th><th>Evening Hours</th></tr>
              <tr><td>Henderson</td><td>5 p.m. - 7 a.m.</td></tr>
              <tr><td>Atwater</td><td>5 p.m. - 7 a.m.</td></tr>
            </table>
          </main>
          <script>window.__secret = "strip me";</script>
        </body>
      </html>
    `;
    const out = extractHtml(html, "https://parking.indiana.edu/permits/evening.html");
    expect(out.title).toBe("Evening & Weekend Parking - IU Bloomington");
    expect(out.description).toBe("Where permits park after 5 p.m.");
    expect(out.jsShell).toBe(false);
    expect(out.markdown).toContain("# Evening and Weekend Rules");
    expect(out.markdown).toContain("| Garage | Evening Hours |");
    expect(out.markdown).toContain("| Henderson | 5 p.m. - 7 a.m. |");
    expect(out.markdown).toContain("[Garage list](https://parking.indiana.edu/permits/garages.html)");
    expect(out.markdown).not.toContain("strip me");
    expect(out.links[0]).toEqual({ text: "About", url: "https://parking.indiana.edu/about" });
    expect(out.links.some((l) => l.url === "https://parking.indiana.edu/permits/garages.html")).toBe(true);
    expect(out.links.some((l) => l.url === "https://maps.iu.edu/")).toBe(true);
  });

  it("flags an empty SPA shell so the Electron renderer fallback can run", () => {
    const filler = "x".repeat(2000);
    const html = `<!doctype html><html><head><title>App</title></head><body><div id="root"></div><script>/* ${filler} */</script></body></html>`;
    const out = extractHtml(html, "https://example.org/");
    expect(out.jsShell).toBe(true);
  });
});

describe("web_fetch & rendered page fallback", () => {
  it("fetches HTML, links mode, JSON, and refuses unsafe binary responses", async () => {
    const srv = await startHttp((req, res) => {
      if (req.url === "/page") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(`<html><head><title>Parking</title></head><body><main><h1>Permits</h1><p>Open daily with <a href="/rates">Rates & Hours</a> and <a href="https://example.com/map">Map</a>.</p></main></body></html>`);
        return;
      }
      if (req.url === "/data.json") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ lot: "Henderson", after5pm: true }));
        return;
      }
      res.writeHead(200, { "content-type": "image/png" });
      res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    });

    const htmlPage = await fetchWebPage({ url: `${srv.url}/page` });
    expect(htmlPage.kind).toBe("html");
    expect(htmlPage.content).toContain("# Permits");
    expect(htmlPage.links.some((l) => l.url === `${srv.url}/rates`)).toBe(true);

    const linksOnly = await fetchWebPage({ url: `${srv.url}/page`, mode: "links" });
    expect(linksOnly.content).toContain(`[Rates & Hours](${srv.url}/rates)`);

    const jsonPage = await fetchWebPage({ url: `${srv.url}/data.json` });
    expect(jsonPage.kind).toBe("json");
    expect(jsonPage.content).toContain('"after5pm": true');

    await expect(fetchWebPage({ url: `${srv.url}/photo.png` })).rejects.toThrow(/Unsupported binary/i);
  });

  it("falls back to Electron webRender when static HTML is an empty JS shell and host is available", async () => {
    const scriptPad = " ".repeat(1800);
    const srv = await startHttp((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<!doctype html><html><head><title>Portal</title></head><body><div id="root"></div><script>${scriptPad}</script></body></html>`);
    });

    let calls = 0;
    setHost({
      available: true,
      call: (async (op) => {
        if (op.op !== "webRender") throw new Error("unexpected op");
        calls++;
        return {
          url: op.url,
          title: "Rendered Parking Rates",
          text: "Free evening parking begins at 5:00 p.m. Monday through Friday in Henderson Garage.",
          links: [{ text: "Permit FAQ", url: `${srv.url}/faq` }],
        };
      }) as Host["call"],
      on: () => () => {},
    });

    const page = await fetchWebPage({ url: `${srv.url}/portal` });
    expect(calls).toBe(1);
    expect(page.kind).toBe("rendered-html");
    expect(page.title).toBe("Rendered Parking Rates");
    expect(page.content).toContain("Henderson Garage");
    expect(page.links).toEqual([{ text: "Permit FAQ", url: `${srv.url}/faq` }]);
  });
});

describe("web_search backends & Exa MCP parsing", () => {
  it("parses Exa hosted MCP SSE search responses and caches repeated queries", async () => {
    let hits = 0;
    const sampleText = [
      "Title: Student permits - IU Parking",
      "URL: https://parking.indiana.edu/permits/student.html",
      "Published: N/A",
      "Highlights:",
      "Allows parking in Henderson, Atwater, East, and Fee Lane garages after 5 p.m.",
      "",
      "Title: Visitor parking rates",
      "URL: https://parking.indiana.edu/visitors/index.html",
      "Highlights:",
      "Hourly rates apply weekdays before 5 p.m.",
    ].join("\n");

    const srv = await startHttp((_req, res) => {
      hits++;
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: sampleText }] } })}\n\n`);
    });
    process.env.PHAETHON_EXA_MCP_URL = srv.url;

    const res = await searchWeb({ query: "evening weekend parking", site: "https://parking.indiana.edu/foo" });
    expect(res.provider).toBe("exa-mcp");
    expect(res.query).toBe("site:parking.indiana.edu evening weekend parking");
    expect(res.results).toHaveLength(2);
    expect(res.results[0]!.url).toBe("https://parking.indiana.edu/permits/student.html");
    expect(res.results[0]!.snippet).toContain("Henderson");

    // Second identical search hits in-memory TTL cache.
    const cached = await searchWeb({ query: "evening weekend parking", site: "parking.indiana.edu" });
    expect(cached.results).toHaveLength(2);
    expect(hits).toBe(1);

    expect(parseExaMcpText("", 5)).toEqual([]);
  });

  it("falls back to Wikipedia search API cleanly if primary web search errors", async () => {
    const dead = await startHttp((_req, res) => {
      res.writeHead(503);
      res.end("down");
    });
    const wiki = await startHttp((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ query: { search: [{ title: "Indiana University Bloomington", snippet: 'Campus <span class="searchmatch">parking</span> info.' }] } }));
    });
    process.env.PHAETHON_EXA_MCP_URL = dead.url;
    process.env.PHAETHON_WIKIPEDIA_API_URL = wiki.url;

    const res = await searchWeb({ query: "IU Bloomington parking" });
    expect(res.provider).toBe("wikipedia");
    expect(res.note).toMatch(/Wikipedia was searched as a fallback/i);
    expect(res.results[0]!.url).toContain("wikipedia.org/wiki/Indiana_University_Bloomington");
    expect(res.results[0]!.snippet).toBe("Campus parking info.");
  });
});

describe("GLM / OpenAI-compatible loop and CLI toolHost integration", () => {
  it("runs a multi-step web_search -> web_fetch turn on OpenAI-compatible providers and formats tool UI metadata", async () => {
    const webSrv = await startHttp((req, res) => {
      if (req.url === "/parking-after5") {
        res.writeHead(200, { "content-type": "text/html" });
        res.end("<html><head><title>Evening Parking Rules</title></head><body><main><h1>After 5 p.m.</h1><p>ST permit holders may park in Henderson Garage after 5:00 p.m. weekdays and all weekend.</p></main></body></html>");
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(
        `event: message\ndata: ${JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: {
            content: [
              {
                type: "text",
                text: `Title: Evening Parking Rules\nURL: ${webSrv.url}/parking-after5\nHighlights:\nHenderson Garage open after 5 p.m.`,
              },
            ],
          },
        })}\n\n`,
      );
    });
    process.env.PHAETHON_EXA_MCP_URL = webSrv.url;

    const aiSrv = await fakeServer([
      openaiReply("", [{ id: "call_1", name: "web_search", args: JSON.stringify({ query: "Henderson Garage after 5 p.m." }) }]),
      openaiReply("", [{ id: "call_2", name: "web_fetch", args: JSON.stringify({ url: `${webSrv.url}/parking-after5` }) }]),
      openaiReply("With an ST permit you can park in Henderson Garage after 5:00 p.m. on weekdays and all weekend."),
    ]);
    servers.push(aiSrv);

    keychainSet(providerAccount("custom"), bindCustomKey(aiSrv.url, "test-token-1234"));
    updateSettings({
      backend: "phaethon",
      provider: "custom",
      providerUrls: { custom: `${aiSrv.url}/v1` },
      providerModels: { custom: "glm-5.3-flash" },
    });

    const ch = channel<AgentEvent>();
    await call("agent_send", {
      space: "school",
      thread: "3000",
      prompt: "Can I park in Henderson Garage after 5pm with my permit?",
      attachments: [],
      onEvent: ch,
    });

    const events = ch.messages;
    const text = events
      .filter((e) => e.kind === "text")
      .map((e) => (e as { delta: string }).delta)
      .join("");
    expect(text).toContain("Henderson Garage after 5:00 p.m.");
    expect(aiSrv.seen).toHaveLength(3);
    const offeredTools = (aiSrv.seen[0]!.json.tools as { function: { name: string } }[]).map((t) => t.function.name);
    expect(offeredTools).toContain("web_search");
    expect(offeredTools).toContain("web_fetch");

    expect(events).toContainEqual(expect.objectContaining({ kind: "toolStart", label: "Searching web", category: "search" }));
    expect(events).toContainEqual(expect.objectContaining({ kind: "toolStart", label: "Reading page", category: "read" }));

    expect(webLabel("web_search", { query: "iu parking" })).toEqual({
      status: "Searching the web for “iu parking”",
      category: "search",
      label: "Searching web",
    });
    expect(webTarget("web_fetch", { url: "https://parking.indiana.edu/permits/student.html" })).toBe("parking.indiana.edu/permits/student.html");
    const wrapped = await runWebTool("web_fetch", { url: `${webSrv.url}/parking-after5` }, new AbortController().signal);
    expect(webDetail("web_fetch", wrapped)).not.toContain("<web_content");
  });

  it("exposes web_search and web_fetch through cli toolHost for walled coding CLIs", () => {
    const h = toolHost({ space: "school", thread: "3000", signal: new AbortController().signal, onRecord: () => {} });
    expect(h.defs.map((d) => d.name)).toEqual(expect.arrayContaining(["web_search", "web_fetch"]));
  });
});
