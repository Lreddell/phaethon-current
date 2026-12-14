import { answer as deliver } from "../core/pending.ts";
import { turnKey } from "../core/runs.ts";
import { isValidThreadId } from "../core/thread.ts";
import { isValidSpaceId } from "../core/vault.ts";
import { commands, Refusal } from "../rpc/registry.ts";
import { parseImport, readServers, removeServer, saveServer, SERVER_ID, updateServer, type Approval, type ServerConfig, type ServerInput } from "./config.ts";
import { APPROVAL_ANSWERS, forget, restart, statusOf, stop, type ApprovalAnswer, type Status } from "./manager.ts";

/** Settings › MCP servers, and the answer to a tool's approval card. */

export type ServerView = ServerConfig & { status: Status };

const view = (): { servers: ServerView[] } => ({ servers: readServers().map((s) => ({ ...s, status: statusOf(s.id) })) });

function idOf(v: unknown): string {
  if (typeof v !== "string" || !SERVER_ID.test(v)) throw new Refusal("That isn’t an MCP server Phaethon knows.");
  return v;
}

function threadOf(v: unknown): string {
  if (!isValidThreadId(v)) throw new Refusal("That isn’t a conversation Phaethon knows.");
  return v;
}

/** Saves, then starts the server so Settings shows at once whether it works (and what it offers). */
async function saveAndCheck(input: ServerInput, previous?: string): Promise<{ servers: ServerView[]; saved: string }> {
  const s = saveServer(input, previous);
  if (previous && previous !== s.id) {
    await stop(previous);
    forget(previous);
  }
  if (s.enabled) await restart(s.id);
  else await stop(s.id);
  return { ...view(), saved: s.id };
}

commands({
  mcp_list: () => view(),

  mcp_save: ({ server, previous }: { server: ServerInput; previous?: string }) => {
    if (!server || typeof server !== "object") throw new Refusal("Nothing to save.");
    return saveAndCheck(server, previous === undefined ? undefined : idOf(previous));
  },

  mcp_remove: async ({ id }: { id: string }) => {
    const sid = idOf(id);
    await stop(sid);
    removeServer(sid);
    forget(sid);
    return view();
  },

  /** Turns a server on or off; on starts it now. */
  mcp_enable: async ({ id, enabled }: { id: string; enabled: boolean }) => {
    const sid = idOf(id);
    updateServer(sid, (s) => {
      s.enabled = enabled === true;
    });
    if (enabled === true) await restart(sid);
    else await stop(sid);
    return view();
  },

  mcp_spaces: ({ id, spaces }: { id: string; spaces: string[] }) => {
    const list = (Array.isArray(spaces) ? spaces : []).filter((x) => x === "*" || isValidSpaceId(x));
    updateServer(idOf(id), (s) => {
      s.spaces = list.includes("*") ? ["*"] : [...new Set(list)];
    });
    return view();
  },

  mcp_approval: ({ id, approval }: { id: string; approval: Approval }) => {
    if (!["ask", "reads", "never"].includes(approval)) throw new Refusal("That isn’t an approval setting Phaethon knows.");
    updateServer(idOf(id), (s) => {
      s.approval = approval;
    });
    return view();
  },

  /** One tool's setting: "default" follows the server's approval, "allow" runs it without asking, "off" never offers it. */
  mcp_tool: ({ id, tool, mode }: { id: string; tool: string; mode: "default" | "allow" | "off" }) => {
    if (typeof tool !== "string" || !tool || tool.length > 256) throw new Refusal("That isn’t a tool Phaethon knows.");
    if (!["default", "allow", "off"].includes(mode)) throw new Refusal("That isn’t a tool setting Phaethon knows.");
    updateServer(idOf(id), (s) => {
      s.allowed = s.allowed.filter((t) => t !== tool);
      s.disabled = s.disabled.filter((t) => t !== tool);
      if (mode === "allow") s.allowed.push(tool);
      if (mode === "off") s.disabled.push(tool);
    });
    return view();
  },

  mcp_restart: async ({ id }: { id: string }) => {
    await restart(idOf(id));
    return view();
  },

  /** Adds every server in a pasted `mcpServers` JSON; a name already taken is skipped, not overwritten. */
  mcp_import: async ({ json, spaces }: { json: string; spaces?: string[] }) => {
    if (typeof json !== "string" || json.length > 512 * 1024) throw new Refusal("Paste the JSON, up to 512 KB.");
    const { servers, skipped } = parseImport(json);
    const taken = new Set(readServers().map((s) => s.id));
    const added: string[] = [];
    const reach = (Array.isArray(spaces) ? spaces : []).filter((x) => x === "*" || isValidSpaceId(x));
    for (const s of servers) {
      if (taken.has(s.id)) {
        skipped.push({ name: s.id, reason: "a server with that name is already here" });
        continue;
      }
      try {
        saveServer({ ...s, spaces: reach });
        added.push(s.id);
        taken.add(s.id);
      } catch (e) {
        skipped.push({ name: s.id, reason: (e as Error).message });
      }
    }
    await Promise.all(added.map((id) => restart(id)));
    return { ...view(), added, skipped };
  },

  agent_tool_approve: ({ space, thread, id, answer }: { space: string; thread: string; id: string; answer: ApprovalAnswer }) => {
    if (!APPROVAL_ANSWERS.includes(answer)) throw new Refusal("That isn’t an answer Phaethon knows.");
    if (!isValidSpaceId(space)) throw new Refusal("That space isn’t one Phaethon knows.");
    if (typeof id !== "string" || !/^mcp-[a-f0-9]{12}$/.test(id)) throw new Refusal("That question isn’t waiting any more.");
    return deliver(turnKey(space, threadOf(thread)), `tool:${id}`, answer);
  },
});
