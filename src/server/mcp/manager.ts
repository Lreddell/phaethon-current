import { createHash, randomBytes } from "node:crypto";
import type { Block } from "../core/thread.ts";
import { ask } from "../core/pending.ts";
import { onStop } from "../lifecycle.ts";
import { log } from "../log.ts";
import type { ToolDef } from "../providers/types.ts";
import { messageOf } from "../rpc/registry.ts";
import type { AgentEvent } from "../../shared/agent.ts";
import { CALL_TIMEOUT, McpClient, type CallResult, type McpTool } from "./client.ts";
import { reaches, readServers, serverNamed, updateServer, type ServerConfig } from "./config.ts";

/**
 * The live connections to the vault's MCP servers, shared by every agent:
 * Phaethon's own loop offers their tools beside its own, and the coding agents
 * get them through the same tool host as Phaethon's tools (cli/phaethon-tools.ts),
 * so Claude Code, Codex and Antigravity reach them over Phaethon's per-turn
 * endpoint and never see the server's command or credentials. A server starts
 * the first time a turn in a space it reaches needs it, stays up while it is
 * used, and stops after a quiet quarter hour, when its settings change, or
 * when Phaethon quits.
 */

const IDLE_MS = 15 * 60_000;
/** How long a turn waits for servers that are still starting before going on without them. */
export const READY_WAIT_MS = 20_000;
/** Longest tool result handed to a model, in characters. */
const MAX_RESULT = 100_000;

export type State = "off" | "starting" | "ready" | "error";
export type ToolInfo = { name: string; title?: string; description?: string; readOnly?: boolean; destructive?: boolean };
export type Status = { state: State; message?: string; log?: string; server?: { name: string; version: string }; tools?: ToolInfo[]; at: number };

type Live = { config: string; client: McpClient; idle?: NodeJS.Timeout };

const live = new Map<string, Promise<Live>>();
const statuses = new Map<string, Status>();

/** What decides how a server starts; a change means a fresh connection. */
const fingerprint = (s: ServerConfig) => JSON.stringify([s.transport, s.command, s.args, s.cwd, s.url, s.env, s.headers]);

function setStatus(id: string, st: Omit<Status, "at">): void {
  statuses.set(id, { ...st, at: Date.now() });
}

export function statusOf(id: string): Status {
  return statuses.get(id) ?? { state: "off", at: 0 };
}

function toolInfo(t: McpTool): ToolInfo {
  return {
    name: t.name,
    ...(t.title || t.annotations?.title ? { title: t.title ?? t.annotations?.title } : {}),
    ...(t.description ? { description: t.description.slice(0, 600) } : {}),
    ...(t.annotations?.readOnlyHint !== undefined ? { readOnly: t.annotations.readOnlyHint } : {}),
    ...(t.annotations?.destructiveHint !== undefined ? { destructive: t.annotations.destructiveHint } : {}),
  };
}

function ready(id: string, c: McpClient): void {
  setStatus(id, { state: "ready", server: c.serverInfo, tools: c.tools.map(toolInfo), ...(c.log() ? { log: c.log() } : {}) });
}

function touch(id: string, l: Live): void {
  if (l.idle) clearTimeout(l.idle);
  l.idle = setTimeout(() => void stop(id, "idle"), IDLE_MS);
  l.idle.unref?.();
}

/** The server's live connection, started if it isn't. */
export function connect(s: ServerConfig): Promise<Live> {
  const existing = live.get(s.id);
  if (existing) {
    return existing.then(
      (l) => (l.config === fingerprint(s) ? l : stop(s.id, "changed").then(() => connect(s))),
      () => connect(s),
    );
  }
  setStatus(s.id, { state: "starting", ...(statuses.get(s.id)?.tools ? { tools: statuses.get(s.id)!.tools } : {}) });
  const p = McpClient.connect(s).then(
    (client) => {
      const l: Live = { config: fingerprint(s), client };
      ready(s.id, client);
      touch(s.id, l);
      void client.ended.then((why) => {
        if (live.get(s.id) !== p) return;
        live.delete(s.id);
        if (l.idle) clearTimeout(l.idle);
        if (why !== "closed") {
          setStatus(s.id, { state: "error", message: `The server ${why}.`, ...(client.log() ? { log: client.log() } : {}) });
          log.warn("mcp server ended", { server: s.id, why });
        }
      });
      return l;
    },
    (e: unknown) => {
      if (live.get(s.id) === p) live.delete(s.id);
      const tail = (e as { log?: string }).log;
      setStatus(s.id, { state: "error", message: messageOf(e), ...(tail ? { log: tail } : {}) });
      throw e;
    },
  );
  live.set(s.id, p);
  return p;
}

/** Ends a server's connection (and its process). */
export async function stop(id: string, why = "stopped"): Promise<void> {
  const p = live.get(id);
  if (!p) return;
  live.delete(id);
  try {
    const l = await p;
    if (l.idle) clearTimeout(l.idle);
    await l.client.close();
  } catch {
    // It never started.
  }
  const st = statuses.get(id);
  setStatus(id, { state: "off", ...(why === "idle" && st?.tools ? { tools: st.tools } : {}) });
}

export async function stopAll(): Promise<void> {
  await Promise.all([...live.keys()].map((id) => stop(id)));
}

/** Forgets what was known of a server that was removed. */
export function forget(id: string): void {
  statuses.delete(id);
}

onStop("stop mcp servers", () => stopAll());

// ---- Tools as agents see them -------------------------------------------------------

/** One server tool as offered to an agent. */
export type Exposed = { name: string; server: string; tool: McpTool; def: ToolDef };

/** `<server>__<tool>`, in letters, digits and `_` only (every agent's naming takes that), at most 64 characters. */
export function exposedName(server: string, tool: string): string {
  const clean = tool.replace(/[^A-Za-z0-9_]+/g, "_").replace(/^_+|_+$/g, "") || "tool";
  const full = `${server}__${clean}`;
  if (full.length <= 64) return full;
  const hash = createHash("sha256").update(tool).digest("hex").slice(0, 6);
  return `${full.slice(0, 57)}_${hash}`;
}

/** The server an offered name belongs to, if it is one of the vault's: `github__create_issue` → `github`. */
export function serverOf(name: string): string | undefined {
  const i = name.indexOf("__");
  if (i <= 0) return undefined;
  const id = name.slice(0, i);
  return readServers().some((s) => s.id === id) ? id : undefined;
}

function exposeAll(s: ServerConfig, tools: McpTool[]): Exposed[] {
  const out: Exposed[] = [];
  const used = new Set<string>();
  for (const t of tools) {
    if (s.disabled.includes(t.name)) continue;
    let name = exposedName(s.id, t.name);
    for (let n = 2; used.has(name); n++) name = `${exposedName(s.id, t.name).slice(0, 60)}_${n}`;
    used.add(name);
    const about = [t.title ?? t.annotations?.title, t.description].filter(Boolean).join(": ") || t.name;
    out.push({ name, server: s.id, tool: t, def: { name, description: `[MCP server ${s.id}] ${about}`.slice(0, 4000), input_schema: t.inputSchema } });
  }
  return out;
}

/** Whether a server `space` reaches isn't up yet, so the turn will wait for it to start. */
export function willStart(space: string): boolean {
  return readServers().some((s) => reaches(s, space) && !live.has(s.id));
}

/**
 * The tools of every server `space` reaches, starting those that aren't up.
 * A server that fails or is slow is left out of this turn (its error shows in
 * Settings); the rest are offered.
 */
export async function toolsFor(space: string, waitMs = READY_WAIT_MS): Promise<Exposed[]> {
  const servers = readServers().filter((s) => reaches(s, space));
  if (!servers.length) return [];
  const each = await Promise.all(
    servers.map(async (s) => {
      let timer: NodeJS.Timeout | undefined;
      try {
        const l = await Promise.race([connect(s), new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("slow")), waitMs)))]);
        if (l.client.stale) {
          await l.client.listTools();
          ready(s.id, l.client);
        }
        touch(s.id, l);
        return exposeAll(s, l.client.tools);
      } catch (e) {
        if (messageOf(e) !== "slow") log.warn("mcp server left out of a turn", { server: s.id, error: messageOf(e) });
        return [];
      } finally {
        clearTimeout(timer);
      }
    }),
  );
  return each.flat();
}

// ---- Calling, with the person's approval ----------------------------------------------

export type ApprovalAnswer = "once" | "always" | "deny";
export const APPROVAL_ANSWERS: readonly ApprovalAnswer[] = ["once", "always", "deny"];
export type ApprovalRequest = Omit<Extract<AgentEvent, { kind: "toolApproval" }>, "kind" | "id">;
export type Approver = (req: ApprovalRequest) => Promise<ApprovalAnswer>;

export function needsApproval(s: ServerConfig, t: McpTool): boolean {
  if (s.allowed.includes(t.name)) return false;
  if (s.approval === "never") return false;
  if (s.approval === "reads" && t.annotations?.readOnlyHint === true) return false;
  return true;
}

/**
 * Asks the person in the conversation, one question at a time (a coding agent
 * may call several tools at once): `toolApproval` shows the card,
 * `agent_tool_approve` answers it, `toolApprovalDone` takes it away.
 */
export function approver(emit: (e: AgentEvent) => void, scope: string, signal: AbortSignal): Approver {
  let queue: Promise<unknown> = Promise.resolve();
  return (req) => {
    const turn = queue.then(async (): Promise<ApprovalAnswer> => {
      if (signal.aborted) return "deny";
      const id = `mcp-${randomBytes(6).toString("hex")}`;
      const waiting = ask<ApprovalAnswer>(scope, `tool:${id}`, signal);
      emit({ kind: "toolApproval", id, ...req });
      let a: ApprovalAnswer = "deny";
      try {
        a = await waiting;
      } catch {
        a = "deny";
      }
      if (!APPROVAL_ANSWERS.includes(a)) a = "deny";
      emit({ kind: "toolApprovalDone", id, allowed: a !== "deny" && !signal.aborted });
      return signal.aborted ? "deny" : a;
    });
    queue = turn.catch(() => {});
    return turn;
  };
}

const clipText = (s: string, max = MAX_RESULT) => (s.length > max ? `${s.slice(0, max)}\n\n[Phaethon cut the result here: ${s.length - max} more characters.]` : s);

/** A tool result as text, for the coding agents and the work log. */
export function resultText(r: CallResult): string {
  const parts: string[] = [];
  for (const c of r.content) {
    switch (c.type) {
      case "text":
        parts.push(c.text);
        break;
      case "image":
        parts.push(`[image, ${c.mimeType}]`);
        break;
      case "audio":
        parts.push(`[audio, ${c.mimeType}]`);
        break;
      case "resource":
        parts.push(typeof c.resource?.text === "string" ? c.resource.text : `[resource ${c.resource?.uri ?? ""}${c.resource?.mimeType ? `, ${c.resource.mimeType}` : ""}]`);
        break;
      case "resource_link":
        parts.push(`[${c.title ?? c.name ?? "link"}](${c.uri})${c.description ? ` ${c.description}` : ""}`);
        break;
    }
  }
  if (!parts.length && r.structuredContent !== undefined) parts.push(JSON.stringify(r.structuredContent, null, 2));
  return clipText(parts.join("\n\n") || (r.isError ? "The tool failed and said nothing." : "Done; the tool returned nothing."));
}

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/** A tool result as tool_result content for Phaethon's own loop: its text, and its images where the model can see them. */
export function resultBlocks(r: CallResult, images: boolean): string | Block[] {
  const text = resultText(r);
  const pics = images ? r.content.filter((c): c is Extract<CallResult["content"][number], { type: "image" }> => c.type === "image" && IMAGE_TYPES.has(c.mimeType) && typeof c.data === "string" && c.data.length < 7_000_000).slice(0, 4) : [];
  if (!pics.length) return text;
  return [{ type: "text", text }, ...pics.map((p) => ({ type: "image", source: { type: "base64", media_type: p.mimeType, data: p.data } }) as Block)];
}

/** What an agent's call came to: the result, or why it didn't run. */
export type CallOutcome = { ok: true; result: CallResult } | { ok: false; text: string; declined?: boolean };

/**
 * Runs one offered tool: checks it is still offered in the space, asks the
 * person when the server's approval setting says to (an unattended run can't
 * ask, so it is refused), remembers "Always allow", and calls it.
 */
export async function callExposed(
  e: Exposed,
  args: unknown,
  ctx: { space: string; signal: AbortSignal; approve?: Approver; unattended?: boolean },
): Promise<CallOutcome> {
  const s = serverNamed(e.server);
  if (!s || !reaches(s, ctx.space) || s.disabled.includes(e.tool.name)) return { ok: false, text: `${e.server} isn’t available in this space any more.` };
  if (needsApproval(s, e.tool)) {
    if (ctx.unattended || !ctx.approve) return { ok: false, text: `${e.name} needs the person’s approval, and nobody is there to give it in a scheduled run.` };
    const shown = (() => {
      try {
        return JSON.stringify(args ?? {}, null, 2);
      } catch {
        return String(args);
      }
    })();
    const answer = await ctx.approve({
      server: s.id,
      tool: e.tool.name,
      ...(e.tool.title || e.tool.annotations?.title ? { title: e.tool.title ?? e.tool.annotations?.title } : {}),
      ...(e.tool.description ? { description: e.tool.description.slice(0, 300) } : {}),
      input: shown.length > 4000 ? `${shown.slice(0, 4000)}\n…` : shown,
      ...(e.tool.annotations?.readOnlyHint !== undefined ? { readOnly: e.tool.annotations.readOnlyHint } : {}),
      ...(e.tool.annotations?.destructiveHint !== undefined ? { destructive: e.tool.annotations.destructiveHint } : {}),
    });
    if (ctx.signal.aborted) return { ok: false, text: "cancelled" };
    if (answer === "deny") return { ok: false, text: "The person didn’t allow this call. Nothing was run.", declined: true };
    if (answer === "always") {
      try {
        updateServer(s.id, (x) => {
          if (!x.allowed.includes(e.tool.name)) x.allowed.push(e.tool.name);
        });
      } catch (err) {
        log.warn("couldn't remember an always-allowed mcp tool", { server: s.id, error: messageOf(err) });
      }
    }
  }
  const l = await connect(s);
  touch(s.id, l);
  try {
    const result = await l.client.call(e.tool.name, args, ctx.signal, CALL_TIMEOUT);
    touch(s.id, l);
    return { ok: true, result };
  } catch (err) {
    if (ctx.signal.aborted) return { ok: false, text: "cancelled" };
    return { ok: false, text: messageOf(err) };
  }
}

/** Starts (or restarts) a server now and reports how it went: Settings' Restart and the check after saving. */
export async function restart(id: string): Promise<Status> {
  const s = serverNamed(id);
  if (!s) return statusOf(id);
  await stop(id);
  if (!s.enabled) return statusOf(id);
  try {
    await connect(s);
  } catch {
    // The status says why.
  }
  return statusOf(id);
}
