/** Typed calls for Settings › MCP servers (core: src/server/mcp/commands.ts). */
import { invoke } from "@/lib/core";
import { invalidate } from "@/lib/query";

export type Approval = "ask" | "reads" | "never";
export type ToolMode = "default" | "allow" | "off";
export type McpState = "off" | "starting" | "ready" | "error";
export type McpToolInfo = { name: string; title?: string; description?: string; readOnly?: boolean; destructive?: boolean };
export type McpStatus = { state: McpState; message?: string; log?: string; server?: { name: string; version: string }; tools?: McpToolInfo[]; at: number };

export type McpServer = {
  id: string;
  enabled: boolean;
  transport: "stdio" | "http";
  command: string;
  args: string[];
  cwd: string | null;
  url: string;
  /** Names only: their values stay in the keychain. */
  env: string[];
  headers: string[];
  spaces: string[];
  approval: Approval;
  allowed: string[];
  disabled: string[];
  status: McpStatus;
};

export type McpView = { servers: McpServer[] };

/** What the form sends. A secret's value: text saves it, null removes it, absent keeps it. */
export type McpServerInput = {
  id: string;
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  cwd?: string | null;
  url?: string;
  env?: Record<string, string | null>;
  headers?: Record<string, string | null>;
  spaces?: string[];
  approval?: Approval;
};

export const MCP_KEY = "mcp:servers";

function write<T>(p: Promise<T>): Promise<T> {
  return p.then((v) => {
    invalidate(MCP_KEY);
    return v;
  });
}

export const mcpList = () => invoke<McpView>("mcp_list");
export const mcpSave = (server: McpServerInput, previous?: string) => write(invoke<McpView & { saved: string }>("mcp_save", { server, ...(previous ? { previous } : {}) }));
export const mcpRemove = (id: string) => write(invoke<McpView>("mcp_remove", { id }));
export const mcpEnable = (id: string, enabled: boolean) => write(invoke<McpView>("mcp_enable", { id, enabled }));
export const mcpSpaces = (id: string, spaces: string[]) => write(invoke<McpView>("mcp_spaces", { id, spaces }));
export const mcpApproval = (id: string, approval: Approval) => write(invoke<McpView>("mcp_approval", { id, approval }));
export const mcpTool = (id: string, tool: string, mode: ToolMode) => write(invoke<McpView>("mcp_tool", { id, tool, mode }));
export const mcpRestart = (id: string) => write(invoke<McpView>("mcp_restart", { id }));
export const mcpImport = (json: string, spaces: string[]) => write(invoke<McpView & { added: string[]; skipped: { name: string; reason: string }[] }>("mcp_import", { json, spaces }));

/** A command line as words, with "quotes" and 'quotes' and backslash escapes, the way a shell splits it (no expansion). */
export function splitCommand(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let has = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quote) {
      if (c === quote) quote = null;
      else if (c === "\\" && quote === '"' && i + 1 < line.length && /["\\$`]/.test(line[i + 1]!)) cur += line[++i];
      else cur += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      has = true;
    } else if (c === "\\" && i + 1 < line.length) {
      cur += line[++i];
      has = true;
    } else if (/\s/.test(c)) {
      if (has || cur) out.push(cur);
      cur = "";
      has = false;
    } else cur += c;
  }
  if (quote) throw new Error("A quote isn’t closed.");
  if (has || cur) out.push(cur);
  return out;
}

/** Words as one command line that splits back into them. */
export function joinCommand(words: string[]): string {
  return words.map((w) => (w && /^[A-Za-z0-9_./:@%+=,~-]+$/.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`)).join(" ");
}
