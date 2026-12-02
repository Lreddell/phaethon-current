import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import os from "node:os";
import type { Readable, Writable } from "node:stream";
import { binary, cliCommand, requireHome, selected } from "./instances.ts";
import { JsonRpcPeer } from "./jsonrpc.ts";
import { wallBreakingArg } from "./walls.ts";
import { readLines, spawnInGroup, stopGroup } from "./process.ts";
import { PROVIDER_CONNECTOR_LINKS, type ConnectorProvider, type ProviderConnectorCatalog } from "#shared/provider-connectors.ts";
import { isCodexConnectorId, isConnectorId } from "./provider-connector-access.ts";

export type ConnectorRpc = (method: string, params: unknown) => Promise<unknown>;
export const connectorRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
export const connectorRows = (value: unknown): Record<string, unknown>[] => Array.isArray(value) ? value.map(connectorRecord) : [];
export const connectorLabel = (value: unknown, fallback: string) =>
  typeof value === "string" ? value.replace(/[\p{Cc}\p{Cf}]/gu, "").trim().slice(0, 120) || fallback : fallback;
export const claudeServerKey = (name: string) => name.replace(/[^a-zA-Z0-9_-]/g, "_");

export function connectorDeadline<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(new Error("The connector didn’t respond. Try again."));
    operation.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
}

function chatGptSetupUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 2048) return undefined;
  try {
    const url = new URL(value);
    if (url.origin === "https://chatgpt.com" && !url.username && !url.password && /^\/(apps|plugins)\//.test(url.pathname)) return url.href;
  } catch {
    // Use the public catalog link when the provider supplied no matching URL.
  }
  return undefined;
}

const CODEX_APPS_TIMEOUT = 120_000;
const CODEX_DIRECTORY_ERROR = "Couldn’t finish loading the ChatGPT app directory. Choose Refresh to try again.";
type Connector = ProviderConnectorCatalog["connectors"][number];
const sortConnectors = (apps: Iterable<Connector>) =>
  [...apps].sort((a, b) => Number(b.available) - Number(a.available) || a.name.localeCompare(b.name));

export async function codexCatalog(
  request: ConnectorRpc,
  signal = new AbortController().signal,
  onInstalled?: (catalog: ProviderConnectorCatalog) => void,
): Promise<ProviderConnectorCatalog> {
  let installed: Connector[] | undefined;
  try {
    const installedDeadline = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
    const runtime = connectorRecord(await connectorDeadline(request("app/installed", { forceRefresh: true }), installedDeadline));
    if (Array.isArray(runtime.apps)) {
      installed = connectorRows(runtime.apps).flatMap((app) => app.callable === true && isCodexConnectorId(app.id)
        ? [{ id: app.id, name: connectorLabel(app.runtimeName, app.id), available: true }] : []);
    }
  } catch {
    // Older Codex versions lack app/installed. app/list can supply both sets.
    signal.throwIfAborted();
  }
  if (installed) onInstalled?.({ connectors: sortConnectors(installed) });

  const apps = new Map<string, Connector>();
  const cursors = new Set<string>();
  let cursor: string | null = null;
  let note: string | undefined;
  try {
    do {
      signal.throwIfAborted();
      // Codex defaults to the full catalog. Follow cursors for clients that page it.
      const page = connectorRecord(await request("app/list", { cursor, forceRefetch: false }));
      if (!Array.isArray(page.data)) throw new Error("Codex didn’t return an apps list.");
      for (const app of connectorRows(page.data)) {
        if (!isCodexConnectorId(app.id)) continue;
        const available = app.isAccessible === true && app.isEnabled !== false;
        const setupUrl = chatGptSetupUrl(app.installUrl);
        apps.set(app.id, { id: app.id, name: connectorLabel(app.name, app.id), available, ...(setupUrl ? { setupUrl } : {}) });
      }
      cursor = typeof page.nextCursor === "string" ? page.nextCursor : null;
      if (cursor !== null) {
        if (cursors.has(cursor)) throw new Error("Codex repeated a directory cursor.");
        cursors.add(cursor);
      }
    } while (cursor !== null);
  } catch {
    if (!installed && !apps.size) throw new Error(CODEX_DIRECTORY_ERROR);
    note = CODEX_DIRECTORY_ERROR;
  }
  for (const app of installed ?? []) {
    if (!apps.has(app.id)) apps.set(app.id, app);
  }
  return { connectors: sortConnectors(apps.values()), ...(note ? { note } : {}) };
}

export const CLAUDE_CONNECTOR_ARGS = ["--restricted", "--setting-sources", "", "--no-chrome", "--disable-slash-commands"];
export const CLAUDE_CONNECTOR_ENV = { CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1", CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1", CLAUDE_CODE_I_ACCEPT_CROSS_ORG_DATA_RISK: "0" };
export const CLAUDE_CONNECTOR_PERMISSION_CHECK = "mcp_call_check_permissions_v1";
export const CLAUDE_CONNECTOR_UPDATE = "Update Claude Code in Settings → AI & Models to use connector tools here.";

function claudePeer(input: Writable, output: Readable) {
  const pending = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  const close = () => {
    for (const waiter of pending.values()) waiter.reject(new Error("Claude Code closed its connection."));
    pending.clear();
  };
  void readLines(output, (line) => {
    let frame;
    try { frame = connectorRecord(JSON.parse(line)); } catch { return; }
    if (frame.type === "control_request" && typeof frame.request_id === "string") {
      const response = { subtype: "error", request_id: frame.request_id, error: "Open Claude to complete any required approval." };
      input.write(JSON.stringify({ type: "control_response", response }) + "\n");
      return;
    }
    const response = connectorRecord(frame.response);
    if (frame.type !== "control_response" || typeof response.request_id !== "string") return;
    const waiter = pending.get(response.request_id);
    if (!waiter) return;
    pending.delete(response.request_id);
    if (response.subtype === "success") waiter.resolve(response.response);
    else waiter.reject(new Error("Claude Code couldn’t load its connectors."));
  }, 8 * 1024 * 1024).then(close);
  const request: ConnectorRpc = (subtype, params) => new Promise((resolve, reject) => {
    const requestId = randomUUID();
    pending.set(requestId, { resolve, reject });
    input.write(JSON.stringify({ type: "control_request", request_id: requestId, request: { subtype, ...connectorRecord(params) } }) + "\n");
  });
  return { request, close };
}

export async function claudeServers(request: ConnectorRpc) {
  const result = connectorRecord(await request("mcp_status", {}));
  if (!Array.isArray(result.mcpServers)) throw new Error("Claude Code didn’t return connector status.");
  const rows = connectorRows(result.mcpServers);
  const normalizedNames = new Map<string, number>();
  for (const server of rows) {
    if (typeof server.name !== "string") continue;
    const key = claudeServerKey(server.name);
    normalizedNames.set(key, (normalizedNames.get(key) ?? 0) + 1);
  }
  return rows.flatMap((server) => {
    if ((server.source ?? server.scope) !== "claudeai" || !isConnectorId(server.name)) return [];
    // Claude routes calls by normalized name. A colliding name makes the target ambiguous.
    if (normalizedNames.get(claudeServerKey(server.name)) !== 1) return [];
    // Claude’s stable connector ID is used for grants. Display names can collide.
    const config = connectorRecord(server.config);
    if (!isConnectorId(config.id)) return [];
    const id = config.id;
    return [{ id, serverName: server.name, name: connectorLabel(server.name.replace(/^claude\.ai /, ""), server.name),
      status: server.status, tools: connectorRows(server.tools) }];
  });
}

export async function waitForClaudeServers(request: ConnectorRpc, signal: AbortSignal) {
  let servers = await claudeServers(request);
  for (let tries = 0; tries < 12 && (servers.length === 0 || servers.some((server) => server.status === "pending")); tries++) {
    await delay(250, undefined, { signal });
    servers = await claudeServers(request);
  }
  return servers;
}

export async function withProviderConnectors<T>(
  provider: ConnectorProvider,
  signal: AbortSignal,
  use: (request: ConnectorRpc, initialized: Record<string, unknown>) => Promise<T>,
  configDir = requireHome(selected(provider)),
  allowedClaudeTool?: string,
) {
  if (signal.aborted) throw new Error("Connector request cancelled.");
  const executable = binary(provider, configDir);
  if (!executable) throw new Error("Install and sign in to the coding agent in Settings → AI & Models.");
  const cmd = cliCommand(provider, executable, os.tmpdir(), configDir);
  if (wallBreakingArg(provider, cmd.args) !== null) throw new Error("Remove custom launch options in AI & Models before loading connectors.");
  const argv = provider === "codex"
    ? ["app-server", "-c", "features.apps=true", "-c", "features.plugins=false", "-c", "features.hooks=false", "-c", "mcp_servers={}"]
    : ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--tools", "", "--permission-mode", "dontAsk",
        "--permission-prompts", "none", "--no-session-persistence", ...CLAUDE_CONNECTOR_ARGS];
  if (provider === "claude" && allowedClaudeTool) argv.push("--allowedTools", allowedClaudeTool);
  const child = await spawnInGroup(cmd.file, [...cmd.args, ...argv], { cwd: cmd.cwd, env: { ...cmd.env, ...(provider === "claude" ? CLAUDE_CONNECTOR_ENV : {}) } });
  const peer = provider === "codex" ? new JsonRpcPeer(child.stdin!, child.stdout) : claudePeer(child.stdin!, child.stdout);
  const request: ConnectorRpc = (method, params) => connectorDeadline(peer.request(method, params), signal);
  try {
    const result = await request("initialize", provider === "codex"
      ? { clientInfo: { name: "phaethon", version: "0.4.4" }, capabilities: { experimentalApi: true } } : {});
    if (peer instanceof JsonRpcPeer) {
      peer.notify("initialized", {});
      const account = connectorRecord(await request("account/read", { refreshToken: false }));
      if (account.requiresOpenaiAuth === true && !account.account) throw new Error("Sign in to Codex in Settings → AI & Models and refresh.");
    }
    return await use(request, connectorRecord(result));
  } finally {
    peer.close();
    await stopGroup(child);
  }
}

export function loadProviderCatalog(
  provider: ConnectorProvider, signal: AbortSignal, onInstalled?: (catalog: ProviderConnectorCatalog) => void,
): Promise<ProviderConnectorCatalog> {
  // Codex allows up to 90 seconds for app/list, after startup and account lookup.
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(provider === "codex" ? CODEX_APPS_TIMEOUT : 25_000)]);
  return withProviderConnectors(provider, deadline, async (request, initialized) => {
    if (provider === "codex") return codexCatalog(request, deadline, onInstalled);
    if (!Array.isArray(initialized.capabilities) || !initialized.capabilities.includes(CLAUDE_CONNECTOR_PERMISSION_CHECK)) {
      return { connectors: [], note: CLAUDE_CONNECTOR_UPDATE };
    }
    const servers = await waitForClaudeServers(request, deadline);
    return { connectors: servers.map((server) => ({
      id: server.id, name: server.name, available: server.status === "connected", setupUrl: PROVIDER_CONNECTOR_LINKS.claude,
    })), ...(servers.length ? {} : { note: "Connect on Claude.ai with the same account you use in Claude Code, then refresh." }) };
  });
}
