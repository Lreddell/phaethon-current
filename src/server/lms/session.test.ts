import http from "node:http";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { allowLoopbackForTests, fetchExternal, Session } from "./session.ts";
import { Site, type Credential } from "./types.ts";

let siteServer: http.Server;
let otherServer: http.Server;
let siteOrigin: string;
let otherOrigin: string;
let siteHits: { url: string; headers: http.IncomingHttpHeaders }[] = [];
let otherHits: { url: string; headers: http.IncomingHttpHeaders }[] = [];

const CRED: Credential = { cookies: [{ name: "session_id", value: "secret-cookie" }], csrf: null };

function listen(server: http.Server): Promise<string> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as { port: number }).port;
      resolve(`http://127.0.0.1:${port}`);
    });
  });
}

beforeAll(async () => {
  otherServer = http.createServer((req, res) => {
    otherHits.push({ url: req.url ?? "", headers: req.headers });
    if (req.url === "/file") {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("cdn-body");
    } else if (req.url === "/not-modified") {
      res.writeHead(304);
      res.end();
    } else if (req.url === "/redirect-creds") {
      res.writeHead(302, { location: `${otherOrigin.replace("http://", "http://user:pass@")}/file` });
      res.end();
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  otherOrigin = await listen(otherServer);

  siteServer = http.createServer((req, res) => {
    siteHits.push({ url: req.url ?? "", headers: req.headers });
    const u = req.url ?? "";
    if (u === "/same-304") {
      res.writeHead(304);
      res.end();
    } else if (u === "/redirect-cdn") {
      res.writeHead(302, { location: `${otherOrigin}/file` });
      res.end();
    } else if (u === "/redirect-cdn-304") {
      res.writeHead(302, { location: `${otherOrigin}/not-modified` });
      res.end();
    } else if (u === "/redirect-http-public") {
      res.writeHead(302, { location: "http://cdn.example.com/file.pdf" });
      res.end();
    } else if (u === "/redirect-https-loopback") {
      res.writeHead(302, { location: `https://127.0.0.1:${new URL(otherOrigin).port}/file` });
      res.end();
    } else if (u === "/redirect-https-private") {
      res.writeHead(302, { location: "https://10.0.0.1/secret" });
      res.end();
    } else if (u === "/redirect-https-linklocal") {
      res.writeHead(302, { location: "https://169.254.169.254/latest/meta-data" });
      res.end();
    } else if (u === "/redirect-username") {
      res.writeHead(302, { location: "https://alice@cdn.example.com/file.pdf" });
      res.end();
    } else if (u === "/redirect-userpass") {
      res.writeHead(302, { location: "https://alice:secret@cdn.example.com/file.pdf" });
      res.end();
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  siteOrigin = await listen(siteServer);
});

afterEach(() => {
  allowLoopbackForTests(false);
  siteHits = [];
  otherHits = [];
});

afterAll(async () => {
  allowLoopbackForTests(false);
  await Promise.all([
    new Promise((r) => siteServer.close(r)),
    new Promise((r) => otherServer.close(r)),
  ]);
});

function makeSession(): Session {
  return new Session(Site.forTest("canvas", `${siteOrigin}/`), CRED);
}

describe("Session redirects and credential safety", () => {
  it("strips cookie, if-none-match, and if-modified-since on off-origin redirects in getConditional", async () => {
    allowLoopbackForTests(true);
    const session = makeSession();
    const res = await session.getConditional(new URL(`${siteOrigin}/redirect-cdn`), '"etag-1"', "Wed, 21 Oct 2015 07:28:00 GMT");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("cdn-body");

    expect(siteHits).toHaveLength(1);
    expect(siteHits[0]!.headers.cookie).toBe("session_id=secret-cookie");
    expect(siteHits[0]!.headers["if-none-match"]).toBe('"etag-1"');
    expect(siteHits[0]!.headers["if-modified-since"]).toBe("Wed, 21 Oct 2015 07:28:00 GMT");

    expect(otherHits).toHaveLength(1);
    expect(otherHits[0]!.headers.cookie).toBeUndefined();
    expect(otherHits[0]!.headers["if-none-match"]).toBeUndefined();
    expect(otherHits[0]!.headers["if-modified-since"]).toBeUndefined();
  });

  it("treats a same-origin 304 as a cache hit, but rejects an off-origin 304 in getConditional", async () => {
    allowLoopbackForTests(true);
    const session = makeSession();

    const same = await session.getConditional(new URL(`${siteOrigin}/same-304`), '"etag-1"', null);
    expect(same.status).toBe(304);
    same.discard();

    await expect(session.getConditional(new URL(`${siteOrigin}/redirect-cdn-304`), '"etag-1"', "Wed, 21 Oct 2015 07:28:00 GMT")).rejects.toThrow(
      "The site sent a redirect without an address.",
    );
    expect(otherHits).toHaveLength(1);
    expect(otherHits[0]!.headers.cookie).toBeUndefined();
    expect(otherHits[0]!.headers["if-none-match"]).toBeUndefined();
    expect(otherHits[0]!.headers["if-modified-since"]).toBeUndefined();
  });

  it("rejects off-origin redirects to loopback or private IPs", async () => {
    const session = makeSession();
    await expect(session.get(new URL(`${siteOrigin}/redirect-https-loopback`))).rejects.toThrow("local network");
    await expect(session.get(new URL(`${siteOrigin}/redirect-https-private`))).rejects.toThrow("local network");
    await expect(session.get(new URL(`${siteOrigin}/redirect-https-linklocal`))).rejects.toThrow("local network");
    expect(otherHits).toHaveLength(0);
  });

  it("rejects redirects with URL username/password or non-HTTPS off-origin URLs", async () => {
    const session = makeSession();
    await expect(session.get(new URL(`${siteOrigin}/redirect-http-public`))).rejects.toThrow("insecure address");
    await expect(session.get(new URL(`${siteOrigin}/redirect-username`))).rejects.toThrow("insecure address");
    await expect(session.get(new URL(`${siteOrigin}/redirect-userpass`))).rejects.toThrow("insecure address");
  });

  it("rejects fetchExternal URLs and redirects containing username or password", async () => {
    await expect(fetchExternal(new URL("https://user@example.com/book.pdf"))).rejects.toThrow("Not a web link.");
    await expect(fetchExternal(new URL("https://user:pass@example.com/book.pdf"))).rejects.toThrow("Not a web link.");

    allowLoopbackForTests(true);
    await expect(fetchExternal(new URL(`${otherOrigin}/redirect-creds`))).rejects.toThrow("Not a web link.");
    expect(otherHits.map((h) => h.url)).toEqual(["/redirect-creds"]);
  });
});
