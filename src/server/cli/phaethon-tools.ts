import { randomBytes } from "node:crypto";
import type { AgentEvent, ToolCategory } from "../../shared/agent.ts";
import { recordBlock, type Block, type Message, type Record_ } from "../core/thread.ts";
import { spaceDir } from "../core/vault.ts";
import { healInput, schemaProblems } from "../agent/heal.ts";
import { checkQuestion, questionRecord, validateCheck, validateExplain, validatePlan, type CheckInput, type ExplainInput, type PlanInput } from "../agent/lesson.ts";
import { BASE_TOOLS, LESSON_TOOLS, toolNamed } from "../agent/tools/definitions.ts";
import { studyAttempt } from "../agent/tools/files.ts";
import { tutorMode } from "../agent/tutor.ts";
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
 * Shortcuts and schedules, the study plan and the learner record, the lesson
 * tools in a tutor mode (plan_lesson, check, explain_back) and completed quiz
 * attempts: the same ones Phaethon's own agent has and run by the same code,
 * scoped to the turn's space and conversation. Without these a coding agent
 * was told to teach with tools it had never been given.
 *
 * A question (check, explain_back) works as it does in Phaethon's own loop,
 * with the one difference a CLI forces: the turn can't be ended from here, so
 * the tool answers at once that the question is on screen and the reply is to
 * stop, and whatever the agent writes after it is left out (`asked`). The
 * student's answer starts the next turn (agent/turn.ts `lessonAnswer`). Codex gets them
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
  /**
   * The conversation as saved, for the lesson tools (the plan a question's nodeId names). With it and `onQuestion`
   * the lesson tools are offered in a tutor mode; without, a question has nowhere to be shown.
   */
  messages?: () => Message[];
  /** A question for the student: shown now, saved with the reply as the open call the next turn answers. */
  onQuestion?: (call: Block, event: AgentEvent) => void;
};

export type ToolHost = {
  defs: ToolDef[];
  call: (name: string, args: unknown) => Promise<{ text: string; isError: boolean }>;
  /** True once a question is waiting for the student: the reply is over, whatever the agent goes on to write. */
  asked: () => boolean;
};

const STUDY_ATTEMPT = BASE_TOOLS.find((t) => t.name === "study_attempt")!;
const LESSON_TOOL_NAMES = new Set(LESSON_TOOLS.map((t) => t.name));
/** Tools of Phaethon's own loop that the coding agents get through this host, besides the life tools. */
const OWN_TOOL_NAMES = new Set([...LESSON_TOOL_NAMES, STUDY_ATTEMPT.name]);

/** Said to a coding agent once its question is on screen. */
export const QUESTION_SHOWN =
  "The question is on the user's screen. End your reply now: write nothing after this, not a hint, not the answer, not another question. Phaethon grades their answer and sends it to you as the next message.";

const newCallId = () => `toolu_ph${randomBytes(9).toString("hex")}`;

/** The MCP server's name, so Claude Code calls them `mcp__phaethon__<tool>`. */
export const MCP_SERVER = "phaethon";

/** Tools a person sees as their own line or card (remembered, added to people, the email card), not as a work-log step. */
export const CARD_TOOLS = new Set<string>(["remember", "update_memory", "update_person", "note_profile", "schedule_task", "study_plan", "note_learning", "plan_lesson", "check", "explain_back", ...MAIL_CARD_TOOLS, ...MESSAGES_CARD_TOOLS]);

/** Phaethon's tools for the space, and `mcp`, the MCP servers' tools that reach it (`toolsFor`). */
export function toolHost(ctx: ToolHostContext, mcp: Exposed[] = []): ToolHost {
  const connectors = claudeConnectorTools(ctx.claudeConnectors ?? [], ctx.signal, ctx.configDir);
  const lessons = !!ctx.messages && !!ctx.onQuestion && tutorMode(ctx.space) !== "normal";
  const own = [...lifeTools(ctx.space), STUDY_ATTEMPT, ...(lessons ? LESSON_TOOLS : []), ...(connectors?.defs ?? [])];
  // What this turn's lesson tools added, for the next call in the same turn (a question about the plan just made).
  const made: Record_[] = [];
  let asked = false;
  const record = (r: Record_) => {
    made.push(r);
    ctx.onRecord(r);
  };
  const conversation = (): Message[] => [...(ctx.messages?.() ?? []), ...(made.length ? [{ role: "assistant" as const, content: made.map((r) => recordBlock(r)) }] : [])];

  /** plan_lesson, check and explain_back, checked the way Phaethon's own loop checks them. */
  const lesson = (name: string, args: unknown): { text: string; isError: boolean } => {
    const def = toolNamed(name)!;
    const input = healInput(args, def.input_schema);
    const problems = schemaProblems(input, def.input_schema);
    if (problems.length) return { text: `Not run: ${problems.join("; ")}. Fix these and call ${name} again.`, isError: true };
    try {
      if (name === "plan_lesson") {
        const plan = input as PlanInput;
        const parsed = validatePlan(plan);
        record({ kind: "lessonPlan", id: newCallId(), goal: plan.goal, map: plan.map, nodes: parsed.nodes });
        return { text: `Plan saved and shown to the user with its map (node ids: ${parsed.nodes.map((n) => n.id).join(", ")}). If you haven't introduced it yet, do that in two or three sentences now. Then end your reply and wait for theirs before teaching.`, isError: false };
      }
      if (asked) return { text: "Not run: a question is already waiting for the user in this reply. Ask one question at a time, and end your reply after it.", isError: true };
      const id = newCallId();
      if (name === "check") {
        const q = input as CheckInput;
        validateCheck(q, conversation());
        record(questionRecord(id, name, q));
        asked = true;
        ctx.onQuestion!({ type: "tool_use", id, name, input: q as unknown as Record<string, unknown> }, { kind: "check", question: checkQuestion(id, q) });
        return { text: QUESTION_SHOWN, isError: false };
      }
      const q = input as ExplainInput;
      validateExplain(q, conversation());
      record(questionRecord(id, name, q));
      asked = true;
      ctx.onQuestion!({ type: "tool_use", id, name, input: q as unknown as Record<string, unknown> }, { kind: "explainBack", question: { id, question: q.question } });
      return { text: QUESTION_SHOWN, isError: false };
    } catch (e) {
      return { text: `Not run: ${messageOf(e)}`, isError: true };
    }
  };
  const servers = mcp;
  const external = new Map(servers.map((e) => [e.name, e]));
  const defs = [...own, ...servers.map((e) => e.def)];
  const offered = new Set(own.map((d) => d.name));
  return {
    defs,
    asked: () => asked,
    async call(name, args) {
      // The reply ended with its question: nothing more runs in it.
      if (asked && !LESSON_TOOL_NAMES.has(name)) return { text: `Not run: a question is waiting for the user, so this reply is over. ${QUESTION_SHOWN}`, isError: true };
      const e = external.get(name);
      if (e) {
        const r = await callExposed(e, args, { space: ctx.space, signal: ctx.signal, ...(ctx.approve ? { approve: ctx.approve } : {}) });
        return r.ok ? { text: resultText(r.result), isError: r.result.isError } : { text: `Not run: ${r.text}`, isError: true };
      }
      if (!offered.has(name)) return { text: `There is no Phaethon tool named ${name} in this space.`, isError: true };
      if (LESSON_TOOL_NAMES.has(name)) return lesson(name, args);
      try {
        if (name === STUDY_ATTEMPT.name) {
          const path = (healInput(args, STUDY_ATTEMPT.input_schema) as { path?: unknown } | null)?.path;
          return { text: studyAttempt({ space: ctx.space, root: spaceDir(ctx.space), once: [] }, typeof path === "string" ? path : ""), isError: false };
        }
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
  return LIFE_TOOL_NAMES.has(bare) || OWN_TOOL_NAMES.has(bare) || CLAUDE_CONNECTOR_TOOLS.has(bare) || serverOf(bare) ? bare : undefined;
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
  if (tool === STUDY_ATTEMPT.name) {
    const path = args && typeof args === "object" && typeof (args as { path?: unknown }).path === "string" ? (args as { path: string }).path : "";
    return { hidden: false, category: path ? "read" : "list", label: path ? "Reading a completed quiz" : "Finding completed quizzes" };
  }
  const l = lifeLabel(tool, args);
  const target = lifeTarget(tool, args);
  return { hidden: false, category: l.category, label: l.label, ...(target ? { target } : {}) };
}

export function toolResultDetail(tool: string, text: string): string {
  if (tool === STUDY_ATTEMPT.name) return "";
  if (mcpLabel(tool) || CLAUDE_CONNECTOR_TOOLS.has(tool)) {
    const t = text.replace(/^Not run: /, "").trim();
    return t.length > 1500 ? `${t.slice(0, 1500)}…` : t;
  }
  return lifeDetail(tool, text.replace(/^Not run: /, ""));
}
