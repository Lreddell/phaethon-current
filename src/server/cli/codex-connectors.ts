import { connectorDeadline, connectorRecord, connectorRows, type ConnectorRpc } from "./provider-connector-protocol.ts";

const DEFAULTS = { enabled: false, destructive_enabled: false, default_tools_approval_mode: "writes" };
const DISABLED_APP = { enabled: false, default_tools_enabled: false };
const READS_ONLY = { enabled: true, destructive_enabled: false, default_tools_enabled: false, default_tools_approval_mode: "writes" };

export async function codexConnectorConfig(request: ConnectorRpc, ids: readonly string[], cwd: string, signal: AbortSignal) {
  const rpc = (method: string, params: unknown) => connectorDeadline(request(method, params), signal);
  const current = connectorRecord(await rpc("config/read", { cwd, includeLayers: false }));
  if (!current.config || typeof current.config !== "object") throw new Error("Codex didn’t report its current connector settings.");
  const existing = connectorRecord(connectorRecord(current.config).apps);
  const defaults = connectorRecord(existing._default);
  const apps: Record<string, unknown> = Object.create(null);
  apps._default = DEFAULTS;
  for (const [id, old] of Object.entries(existing)) {
    if (id === "_default") continue;
    apps[id] = { ...DISABLED_APP, tools: Object.fromEntries(
      Object.keys(connectorRecord(connectorRecord(old).tools)).map((tool) => [tool, { enabled: false, approval_mode: "writes" }]),
    ) };
  }

  const metadata = connectorRecord(await rpc("app/read", { appIds: ids, includeTools: true }));
  if (!Array.isArray(metadata.apps)) throw new Error("Update Codex to load the read tools for your ChatGPT apps.");
  for (const app of connectorRows(metadata.apps)) {
    const id = app.id;
    if (typeof id !== "string" || !ids.includes(id)) continue;
    const old = connectorRecord(existing[id]);
    if (app.enabled === false || app.callable === false || (old.enabled ?? defaults.enabled) === false) continue;
    const oldTools = connectorRecord(old.tools);
    const promptsByLink = Object.values(connectorRecord(old.links))
      .some((link) => connectorRecord(link).default_tools_approval_mode === "prompt");
    const tools = new Map<string, { enabled: boolean; approval_mode: string }>(
      Object.keys(oldTools).map((tool) => [tool, { enabled: false, approval_mode: "writes" }]),
    );
    for (const tool of connectorRows(app.toolSummaries)) {
      if (typeof tool.name !== "string" || !tool.name || tool.name.length > 512
        || tool.isReadOnly !== true || tool.isDestructive === true || tool.isEnabled === false) continue;
      const titleSetting = typeof tool.title === "string" ? oldTools[tool.title] : undefined;
      const oldTool = connectorRecord(oldTools[tool.name] ?? titleSetting);
      if (oldTool.enabled === false || (oldTool.enabled !== true && (old.default_tools_enabled ?? defaults.default_tools_enabled) === false)) continue;
      const prompt = oldTool.approval_mode === "prompt" || promptsByLink
        || old.default_tools_approval_mode === "prompt" || defaults.default_tools_approval_mode === "prompt";
      tools.set(tool.name, { enabled: true, approval_mode: prompt ? "prompt" : "writes" });
    }
    apps[id] = { ...READS_ONLY, tools: Object.fromEntries(tools) };
  }
  return { apps, "features.apps": true };
}
