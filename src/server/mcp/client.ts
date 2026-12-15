import path from "node:path";
import { homeDir } from "../env.ts";
import { claim, release, type Run } from "../core/runs.ts";
import { JsonRpcPeer, PeerClosed, RpcError } from "../cli/jsonrpc.ts";
import { childPath, commonBinDirs, findOnPath, isExecutable, spawnInGroup, stopGroup, type GroupChild } from "../cli/process.ts";
import { Refusal } from "../rpc/registry.ts";
import { secretValues, type ServerConfig } from "./config.ts";

/**
 * A client for one MCP server (protocol 2025-06-18, accepting older answers):
 * a command Phaethon starts and talks to over stdio, or a streamable HTTP
 * endpoint. It offers no roots, sampling or elicitation: the server gets an
 * empty answer for roots and "method not found" for the rest.
 */

export const PROTOCOL = "2025-06-18";
const INIT_TIMEOUT = 30_000;
const LIST_TIMEOUT = 30_000;
export const CALL_TIMEOUT = 5 * 60_000;
const MAX_RESPONSE = 16 * 1024 * 1024;
const LOG_TAIL = 8 * 1024;

export type McpTool = {
  name: string;
  title?: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  annotations?: { title?: string; readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
};

export type Content =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string }
  | { type: "audio"; data: string; mimeType: string }
  | { type: "resource"; resource: { uri: string; mimeType?: string; text?: string; blob?: string } }
  | { type: "resource_link"; uri: string; name?: string; title?: string; description?: string; mimeType?: string };

export type CallResult = { content: Content[]; isError: boolean; structuredContent?: unknown };

type Wire = {
  request(method: string, params: unknown, signal?: AbortSignal): Promise<unknown>;
  /** Resolves once sent (over HTTP, once the server took it). */
  notify(method: string, params: unknown): Promise<void>;
  /** Resolves with why it ended (the process exited, or close was called). */
  readonly ended: Promise<string>;
  close(): Promise<void>;
  /** The last of what the server wrote to stderr (stdio), for Settings. */
  log(): string;
  setProtocol(v: string): void;
};

// ---- stdio ----------------------------------------------------------------------

function expandHome(p: string): string {
  return p === "~" ? homeDir() : p.startsWith("~/") ? path.join(homeDir(), p.slice(2)) : p;
}

/** The program to run: a path as given (with `~`), or a name found on PATH and in the usual install folders, which a Finder-opened app doesn't have on PATH. */
export function resolveCommand(command: string): string {
  const c = expandHome(command.trim());
  if (c.includes("/") || (process.platform === "win32" && c.includes("\\"))) {
    if (!isExecutable(c)) throw new Refusal(`${c} isn’t a program Phaethon can run.`);
    return c;
  }
  const found = findOnPath(c, commonBinDirs());
  if (!found) throw new Refusal(`Couldn’t find ${c} on PATH or in the usual install folders. Give its full path.`);
  return found;
}

/** The server's environment: Phaethon's, minus Phaethon's own variables, with PATH widened so `npx` finds `node`, then the server's own values. */
export function serverEnv(bin: string, own: Record<string, string>, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(base)) if (!/^(PHAETHON_|ELECTRON_RUN_AS_NODE$|NODE_OPTIONS$|CLAUDECODE$|CLAUDE_CODE_)/.test(k)) env[k] = v;
  env.PATH = childPath(bin);
  return { ...env, ...own };
}

class StdioWire implements Wire {
  #tail = "";
  readonly ended: Promise<string>;
  #peer: JsonRpcPeer;

  constructor(
    private readonly gc: GroupChild,
    private readonly run: Run,
    onNotification: (method: string, params: unknown) => void,
  ) {
    gc.child.stderr?.on("data", (d: Buffer) => {
      this.#tail = (this.#tail + d.toString("utf8")).slice(-LOG_TAIL);
    });
    this.#peer = new JsonRpcPeer(gc.stdin!, gc.stdout, {
      jsonrpc: true,
      onNotification,
      onRequest: (method) => {
        if (method === "ping") return {};
        if (method === "roots/list") return { roots: [] };
        throw new RpcError(-32601, `Method not found: ${method}`);
      },
    });
    const exit = gc.exited.then((x) => (x.signal ? `stopped (${x.signal})` : `exited with status ${x.code}`));
    // Output ends just before the process does: give the exit a moment so the reason says how it ended.
    this.ended = Promise.race([exit, this.#peer.ended.then(() => Promise.race([exit, new Promise<string>((r) => setTimeout(() => r("closed its output"), 500).unref())]))]);
  }

  request(method: string, params: unknown, signal?: AbortSignal): Promise<unknown> {
    if (signal?.aborted) return Promise.reject(new Error("cancelled"));
    const p = this.#peer.request(method, params);
    if (!signal) return p;
    return new Promise((resolve, reject) => {
      const onAbort = () => reject(new Error("cancelled"));
      signal.addEventListener("abort", onAbort, { once: true });
      p.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
    });
  }

  async notify(method: string, params: unknown): Promise<void> {
    this.#peer.notify(method, params);
  }

  async close(): Promise<void> {
    this.#peer.close();
    try {
      this.gc.stdin?.end();
    } catch {
      // already closed
    }
    await stopGroup(this.gc, this.run, 1000);
    release(this.run);
  }

  log(): string {
    return this.#tail.trim();
  }

  setProtocol(): void {}
}

let runSeq = 0;

async function startStdio(s: ServerConfig, onNotification: (m: string, p: unknown) => void): Promise<Wire> {
  const bin = resolveCommand(s.command);
  const cwd = s.cwd ? expandHome(s.cwd) : homeDir();
  // A run of its own, so the core's shutdown (and the desktop shell, if the core dies) ends the server's whole process group.
  const run = claim(`\0mcp:${s.id}:${++runSeq}`)!;
  let gc: GroupChild;
  try {
    gc = await spawnInGroup(bin, s.args.map(expandHome), { cwd, env: serverEnv(bin, secretValues(s, "env")), run });
  } catch (e) {
    release(run);
    throw new Refusal(`Couldn’t start ${s.command}: ${(e as Error).message}`);
  }
  return new StdioWire(gc, run, onNotification);
}

// ---- Streamable HTTP --------------------------------------------------------------

type Message = { jsonrpc?: string; id?: string | number | null; method?: string; params?: unknown; result?: unknown; error?: { code?: number; message?: string; data?: unknown } };

/** Splits a server-sent event stream into the JSON messages of its `data:` lines. */
export async function* sseMessages(body: ReadableStream<Uint8Array>, limit = MAX_RESPONSE): AsyncGenerator<Message> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let data: string[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new Error("The server’s answer was too large.");
      buf += decoder.decode(value, { stream: true });
      let i: number;
      while ((i = buf.search(/\r\n|\r|\n/)) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + (buf.startsWith("\r\n", i) ? 2 : 1));
        if (line === "") {
          if (data.length) {
            const text = data.join("\n");
            data = [];
            try {
              const v = JSON.parse(text);
              for (const m of Array.isArray(v) ? v : [v]) if (m && typeof m === "object") yield m as Message;
            } catch {
              // not a JSON-RPC message
            }
          }
        } else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}

class HttpWire implements Wire {
  #next = 1;
  #session: string | undefined;
  #protocol: string | undefined;
  #closed = false;
  #end!: (why: string) => void;
  readonly ended = new Promise<string>((r) => (this.#end = r));
  #inflight = new Set<AbortController>();

  constructor(
    private readonly url: string,
    private readonly headers: Record<string, string>,
    private readonly onNotification: (m: string, p: unknown) => void,
  ) {}

  #headers(): Record<string, string> {
    return {
      ...this.headers,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(this.#session ? { "mcp-session-id": this.#session } : {}),
      ...(this.#protocol ? { "mcp-protocol-version": this.#protocol } : {}),
    };
  }

  async #post(body: Message, signal: AbortSignal | undefined, waitFor?: string | number): Promise<Message | undefined> {
    if (this.#closed) throw new Error("The connection to the server was closed.");
    const ac = new AbortController();
    const onAbort = () => ac.abort();
    signal?.addEventListener("abort", onAbort, { once: true });
    this.#inflight.add(ac);
    try {
      let res: Response;
      try {
        res = await fetch(this.url, { method: "POST", headers: this.#headers(), body: JSON.stringify(body), signal: ac.signal, redirect: "manual" });
      } catch (e) {
        if (signal?.aborted) throw new Error("cancelled");
        throw new Error(`Couldn’t reach ${new URL(this.url).host}: ${(e as Error).cause instanceof Error ? ((e as Error).cause as Error).message : (e as Error).message}`);
      }
      const sid = res.headers.get("mcp-session-id");
      if (sid && /^[\x21-\x7e]{1,256}$/.test(sid)) this.#session = sid;
      if (res.status >= 300 && res.status < 400) throw new Error(`The server answered with a redirect (${res.status}); give the address it redirects to.`);
      if (res.status === 401 || res.status === 403) throw new Error(`The server refused the credentials (${res.status}). Check the headers in Settings › MCP servers.`);
      if (res.status === 404 && this.#session) {
        this.#closed = true;
        this.#end("the server ended the session");
        throw new Error("The server ended the session.");
      }
      if (res.status === 202 || res.status === 204) return undefined;
      if (!res.ok) {
        const text = (await res.text().catch(() => "")).slice(0, 300).trim();
        throw new Error(`The server answered ${res.status}${text ? `: ${text}` : ""}.`);
      }
      const type = res.headers.get("content-type") ?? "";
      if (type.includes("text/event-stream") && res.body) {
        for await (const m of sseMessages(res.body)) {
          const reply = this.#take(m);
          if (reply && waitFor !== undefined && reply.id === waitFor) return reply;
        }
        return undefined;
      }
      const text = await res.text();
      if (text.length > MAX_RESPONSE) throw new Error("The server’s answer was too large.");
      if (!text.trim()) return undefined;
      let v: unknown;
      try {
        v = JSON.parse(text);
      } catch {
        throw new Error("The server’s answer wasn’t JSON.");
      }
      let found: Message | undefined;
      for (const m of Array.isArray(v) ? v : [v]) {
        const reply = m && typeof m === "object" ? this.#take(m as Message) : undefined;
        if (reply && reply.id === waitFor) found = reply;
      }
      return found;
    } finally {
      signal?.removeEventListener("abort", onAbort);
      this.#inflight.delete(ac);
    }
  }

  /** A message from the server: a reply is returned; a request is answered; a notification is passed on. */
  #take(m: Message): Message | undefined {
    if (typeof m.method === "string") {
      if (m.id !== undefined && m.id !== null) {
        const known = m.method === "ping" ? {} : m.method === "roots/list" ? { roots: [] } : undefined;
        const answer: Message = known ? { jsonrpc: "2.0", id: m.id, result: known } : { jsonrpc: "2.0", id: m.id, error: { code: -32601, message: `Method not found: ${m.method}` } };
        void this.#post(answer, undefined).catch(() => {});
      } else this.onNotification(m.method, m.params);
      return undefined;
    }
    return m.id !== undefined ? m : undefined;
  }

  async request(method: string, params: unknown, signal?: AbortSignal): Promise<unknown> {
    const id = this.#next++;
    const reply = await this.#post({ jsonrpc: "2.0", id, method, params }, signal, id);
    if (!reply) throw new Error(`The server didn’t answer ${method}.`);
    if (reply.error) throw new RpcError(typeof reply.error.code === "number" ? reply.error.code : -32603, typeof reply.error.message === "string" ? reply.error.message : "Request failed.", reply.error.data);
    return reply.result;
  }

  async notify(method: string, params: unknown): Promise<void> {
    await this.#post({ jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) }, undefined).catch(() => {});
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    for (const ac of this.#inflight) ac.abort();
    if (this.#session) {
      const ac = new AbortController();
      const t = setTimeout(() => ac.abort(), 2000);
      await fetch(this.url, { method: "DELETE", headers: this.#headers(), signal: ac.signal, redirect: "manual" }).catch(() => {});
      clearTimeout(t);
    }
    this.#end("closed");
  }

  log(): string {
    return "";
  }

  setProtocol(v: string): void {
    this.#protocol = v;
  }
}

// ---- The client -------------------------------------------------------------------

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    t = setTimeout(() => reject(new Error(`The server didn’t answer ${what} within ${Math.round(ms / 1000)} s.`)), ms);
    t.unref?.();
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(t));
}

function parseTool(raw: unknown): McpTool | null {
  if (!raw || typeof raw !== "object") return null;
  const t = raw as Record<string, unknown>;
  if (typeof t.name !== "string" || !t.name || t.name.length > 256) return null;
  const schema = t.inputSchema && typeof t.inputSchema === "object" && !Array.isArray(t.inputSchema) ? (t.inputSchema as Record<string, unknown>) : {};
  const a = t.annotations && typeof t.annotations === "object" ? (t.annotations as Record<string, unknown>) : {};
  const bool = (k: string) => (typeof a[k] === "boolean" ? (a[k] as boolean) : undefined);
  const annotations: NonNullable<McpTool["annotations"]> = {};
  if (typeof a.title === "string") annotations.title = a.title;
  for (const k of ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"] as const) {
    const v = bool(k);
    if (v !== undefined) annotations[k] = v;
  }
  return {
    name: t.name,
    ...(typeof t.title === "string" ? { title: t.title } : {}),
    ...(typeof t.description === "string" ? { description: t.description } : {}),
    inputSchema: { ...schema, type: "object" },
    ...(Object.keys(annotations).length ? { annotations } : {}),
  };
}

export class McpClient {
  tools: McpTool[] = [];
  serverInfo: { name: string; version: string } = { name: "", version: "" };
  instructions = "";
  protocol = PROTOCOL;
  /** Set when the server says its tools changed; the next use lists them again. */
  stale = false;

  private constructor(private readonly wire: Wire) {}

  static async connect(s: ServerConfig): Promise<McpClient> {
    let client: McpClient | undefined;
    const onNotification = (method: string) => {
      if (method === "notifications/tools/list_changed" && client) client.stale = true;
    };
    const wire = s.transport === "http" ? new HttpWire(s.url, secretValues(s, "header"), onNotification) : await startStdio(s, onNotification);
    client = new McpClient(wire);
    try {
      const init = (await withTimeout(
        Promise.race([
          wire.request("initialize", { protocolVersion: PROTOCOL, capabilities: { roots: { listChanged: false } }, clientInfo: { name: "phaethon", title: "Phaethon", version: "1" } }),
          wire.ended.then((why) => Promise.reject(new Error(`The server ${why} before it was ready.`))),
        ]),
        INIT_TIMEOUT,
        "initialize",
      )) as Record<string, unknown>;
      const info = (init?.serverInfo ?? {}) as Record<string, unknown>;
      client.serverInfo = { name: typeof info.name === "string" ? info.name.slice(0, 200) : "", version: typeof info.version === "string" ? info.version.slice(0, 100) : "" };
      client.instructions = typeof init?.instructions === "string" ? init.instructions.slice(0, 4000) : "";
      if (typeof init?.protocolVersion === "string") client.protocol = init.protocolVersion;
      wire.setProtocol(client.protocol);
      await wire.notify("notifications/initialized", undefined);
      await client.listTools();
      return client;
    } catch (e) {
      // A server that closed its output usually exited: say how, once its exit is in.
      const why = e instanceof PeerClosed ? await Promise.race([wire.ended, new Promise<undefined>((r) => setTimeout(r, 1000))]) : undefined;
      const log = wire.log();
      await wire.close().catch(() => {});
      const err = new Error(e instanceof PeerClosed ? `The server ${why ?? "closed its connection"} before it was ready.` : (e as Error).message);
      (err as Error & { log?: string }).log = log;
      throw err;
    }
  }

  get ended(): Promise<string> {
    return this.wire.ended;
  }

  log(): string {
    return this.wire.log();
  }

  async listTools(signal?: AbortSignal): Promise<McpTool[]> {
    const out: McpTool[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 50; page++) {
      const r = (await withTimeout(this.wire.request("tools/list", cursor ? { cursor } : {}, signal), LIST_TIMEOUT, "tools/list")) as Record<string, unknown>;
      for (const t of Array.isArray(r?.tools) ? r.tools : []) {
        const tool = parseTool(t);
        if (tool && !out.some((x) => x.name === tool.name)) out.push(tool);
      }
      cursor = typeof r?.nextCursor === "string" && r.nextCursor ? r.nextCursor : undefined;
      if (!cursor) break;
    }
    this.tools = out;
    this.stale = false;
    return out;
  }

  async call(name: string, args: unknown, signal?: AbortSignal, timeoutMs = CALL_TIMEOUT): Promise<CallResult> {
    const r = (await withTimeout(this.wire.request("tools/call", { name, arguments: args ?? {} }, signal), timeoutMs, name)) as Record<string, unknown>;
    return {
      content: Array.isArray(r?.content) ? (r.content as Content[]).filter((c) => c && typeof c === "object" && typeof c.type === "string") : [],
      isError: r?.isError === true,
      ...(r?.structuredContent !== undefined ? { structuredContent: r.structuredContent } : {}),
    };
  }

  close(): Promise<void> {
    return this.wire.close();
  }
}
