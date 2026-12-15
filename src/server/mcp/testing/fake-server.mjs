#!/usr/bin/env node
// A scripted MCP server for tests (stdio by default; `--http <port-file>` serves streamable HTTP on 127.0.0.1).
//
// Tools: echo (read-only), add, env (reads one of its environment variables), boom (fails), picture (an image),
// slow (waits until cancelled or 5 s), grow (adds a tool and says the list changed).
// FAKE_MCP_TOKEN set: HTTP requests need "Authorization: Bearer <it>". FAKE_MCP_SSE=1: HTTP answers as an event stream.
// FAKE_MCP_LOG names a file each tools/call is appended to as a JSON line.
import fs from "node:fs";
import http from "node:http";
import readline from "node:readline";
import { pathToFileURL } from "node:url";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

let grown = false;
const tools = () => [
  { name: "echo", title: "Echo", description: "Says back what it was given.", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] }, annotations: { readOnlyHint: true } },
  { name: "add", description: "Adds two numbers.", inputSchema: { type: "object", properties: { a: { type: "number" }, b: { type: "number" } } }, annotations: { readOnlyHint: false, destructiveHint: false } },
  { name: "env", description: "Reads an environment variable.", inputSchema: { type: "object", properties: { name: { type: "string" } } } },
  { name: "boom", description: "Always fails.", inputSchema: { type: "object" } },
  { name: "picture", description: "Returns a tiny image.", inputSchema: { type: "object" } },
  { name: "slow", description: "Takes a while.", inputSchema: { type: "object" } },
  { name: "grow", description: "Adds a tool.", inputSchema: { type: "object" } },
  ...(grown ? [{ name: "grown.tool", description: "Added later.", inputSchema: { type: "object" } }] : []),
];

function call(name, args, notify) {
  if (process.env.FAKE_MCP_LOG) fs.appendFileSync(process.env.FAKE_MCP_LOG, `${JSON.stringify({ name, args })}\n`);
  switch (name) {
    case "echo":
      return { content: [{ type: "text", text: `echo: ${args?.text ?? ""}` }] };
    case "add":
      return { content: [{ type: "text", text: String(Number(args?.a ?? 0) + Number(args?.b ?? 0)) }], structuredContent: { sum: Number(args?.a ?? 0) + Number(args?.b ?? 0) } };
    case "env":
      return { content: [{ type: "text", text: process.env[String(args?.name ?? "")] ?? "(unset)" }] };
    case "boom":
      return { content: [{ type: "text", text: "it broke" }], isError: true };
    case "picture":
      return { content: [{ type: "text", text: "a dot" }, { type: "image", data: PNG, mimeType: "image/png" }] };
    case "slow":
      return new Promise((r) => setTimeout(() => r({ content: [{ type: "text", text: "slow done" }] }), 5000));
    case "grow":
      grown = true;
      notify({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
      return { content: [{ type: "text", text: "grown" }] };
    case "grown.tool":
      return { content: [{ type: "text", text: "the new one" }] };
    default:
      return null;
  }
}

async function handle(msg, notify) {
  if (msg.id === undefined || msg.id === null) return undefined;
  const ok = (result) => ({ jsonrpc: "2.0", id: msg.id, result });
  switch (msg.method) {
    case "initialize":
      return ok({ protocolVersion: msg.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: { listChanged: true } }, serverInfo: { name: "fake-mcp", version: "1.2.3" }, instructions: "A fake." });
    case "ping":
      return ok({});
    case "tools/list": {
      // Two pages, to exercise the cursor.
      const all = tools();
      if (msg.params?.cursor === "page2") return ok({ tools: all.slice(3) });
      return ok({ tools: all.slice(0, 3), nextCursor: "page2" });
    }
    case "tools/call": {
      const r = await call(msg.params?.name, msg.params?.arguments, notify);
      if (!r) return { jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: `Unknown tool: ${msg.params?.name}` } };
      return ok(r);
    }
    default:
      return { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } };
  }
}

export function startHttp(port = 0) {
  const sessions = new Set();
  const server = http.createServer((req, res) => {
    const token = process.env.FAKE_MCP_TOKEN;
    if (token && req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401).end();
      return;
    }
    if (req.method === "DELETE") {
      sessions.delete(req.headers["mcp-session-id"]);
      res.writeHead(200).end();
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(405).end();
      return;
    }
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", async () => {
      const msg = JSON.parse(body);
      const sid = req.headers["mcp-session-id"];
      if (msg.method !== "initialize" && !sessions.has(sid)) {
        res.writeHead(404).end();
        return;
      }
      const headers = {};
      if (msg.method === "initialize") {
        const id = `s${Math.random().toString(16).slice(2)}`;
        sessions.add(id);
        headers["mcp-session-id"] = id;
      }
      const extra = [];
      const reply = await handle(msg, (n) => extra.push(n));
      if (!reply) {
        res.writeHead(202, headers).end();
        return;
      }
      if (process.env.FAKE_MCP_SSE === "1") {
        res.writeHead(200, { ...headers, "content-type": "text/event-stream" });
        // A request of the server's own first (the client must answer it), then the reply.
        res.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: "srv-1", method: "ping" })}\n\n`);
        for (const n of extra) res.write(`data: ${JSON.stringify(n)}\n\n`);
        res.end(`data: ${JSON.stringify(reply)}\n\n`);
      } else {
        res.writeHead(200, { ...headers, "content-type": "application/json" }).end(JSON.stringify(reply));
      }
    });
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({ server, port: server.address().port, sessions })));
}

function startStdio() {
  const send = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);
  process.stderr.write("fake-mcp: ready\n");
  if (process.env.FAKE_MCP_CRASH === "1" || process.argv.includes("crash")) {
    process.stderr.write("fake-mcp: missing API key\n");
    process.exit(3);
  }
  const rl = readline.createInterface({ input: process.stdin });
  rl.on("line", async (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    const reply = await handle(msg, send);
    if (reply) send(reply);
  });
  rl.on("close", () => process.exit(0));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === "--http") {
    const { port } = await startHttp(0);
    if (process.argv[3]) fs.writeFileSync(process.argv[3], String(port));
    else process.stdout.write(`${port}\n`);
  } else startStdio();
}
