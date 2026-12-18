// Adapted from T3 Code (https://github.com/pingdotgg/t3code), MIT License, Copyright (c) 2026 T3 Tools Inc. See THIRD_PARTY_NOTICES.md.
// (The ACP session sequence of AcpSessionRuntime, the session/update switch of runtimeModel.ts, the permission policy of
// clientPolicy.ts, and AntigravityAcpSupport.ts's system-prompt append and model selection, as plain async TypeScript.)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AgentEvent, ToolCategory, ToolStatus } from "../../shared/agent.ts";
import { homeDir } from "../env.ts";
import { isWithin } from "../core/fsx.ts";
import { vaultName } from "../core/vault.ts";
import { isGeminiIneligible, type Outcome } from "./cli.ts";
import { abortion, finishChild, type DriveContext, type Driver, type Invocation } from "./drive.ts";
import { updatePrefix } from "./prompt-updates.ts";
import { cliCommand, configRoot, noHome, type CliCommand } from "./instances.ts";
import { JsonRpcPeer, RpcError } from "./jsonrpc.ts";
import { exitWithin, sleep, spawnInGroup, stopGroup, type GroupChild } from "./process.ts";
import { commandLabel, commandLine, place, shownPath, ToolEvents, type Granted } from "./tools.ts";

/**
 * Google's Antigravity CLI (`agy acp`) through the Agent Client Protocol, one
 * agent per turn. This is the "gemini" assistant: Gemini CLI no longer answers
 * for personal Google accounts, and Antigravity is where Google sends them.
 *
 * Walled like the other CLIs:
 * - `--gemini-dir <home>/.gemini`: the vault's own Antigravity folder, so none
 *   of the person's global rules, skills, hooks, plugins or MCP servers load
 *   (the Google sign-in is the person's own, as `agy login` saved it);
 * - every edit, command, and read outside the space's folders asks first, and
 *   Phaethon answers: reads inside the folders the turn may see, Phaethon's own
 *   tools, nothing else; a working folder with its own `.agents`, `.agent` or
 *   `.gemini` is refused;
 * - only Phaethon's turn MCP server is offered.
 * Full access skips the asking (`--dangerously-skip-permissions`) and adds the
 * person's home to the workspace.
 *
 * The model and thinking level are chosen on the session
 * (`session/set_config_option`), and Phaethon's instructions go into
 * Antigravity's own system prompt (`_meta.antigravity.systemPrompt.append`).
 */

export const ACP_PROTOCOL_VERSION = 1;
export const ACP_HANDSHAKE_TIMEOUT_MS = 30_000;
/** Phaethon's local per-turn HTTP MCP server name. */
const PHAETHON_MCP = "phaethon";
/** Model names Gemini CLI took that Antigravity doesn't list: a space that saved one gets Antigravity's default. */
const GEMINI_CLI_MODEL = /^(?:auto|pro|flash|flash-lite|gemini-[123](?:\.\d+)?(?:-[a-z0-9.-]+)?)$/i;

/**
 * The Antigravity folder (`--gemini-dir`) a turn uses. Walled turns always use
 * a folder Phaethon owns, `<home>/.gemini` (for the system connection, whose
 * home is the person's own, one beside the vault's other homes), because
 * Phaethon writes its permission rules there. Full access uses `<home>/.gemini-full`,
 * or the person's own `~/.gemini` for the system connection.
 */
export function geminiDir(cmd: Pick<CliCommand, "env">, fullAccess = false): string {
  const home = cmd.env.GEMINI_CLI_HOME || noHome();
  const own = homeDir();
  const isPersonal = !!own && path.resolve(home) === path.resolve(own);
  if (fullAccess) return isPersonal ? path.join(home, ".gemini") : path.join(home, ".gemini-full");
  return isPersonal ? path.join(configRoot(), `${vaultName()}-gemini-system`, ".gemini") : path.join(home, ".gemini");
}

/**
 * The session mode a walled turn runs in. Antigravity reads its permission
 * settings only from the person's own home, so Phaethon can't set them per
 * space, and it writes inside its workspace and the system's temp folder
 * without asking. Plan mode (T3 maps its own plan mode onto the same one) and
 * WALLED_NOTE make it answer instead of changing files, but they don't stop it:
 * Settings warns about this. Commands and reads outside the workspace still
 * ask, and Phaethon refuses them (`permissionAnswer`).
 */
export const WALLED_MODE = "plan";

/** Said first in a walled turn's instructions, so plan mode answers instead of drafting a plan nobody can approve. */
export const WALLED_NOTE =
  "This space is read-only, so you run in plan mode: you can read files here, but you can't change files or run commands, and nobody can approve that. Don't write an implementation plan or ask for approval to go ahead. Answer directly in your reply, and if the request needs files changed, say exactly what to change.";

/** `--add-dir=<folder>` for each folder the turn may read besides its working folder. */
function addDirs(dirs: string[]): string[] {
  return dirs.filter((d) => d && !/[\r\n\0]/.test(d)).map((d) => `--add-dir=${d}`);
}

/** A walled ACP turn (after `acp`): the vault's own Antigravity folder, no telemetry, and the extra folders. */
export function acpArgs(gemini: string, dirs: string[]): string[] {
  return [`--gemini-dir=${gemini}`, "--disable-telemetry", ...addDirs(dirs)];
}

/** Full access (after `acp`): every tool without asking, and the person's home in the workspace. */
export function acpArgsFull(gemini: string, home: string | null): string[] {
  return [`--gemini-dir=${gemini}`, "--disable-telemetry", "--dangerously-skip-permissions", ...addDirs(home ? [home] : [])];
}

/** What Antigravity is asked when it can't take Phaethon's instructions in its system prompt: those first, then the message; a leading `/` is escaped. */
export function geminiPrompt(mode: string | null, message: string): string {
  const text = message.startsWith("/") ? ` ${message}` : message;
  return mode ? `<phaethon_instructions>\n${mode}\n</phaethon_instructions>\n\n${text}` : text;
}

/** A working folder with Antigravity settings of its own (workspace rules, skills, hooks, MCP servers). */
export function hasOwnSettings(dir: string): boolean {
  for (const name of [".agents", ".agent", ".gemini"]) {
    try {
      fs.lstatSync(path.join(dir, name));
      return true;
    } catch {
      // not there
    }
  }
  return false;
}

export function invocation(ctx: DriveContext): Invocation {
  const gemini = geminiDir(ctx.cmd, ctx.fullAccess);
  try {
    fs.mkdirSync(gemini, { recursive: true });
  } catch (e) {
    throw new Error(`Phaethon couldn’t prepare Antigravity’s folder: ${(e as Error).message}`);
  }
  if (ctx.fullAccess) return { subcommand: "acp", args: acpArgsFull(gemini, homeDir() || null) };
  return { subcommand: "acp", args: acpArgs(gemini, ctx.dirs) };
}

// ---- Permission policy (after T3's clientPolicy.ts and antigravityPermissionDisposition) ----

type ToolCall = {
  toolCallId?: unknown;
  title?: unknown;
  kind?: unknown;
  status?: unknown;
  locations?: unknown;
  rawInput?: unknown;
  content?: unknown;
  name?: unknown;
};

/** The text a tool call reports back (ACP `content` blocks): what a command printed. */
function contentText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .map((c) => {
      const inner = (c as { type?: unknown; content?: { type?: unknown; text?: unknown } } | null)?.content;
      return (c as { type?: unknown } | null)?.type === "content" && inner?.type === "text" && typeof inner.text === "string" ? inner.text : "";
    })
    .filter(Boolean)
    .join("\n")
    .trim();
}

const READ_KINDS = new Set(["read", "search", "think"]);

function inputOf(call: ToolCall): Record<string, unknown> {
  return call.rawInput && typeof call.rawInput === "object" && !Array.isArray(call.rawInput) ? (call.rawInput as Record<string, unknown>) : {};
}

function locationsOf(call: ToolCall): string[] {
  return Array.isArray(call.locations) ? call.locations.map((l) => (l as { path?: unknown })?.path).filter((p): p is string => typeof p === "string") : [];
}

/** Canonical form of a path for containment checks: existing ancestors resolved, failing closed. */
function canonical(p: string): string | null {
  let candidate = p;
  const rest: string[] = [];
  for (;;) {
    try {
      return path.resolve(fs.realpathSync.native(candidate), ...rest);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") return null;
    }
    const parent = path.dirname(candidate);
    if (parent === candidate) return null;
    rest.unshift(path.basename(candidate));
    candidate = parent;
  }
}

/** A call of one of Phaethon's own tools: Antigravity titles them `Run mcp_phaethon_<tool>`, or proxies them as `MCP Tool <tool>` naming the server. */
export function isPhaethonTool(call: ToolCall): boolean {
  const title = typeof call.title === "string" ? call.title.trim() : "";
  const input = inputOf(call);
  if (typeof input.CommandLine === "string" || typeof input.command === "string") return false;
  const proxied = /^MCP Tool ([A-Za-z0-9_]+)\??$/.exec(title)?.[1];
  if (proxied !== undefined) return input.ServerName === PHAETHON_MCP && input.ToolName === proxied;
  return /^Run mcp_phaethon_[A-Za-z0-9_]+\??$/.test(title);
}

/** The name of the Phaethon tool a call runs (`memory_save`, or an MCP server's `github__create_issue`), and its arguments. */
export function phaethonCall(call: ToolCall): { name: string; args: unknown } | undefined {
  if (!isPhaethonTool(call)) return undefined;
  const title = typeof call.title === "string" ? call.title.trim() : "";
  const name = /^MCP Tool ([A-Za-z0-9_]+)\??$/.exec(title)?.[1] ?? /^Run mcp_phaethon_([A-Za-z0-9_]+)\??$/.exec(title)?.[1];
  if (!name) return undefined;
  const input = inputOf(call);
  const given = input.Arguments ?? input.arguments ?? input.args;
  const rest = Object.fromEntries(Object.entries(input).filter(([k]) => !["ServerName", "ToolName", "Arguments", "arguments", "args"].includes(k)));
  return { name, args: given && typeof given === "object" ? given : rest };
}

/** Allow reads inside the folders the turn may see and Phaethon's own tools; deny everything else (allow everything with full access). */
export function permissionDecision(call: ToolCall, roots: string[], fullAccess: boolean): "allow" | "deny" {
  if (fullAccess) return "allow";
  if (isPhaethonTool(call)) return "allow";
  const kind = typeof call.kind === "string" ? call.kind : "other";
  if (!READ_KINDS.has(kind)) return "deny";
  const locations = locationsOf(call);
  if (!locations.length) return "deny";
  const canonicalRoots = roots.map(canonical).filter((r): r is string => r !== null);
  for (const loc of locations) {
    const resolved = path.isAbsolute(loc) ? loc : roots[0] ? path.join(roots[0], loc) : null;
    const c = resolved ? canonical(resolved) : null;
    if (!c || !canonicalRoots.some((r) => isWithin(c, r))) return "deny";
  }
  return "allow";
}

/** The answer to `session/request_permission`: the allow or reject option the decision picks, else cancelled. */
export function permissionAnswer(params: unknown, roots: string[], fullAccess: boolean): unknown {
  const p = (params ?? {}) as { toolCall?: ToolCall; options?: unknown };
  const options = Array.isArray(p.options) ? (p.options as { optionId?: unknown; kind?: unknown }[]) : [];
  const decision = permissionDecision(p.toolCall ?? {}, roots, fullAccess);
  const wanted = decision === "allow" ? ["allow_once", "allow_always"] : ["reject_once", "reject_always"];
  for (const kind of wanted) {
    const option = options.find((o) => o.kind === kind && typeof o.optionId === "string");
    if (option) return { outcome: { outcome: "selected", optionId: option.optionId } };
  }
  return { outcome: { outcome: "cancelled" } };
}

/** No tools at all (one-shot questions): every request is refused. */
function refuseAll(params: unknown): unknown {
  const options = Array.isArray((params as { options?: unknown } | null)?.options) ? ((params as { options: { optionId?: unknown; kind?: unknown }[] }).options) : [];
  for (const kind of ["reject_once", "reject_always"]) {
    const option = options.find((o) => o.kind === kind && typeof o.optionId === "string");
    if (option) return { outcome: { outcome: "selected", optionId: option.optionId } };
  }
  return { outcome: { outcome: "cancelled" } };
}

// ---- session/update → AgentEvents ----

const KIND_CATEGORY: Record<string, ToolCategory> = { read: "read", search: "search", execute: "command", edit: "write", delete: "write", move: "write", fetch: "search" };
/** Where Antigravity (capitalised) and other ACP agents put a tool's file. */
const FILE_KEYS = ["Path", "AbsolutePath", "TargetFile", "DirectoryPath", "SearchPath", "file_path", "absolute_path", "dir_path", "path"];
const PATTERN_KEYS = ["Pattern", "Query", "pattern", "query"];

export class GeminiUpdates {
  #tools: ToolEvents;
  #emittedText = false;
  #afterTool = false;
  /** Steps in Antigravity's own folder (a plan it keeps there), not shown. */
  #own: string | null;
  #hidden = new Set<string>();

  /** `own` is Antigravity's own folder (`--gemini-dir`): its steps there are its bookkeeping, not the person's files. */
  constructor(
    private readonly base: string,
    private readonly granted: Granted,
    own: string | null = null,
  ) {
    this.#tools = new ToolEvents("gemini", base, granted);
    this.#own = own ? canonical(own) : null;
  }

  #isOwn(file: string | undefined): boolean {
    if (!this.#own || !file || !path.isAbsolute(file)) return false;
    const c = canonical(file);
    return c !== null && isWithin(c, this.#own);
  }

  get emittedText(): boolean {
    return this.#emittedText;
  }

  #label(call: ToolCall, category: ToolCategory, file: string | undefined): string {
    const input = inputOf(call);
    switch (category) {
      case "read":
        return file ? place("Reading", file, this.base, this.granted) : "Reading files";
      case "search": {
        if (call.kind === "fetch") return "Fetching a web page";
        const pattern = PATTERN_KEYS.map((k) => input[k]).find((v) => typeof v === "string" && v);
        if (typeof pattern === "string") return `Searching files for “${pattern}”`;
        return file ? `Listing ${shownPath(file, this.base, this.granted).shown}` : "Searching files";
      }
      case "command":
        return commandLabel(commandLine(this.#command(call), this.base, this.granted));
      case "write":
        return file ? place("Changing", file, this.base, this.granted) : "Changing files";
      default:
        if (isPhaethonTool(call)) return "Using Phaethon";
        return typeof call.title === "string" && call.title ? `Using tool ${call.title}` : "Using a tool";
    }
  }

  /** What a shell step ran: its `CommandLine` or `command`, else the title without a trailing folder note. */
  #command(call: ToolCall): { command?: unknown } {
    const input = inputOf(call);
    for (const key of ["CommandLine", "command"]) {
      const v = input[key];
      if (typeof v === "string" && v.trim()) return { command: v };
    }
    const title = typeof call.title === "string" ? call.title : "";
    return { command: title.replace(/\s+\[(?:in|current working directory) [^\]]*\](?:\s+\([^)]*\))?\s*$/, "") };
  }

  #end(call: ToolCall): AgentEvent[] {
    let status: ToolStatus | null = call.status === "completed" ? "success" : call.status === "failed" ? "failed" : null;
    if (!status) return [];
    // What a command printed, for its output; ToolEvents keeps it only for commands.
    const printed = contentText(call.content);
    // Antigravity calls a command that exited non-zero "completed" and says the code only in its output.
    const exit = /^Command exited with code (-?\d+)/.exec(printed.trimStart());
    if (status === "success" && exit && exit[1] !== "0") status = "failed";
    return this.#tools.end(String(call.toolCallId ?? ""), status, printed || (status === "failed" ? "Tool reported an error" : undefined));
  }

  update(u: Record<string, unknown>): AgentEvent[] {
    switch (u.sessionUpdate) {
      case "agent_message_chunk": {
        const content = (u.content ?? {}) as { type?: unknown; text?: unknown };
        if (content.type !== "text" || typeof content.text !== "string" || !content.text) return [];
        const out: AgentEvent[] = [];
        if (this.#afterTool && this.#emittedText) out.push({ kind: "text", delta: "\n\n" });
        this.#afterTool = false;
        this.#emittedText = true;
        out.push({ kind: "text", delta: content.text });
        return out;
      }
      case "tool_call": {
        const call = u as ToolCall;
        const category = KIND_CATEGORY[String(call.kind)] ?? "other";
        const input = inputOf(call);
        const file = locationsOf(call)[0] ?? (FILE_KEYS.map((k) => input[k]).find((v) => typeof v === "string" && v) as string | undefined);
        if (this.#isOwn(file)) {
          this.#hidden.add(String(call.toolCallId ?? ""));
          return [];
        }
        this.#afterTool = true;
        // Phaethon's tools (and the MCP servers' behind them) show by name, as they do for the other agents.
        const own = phaethonCall(call);
        if (own) return [...this.#tools.startNamed(String(call.toolCallId ?? ""), own.name, own.args), ...this.#end(call)];
        const target = category === "command" ? this.#command(call) : file ? { path: file } : input;
        return [...this.#tools.start(String(call.toolCallId ?? ""), category, target, this.#label(call, category, file)), ...this.#end(call)];
      }
      case "tool_call_update":
        if (this.#hidden.has(String(u.toolCallId ?? ""))) return [];
        return this.#end(u as ToolCall);
      default:
        return [];
    }
  }
}

// ---- Model and thinking level (after AntigravityAcpSupport.ts) ----

type SelectOption = { value: string; name?: string };
type ConfigOption = { id?: unknown; category?: unknown; type?: unknown; currentValue?: unknown; options?: unknown };

/** The values of a select config option, groups flattened. */
export function selectValues(options: unknown, id: string): string[] {
  if (!Array.isArray(options)) return [];
  const option = (options as ConfigOption[]).find((o) => o && (o.id === id || o.category === id));
  if (!option || option.type !== "select" || !Array.isArray(option.options)) return [];
  const out: string[] = [];
  for (const entry of option.options as unknown[]) {
    const e = entry as { value?: unknown; options?: unknown };
    if (typeof e?.value === "string") out.push(e.value);
    else if (Array.isArray(e?.options)) for (const inner of e.options as SelectOption[]) if (typeof inner?.value === "string") out.push(inner.value);
  }
  return out;
}

/** The flattened model ids of ACP's `models.availableModels` (`gemini-4-neon-high`). */
function availableModelIds(models: unknown): string[] {
  const list = (models as { availableModels?: unknown } | null)?.availableModels;
  return Array.isArray(list) ? list.map((m) => (m as { modelId?: unknown })?.modelId).filter((id): id is string => typeof id === "string") : [];
}

export type ModelPlan =
  | { kind: "default" }
  | { kind: "set"; model: string | null; reasoning: string | null }
  | { kind: "setModel"; modelId: string }
  | { kind: "unavailable"; message: string };

/**
 * How a session gets the space's model and thinking level: a listed model is
 * set with `session/set_config_option`; a full id Antigravity lists
 * (`gemini-4-neon-high`) with `session/set_model`; a Gemini CLI name is left
 * for Antigravity's default. A thinking level the model doesn't offer is left
 * out. With no list to check (an older runtime), both are set as given.
 */
export function modelPlan(configOptions: unknown, models: unknown, model: string | null, reasoning: string | null): ModelPlan {
  const families = selectValues(configOptions, "model");
  const wanted = model && families.length && !families.includes(model) && GEMINI_CLI_MODEL.test(model) && !availableModelIds(models).includes(model) ? null : model;
  if (wanted && families.length && !families.includes(wanted)) {
    if (availableModelIds(models).includes(wanted)) return { kind: "setModel", modelId: wanted };
    return { kind: "unavailable", message: `Antigravity doesn’t offer the model “${wanted}” for this Google account. Choose another model for this space.` };
  }
  if (!wanted && !reasoning) return { kind: "default" };
  return { kind: "set", model: wanted, reasoning };
}

/** The thinking levels a session offers right now (after its model is set). */
function levelsOf(configOptions: unknown): string[] {
  return selectValues(configOptions, "thought_level");
}

// ---- Errors ----

function rpcText(e: unknown): string {
  if (!(e instanceof Error)) return String(e);
  const data = e instanceof RpcError && e.data !== undefined ? (typeof e.data === "string" ? e.data : JSON.stringify(e.data)) : "";
  return data && !e.message.includes(data) ? `${e.message}: ${data}` : e.message;
}

/** ACP's "authentication required" (-32000), or words that say the person isn't signed in. */
function isAuthError(e: unknown): boolean {
  if (!(e instanceof RpcError)) return false;
  const text = rpcText(e);
  if (isGeminiIneligible(text)) return false;
  return e.code === -32000 || /not signed in|sign in|auth/i.test(text);
}

function handshakeTimeoutMs(): number {
  const override = process.env.PHAETHON_TEST === "1" ? Number(process.env.PHAETHON_GEMINI_HANDSHAKE_TIMEOUT_MS) : NaN;
  return Number.isFinite(override) && override > 0 ? override : ACP_HANDSHAKE_TIMEOUT_MS;
}

// ---- One ACP session ----

type SessionInput = {
  workingDir: string;
  /** Phaethon's instructions for the system prompt. */
  system: string | null;
  prompt: string;
  resume: string | null;
  model: string | null;
  reasoning: string | null;
  /** Walled: the session must be in Antigravity's "default" mode (it asks), never auto or accept-edits. */
  walled: boolean;
  mcp?: { url: string; token: string };
  signal: AbortSignal;
  onRequest: (method: string, params: unknown) => unknown;
  onUpdate: (u: Record<string, unknown>) => void;
  /** Ends the child (after a stop or a hung handshake). */
  stop: () => Promise<void>;
};

type SessionResult = Outcome | "stopped";

async function runSession(gc: GroupChild, input: SessionInput): Promise<SessionResult> {
  const aborted = abortion(input.signal);
  let sessionId: string | null = null;
  // While a session loads, the agent replays its history as updates: not this turn's.
  let live = false;

  const peer = new JsonRpcPeer(gc.stdin!, gc.stdout, {
    jsonrpc: true,
    onRequest: (method, params) => {
      if (method === "session/request_permission") return input.onRequest(method, params);
      throw new RpcError(-32601, `Method not found: ${method}`);
    },
    onNotification: (method, params) => {
      if (method !== "session/update" || !live) return;
      const p = (params ?? {}) as { sessionId?: unknown; update?: unknown };
      if (sessionId && p.sessionId !== sessionId) return;
      input.onUpdate((p.update ?? {}) as Record<string, unknown>);
    },
  });

  let prompting: Promise<unknown> | null = null;
  const stop = async (): Promise<"stopped"> => {
    if (sessionId && prompting && !peer.closed) {
      peer.notify("session/cancel", { sessionId });
      await Promise.race([prompting.catch(() => {}), sleep(1000)]);
    }
    peer.close();
    await input.stop();
    return "stopped";
  };
  const ended = peer.ended.then(() => "ended" as const);
  const timeoutMs = handshakeTimeoutMs();
  const step = async <T>(p: Promise<T>, ms?: number): Promise<T | "abort" | "ended" | "timeout"> => {
    p.catch(() => {});
    let timer: NodeJS.Timeout | undefined;
    const racers: Promise<T | "abort" | "ended" | "timeout">[] = [p, aborted, ended];
    if (ms !== undefined) racers.push(new Promise<"timeout">((r) => (timer = setTimeout(() => r("timeout"), ms))));
    try {
      return await Promise.race(racers);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };
  const timedOut = async (): Promise<Outcome> => {
    peer.close();
    await input.stop();
    return { kind: "failed", message: "Antigravity timed out while connecting to Google." };
  };
  const incomplete = (): Outcome => ({ kind: "incomplete", message: "" });
  const rpcFailure = (e: unknown): Outcome => {
    const msg = rpcText(e);
    if (isGeminiIneligible(msg)) return { kind: "failed", message: msg, ineligible: true };
    return { kind: "failed", message: msg, notLoggedIn: isAuthError(e) };
  };
  /** A request during setup, under the handshake timeout. */
  const setup = async (method: string, params: unknown): Promise<{ value: unknown } | Outcome | "stopped"> => {
    let got: unknown;
    try {
      got = await step(peer.request(method, params), timeoutMs);
    } catch (e) {
      return rpcFailure(e);
    }
    if (got === "abort") return await stop();
    if (got === "timeout") return await timedOut();
    if (got === "ended") return incomplete();
    return { value: got };
  };
  const isValue = (r: { value: unknown } | Outcome | "stopped"): r is { value: unknown } => typeof r === "object" && "value" in r;

  try {
    const init = await setup("initialize", {
      protocolVersion: ACP_PROTOCOL_VERSION,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: "phaethon", title: "Phaethon", version: process.env.PHAETHON_VERSION ?? "0.4.0" },
    });
    if (!isValue(init)) return init;
    const caps = ((init.value as { agentCapabilities?: unknown } | undefined)?.agentCapabilities ?? {}) as {
      loadSession?: unknown;
      sessionCapabilities?: { resume?: unknown };
      mcpCapabilities?: { http?: unknown };
      _meta?: { antigravity?: { systemPrompt?: { append?: unknown } } };
    };
    const appends = caps._meta?.antigravity?.systemPrompt?.append === true;
    const system = input.walled ? (input.system ? `${WALLED_NOTE}\n\n${input.system}` : WALLED_NOTE) : input.system;
    // Antigravity takes the user's HTTP MCP servers even when it doesn't advertise them (T3: agy 1.5.22).
    const mcpServers = input.mcp ? [{ type: "http", name: PHAETHON_MCP, url: input.mcp.url, headers: [{ name: "Authorization", value: `Bearer ${input.mcp.token}` }] }] : [];
    const meta = appends && system ? { _meta: { antigravity: { systemPrompt: { append: system } } } } : {};

    let opened: unknown;
    if (input.resume) {
      const canResume = caps.sessionCapabilities?.resume !== undefined && caps.sessionCapabilities.resume !== null;
      if (!canResume && caps.loadSession !== true) return { kind: "failed", message: "Error resuming session: this Antigravity can’t open earlier sessions.", stale: true };
      let got: unknown;
      try {
        got = await step(peer.request(canResume ? "session/resume" : "session/load", { sessionId: input.resume, cwd: input.workingDir, mcpServers, ...meta }), timeoutMs);
      } catch (e) {
        const msg = rpcText(e);
        if (isGeminiIneligible(msg)) return { kind: "failed", message: msg, ineligible: true };
        if (isAuthError(e) && !/session|conversation/i.test(msg)) return { kind: "failed", message: msg, notLoggedIn: true };
        return { kind: "failed", message: `Error resuming session: ${msg}`, stale: true };
      }
      if (got === "abort") return await stop();
      if (got === "timeout") return await timedOut();
      if (got === "ended") return incomplete();
      opened = got;
      sessionId = input.resume;
    } else {
      const created = await setup("session/new", { cwd: input.workingDir, mcpServers, ...meta });
      if (!isValue(created)) return created;
      opened = created.value;
      sessionId = String((opened as { sessionId?: unknown } | undefined)?.sessionId ?? "") || null;
      if (!sessionId) return { kind: "failed", message: "Antigravity didn’t start a session." };
    }

    // A walled turn changes no files: plan mode (see WALLED_MODE). An Antigravity without it can't keep the wall.
    if (input.walled) {
      const modes = (opened as { modes?: { currentModeId?: unknown; availableModes?: { id?: unknown }[] } } | undefined)?.modes;
      const offered = Array.isArray(modes?.availableModes) && modes.availableModes.some((m) => m?.id === WALLED_MODE);
      if (!offered) return { kind: "failed", message: "This Antigravity can’t answer without changing files. Update Antigravity, or give this space full access." };
      if (modes?.currentModeId !== WALLED_MODE) {
        const set = await setup("session/set_mode", { sessionId, modeId: WALLED_MODE });
        if (!isValue(set)) return set;
      }
    }

    // The space's model, then its thinking level (the levels depend on the model).
    let configOptions = (opened as { configOptions?: unknown } | undefined)?.configOptions;
    const plan = modelPlan(configOptions, (opened as { models?: unknown } | undefined)?.models, input.model, input.reasoning);
    if (plan.kind === "unavailable") return { kind: "failed", message: plan.message };
    if (plan.kind === "setModel") {
      const set = await setup("session/set_model", { sessionId, modelId: plan.modelId });
      if (!isValue(set)) return set;
    } else if (plan.kind === "set") {
      if (plan.model) {
        const set = await setup("session/set_config_option", { sessionId, configId: "model", value: plan.model });
        if (!isValue(set)) return set;
        const after = (set.value as { configOptions?: unknown } | undefined)?.configOptions;
        if (after !== undefined) configOptions = after;
      }
      const levels = levelsOf(configOptions);
      if (plan.reasoning && (levels.includes(plan.reasoning) || configOptions === undefined)) {
        const set = await setup("session/set_config_option", { sessionId, configId: "thought_level", value: plan.reasoning });
        if (!isValue(set)) return set;
      }
    }
    live = true;

    const text = appends ? (input.prompt.startsWith("/") ? ` ${input.prompt}` : input.prompt) : geminiPrompt(system, input.prompt);
    prompting = peer.request("session/prompt", { sessionId, prompt: [{ type: "text", text }] });
    let result: unknown;
    try {
      result = await step(prompting);
    } catch (e) {
      return rpcFailure(e);
    }
    if (result === "abort" || input.signal.aborted) return await stop();
    if (result === "ended") return incomplete();
    const stopReason = (result as { stopReason?: unknown } | undefined)?.stopReason;
    if (stopReason === "refusal") return { kind: "failed", message: "Antigravity stopped: refusal." };
    if (stopReason === "cancelled") return { kind: "failed", message: "Antigravity stopped." };
    return { kind: "success", sessionId };
  } finally {
    peer.close();
  }
}

export const drive: Driver = async (gc, ctx, emit) => {
  const updates = new GeminiUpdates(ctx.workingDir, ctx.granted, geminiDir(ctx.cmd, ctx.fullAccess));
  const roots = [ctx.workingDir, ...ctx.dirs];
  const outcome = await runSession(gc, {
    workingDir: ctx.workingDir,
    system: ctx.mode || null,
    prompt: (ctx.update ? updatePrefix(ctx.update) : "") + ctx.prompt,
    resume: ctx.resume,
    model: ctx.model,
    reasoning: ctx.reasoning,
    walled: !ctx.fullAccess,
    ...(ctx.mcp ? { mcp: { url: ctx.mcp.url, token: ctx.mcp.token } } : {}),
    signal: ctx.run.abort.signal,
    onRequest: (_method, params) => permissionAnswer(params, roots, ctx.fullAccess),
    onUpdate: (u) => updates.update(u).forEach(emit),
    stop: async () => {
      await stopGroup(gc, ctx.run);
    },
  });
  if (outcome === "stopped") return outcome;
  if (outcome.kind === "success") await finishChild(gc, ctx.run);
  return outcome;
};

// ---- One question, no tools (Study) ----

export type AskOnce = {
  bin: string;
  configDir: string | null;
  system: string;
  user: string;
  model: string | null;
  reasoning: string | null;
  signal?: AbortSignal;
  timeoutMs: number;
};

/**
 * Asks Antigravity one question in a fresh session with no tools (every
 * permission refused) in an empty folder, and returns its answer. Throws a
 * sentence saying what went wrong.
 */
export async function askOnce(q: AskOnce): Promise<string> {
  if (q.signal?.aborted) throw "Stopped.";
  const cwd = path.join(os.tmpdir(), "phaethon-gemini", "one-shot");
  try {
    fs.mkdirSync(cwd, { recursive: true });
  } catch (e) {
    throw `Phaethon couldn’t prepare a folder for Antigravity: ${(e as Error).message}`;
  }
  const cmd = cliCommand("gemini", q.bin, cwd, q.configDir);
  const gemini = geminiDir(cmd);
  try {
    fs.mkdirSync(gemini, { recursive: true });
  } catch (e) {
    throw `Phaethon couldn’t prepare Antigravity’s folder: ${(e as Error).message}`;
  }
  let gc: GroupChild;
  try {
    gc = await spawnInGroup(cmd.file, ["acp", ...cmd.args, ...acpArgs(gemini, [])], { cwd, env: cmd.env, cli: "gemini" });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") throw "The Antigravity CLI isn’t installed. The Antigravity app doesn’t include it: install it in Settings › AI & Models, then sign in with your Google account.";
    throw `Could not start Antigravity: ${(e as Error).message}`;
  }
  const local = new AbortController();
  const onAbort = () => local.abort();
  q.signal?.addEventListener("abort", onAbort);
  let tooLong = false;
  const timer = setTimeout(() => {
    tooLong = true;
    local.abort();
  }, q.timeoutMs);
  let text = "";
  try {
    const outcome = await runSession(gc, {
      workingDir: cwd,
      system: q.system,
      prompt: q.user,
      resume: null,
      model: q.model,
      reasoning: q.reasoning,
      walled: true,
      signal: local.signal,
      onRequest: (_method, params) => refuseAll(params),
      onUpdate: (u) => {
        if (u.sessionUpdate !== "agent_message_chunk") return;
        const content = (u.content ?? {}) as { type?: unknown; text?: unknown };
        if (content.type === "text" && typeof content.text === "string") text += content.text;
      },
      stop: async () => {
        await stopGroup(gc);
      },
    });
    if (outcome === "stopped") throw tooLong ? "Antigravity took too long to answer, so it was stopped. Try fewer cards or questions." : "Stopped.";
    const stderr = gc.hasExited() ? await gc.stderrText(200) : "";
    if (outcome.kind === "success") {
      if (!text.trim()) throw "Antigravity didn’t answer.";
      return text;
    }
    const detail = outcome.message.trim() || stderr.trim() || "it stopped";
    if (outcome.kind === "failed" && (outcome.ineligible || isGeminiIneligible(detail))) throw "Antigravity is signed in, but Google doesn’t let this account use it.";
    if (outcome.kind === "failed" && outcome.notLoggedIn) throw "Antigravity isn’t signed in. Sign in with your Google account in Settings › AI & Models, then try again.";
    throw `Antigravity stopped: ${detail}`;
  } finally {
    clearTimeout(timer);
    q.signal?.removeEventListener("abort", onAbort);
    if (!gc.hasExited()) {
      try {
        gc.stdin?.end();
      } catch {
        // already closed
      }
      if (!(await exitWithin(gc, 500))) await stopGroup(gc, undefined, 500);
    }
    gc.dispose();
  }
}
