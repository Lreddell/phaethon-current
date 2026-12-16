import { afterAll, beforeAll, describe, expect, it } from "vitest";
import path from "node:path";
import { PassThrough } from "node:stream";
import { nodeCli } from "../../../../tests/cli.ts";
import { tempHome } from "../../../../tests/harness.ts";
import { codexConnectorConfig } from "../codex-connectors.ts";
import { claudeConnectorTools } from "../claude-connectors.ts";
import { phaethonTool, presentTool } from "../phaethon-tools.ts";
import { providerConnectorAccess, setProviderConnectorAccess } from "../provider-connector-access.ts";
import { claudePeer, claudeServers, codexCatalog, loadProviderCatalog } from "../provider-connector-protocol.ts";
import { fakeBin, request, send, setup } from "./helpers.ts";
import { RpcError } from "../jsonrpc.ts";

const testHome = tempHome("phaethon-provider-connectors-");
const signal = new AbortController().signal;
let logDir: string;

beforeAll(() => {
  logDir = setup(testHome.home, "provider-connectors").log;
  process.env.PHAETHON_CODEX_BIN = fakeBin(path.join(testHome.home, "bin"), "codex");
  process.env.PHAETHON_CLAUDE_BIN = fakeBin(path.join(testHome.home, "bin"), "claude");
});
afterAll(() => testHome.cleanup());

describe("provider connectors", () => {
  it("follows legacy provider pages and returns only connected apps", async () => {
    const seen: unknown[] = [];
    const catalog = await codexCatalog(async (method, params) => {
      seen.push([method, params]);
      if (method === "app/installed") throw new RpcError(-32601, "Method not found");
      if ((params as { cursor: unknown }).cursor === null) return {
        data: [{ id: "calendar", name: "Calendar", isAccessible: true, installUrl: "https://chatgpt.com/apps/calendar" }],
        nextCursor: "next",
      };
      return { data: [{ id: "slack", name: "Slack", isAccessible: false, installUrl: "https://example.com/oauth" }], nextCursor: null };
    });
    expect(seen).toHaveLength(3);
    expect(catalog.connectors).toEqual([
      { id: "calendar", name: "Calendar", available: true },
    ]);
  });

  it("filters Codex apps and allows only the chosen connector’s read tools", async () => {
    const policy = await codexConnectorConfig(async (method) => method === "config/read"
      ? { config: { apps: {
        mail: { tools: { send: { enabled: true, approval_mode: "approve" }, seeDrafts: { enabled: false }, list: { approval_mode: "prompt" } } },
        private: { enabled: true, default_tools_enabled: true, tools: { fetch: { enabled: true } } },
      } } }
      : { apps: [{ id: "mail", toolSummaries: [{ name: "send", isReadOnly: false }, { name: "seeDrafts", isReadOnly: true }, { name: "read", isReadOnly: true }, { name: "list", isReadOnly: true }] }] },
    ["mail"], "/work", signal);
    expect(policy).toMatchObject({ apps: {
      _default: { enabled: false },
      mail: { default_tools_enabled: false, tools: {
        send: { enabled: false },
        seeDrafts: { enabled: false },
        read: { enabled: true, approval_mode: "writes" },
        list: { enabled: true, approval_mode: "prompt" },
      } },
      private: { enabled: false, tools: { fetch: { enabled: false } } },
    } });
  });

  it("only opens Codex apps in the space and instance that allowed them", async () => {
    const fs = await import("node:fs/promises");
    expect(providerConnectorAccess("school", "codex", "codex")).toEqual([]);
    setProviderConnectorAccess("school", "codex", "codex", "fixture-calendar", true);
    try {
      expect(providerConnectorAccess("work", "codex", "codex")).toEqual([]);
      expect(providerConnectorAccess("school", "codex", "codex-work")).toEqual([]);
      const codexHome = path.join(testHome.appData, "claude-config", "default-codex");
      const result = await send(request("codex", "school", "Read my calendar", { configDir: codexHome }));
      expect(result.filter((event) => event.kind === "error")).toEqual([]);
      const frames = (await fs.readFile(path.join(logDir, "rpc-1.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line));
      expect(frames.find((frame) => frame.method === "thread/start").params.config).toMatchObject({
        "features.apps": true, apps: { "fixture-calendar": { tools: { list_events: { enabled: true } } } },
      });
    } finally {
      setProviderConnectorAccess("school", "codex", "codex", "fixture-calendar", false);
    }
  });

  it("offers Claude connectors only in the space that allowed them", async () => {
    const fs = await import("node:fs/promises");
    const toolsOf = async (space: string) => {
      const result = await send(request("claude", space, "listtools"));
      expect(result.filter((event) => event.kind === "error")).toEqual([]);
      const n = await fs.readFile(path.join(logDir, "count"), "utf8");
      return JSON.parse(await fs.readFile(path.join(logDir, `tools-${n}.json`), "utf8")) as string[];
    };
    expect(await toolsOf("school")).not.toContain("list_claude_connectors");
    setProviderConnectorAccess("school", "claude", "claude", "fixture-canvas", true);
    try {
      expect(await toolsOf("school")).toEqual(expect.arrayContaining(["list_claude_connectors", "read_claude_connector"]));
      expect(await toolsOf("work")).not.toContain("list_claude_connectors");
    } finally {
      setProviderConnectorAccess("school", "claude", "claude", "fixture-canvas", false);
    }
  });

  it("keeps grants in a readable file, moves the first format over, and won't overwrite a damaged file", async () => {
    const fs = await import("node:fs");
    const { appFiles, vaultRoot } = await import("../../core/vault.ts");
    const { persistedPath } = await import("../../fullaccess/fullaccess.ts");
    const file = appFiles.providerConnectors();
    const vault = persistedPath(fs.realpathSync.native(vaultRoot()));
    fs.writeFileSync(file, JSON.stringify({ [JSON.stringify([vault, "school", "codex", "codex"])]: ["calendar"], [JSON.stringify(["/elsewhere", "school", "claude", "claude"])]: ["drive"] }));
    try {
      expect(providerConnectorAccess("school", "codex", "codex")).toEqual(["calendar"]);
      expect(providerConnectorAccess("work", "codex", "codex")).toEqual([]);
      setProviderConnectorAccess("work", "claude", "claude", "fixture-canvas", true);
      const text = fs.readFileSync(file, "utf8");
      expect(text.endsWith("}\n")).toBe(true);
      expect(JSON.parse(text)).toEqual({
        [vault]: { school: { "codex:codex": ["calendar"] }, work: { "claude:claude": ["fixture-canvas"] } },
        "/elsewhere": { school: { "claude:claude": ["drive"] } },
      });
      expect(providerConnectorAccess("school", "codex", "codex")).toEqual(["calendar"]);

      fs.writeFileSync(file, "{ not json");
      expect(providerConnectorAccess("school", "codex", "codex")).toEqual([]);
      expect(() => setProviderConnectorAccess("school", "codex", "codex", "calendar", true)).toThrow("won’t change it");
      expect(fs.readFileSync(file, "utf8")).toBe("{ not json");
    } finally {
      fs.rmSync(file, { force: true });
    }
  });

  it("discovers Claude account connectors and invokes a selected read through Claude Code", async () => {
    const catalog = await loadProviderCatalog("claude", signal);
    expect(catalog.connectors).toEqual([
      { id: "fixture-canvas", name: "Canvas", available: true },
    ]);
    const bridge = claudeConnectorTools(["fixture-canvas"], signal, null)!;
    const tools = await bridge.call("list_claude_connectors", {});
    expect(JSON.parse(tools).connectors[0].tools.map((tool: { name: string }) => tool.name)).toEqual(["list_courses"]);
    await expect(bridge.call("read_claude_connector", { connector: "fixture-canvas", tool: "write_canvas", arguments: {} })).rejects.toThrow("That read tool isn’t available");
    await expect(bridge.call("read_claude_connector", { connector: "fixture-canvas", tool: "list_courses", arguments: {} })).resolves.toContain("Fixture course");
  });

  it("rejects a Claude connector whose tool namespace also belongs to another server", async () => {
    const servers = await claudeServers(async () => ({ mcpServers: [
      { name: "claude.ai Canvas", source: "claudeai", status: "connected", config: { id: "fixture-canvas" } },
      { name: "claude_ai_Canvas", source: "managed", status: "connected" },
    ] }));
    expect(servers).toEqual([]);
  });

  it("paginates list_claude_connectors when connector is empty and forwards bounded inputSchema", async () => {
    const longDescription = "D".repeat(220);
    const smallSchema = { type: "object", properties: { query: { type: "string" } }, required: ["query"] };
    const hugeSchema = { type: "object", properties: { blob: { type: "string", description: "x".repeat(5000) } } };
    const customBin = nodeCli(path.join(testHome.home, "bin-schema"), "claude", `
      const out = (v) => process.stdout.write(JSON.stringify(v) + "\\n");
      let buf = "";
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", (chunk) => {
        buf += chunk;
        let idx;
        while ((idx = buf.indexOf("\\n")) >= 0) {
          const req = JSON.parse(buf.slice(0, idx));
          buf = buf.slice(idx + 1);
          if (req.request.subtype === "initialize") {
            out({ type: "control_response", response: { subtype: "success", request_id: req.request_id, response: { capabilities: ["mcp_call_check_permissions_v1"] } } });
          } else if (req.request.subtype === "mcp_status") {
            out({ type: "control_response", response: { subtype: "success", request_id: req.request_id, response: { mcpServers: [
              { name: "claude.ai Alpha", source: "claudeai", status: "connected", config: { id: "conn-alpha" }, tools: [
                { name: "search_alpha", annotations: { readOnly: true }, description: ${JSON.stringify(longDescription)}, inputSchema: ${JSON.stringify(smallSchema)} },
                { name: "huge_alpha", annotations: { readOnly: true }, description: "Huge", inputSchema: ${JSON.stringify(hugeSchema)} },
              ] },
              { name: "claude.ai Beta", source: "claudeai", status: "connected", config: { id: "conn-beta" }, tools: [
                { name: "get_beta", annotations: { readOnly: true }, description: "Beta read" },
              ] },
            ] } } });
          }
        }
      });
    `);
    const prev = process.env.PHAETHON_CLAUDE_BIN;
    process.env.PHAETHON_CLAUDE_BIN = customBin;
    try {
      const bridge = claudeConnectorTools(["conn-alpha", "conn-beta"], signal, null)!;
      const firstPage = JSON.parse(await bridge.call("list_claude_connectors", { connector: "", offset: 0 }));
      expect(firstPage.connectors.map((c: { id: string }) => c.id)).toEqual(["conn-alpha", "conn-beta"]);
      expect(firstPage.connectors[0].tools[0]).toEqual({
        name: "search_alpha",
        description: longDescription,
        inputSchema: smallSchema,
      });
      expect(firstPage.connectors[0].tools[1]).toEqual({ name: "huge_alpha", description: "Huge" });

      const secondPage = JSON.parse(await bridge.call("list_claude_connectors", { connector: "", offset: 1 }));
      expect(secondPage.connectors.map((c: { id: string }) => c.id)).toEqual(["conn-beta"]);
    } finally {
      process.env.PHAETHON_CLAUDE_BIN = prev;
    }
  });

  it("rejects immediately in claudePeer after early stream exit and differentiates error messages", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const peer = claudePeer(input, output);
    output.end();
    await new Promise((resolve) => setTimeout(resolve, 10));
    await expect(peer.request("mcp_status", {})).rejects.toThrow("Claude Code closed its connection.");

    const input2 = new PassThrough();
    const output2 = new PassThrough();
    const peer2 = claudePeer(input2, output2);
    input2.setEncoding("utf8");
    input2.on("data", (chunk: string) => {
      for (const line of chunk.split("\n").filter(Boolean)) {
        const req = JSON.parse(line);
        output2.write(JSON.stringify({ type: "control_response", response: { subtype: "error", request_id: req.request_id } }) + "\n");
      }
    });
    await expect(peer2.request("mcp_status", {})).rejects.toThrow("Claude Code couldn’t load its connectors.");
    await expect(peer2.request("mcp_call", { tool: "mcp__a__b" })).rejects.toThrow("Claude’s connector couldn’t complete that read.");
    peer2.close();
  });

  it("stops codexCatalog pagination on empty nextCursor and caps excessive pages", async () => {
    let calls = 0;
    const catalog = await codexCatalog(async (method) => {
      if (method === "app/installed") throw new RpcError(-32601, "Method not found");
      calls++;
      return {
        data: [{ id: "calendar", name: "Calendar", isAccessible: true }],
        nextCursor: "",
      };
    });
    expect(calls).toBe(1);
    expect(catalog.connectors).toEqual([{ id: "calendar", name: "Calendar", available: true }]);

    let page = 0;
    await expect(codexCatalog(async (method) => {
      if (method === "app/installed") throw new RpcError(-32601, "Method not found");
      return { data: [], nextCursor: `cursor-${++page}` };
    })).rejects.toThrow("too many app directory pages");
    expect(page).toBe(50);
  });

  it("presents Claude connector tool calls with readable labels", () => {
    expect(phaethonTool("mcp__phaethon__list_claude_connectors")).toBe("list_claude_connectors");
    expect(phaethonTool("mcp__phaethon__read_claude_connector")).toBe("read_claude_connector");
    expect(presentTool("list_claude_connectors", {})).toEqual({ hidden: false, category: "list", label: "Listing connected apps" });
    expect(presentTool("read_claude_connector", { connector: "fixture-canvas", tool: "list_courses" })).toEqual({
      hidden: false, category: "read", label: "Reading connected app", target: "fixture-canvas · list_courses",
    });
  });
});
