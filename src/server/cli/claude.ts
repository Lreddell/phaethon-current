// Message normalization ideas adapted from T3 Code (https://github.com/pingdotgg/t3code), MIT License, Copyright (c) 2026 T3 Tools Inc. See THIRD_PARTY_NOTICES.md.
import type { AgentEvent } from "../../shared/agent.ts";
import type { Outcome } from "./cli.ts";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { abortion, type DriveContext, type Driver, type Invocation } from "./drive.ts";
import { collect, type CliCommand } from "./instances.ts";
import { updatePrefix } from "./prompt-updates.ts";
import { readLines, sleep, stopGroup } from "./process.ts";
import { categoryOf, commandLabel, commandLine, place, ToolEvents, type Granted } from "./tools.ts";

/**
 * Claude Code: the official `claude` the person signed in to, run once per
 * turn with `-p --output-format stream-json`. Walled, it has only the read
 * tools, every other permission is denied without asking, its file tools are
 * confined to the working folder plus granted folders, and none of the
 * person's own setup loads (MCP servers, CLAUDE.md, plugins, hooks, agents,
 * slash commands). `--bare` is never passed: it refuses OAuth, which would
 * break the person's own login.
 */

export const ALLOWED_TOOLS = "Read,Grep,Glob";

const STREAM = ["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages"];

export function cliArgs(resume: string | null, addDirs: string[]): string[] {
  const args = [
    ...STREAM,
    // Only these tools exist for the model at all…
    "--tools",
    ALLOWED_TOOLS,
    // …they run without asking…
    "--allowedTools",
    ALLOWED_TOOLS,
    // …and anything else that would need permission is denied, not prompted.
    "--permission-mode",
    "dontAsk",
    "--permission-prompts",
    "none",
    // File tools confined to the working directory; user, project and local settings (hooks included) ignored.
    "--restricted",
    "--strict-mcp-config",
    "--no-chrome",
    // No CLAUDE.md auto-discovery, plugins, hooks or custom agents; login still works.
    "--safe-mode",
    "--disable-slash-commands",
  ];
  // `--add-dir` is variadic, so each value is followed by another flag or the end of argv.
  for (const dir of addDirs) args.push("--add-dir", dir);
  if (resume) args.push("--resume", resume);
  return args;
}

/** Full access: every tool, no permission checks; still none of the person's own setup. */
export function cliArgsFull(resume: string | null): string[] {
  const args = [...STREAM, "--dangerously-skip-permissions", "--strict-mcp-config", "--no-chrome", "--safe-mode", "--disable-slash-commands"];
  if (resume) args.push("--resume", resume);
  return args;
}

/**
 * Phaethon's tools over MCP: only that server (`--strict-mcp-config`), its
 * tools allowed without asking. `--safe-mode` turns every MCP server off, so
 * it gives way to the switches that keep the same walls (checked with Claude
 * Code 2.1.319: no global CLAUDE.md, none of the person's agents, plugins,
 * skills or output style; `--restricted` still ignores their settings and hooks).
 */
export function withPhaethonTools(args: string[], configFile: string): string[] {
  const out = args.filter((a) => a !== "--safe-mode");
  out.push("--mcp-config", configFile);
  const at = out.indexOf("--allowedTools");
  if (at >= 0) out[at + 1] = `${out[at + 1]},mcp__phaethon`;
  return out;
}

/** What `--safe-mode` kept out, kept out by name. */
export const ISOLATION_ENV = { CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1", CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" };

/**
 * With Phaethon's tools attached: Claude Code otherwise keeps MCP tools out of the model's sight until it
 * searches for them by name, and a model that has to go looking for `check` or `study_plan` mostly doesn't.
 * Off, every tool is in front of it from the first token, as in Phaethon's own loop.
 */
export const TOOLS_ENV = { ...ISOLATION_ENV, ENABLE_TOOL_SEARCH: "false" };

/**
 * Claude Code records a conversation's system prompt on its first request and sends that record on every
 * resume, whatever a later launch passes, until it compacts the conversation (`--system-prompt-snapshot`,
 * on unless told otherwise). Phaethon writes its part of the prompt for each turn: the memories the message
 * touches, the tutor mode, what the student has shown, and after an update how replies are drawn. Under the
 * record none of that reached a conversation once it had begun: one started before interactive figures
 * existed went on drawing TikZ, with no word of the fence in its prompt. Off, the prompt is rendered for
 * every request; the cache still holds from turn to turn while the text is the same.
 */
export const FRESH_PROMPT = ["--system-prompt-snapshot", "off"];

const freshPromptSwitch = new Map<string, boolean>();

/** Whether this `claude` knows the switch (an older one stops at an option it doesn't know). Asked once per binary. */
export async function hasFreshPromptSwitch(cmd: CliCommand): Promise<boolean> {
  const key = JSON.stringify([cmd.file, cmd.args]);
  const known = freshPromptSwitch.get(key);
  if (known !== undefined) return known;
  // A path with nothing at it has no help to give. On Windows it would be handed to cmd.exe, whose failure
  // arrives as an error after the launch and never as an exit, so asking would wait out the whole timeout
  // before the turn could say the CLI is missing.
  if (path.isAbsolute(cmd.file) && !fs.existsSync(cmd.file)) return false;
  const help = await collect(cmd, ["--help"], 8_000);
  if (!help || help.code !== 0) return false; // not answered: ask again next turn
  const has = help.stdout.includes(FRESH_PROMPT[0]!);
  freshPromptSwitch.set(key, has);
  return has;
}

export function invocation(ctx: DriveContext): Invocation {
  let args = ctx.fullAccess ? cliArgsFull(ctx.resume) : cliArgs(ctx.resume, ctx.dirs);
  if (ctx.mcp) args = withPhaethonTools(args, ctx.mcp.configFile);
  if (ctx.model) args.push("--model", ctx.model);
  if (ctx.reasoning) args.push("--effort", ctx.reasoning);
  if (ctx.freshPrompt) args.push(...FRESH_PROMPT);
  // Course context can exceed Windows' command-line limit (and POSIX argument
  // limits). Claude's file option keeps the full system prompt off argv on every OS.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "phaethon-claude-"));
  const promptFile = path.join(dir, "system-prompt.txt");
  const cleanup = () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  try {
    fs.writeFileSync(promptFile, ctx.mode, { encoding: "utf8", mode: 0o600 });
    args.push("--append-system-prompt-file", promptFile);
    return { args, input: (ctx.update ? updatePrefix(ctx.update) : "") + ctx.prompt, cleanup, ...(ctx.mcp ? { env: TOOLS_ENV } : {}) };
  } catch (e) {
    cleanup();
    throw e;
  }
}

function toolLabel(block: Record<string, unknown>, base: string, granted: Granted): string {
  const input = (block.input && typeof block.input === "object" ? block.input : {}) as Record<string, unknown>;
  const s = (k: string) => (typeof input[k] === "string" ? (input[k] as string) : "");
  const name = typeof block.name === "string" ? block.name : "";
  switch (name) {
    case "Read":
      return place("Reading", s("file_path"), base, granted);
    case "Grep":
      return `Searching files for “${s("pattern")}”`;
    case "Glob":
      return `Finding files matching ${s("pattern")}`;
    case "Bash":
      return commandLabel(commandLine(input, base, granted));
    case "":
      return "Using a tool";
    default:
      return `Using tool ${name}`;
  }
}

/** Turns stream-json lines into AgentEvents. Unknown lines are ignored, so new event types don't break anything. */

/** A tool_result's text: a string, or the text blocks of a list. */
function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((b) => (b && typeof b === "object" && (b as { type?: unknown }).type === "text" && typeof (b as { text?: unknown }).text === "string" ? (b as { text: string }).text : ""))
    .filter(Boolean)
    .join("\n");
}

export class ClaudeParser {
  #session: string | null = null;
  #emittedText = false;
  #result: Outcome | undefined;
  #tools: ToolEvents;

  constructor(
    private readonly base: string,
    private readonly granted: Granted = [],
  ) {
    this.#tools = new ToolEvents("claude", base, granted);
  }

  feed(line: string): AgentEvent[] {
    let v: Record<string, unknown>;
    try {
      const parsed = JSON.parse(line);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
      v = parsed;
    } catch {
      return [];
    }
    if (typeof v.session_id === "string") this.#session = v.session_id;
    const content = (m: unknown): Record<string, unknown>[] => {
      const c = (m as { content?: unknown } | undefined)?.content;
      return Array.isArray(c) ? c.filter((b) => b && typeof b === "object") : [];
    };
    switch (v.type) {
      case "stream_event":
        return this.#streamEvent((v.event ?? {}) as Record<string, unknown>);
      case "assistant":
        return content(v.message)
          .filter((b) => b.type === "tool_use")
          .flatMap((b) => {
            const name = typeof b.name === "string" ? b.name : "";
            const id = typeof b.id === "string" ? b.id : "";
            if (name.startsWith("mcp__")) return this.#tools.startNamed(id, name, b.input);
            return this.#tools.start(id, categoryOf(name), b.input, toolLabel(b, this.base, this.granted));
          });
      case "user":
        return content(v.message)
          .filter((b) => b.type === "tool_result")
          .flatMap((b) => {
            const failed = b.is_error === true;
            const printed = resultText(b.content).trim();
            return this.#tools.end(typeof b.tool_use_id === "string" ? b.tool_use_id : "", failed ? "failed" : "success", printed ? printed : failed ? "Tool reported an error" : undefined);
          });
      case "result": {
        const text = typeof v.result === "string" ? v.result : "";
        const isError = v.is_error === true || (typeof v.subtype === "string" && v.subtype !== "success");
        if (isError) {
          this.#result = { kind: "failed", message: text || `Claude Code stopped: ${typeof v.subtype === "string" ? v.subtype : "error"}.` };
          return [];
        }
        const out: AgentEvent[] = [];
        // No partial messages arrived: show the final text.
        if (!this.#emittedText && text) {
          this.#emittedText = true;
          out.push({ kind: "text", delta: text });
        }
        this.#result = { kind: "success", sessionId: this.#session };
        return out;
      }
      default:
        return [];
    }
  }

  #streamEvent(ev: Record<string, unknown>): AgentEvent[] {
    if (ev.type === "content_block_start" && (ev.content_block as { type?: unknown } | undefined)?.type === "text" && this.#emittedText) {
      // Separate text blocks (before and after a tool call) with a blank line.
      return [{ kind: "text", delta: "\n\n" }];
    }
    const delta = ev.delta as { type?: unknown; text?: unknown } | undefined;
    if (ev.type === "content_block_delta" && delta?.type === "text_delta" && typeof delta.text === "string" && delta.text) {
      this.#emittedText = true;
      return [{ kind: "text", delta: delta.text }];
    }
    return [];
  }

  finish(): Outcome {
    return this.#result ?? { kind: "incomplete", message: "" };
  }
}

export const drive: Driver = async (gc, ctx, emit) => {
  const parser = new ClaudeParser(ctx.workingDir, ctx.granted);
  const aborted = abortion(ctx.run.abort.signal);
  const reading = readLines(gc.stdout, (line) => parser.feed(line).forEach(emit));
  // A descendant holding stdout open after the CLI exited can't hang the turn.
  const read = await Promise.race([reading.then(() => "eof" as const), gc.exited.then(() => sleep(1000)).then(() => "eof" as const), aborted]);
  if (read === "abort") {
    await stopGroup(gc, ctx.run);
    return "stopped";
  }
  // A stop that arrived meanwhile wins over the exit, as it did in the Rust core.
  const exited = ctx.run.abort.signal.aborted ? "abort" : await Promise.race([gc.exited.then(() => "exit" as const), aborted]);
  if (exited === "abort") {
    await stopGroup(gc, ctx.run);
    return "stopped";
  }
  return parser.finish();
};
