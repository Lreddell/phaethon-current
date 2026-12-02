import { afterAll, beforeAll, describe, expect, it } from "vitest";
import path from "node:path";
import { tempHome } from "../../../../tests/harness.ts";
import { codexConnectorConfig } from "../codex-connectors.ts";
import { claudeConnectorTools } from "../claude-connectors.ts";
import { providerConnectorAccess, setProviderConnectorAccess } from "../provider-connector-access.ts";
import { claudeServers, codexCatalog, loadProviderCatalog } from "../provider-connector-protocol.ts";
import { fakeBin, request, send, setup } from "./helpers.ts";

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
  it("shows provider apps, follows pages, and only accepts ChatGPT setup links", async () => {
    const seen: unknown[] = [];
    const catalog = await codexCatalog(async (method, params) => {
      seen.push([method, params]);
      if (method === "app/installed") return { apps: [{ id: "nondirectory", runtimeName: "Other", callable: true }] };
      if ((params as { cursor: unknown }).cursor === null) return {
        data: [{ id: "calendar", name: "Calendar", isAccessible: true, installUrl: "https://chatgpt.com/apps/calendar" }],
        nextCursor: "next",
      };
      return { data: [{ id: "slack", name: "Slack", isAccessible: false, installUrl: "https://example.com/oauth" }], nextCursor: null };
    });
    expect(seen).toHaveLength(3);
    expect(catalog.connectors).toEqual([
      { id: "calendar", name: "Calendar", available: true, setupUrl: "https://chatgpt.com/apps/calendar" },
      { id: "nondirectory", name: "Other", available: true },
      { id: "slack", name: "Slack", available: false },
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

  it("only opens Codex apps in the Space and instance that allowed them", async () => {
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

  it("discovers Claude account connectors and invokes a selected read through Claude Code", async () => {
    const catalog = await loadProviderCatalog("claude", signal);
    expect(catalog.connectors).toEqual([
      { id: "fixture-canvas", name: "Canvas", available: true, setupUrl: "https://claude.ai/customize/connectors" },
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
});
