import type { ToolCategory } from "../../shared/agent.ts";
import type { Record_ } from "../core/thread.ts";
import type { ToolDef } from "../providers/types.ts";
import { messageOf } from "../rpc/registry.ts";
import { claudeConnectorTools } from "./claude-connectors.ts";
import { LIFE_TOOL_NAMES, lifeDetail, lifeLabel, lifeTarget, lifeTools, runLifeTool } from "../agent/tools/life.ts";
// ---- mail tools ----
import { MAIL_CARD_TOOLS } from "../mail/tools.ts";
import { MESSAGES_CARD_TOOLS } from "../messages/tools.ts";
// ---- end mail tools ----
import { callExposed, resultText, serverOf, type Approver, type Exposed } from "../mcp/manager.ts";
import { argsSummary } from "./tools.ts";

/**
 * Phaethon's own tools for the coding agents: memory, people, profiles, mail,
 * Shortcuts and schedules, the same ones Phaethon's own agent has and run by
 * the same code, scoped to the turn's space and conversation. Codex gets them
 * as dynamic tools (its app-server calls back to run one); Claude Code and
 * Antigravity through a local MCP endpoint that only answers for one turn
 * (mcp-http.ts). What a tool does that the person should see (a memory saved,
 * a person added, an email card) comes back as records for the conversation.
 * The vault's MCP servers that reach the space come through here too, so every
 * agent gets them the same way, with Phaethon asking the person where the
 * server's settings say to.
 */

export type ToolHostContext = {
  space: string;
  thread: string;
  signal: AbortSignal;
  claudeConnectors?: readonly string[];
  configDir?: string | null;
  /** A record for the conversation (shown at once and saved with the reply). */
  onRecord: (r: Record_) => void;
  /** Asks the person before an MCP tool runs; without it such a call is refused. */
  approve?: Approver;
};

export type ToolHost = {
  defs: ToolDef[];
  call: (name: string, args: unknown) => Promise<{ text: string; isError: boolean }>;
};

/** The MCP server's name, so Claude Code calls them `mcp__phaethon__<tool>`. */
export const MCP_SERVER = "phaethon";

/** Tools a person sees as their own line or card (remembered, added to people, the email card), not as a work-log step. */
export const CARD_TOOLS = new Set<string>(["remember", "update_memory", "update_person", "note_profile", "schedule_task", ...MAIL_CARD_TOOLS, ...MESSAGES_CARD_TOOLS]);

/** Phaethon's tools for the space, and `mcp`, the MCP servers' tools that reach it (`toolsFor`). */
export function toolHost(ctx: ToolHostContext, mcp: Exposed[] = []): ToolHost {
  const connectors = claudeConnectorTools(ctx.claudeConnectors ?? [], ctx.signal, ctx.configDir);
  const own = [...lifeTools(ctx.space), ...(connectors?.defs ?? [])];
  const servers = mcp;
  const external = new Map(servers.map((e) => [e.name, e]));
  const defs = [...own, ...servers.map((e) => e.def)];
  const offered = new Set(own.map((d) => d.name));
  return {
    defs,
    async call(name, args) {
      const e = external.get(name);
      if (e) {
        const r = await callExposed(e, args, { space: ctx.space, signal: ctx.signal, ...(ctx.approve ? { approve: ctx.approve } : {}) });
        return r.ok ? { text: resultText(r.result), isError: r.result.isError } : { text: `Not run: ${r.text}`, isError: true };
      }
      if (!offered.has(name)) return { text: `There is no Phaethon tool named ${name} in this space.`, isError: true };
      try {
        if (connectors?.defs.some((tool) => tool.name === name)) return { text: await connectors.call(name, args), isError: false };
        const r = await runLifeTool(name, args, { space: ctx.space, thread: ctx.thread, signal: ctx.signal, ...(ctx.approve ? { approve: ctx.approve } : {}) });
        for (const rec of r.records) ctx.onRecord(rec);
        return { text: r.text, isError: false };
      } catch (e) {
        return { text: `Not run: ${messageOf(e)}.`, isError: true };
      }
    },
  };
}

const CLAUDE_CONNECTOR_TOOLS = new Set(["list_claude_connectors", "read_claude_connector"]);

/** `mcp__phaethon__recall`, `phaethon__recall`, `phaethon.recall` or a Codex dynamic tool's own name → `recall`, when it is one of Phaethon's. */
export function phaethonTool(name: string): string | undefined {
  const bare = name.replace(/^mcp__phaethon__/, "").replace(/^phaethon(__|\.|\/|:)/, "");
  return LIFE_TOOL_NAMES.has(bare) || CLAUDE_CONNECTOR_TOOLS.has(bare) || serverOf(bare) ? bare : undefined;
}

/** An MCP server's tool as the work log says it: "github · create_issue". */
export function mcpLabel(name: string): string | undefined {
  const server = serverOf(name);
  return server ? `${server} · ${name.slice(server.length + 2)}` : undefined;
}

/** How a Phaethon tool call shows in the work log: hidden (it has its own line or card), or a step with what it was about and what it found. */
export function presentTool(tool: string, args: unknown): { hidden: true } | { hidden: false; category: ToolCategory; label: string; target?: string } {
  if (CARD_TOOLS.has(tool)) return { hidden: true };
  if (tool === "list_claude_connectors") {
    const input = args && typeof args === "object" && !Array.isArray(args) ? args as Record<string, unknown> : {};
    const connector = typeof input.connector === "string" && input.connector.trim() ? input.connector.trim().slice(0, 120) : undefined;
    return { hidden: false, category: "list", label: "Listing connected apps", ...(connector ? { target: connector } : {}) };
  }
  if (tool === "read_claude_connector") {
    const input = args && typeof args === "object" && !Array.isArray(args) ? args as Record<string, unknown> : {};
    const parts = [input.connector, input.tool].filter((v): v is string => typeof v === "string" && !!v.trim()).map((v) => v.trim().slice(0, 80));
    const target = parts.length ? parts.join(" · ") : argsSummary(args);
    return { hidden: false, category: "read", label: "Reading connected app", ...(target ? { target } : {}) };
  }
  const server = mcpLabel(tool);
  if (server) {
    const target = argsSummary(args);
    return { hidden: false, category: "other", label: server, ...(target ? { target } : {}) };
  }
  const l = lifeLabel(tool, args);
  const target = lifeTarget(tool, args);
  return { hidden: false, category: l.category, label: l.label, ...(target ? { target } : {}) };
}

export function toolResultDetail(tool: string, text: string): string {
  if (mcpLabel(tool) || CLAUDE_CONNECTOR_TOOLS.has(tool)) {
    const t = text.replace(/^Not run: /, "").trim();
    return t.length > 1500 ? `${t.slice(0, 1500)}…` : t;
  }
  return lifeDetail(tool, text.replace(/^Not run: /, ""));
}
