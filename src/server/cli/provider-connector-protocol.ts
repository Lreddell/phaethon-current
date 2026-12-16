import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import os from "node:os";
import type { Readable, Writable } from "node:stream";
import { CLIENT_INFO } from "./codex.ts";
import { binary, cliCommand, requireHome, selected } from "./instances.ts";
import { JsonRpcPeer, RpcError } from "./jsonrpc.ts";
import { wallBreakingArg } from "./walls.ts";
import { readLines, spawnInGroup, stopGroup } from "./process.ts";
import type { ConnectorProvider, ProviderConnector, ProviderConnectorCatalog } from "#shared/provider-connectors.ts";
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

export async function codexCatalog(
  request: ConnectorRpc,
): Promise<ProviderConnectorCatalog> {
  try {
    const runtime = connectorRecord(await request("app/installed", { forceRefresh: true }));
    if (!Array.isArray(runtime.apps)) throw new Error("Codex didn’t return its connected apps.");
    const connectors = connectorRows(runtime.apps).flatMap((app) => app.callable === true && app.enabled !== false && isCodexConnectorId(app.id)
      ? [{ id: app.id, name: connectorLabel(app.runtimeName, app.id), available: true }] : []);
    return { connectors: connectors.sort((a, b) => a.name.localeCompare(b.name)) };
  } catch (error) {
    if (!(error instanceof RpcError) || ![-32601, -32600].includes(error.code)) throw error;
  }

  // Older Codex versions expose the connected set through the mixed app directory.
  const MAX_CODEX_PAGES = 50;
  const apps = new Map<string, ProviderConnector>();
  const cursors = new Set<string>();
  let cursor: string | null = null;
  for (let pages = 0; ; pages++) {
    if (pages >= MAX_CODEX_PAGES) throw new Error("Codex returned too many app directory pages.");
    const page = connectorRecord(await request("app/list", { cursor, forceRefetch: false }));
    if (!Array.isArray(page.data)) throw new Error("Codex didn’t return its connected apps.");
    for (const app of connectorRows(page.data)) {
      if (isCodexConnectorId(app.id) && app.isAccessible === true && app.isEnabled !== false) {
        apps.set(app.id, { id: app.id, name: connectorLabel(app.name, app.id), available: true });
      }
    }
    cursor = typeof page.nextCursor === "string" && page.nextCursor.length > 0 ? page.nextCursor : null;
    if (cursor === null) break;
    if (cursors.has(cursor)) throw new Error("Codex repeated a directory cursor.");
    cursors.add(cursor);
  }
  return { connectors: [...apps.values()].sort((a, b) => a.name.localeCompare(b.name)) };
}

export const CLAUDE_CONNECTOR_ARGS = ["--restricted", "--setting-sources", "", "--no-chrome", "--disable-slash-commands"];
export const CLAUDE_CONNECTOR_ENV = { CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1", CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" };
export const CLAUDE_CONNECTOR_PERMISSION_CHECK = "mcp_call_check_permissions_v1";
export const CLAUDE_CONNECTOR_UPDATE = "Update Claude Code in Settings › AI & Models to use connector tools here.";

export function claudePeer(input: Writable, output: Readable) {
  const pending = new Map<string, { subtype: string; resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    for (const waiter of pending.values()) waiter.reject(new Error("Claude Code closed its connection."));
    pending.clear();
  };
  input.on("error", close);
  void readLines(output, (line) => {
    let frame;
    try { frame = connectorRecord(JSON.parse(line)); } catch { return; }
    if (frame.type === "control_request" && typeof frame.request_id === "string") {
      const response = { subtype: "error", request_id: frame.request_id, error: "Open Claude to complete any required approval." };
      if (!closed && !input.destroyed && !input.writableEnded) {
        input.write(JSON.stringify({ type: "control_response", response }) + "\n");
      }
      return;
    }
    const response = connectorRecord(frame.response);
    if (frame.type !== "control_response" || typeof response.request_id !== "string") return;
    const waiter = pending.get(response.request_id);
    if (!waiter) return;
    pending.delete(response.request_id);
    if (response.subtype === "success") waiter.resolve(response.response);
    else waiter.reject(new Error(waiter.subtype === "mcp_call"
      ? "Claude’s connector couldn’t complete that read."
      : "Claude Code couldn’t load its connectors."));
  }, 8 * 1024 * 1024).then(close, close);
  const request: ConnectorRpc = (subtype, params) => {
    if (closed || input.destroyed || input.writableEnded) return Promise.reject(new Error("Claude Code closed its connection."));
    return new Promise((resolve, reject) => {
      const requestId = randomUUID();
      pending.set(requestId, { subtype, resolve, reject });
      input.write(JSON.stringify({ type: "control_request", request_id: requestId, request: { subtype, ...connectorRecord(params) } }) + "\n", (err) => {
        if (!err) return;
        const waiter = pending.get(requestId);
        if (waiter) {
          pending.delete(requestId);
          waiter.reject(new Error("Claude Code closed its connection."));
        }
      });
    });
  };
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
  if (!executable) throw new Error("Install and sign in to the coding agent in Settings › AI & Models.");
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
      ? { clientInfo: CLIENT_INFO, capabilities: { experimentalApi: true } } : {});
    if (peer instanceof JsonRpcPeer) {
      peer.notify("initialized", {});
      const account = connectorRecord(await request("account/read", { refreshToken: false }));
      if (account.requiresOpenaiAuth === true && !account.account) throw new Error("Sign in to Codex in Settings › AI & Models and refresh.");
    }
    return await use(request, connectorRecord(result));
  } finally {
    peer.close();
    await stopGroup(child);
  }
}

export function loadProviderCatalog(
  provider: ConnectorProvider, signal: AbortSignal,
): Promise<ProviderConnectorCatalog> {
  // Legacy Codex app/list can take up to 90 seconds. app/installed normally returns in a few seconds.
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(provider === "codex" ? 105_000 : 25_000)]);
  const connection = selected(provider);
  return withProviderConnectors(provider, deadline, async (request, initialized) => {
    if (provider === "codex") return { ...await codexCatalog(request), connection: connection.id };
    if (!Array.isArray(initialized.capabilities) || !initialized.capabilities.includes(CLAUDE_CONNECTOR_PERMISSION_CHECK)) {
      return { connectors: [], note: CLAUDE_CONNECTOR_UPDATE, connection: connection.id };
    }
    const servers = (await waitForClaudeServers(request, deadline)).filter((server) => server.status === "connected");
    return { connectors: servers.map((server) => ({
      id: server.id, name: server.name, available: true,
    })).sort((a, b) => a.name.localeCompare(b.name)), connection: connection.id };
  }, requireHome(connection));
}
