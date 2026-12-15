import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AgentEvent } from "../../shared/agent.ts";
import { call, channel, tempHome } from "../../../tests/harness.ts";
import { ensureVault, vaultRoot } from "../core/vault.ts";
import { keychainGet, keychainSet, providerAccount, resetMemoryKeychain } from "../core/secrets.ts";
import { save } from "../core/thread.ts";
import { updateSettings } from "../settings/settings.ts";
import { anthropicReply, fakeServer } from "../providers/testing.ts";
import { closeMcp, openTurnTools } from "../cli/mcp-http.ts";
import { phaethonTool, presentTool, toolHost, toolResultDetail } from "../cli/phaethon-tools.ts";
import { idFrom, isLocalHost, parseImport, readServers, removeServer, saveServer, serverNamed } from "./config.ts";
import { McpClient, sseMessages } from "./client.ts";
import { callExposed, exposedName, resultBlocks, resultText, statusOf, stopAll, toolsFor } from "./manager.ts";
import "../agent/commands.ts";
import "./commands.ts";

const env = tempHome();
const FAKE = path.join(import.meta.dirname, "testing", "fake-server.mjs");
const T = "2000";
const log = path.join(env.home, "calls.jsonl");

beforeAll(() => ensureVault());
afterAll(async () => {
  await stopAll();
  closeMcp();
  env.cleanup();
});
beforeEach(() => {
  resetMemoryKeychain();
  for (const s of readServers()) removeServer(s.id);
  fs.rmSync(log, { force: true });
});
afterEach(async () => {
  await stopAll();
});

const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

function addFake(over: Partial<Parameters<typeof saveServer>[0]> = {}) {
  return saveServer({ id: "fake", transport: "stdio", command: process.execPath, args: [FAKE], env: { FAKE_MCP_LOG: log }, spaces: ["school"], ...over });
}

describe("settings", () => {
  it("live on this computer, with variable and header values in the keychain only", () => {
    addFake({ env: { FAKE_MCP_LOG: log, API_KEY: "sk-secret-123" } });
    const file = fs.readFileSync(path.join(env.appData, "mcp.json"), "utf8");
    expect(file).toContain('"API_KEY"');
    expect(file).not.toContain("sk-secret-123");
    const stateDir = path.join(vaultRoot(), ".phaethon");
    expect(fs.existsSync(stateDir) ? fs.readdirSync(stateDir).join() : "").not.toContain("mcp");
    expect(keychainGet("default/mcp/fake/env/API_KEY")).toBe("sk-secret-123");
    // A change that leaves a value out keeps it; null removes it; a rename moves the rest.
    saveServer({ id: "fake", transport: "stdio", command: process.execPath, args: [FAKE], env: { FAKE_MCP_LOG: null } }, "fake");
    expect(serverNamed("fake")?.env).toEqual(["API_KEY"]);
    expect(keychainGet("default/mcp/fake/env/FAKE_MCP_LOG")).toBeNull();
    saveServer({ id: "renamed", transport: "stdio", command: process.execPath, args: [FAKE] }, "fake");
    expect(keychainGet("default/mcp/renamed/env/API_KEY")).toBe("sk-secret-123");
    expect(keychainGet("default/mcp/fake/env/API_KEY")).toBeNull();
    expect(serverNamed("renamed")?.spaces).toEqual(["school"]);
    removeServer("renamed");
    expect(keychainGet("default/mcp/renamed/env/API_KEY")).toBeNull();
  });

  it("refuse names, addresses and variables that can't be used safely", () => {
    expect(() => saveServer({ id: "Bad Name", transport: "stdio", command: "x" })).toThrow(/lowercase/);
    expect(() => saveServer({ id: "web", transport: "http", url: "http://example.com/mcp" })).toThrow(/https/);
    expect(() => saveServer({ id: "web", transport: "http", url: "https://user:pw@example.com/mcp" })).toThrow(/header/);
    expect(() => saveServer({ id: "x", transport: "stdio", command: "x", env: { PHAETHON_TOKEN: "a" } })).toThrow(/Phaethon/);
    expect(() => saveServer({ id: "x", transport: "http", url: "https://example.com", headers: { Authorization: "a\nb" } })).toThrow(/line break/);
    expect(saveServer({ id: "lan", transport: "http", url: "http://192.168.1.4:8080/mcp" }).url).toBe("http://192.168.1.4:8080/mcp");
    expect(isLocalHost("100.101.1.2")).toBe(true);
    expect(isLocalHost("8.8.8.8")).toBe(false);
  });

  it("import the mcpServers JSON other apps use", () => {
    const { servers, skipped } = parseImport(
      JSON.stringify({
        mcpServers: {
          "Brave Search": { command: "npx", args: ["-y", "@modelcontextprotocol/server-brave-search"], env: { BRAVE_API_KEY: "k" } },
          github: { type: "http", url: "https://api.githubcopilot.com/mcp/", headers: { Authorization: "Bearer t" } },
          old: { type: "sse", url: "https://example.com/sse" },
          "9lives": { command: "nine" },
        },
      }),
    );
    expect(servers).toEqual([
      { id: "brave_search", transport: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-brave-search"], cwd: null, env: { BRAVE_API_KEY: "k" } },
      { id: "github", transport: "http", url: "https://api.githubcopilot.com/mcp/", headers: { Authorization: "Bearer t" } },
      { id: "mcp_9lives", transport: "stdio", command: "nine", args: [], cwd: null, env: {} },
    ]);
    expect(skipped).toEqual([{ name: "old", reason: expect.stringMatching(/SSE/) }]);
    expect(idFrom("GitHub Copilot")).toBe("github_copilot");
    expect(() => parseImport("{")).toThrow(/JSON/);
  });

  it("offer each tool as <server>__<tool> in the characters every agent accepts", () => {
    expect(exposedName("github", "create-issue")).toBe("github__create_issue");
    expect(exposedName("fs", "read.file")).toBe("fs__read_file");
    const long = exposedName("server", "x".repeat(100));
    expect(long.length).toBeLessThanOrEqual(64);
    expect(long).toMatch(/^[A-Za-z0-9_]+$/);
  });
});

describe("a stdio server", () => {
  it("starts, lists every page of tools, gets its secrets as variables, and answers calls", async () => {
    addFake({ env: { FAKE_MCP_LOG: log, TOKEN_FOR_TEST: "from-keychain" } });
    const tools = await toolsFor("school");
    expect(tools.map((t) => t.name)).toEqual(["fake__echo", "fake__add", "fake__env", "fake__boom", "fake__picture", "fake__slow", "fake__grow"]);
    expect(tools[0]!.def).toMatchObject({ name: "fake__echo", description: "[MCP server fake] Echo: Says back what it was given.", input_schema: { type: "object", required: ["text"] } });
    expect(await toolsFor("work")).toEqual([]);
    const st = statusOf("fake");
    expect(st).toMatchObject({ state: "ready", server: { name: "fake-mcp", version: "1.2.3" } });
    expect(st.tools?.[0]).toMatchObject({ name: "echo", readOnly: true });

    const signal = new AbortController().signal;
    const env_ = await callExposed(tools[2]!, { name: "TOKEN_FOR_TEST" }, { space: "school", signal, approve: async () => "once" });
    expect(env_.ok && resultText(env_.result)).toBe("from-keychain");
    // Phaethon's own variables never reach a server.
    const leak = await callExposed(tools[2]!, { name: "PHAETHON_HOME" }, { space: "school", signal, approve: async () => "once" });
    expect(leak.ok && resultText(leak.result)).toBe("(unset)");
    const boom = await callExposed(tools[3]!, {}, { space: "school", signal, approve: async () => "once" });
    expect(boom.ok && boom.result.isError).toBe(true);
    const pic = await callExposed(tools[4]!, {}, { space: "school", signal, approve: async () => "once" });
    expect(pic.ok && resultBlocks(pic.result, true)).toEqual([{ type: "text", text: "a dot\n\n[image, image/png]" }, { type: "image", source: { type: "base64", media_type: "image/png", data: expect.any(String) } }]);
    expect(pic.ok && resultBlocks(pic.result, false)).toBe("a dot\n\n[image, image/png]");
  });

  it("asks first unless the server or tool says not to, remembers Always allow, and never asks in a scheduled run", async () => {
    addFake();
    const [echo, add] = await toolsFor("school");
    const signal = new AbortController().signal;
    const asked: string[] = [];
    const deny = await callExposed(add!, { a: 1, b: 2 }, { space: "school", signal, approve: async (r) => (asked.push(`${r.server}.${r.tool}:${r.input.replace(/\s+/g, "")}`), "deny") });
    expect(deny).toEqual({ ok: false, text: expect.stringMatching(/didn’t allow/), declined: true });
    expect(calls()).toEqual([]);
    expect(asked).toEqual(['fake.add:{"a":1,"b":2}']);
    expect((await callExposed(add!, { a: 1, b: 2 }, { space: "school", signal, unattended: true })).ok).toBe(false);

    const always = await callExposed(add!, { a: 2, b: 3 }, { space: "school", signal, approve: async () => "always" });
    expect(always.ok && resultText(always.result)).toBe("5");
    expect(serverNamed("fake")?.allowed).toEqual(["add"]);
    const again = await callExposed(add!, { a: 1, b: 1 }, { space: "school", signal, approve: async () => { throw new Error("asked again"); } });
    expect(again.ok).toBe(true);

    // "Ask unless read-only": echo is marked read-only.
    await call("mcp_approval", { id: "fake", approval: "reads" });
    const echoed = await callExposed(echo!, { text: "hi" }, { space: "school", signal, unattended: true });
    expect(echoed.ok && resultText(echoed.result)).toBe("echo: hi");
    // A tool turned off, or a space taken away, refuses even a call already offered.
    await call("mcp_tool", { id: "fake", tool: "echo", mode: "off" });
    expect((await callExposed(echo!, { text: "x" }, { space: "school", signal })).ok).toBe(false);
    expect((await toolsFor("school")).map((t) => t.name)).not.toContain("fake__echo");
  });

  it("lists its tools again when it says they changed", async () => {
    addFake({ spaces: ["*"] });
    const tools = await toolsFor("work");
    await callExposed(tools.find((t) => t.name === "fake__grow")!, {}, { space: "work", signal: new AbortController().signal, approve: async () => "once" });
    // Wait for the notification to land.
    await new Promise((r) => setTimeout(r, 100));
    expect((await toolsFor("work")).map((t) => t.name)).toContain("fake__grown_tool");
  });

  it("that fails to start says why in Settings, with what it wrote to stderr", async () => {
    addFake({ env: { FAKE_MCP_CRASH: "1" } });
    const r = await call<{ servers: { id: string; status: { state: string; message?: string; log?: string } }[] }>("mcp_restart", { id: "fake" });
    expect(r.servers[0]!.status).toMatchObject({ state: "error", message: expect.stringMatching(/exited with status 3/), log: expect.stringContaining("missing API key") });
    expect(await toolsFor("school")).toEqual([]);
  });

  it("is stopped with its whole process when it's turned off", async () => {
    addFake();
    await toolsFor("school");
    expect(statusOf("fake").state).toBe("ready");
    await call("mcp_enable", { id: "fake", enabled: false });
    expect(statusOf("fake").state).toBe("off");
    expect(await toolsFor("school")).toEqual([]);
  });
});

describe("a streamable HTTP server", () => {
  let srv: { server: import("node:http").Server; port: number; sessions: Set<string> };
  beforeAll(async () => {
    process.env.FAKE_MCP_TOKEN = "tok";
    const { startHttp } = await import("./testing/fake-server.mjs");
    srv = await startHttp(0);
  });
  afterAll(() => {
    delete process.env.FAKE_MCP_TOKEN;
    delete process.env.FAKE_MCP_SSE;
    srv.server.close();
  });

  it("is reached with its headers from the keychain, as JSON and as an event stream", async () => {
    saveServer({ id: "remote", transport: "http", url: `http://127.0.0.1:${srv.port}/mcp`, headers: { Authorization: "Bearer tok" }, spaces: ["school"] });
    const tools = await toolsFor("school");
    expect(tools.map((t) => t.name)).toContain("remote__echo");
    expect(srv.sessions.size).toBe(1);
    const echo = tools.find((t) => t.name === "remote__echo")!;
    const r = await callExposed(echo, { text: "over http" }, { space: "school", signal: new AbortController().signal, approve: async () => "once" });
    expect(r.ok && resultText(r.result)).toBe("echo: over http");

    process.env.FAKE_MCP_SSE = "1";
    const r2 = await callExposed(echo, { text: "streamed" }, { space: "school", signal: new AbortController().signal, approve: async () => "once" });
    expect(r2.ok && resultText(r2.result)).toBe("echo: streamed");
    delete process.env.FAKE_MCP_SSE;
    await stopAll();
    // Closing ends the session on the server.
    expect(srv.sessions.size).toBe(0);
  });

  it("without the right header is refused, and says so", async () => {
    saveServer({ id: "remote", transport: "http", url: `http://127.0.0.1:${srv.port}/mcp`, headers: { Authorization: "Bearer wrong" }, spaces: ["school"] });
    await expect(McpClient.connect(serverNamed("remote")!)).rejects.toThrow(/refused the credentials \(401\)/);
  });

  it("splits an event stream into messages, however its lines end", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode('event: message\r\ndata: {"id":1,\r\ndata: "result":{}}\r\n\r\ndata: [1,2]\n\n: comment\ndata: {"id":2}\n\n'));
        c.close();
      },
    });
    const got = [];
    for await (const m of sseMessages(body)) got.push(m);
    expect(got).toEqual([{ id: 1, result: {} }, { id: 2 }]);
  });
});

describe("every agent", () => {
  beforeEach(() => {
    keychainSet(providerAccount("anthropic"), "sk-ant-test-key-0000");
    updateSettings({ provider: null, model: null, backend: "phaethon", providerModels: {}, providerUrls: {} });
    save("school", T, []);
  });

  it("Phaethon's own loop offers the server's tools, asks with a card, and gives the model the result", async () => {
    addFake();
    const model = await fakeServer([
      anthropicReply([{ type: "tool_use", id: "toolu_1", name: "fake__add", input: { a: 20, b: 22 } }], "tool_use"),
      anthropicReply([{ type: "text", text: "It's 42." }]),
    ]);
    process.env.PHAETHON_ANTHROPIC_BASE_URL = model.url;
    try {
      const ch = channel<AgentEvent>((e) => {
        if (e.kind === "toolApproval") void call("agent_tool_approve", { space: "school", thread: T, id: e.id, answer: "once" });
      });
      await call("agent_send", { space: "school", thread: T, prompt: "add 20 and 22", attachments: [], onEvent: ch });
      const events = ch.messages;
      expect(events.find((e) => e.kind === "toolApproval")).toMatchObject({ server: "fake", tool: "add", input: '{\n  "a": 20,\n  "b": 22\n}', readOnly: false, destructive: false });
      expect(events.filter((e) => e.kind === "toolApprovalDone")).toEqual([{ kind: "toolApprovalDone", id: expect.any(String), allowed: true }]);
      expect(events.find((e) => e.kind === "toolStart")).toMatchObject({ category: "other", label: "fake · add", target: "a: 20 · b: 22" });
      expect(events.find((e) => e.kind === "toolEnd")).toMatchObject({ status: "success", detail: "42" });
      const first = model.seen[0]!.json;
      expect(first.tools.map((t: { name: string }) => t.name)).toEqual(expect.arrayContaining(["fake__echo", "fake__add"]));
      const second = model.seen[1]!.json;
      expect(second.messages.at(-1).content[0]).toMatchObject({ type: "tool_result", tool_use_id: "toolu_1", content: "42" });
      expect(calls()).toEqual([{ name: "add", args: { a: 20, b: 22 } }]);
    } finally {
      await model.close();
    }
  });

  it("a declined call tells the model and runs nothing", async () => {
    addFake();
    const model = await fakeServer([
      anthropicReply([{ type: "tool_use", id: "toolu_2", name: "fake__add", input: { a: 1, b: 1 } }], "tool_use"),
      anthropicReply([{ type: "text", text: "Okay." }]),
    ]);
    process.env.PHAETHON_ANTHROPIC_BASE_URL = model.url;
    try {
      const ch = channel<AgentEvent>((e) => {
        if (e.kind === "toolApproval") void call("agent_tool_approve", { space: "school", thread: T, id: e.id, answer: "deny" });
      });
      await call("agent_send", { space: "school", thread: T, prompt: "add", attachments: [], onEvent: ch });
      expect(model.seen[1]!.json.messages.at(-1).content[0]).toMatchObject({ is_error: true, content: expect.stringMatching(/didn’t allow/) });
      expect(calls()).toEqual([]);
    } finally {
      await model.close();
    }
  });

  it("the coding agents get the same tools over Phaethon's per-turn MCP endpoint, with the same approval", async () => {
    addFake();
    const asked: string[] = [];
    const host = toolHost({ space: "school", thread: T, signal: new AbortController().signal, onRecord: () => {}, approve: async (r) => (asked.push(r.tool), "once") }, await toolsFor("school"));
    const t = await openTurnTools(host);
    const post = async (body: unknown) =>
      (await fetch(t.url, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${t.token}` }, body: JSON.stringify(body) })).json();
    const list = await post({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(list.result.tools.map((x: { name: string }) => x.name)).toEqual(expect.arrayContaining(["recall", "fake__echo", "fake__add"]));
    const r = await post({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "fake__add", arguments: { a: 4, b: 5 } } });
    expect(r.result).toEqual({ content: [{ type: "text", text: "9" }], isError: false });
    expect(asked).toEqual(["add"]);
    t.close();

    // How a coding agent's call of one shows in the work log.
    expect(phaethonTool("mcp__phaethon__fake__add")).toBe("fake__add");
    expect(presentTool("fake__add", { a: 4, b: 5 })).toEqual({ hidden: false, category: "other", label: "fake · add", target: "a: 4 · b: 5" });
    expect(toolResultDetail("fake__add", "9")).toBe("9");
    expect(phaethonTool("mcp__phaethon__other__add")).toBeUndefined();
  });
});
