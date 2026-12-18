// Adapted from T3 Code (https://github.com/pingdotgg/t3code), MIT License, Copyright (c) 2026 T3 Tools Inc. See THIRD_PARTY_NOTICES.md.
// (The app-server method sequence, approval answers and item mapping of CodexAdapterV2 / CodexProvider, as plain async TypeScript.)
import fs from "node:fs";
import path from "node:path";
import type { AgentEvent, ToolStatus } from "../../shared/agent.ts";
import type { Outcome } from "./cli.ts";
import { abortion, finishChild, type DriveContext, type Driver, type Invocation } from "./drive.ts";
import { updateMessage, updatePrefix } from "./prompt-updates.ts";
import { JsonRpcPeer, PeerClosed, RpcError } from "./jsonrpc.ts";
import { sleep, stopGroup } from "./process.ts";
import { codexConnectorConfig } from "./codex-connectors.ts";
import { commandLabel, commandLine, ToolEvents, type Granted } from "./tools.ts";

/**
 * Codex through `codex app-server` (JSON-RPC over stdio), one server per
 * turn, always with the vault's own CODEX_HOME. Walled, a permissions
 * profile `phaethon` grants read access only to the working folder, granted
 * folders and Codex's own install, with no network and approvals never
 * asked; any approval request that still arrives is declined. Thread ids
 * are the conversation's session (`codex:<uuid>`).
 */

/** The features Codex has that a walled space must not get (and full access doesn't need from the person's setup). */
export const DISABLED_FEATURES = [
  "plugins",
  "apps",
  "multi_agent",
  "multi_agent_v2",
  "goals",
  "view_image",
  "memories",
  "hooks",
  "codex_hooks",
  "plugin_hooks",
  "tool_suggest",
  "skill_search",
  "computer_use",
  "browser_use",
  "in_app_browser",
  "image_generation",
];

export const CLIENT_INFO = { name: "phaethon", version: "0.1.2" };

/** `[dirname(bin)]`, plus the install a symlinked binary points into (Homebrew, npm). */
export function ownDirs(bin: string): string[] {
  const dirs = [path.dirname(bin)];
  try {
    const real = fs.realpathSync.native(bin);
    if (real !== bin) dirs.push(path.dirname(path.dirname(real)));
  } catch {
    // not resolvable: only its folder
  }
  return dirs;
}

/** A TOML basic string: JSON escaping keeps quotes and backslashes inside it. */
const toml = (s: string) => JSON.stringify(s);

function shared(connectorCatalog = false): string[] {
  return [
    "-c",
    "project_doc_max_bytes=0",
    "-c",
    "skills.include_instructions=false",
    "-c",
    "skills.bundled.enabled=false",
    // The app-server has no --ignore-user-config: no MCP server from any config.toml.
    "-c",
    "mcp_servers={}",
    // --disable rejects flags absent from older CLI releases before RPC starts.
    // Config overrides disable known features while tolerating absent names.
    ...DISABLED_FEATURES.flatMap((f) => ["-c", `features.${f}=${connectorCatalog && f === "apps"}`]),
  ];
}

/** `app-server` arguments for a walled turn: read-only profile over `readable`, no network, no approvals asked. */
export function appServerArgs(readable: string[], connectorCatalog = false): string[] {
  const filesystem = `{${[`":minimal"="read"`, ...readable.map((p) => `${toml(p)}="read"`)].join(",")}}`;
  return [
    "app-server",
    "-c",
    'approval_policy="never"',
    "-c",
    'web_search="disabled"',
    "-c",
    'default_permissions="phaethon"',
    "-c",
    `permissions.phaethon.filesystem=${filesystem}`,
    // MXC can enforce these read boundaries without legacy administrator setup.
    // Older CLIs ignore the unknown config key and keep their existing backend.
    ...(process.platform === "win32" ? ["-c", "features.prefer_mxc=true"] : []),
    ...shared(connectorCatalog),
  ];
}

export function appServerArgsFull(connectorCatalog = false): string[] {
  return ["app-server", ...shared(connectorCatalog)];
}

export function invocation(ctx: DriveContext): Invocation {
  const connectorCatalog = Boolean(ctx.codexConnectors?.length);
  if (ctx.fullAccess) return { args: appServerArgsFull(connectorCatalog) };
  return { args: appServerArgs([ctx.workingDir, ...ctx.dirs, ...ownDirs(ctx.bin)], connectorCatalog) };
}

type Item = Record<string, unknown> & { type?: unknown; id?: unknown };

const str = (v: unknown) => (typeof v === "string" ? v : "");

/** What a dynamic or MCP tool answered, as text. */
function toolAnswer(item: Item): string {
  const texts = (list: unknown) =>
    Array.isArray(list)
      ? list
          .map((c) => (c && typeof c === "object" ? ((c as { text?: unknown }).text as string | undefined) : undefined))
          .filter((t): t is string => typeof t === "string")
          .join("\n")
      : "";
  if (Array.isArray(item.contentItems)) return texts(item.contentItems).trim();
  const result = item.result as { content?: unknown } | null | undefined;
  if (result && typeof result === "object") return texts(result.content).trim();
  const error = item.error as { message?: unknown } | null | undefined;
  return error && typeof error.message === "string" ? error.message : "";
}

/** App-server thread items → Phaethon's tool and text events. */
export class CodexItems {
  #tools: ToolEvents;
  #emittedText = false;
  #textItem: string | null = null;
  #deltaItems = new Set<string>();

  constructor(
    private readonly base: string,
    private readonly granted: Granted,
  ) {
    this.#tools = new ToolEvents("codex", base, granted);
  }

  get emittedText(): boolean {
    return this.#emittedText;
  }

  #text(itemId: string, delta: string): AgentEvent[] {
    if (!delta) return [];
    const out: AgentEvent[] = [];
    if (itemId !== this.#textItem) {
      if (this.#emittedText) out.push({ kind: "text", delta: "\n\n" });
      this.#textItem = itemId;
    }
    this.#emittedText = true;
    out.push({ kind: "text", delta });
    return out;
  }

  delta(itemId: string, delta: string): AgentEvent[] {
    this.#deltaItems.add(itemId);
    return this.#text(itemId, delta);
  }

  #start(item: Item): AgentEvent[] {
    const id = str(item.id);
    switch (item.type) {
      case "commandExecution":
        return this.#tools.start(id, "command", item, commandLabel(commandLine(item, this.base, this.granted)));
      case "webSearch":
        return this.#tools.start(id, "search", item, `Searching the web for “${str(item.query)}”`);
      case "mcpToolCall":
      case "dynamicToolCall":
        return this.#tools.startNamed(id, str(item.tool), item.arguments);
      case "fileChange":
        return this.#tools.start(id, "write", item, "Changing files");
      default:
        return [];
    }
  }

  started(item: Item): AgentEvent[] {
    return this.#start(item);
  }

  completed(item: Item): AgentEvent[] {
    if (item.type === "agentMessage") {
      const id = str(item.id);
      return this.#deltaItems.has(id) ? [] : this.#text(id, str(item.text));
    }
    // A fast tool may only report that it completed.
    const out = this.#start(item);
    if (!out.length && !["commandExecution", "webSearch", "mcpToolCall", "dynamicToolCall", "fileChange"].includes(String(item.type))) return out;
    const exit = item.exitCode;
    const failed =
      item.status === "failed" ||
      item.status === "declined" ||
      (item.error !== undefined && item.error !== null) ||
      (typeof exit === "number" && Number.isInteger(exit) && exit !== 0) ||
      item.success === false;
    let status: ToolStatus = "success";
    if (failed) status = "failed";
    else if (item.type === "commandExecution" && (exit === null || exit === undefined)) status = "incomplete";
    // What the command printed (or a tool answered), for its details; a failure with nothing printed says so. Exit codes stay out of the chat.
    const printed = typeof item.aggregatedOutput === "string" ? item.aggregatedOutput.trim() : toolAnswer(item);
    const detail = printed ? printed : failed ? "Tool reported an error" : undefined;
    return [...out, ...this.#tools.end(str(item.id), status, detail)];
  }
}

/** Every request the app-server makes of the client, answered so nothing is approved in a walled turn. */
export function answerServerRequest(method: string, fullAccess: boolean): unknown {
  switch (method) {
    case "item/commandExecution/requestApproval":
    case "item/fileChange/requestApproval":
      return { decision: fullAccess ? "accept" : "decline" };
    case "execCommandApproval":
    case "applyPatchApproval":
      return { decision: fullAccess ? "approved" : { denied: { rejection: "Phaethon keeps this assistant read-only here." } } };
    case "item/permissions/requestApproval":
      return { permissions: {}, scope: "turn" };
    case "item/tool/requestUserInput":
      return { answers: {} };
    case "mcpServer/elicitation/request":
      return { action: "decline", content: null, _meta: null };
    case "item/tool/call":
      return { contentItems: [], success: false };
    default:
      // Token refreshes and attestation included: Phaethon never handles credentials.
      throw new RpcError(-32601, `Phaethon does not handle ${method}.`);
  }
}

function errorText(error: unknown): string {
  const e = (error ?? {}) as { message?: unknown; additionalDetails?: unknown };
  return [str(e.message), str(e.additionalDetails)].filter(Boolean).join(" ");
}

export const drive: Driver = async (gc, ctx, emit) => {
  const items = new CodexItems(ctx.workingDir, ctx.granted);
  const signal = ctx.run.abort.signal;
  const aborted = abortion(signal);
  let threadId: string | null = null;
  let turnId: string | null = null;
  let lastError = "";
  let completed: ((outcome: Outcome) => void) | undefined;
  const turnDone = new Promise<Outcome>((r) => (completed = r));

  const peer = new JsonRpcPeer(gc.stdin!, gc.stdout, {
    onRequest: async (method, params) => {
      // Codex calls back to run one of Phaethon's tools.
      if (method === "item/tool/call" && ctx.tools) {
        const p = (params ?? {}) as { tool?: unknown; arguments?: unknown };
        const r = await ctx.tools.call(str(p.tool), p.arguments);
        return { contentItems: [{ type: "inputText", text: r.text }], success: !r.isError };
      }
      return answerServerRequest(method, ctx.fullAccess);
    },
    onNotification: (method, params) => {
      const p = (params ?? {}) as Record<string, unknown>;
      if (threadId && typeof p.threadId === "string" && p.threadId !== threadId) return;
      switch (method) {
        case "item/agentMessage/delta":
          items.delta(str(p.itemId), str(p.delta)).forEach(emit);
          break;
        case "item/started":
          items.started((p.item ?? {}) as Item).forEach(emit);
          break;
        case "item/completed":
          items.completed((p.item ?? {}) as Item).forEach(emit);
          break;
        case "error":
          // Shown only if the turn fails (e.g. "Reconnecting... 2/5").
          lastError = errorText(p.error) || lastError;
          break;
        case "turn/completed": {
          const turn = (p.turn ?? {}) as { id?: unknown; status?: unknown; error?: unknown };
          if (turnId && turn.id !== turnId) break;
          if (turn.status === "completed") completed?.({ kind: "success", sessionId: threadId });
          else if (turn.status === "interrupted") completed?.({ kind: "failed", message: "Codex stopped." });
          else completed?.({ kind: "failed", message: errorText(turn.error) || lastError || "Codex stopped." });
          break;
        }
      }
    },
  });

  const stop = async (): Promise<"stopped"> => {
    // Let Codex end the turn cleanly (its thread stays resumable), then end the group.
    if (threadId && turnId && !peer.closed) {
      peer.request("turn/interrupt", { threadId, turnId }).catch(() => {});
      await Promise.race([turnDone, sleep(1000)]);
    }
    peer.close();
    await stopGroup(gc, ctx.run);
    return "stopped";
  };

  const ended = peer.ended.then(() => "ended" as const);
  const step = async <T>(p: Promise<T>): Promise<T | "abort" | "ended"> => Promise.race([p, aborted, ended]);
  const failed = (e: unknown, extra: Partial<Extract<Outcome, { kind: "failed" }>> = {}): Outcome => ({
    kind: "failed",
    message: e instanceof Error ? e.message : String(e),
    ...extra,
  });

  try {
    const init = await step(peer.request("initialize", { clientInfo: CLIENT_INFO, capabilities: { experimentalApi: true } }));
    if (init === "abort") return await stop();
    if (init === "ended") return { kind: "incomplete", message: lastError };
    peer.notify("initialized", {});

    // Signed out: say so now instead of letting Codex retry a 401 for a while.
    const acct = await step(peer.request<{ account?: unknown; requiresOpenaiAuth?: unknown }>("account/read", { refreshToken: false }).catch(() => null));
    if (acct === "abort") return await stop();
    if (acct === "ended") return { kind: "incomplete", message: lastError };
    if (acct && acct.requiresOpenaiAuth === true && !acct.account) return { kind: "failed", message: "Not logged in", notLoggedIn: true };

    const threadParams: Record<string, unknown> = {
      cwd: ctx.workingDir,
      approvalPolicy: "never",
      developerInstructions: ctx.mode,
    };
    if (ctx.codexConnectors?.length) {
      try {
        threadParams.config = await codexConnectorConfig(
          (method, params) => peer.request(method, params), ctx.codexConnectors, ctx.workingDir,
          AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
        );
      } catch {
        if (signal.aborted) return await stop();
        threadParams.config = { "features.apps": false };
        emit({ kind: "progress", text: "Codex couldn’t load the selected apps. Check Settings › Mail & connectors or update Codex." });
      }
    }
    if (ctx.fullAccess) threadParams.sandbox = "danger-full-access";
    if (ctx.model) threadParams.model = ctx.model;
    // Phaethon's tools, which Codex runs by asking Phaethon (item/tool/call).
    const dynamicTools = (ctx.tools?.defs ?? []).map((d) => ({ type: "function", name: d.name, description: d.description, inputSchema: d.input_schema }));
    let thread: unknown;
    try {
      thread = ctx.resume
        ? await step(peer.request("thread/resume", { ...threadParams, threadId: ctx.resume, ...(dynamicTools.length ? { dynamicTools } : {}) }))
        : await step(peer.request("thread/start", { ...threadParams, ephemeral: false, ...(dynamicTools.length ? { dynamicTools } : {}) }));
    } catch (e) {
      // A thread Codex can't find ("no rollout found…") starts afresh with the conversation as text.
      const gone = ctx.resume !== null && e instanceof RpcError && /no rollout found|not found/i.test(e.message);
      return failed(e, gone ? { stale: true } : {});
    }
    if (thread === "abort") return await stop();
    if (thread === "ended") return { kind: "incomplete", message: lastError };
    threadId = str((thread as { thread?: { id?: unknown } } | undefined)?.thread?.id) || null;

    // A resumed thread keeps the developer instructions of its first start, so what has changed since is added
    // to it as a message from the developer. A Codex without the call gets it in front of the user's message.
    let ask = ctx.prompt;
    if (ctx.update) {
      const item = { type: "message", role: "developer", content: [{ type: "input_text", text: updateMessage(ctx.update) }] };
      const injected = await step(peer.request("thread/inject_items", { threadId, items: [item] }).then(() => true, (e) => (e instanceof PeerClosed ? Promise.reject(e) : false)));
      if (injected === "abort") return await stop();
      if (injected === "ended") return { kind: "incomplete", message: lastError };
      if (!injected) ask = updatePrefix(ctx.update) + ask;
    }
    const turnParams: Record<string, unknown> = { threadId, input: [{ type: "text", text: ask, text_elements: [] }] };
    if (ctx.reasoning) turnParams.effort = ctx.reasoning;
    let turn: unknown;
    try {
      turn = await step(peer.request("turn/start", turnParams));
    } catch (e) {
      return failed(e);
    }
    if (turn === "abort") return await stop();
    if (turn === "ended") return { kind: "incomplete", message: lastError };
    turnId = str((turn as { turn?: { id?: unknown } } | undefined)?.turn?.id) || null;

    const outcome = await Promise.race([turnDone, aborted, ended]);
    if (outcome === "abort") return await stop();
    if (outcome === "ended") return { kind: "incomplete", message: lastError };
    if (signal.aborted) return await stop();
    peer.close();
    await finishChild(gc, ctx.run);
    return outcome;
  } catch (e) {
    // Let the caller surface the CLI's stderr if it exits before answering RPC.
    if (e instanceof PeerClosed) return { kind: "incomplete", message: lastError };
    throw e;
  } finally {
    peer.close();
  }
};
