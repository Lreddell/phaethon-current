import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tempHome } from "../../../../tests/harness.ts";
import { cancel, turnKey } from "../../core/runs.ts";
import { load } from "../../core/thread.ts";
import { INELIGIBLE_MESSAGE, OWN_SETTINGS_MESSAGE } from "../cli.ts";
import { acpArgs, acpArgsFull, askOnce, GeminiUpdates, geminiPrompt, isPhaethonTool, modelPlan, permissionDecision, phaethonCall, WALLED_NOTE } from "../gemini.ts";
import { HISTORY_INTRO } from "../prompt.ts";
import { readCliSession, writeCliSession } from "../session.ts";
import { alive, errors, FakeLog, fakeBin, request, send, setup, shown, waitFor, THREAD } from "./helpers.ts";

const env = tempHome("phaethon-cli-gemini-");
afterAll(() => env.cleanup());
let log: FakeLog;
let school: string;
let home: string;
let bin: string;

beforeAll(() => {
  const s = setup(env.home, "gemini");
  log = new FakeLog(s.log);
  school = s.school;
  home = path.join(env.appData, "claude-config", "default-gemini");
  bin = fakeBin(path.join(env.home, "bin"), "gemini");
  process.env.PHAETHON_GEMINI_BIN = bin;
  process.env.GEMINI_SYSTEM_MD = "/somewhere/else.md";
});

const gemini = (prompt: string, extra = {}) => request("gemini", "school", prompt, { configDir: home, ...extra });
const rpcOf = (n: number, method: string) => log.rpc(n).filter((m) => m.method === method);

describe("Antigravity arguments", () => {
  it("use the vault's own Antigravity folder and no telemetry; full access skips asking and adds the home", () => {
    expect(acpArgs("/v/home/.gemini", ["/v/work", "/v/a,b"])).toEqual(["--gemini-dir=/v/home/.gemini", "--disable-telemetry", "--add-dir=/v/work", "--add-dir=/v/a,b"]);
    expect(acpArgs("/v/home/.gemini", ["bad\nline"])).toEqual(["--gemini-dir=/v/home/.gemini", "--disable-telemetry"]);
    expect(acpArgsFull("/v/home/.gemini", "/home/s")).toEqual(["--gemini-dir=/v/home/.gemini", "--disable-telemetry", "--dangerously-skip-permissions", "--add-dir=/home/s"]);
  });

  it("put Phaethon's instructions before the message when they can't go in the system prompt, and escape a leading slash", () => {
    expect(geminiPrompt("MODE", "/quit")).toBe("<phaethon_instructions>\nMODE\n</phaethon_instructions>\n\n /quit");
    expect(geminiPrompt(null, "hi")).toBe("hi");
  });

  it("allow only reads inside the folders the turn may see, and Phaethon's own tools", () => {
    const roots = [school];
    expect(permissionDecision({ kind: "read", locations: [{ path: path.join(school, "a.md") }] }, roots, false)).toBe("allow");
    expect(permissionDecision({ kind: "read", locations: [{ path: "/etc/passwd" }] }, roots, false)).toBe("deny");
    expect(permissionDecision({ kind: "read", locations: [{ path: path.join(school, "..", "work", "x") }] }, roots, false)).toBe("deny");
    expect(permissionDecision({ kind: "read" }, roots, false)).toBe("deny");
    expect(permissionDecision({ kind: "edit", locations: [{ path: path.join(school, "a.md") }] }, roots, false)).toBe("deny");
    expect(permissionDecision({ kind: "execute" }, roots, false)).toBe("deny");
    expect(permissionDecision({ kind: "execute" }, roots, true)).toBe("allow");
    expect(permissionDecision({ kind: "other", title: "Run mcp_phaethon_memory_save" }, roots, false)).toBe("allow");
    expect(isPhaethonTool({ title: "MCP Tool memory_save", rawInput: { ServerName: "phaethon", ToolName: "memory_save" } })).toBe(true);
    expect(isPhaethonTool({ title: "MCP Tool memory_save", rawInput: { ServerName: "other", ToolName: "memory_save" } })).toBe(false);
    expect(isPhaethonTool({ title: "Run mcp_phaethon_x", rawInput: { CommandLine: "rm -rf ~" } })).toBe(false);
    expect(phaethonCall({ title: "MCP Tool recall", rawInput: { ServerName: "phaethon", ToolName: "recall", Arguments: { query: "Dana" } } })).toEqual({ name: "recall", args: { query: "Dana" } });
    expect(phaethonCall({ title: "Run mcp_phaethon_recall", rawInput: { query: "Dana" } })).toEqual({ name: "recall", args: { query: "Dana" } });
    expect(phaethonCall({ title: "MCP Tool recall", rawInput: { ServerName: "other", ToolName: "recall" } })).toBeUndefined();
    expect(isPhaethonTool({ title: "Run mcp_other_x" })).toBe(false);
  });

  it("choose how the space's model and thinking level are set", () => {
    const options = [
      { id: "model", type: "select", currentValue: "gemini-4-neon", options: [{ value: "gemini-4-neon" }, { value: "gemini-4-carbon" }] },
      { id: "thought_level", category: "thought_level", type: "select", currentValue: "high", options: [{ value: "low" }, { value: "high" }] },
    ];
    const models = { availableModels: [{ modelId: "gemini-4-neon-high" }] };
    expect(modelPlan(options, models, null, null)).toEqual({ kind: "default" });
    expect(modelPlan(options, models, "gemini-4-carbon", "low")).toEqual({ kind: "set", model: "gemini-4-carbon", reasoning: "low" });
    expect(modelPlan(options, models, null, "low")).toEqual({ kind: "set", model: null, reasoning: "low" });
    expect(modelPlan(options, models, "gemini-4-neon-high", null)).toEqual({ kind: "setModel", modelId: "gemini-4-neon-high" });
    // Gemini CLI's names (a space saved before the switch) get Antigravity's default.
    for (const old of ["flash", "pro", "auto", "flash-lite", "gemini-2.5-pro", "gemini-3-flash-preview"]) expect(modelPlan(options, models, old, null)).toEqual({ kind: "default" });
    expect(modelPlan(options, models, "gemini-9-ultra", null)).toMatchObject({ kind: "unavailable", message: expect.stringContaining("gemini-9-ultra") });
    // Nothing listed (an older runtime): set as given.
    expect(modelPlan(undefined, undefined, "gemini-9-ultra", "high")).toEqual({ kind: "set", model: "gemini-9-ultra", reasoning: "high" });
  });
});

describe("Antigravity tool updates", () => {
  it("show the command a shell step ran and the file a step read, from agy's capitalised input", () => {
    const u = new GeminiUpdates("/vault/spaces/school", []);
    expect(u.update({ sessionUpdate: "tool_call", toolCallId: "s1", kind: "execute", title: "Run ls", rawInput: { CommandLine: "ls /vault/spaces/school/notes" } })).toEqual([
      { kind: "tool", label: "Running ls notes" },
      { kind: "toolStart", id: "gemini:s1", category: "command", label: "Running command", target: "ls notes" },
    ]);
    expect(u.update({ sessionUpdate: "tool_call", toolCallId: "s2", kind: "execute", title: "git log -3 [in src] (Recent commits)" }).at(-1)).toMatchObject({ target: "git log -3" });
    expect(u.update({ sessionUpdate: "tool_call_update", toolCallId: "s1", status: "completed", content: [{ type: "content", content: { type: "text", text: "week6.md\n" } }] })).toEqual([{ kind: "toolEnd", id: "gemini:s1", status: "success", detail: "week6.md" }]);
    // What a read printed never enters the conversation.
    expect(u.update({ sessionUpdate: "tool_call", toolCallId: "r1", kind: "read", rawInput: { Path: "/vault/spaces/school/notes.md" } }).at(-1)).toMatchObject({ category: "read", target: "notes.md" });
    expect(u.update({ sessionUpdate: "tool_call_update", toolCallId: "r1", status: "completed", content: [{ type: "content", content: { type: "text", text: "secret" } }] })).toEqual([{ kind: "toolEnd", id: "gemini:r1", status: "success" }]);
  });

  it("call a command that exited non-zero a failure, with what it printed", () => {
    const u = new GeminiUpdates("/vault/spaces/school", []);
    u.update({ sessionUpdate: "tool_call", toolCallId: "c1", kind: "execute", rawInput: { CommandLine: "ls courses" } });
    const printed = "Command exited with code 1.\n\nCommand output:\nls: courses: No such file or directory";
    expect(u.update({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed", content: [{ type: "content", content: { type: "text", text: printed } }] })).toEqual([
      { kind: "toolEnd", id: "gemini:c1", status: "failed", detail: printed },
    ]);
    u.update({ sessionUpdate: "tool_call", toolCallId: "c2", kind: "execute", rawInput: { CommandLine: "ls notes" } });
    expect(u.update({ sessionUpdate: "tool_call_update", toolCallId: "c2", status: "completed", content: [{ type: "content", content: { type: "text", text: "Command exited with code 0.\n\nweek6.md" } }] }).at(-1)).toMatchObject({ status: "success" });
  });

  it("hide what Antigravity writes in its own folder (a plan), not the person's files", () => {
    const own = path.join(env.home, "own", ".gemini");
    fs.mkdirSync(own, { recursive: true });
    const u = new GeminiUpdates(school, [], own);
    const plan = path.join(own, "antigravity-cli", "brain", "x", "implementation_plan.md");
    expect(u.update({ sessionUpdate: "tool_call", toolCallId: "p1", kind: "edit", status: "in_progress", locations: [{ path: plan }], rawInput: { Path: plan } })).toEqual([]);
    expect(u.update({ sessionUpdate: "tool_call_update", toolCallId: "p1", status: "completed" })).toEqual([]);
    expect(u.update({ sessionUpdate: "tool_call", toolCallId: "w1", kind: "edit", status: "in_progress", locations: [{ path: path.join(school, "a.md") }] }).at(-1)).toMatchObject({ kind: "toolStart", category: "write" });
  });
});

describe("Antigravity conversations", () => {
  it("run `agy acp` with the vault's folder, Phaethon's instructions in the system prompt, the model and level set, and resume", async () => {
    fs.writeFileSync(path.join(school, "notes.md"), "secret notes");
    const events = await send(gemini("tools please", { model: "gemini-4-carbon", reasoning: "low" }));
    expect(errors(events)).toEqual([]);
    const session = "66666666-6666-4666-8666-000000000001";
    expect(events.at(-1)).toEqual({ kind: "end", sessionId: session });
    expect(log.env(1)).toMatchObject({ GEMINI_CLI_HOME: home, GEMINI_SYSTEM_MD: null, cwd: school });
    expect(log.args(1)).toEqual(["acp", `--gemini-dir=${path.join(home, ".gemini")}`, "--disable-telemetry"]);
    expect(fs.statSync(path.join(home, ".gemini")).isDirectory()).toBe(true);
    // The message only in session/prompt, Phaethon's instructions in Antigravity's system prompt.
    expect(log.args(1).join(" ")).not.toContain("tools please");
    expect(log.text("prompt-1")).toBe("tools please");
    const created = rpcOf(1, "session/new")[0]!.params as { cwd: string; mcpServers: unknown[]; _meta: { antigravity: { systemPrompt: { append: string } } } };
    expect(created.cwd).toBe(school);
    const append = created._meta.antigravity.systemPrompt.append;
    // Plan mode told to answer, not to draft a plan; then Phaethon's instructions.
    expect(append.startsWith(`${WALLED_NOTE}\n\n# Getting it right`) && append.includes("# A quiz or flashcards from the chat")).toBe(true);
    // Phaethon's own tools over local MCP, for this turn only.
    expect(created.mcpServers).toEqual([{ type: "http", name: "phaethon", url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+/), headers: [{ name: "Authorization", value: expect.stringMatching(/^Bearer /) }] }]);
    // A walled turn changes no files: plan mode, before the model.
    expect(rpcOf(1, "session/set_mode").map((m) => m.params)).toEqual([{ sessionId: session, modeId: "plan" }]);
    // The model first, then the level it offers.
    expect(rpcOf(1, "session/set_config_option").map((m) => m.params)).toEqual([
      { sessionId: session, configId: "model", value: "gemini-4-carbon" },
      { sessionId: session, configId: "thought_level", value: "low" },
    ]);
    expect(JSON.parse(log.text("config-1.json"))).toEqual({ model: "gemini-4-carbon", thought_level: "low", mode: "plan" });
    // Reads inside and Phaethon's tools allowed; the write, the read outside and a command refused.
    expect(JSON.parse(log.text("permissions-1.json"))).toEqual({
      readInside: { outcome: { outcome: "selected", optionId: "allow" } },
      write: { outcome: { outcome: "selected", optionId: "deny" } },
      readOutside: { outcome: { outcome: "selected", optionId: "deny" } },
      phaethon: { outcome: { outcome: "selected", optionId: "allow" } },
      command: { outcome: { outcome: "selected", optionId: "deny" } },
    });
    expect(rpcOf(1, "initialize")[0]?.params).toMatchObject({ protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: "phaethon" } });
    expect(fs.readFileSync(path.join(school, ".phaethon", "threads", `${THREAD}.session`), "utf8")).toBe(`gemini:${session}\n`);
    expect(shown("school")).toEqual([
      ["user", "tools please"],
      ["assistant", "Reply 1."],
    ]);
    const records = load("school", THREAD).at(-1)!.content.filter((b) => b.type === "phaethon_record");
    expect(records).toEqual([
      { type: "phaethon_record", kind: "tool", id: "gemini:read-1", category: "read", label: "Reading file", target: "notes.md", status: "success" },
      { type: "phaethon_record", kind: "tool", id: "gemini:grep-1", category: "search", label: "Searching", status: "failed", detail: "Tool reported an error" },
    ]);
    expect(JSON.stringify(load("school", THREAD))).not.toContain("secret notes");

    const again = await send(gemini("And then?"));
    expect(errors(again)).toEqual([]);
    expect(rpcOf(2, "session/resume")[0]?.params).toMatchObject({ sessionId: session, cwd: school });
    expect(rpcOf(2, "session/new")).toEqual([]);
    // No model or level chosen: Antigravity's own default, nothing set.
    expect(rpcOf(2, "session/set_config_option")).toEqual([]);
    expect(shown("school").at(-1)).toEqual(["assistant", "Reply 2."]);
  });

  it("load (ignoring the replayed history) when the agent can't resume; ask in the message when it can't take a system prompt", async () => {
    process.env.FAKE_NO_RESUME = "1";
    process.env.FAKE_NO_APPEND = "1";
    try {
      const n = log.runs() + 1;
      expect(errors(await send(gemini("/still there?")))).toEqual([]);
      expect(rpcOf(n, "session/load")).toHaveLength(1);
      expect(shown("school").at(-1)).toEqual(["assistant", `Reply ${n}.`]);
      const prompt = log.text(`prompt-${n}`);
      expect(prompt.startsWith(`<phaethon_instructions>\n${WALLED_NOTE}\n\n# Getting it right`)).toBe(true);
      expect(prompt.endsWith("</phaethon_instructions>\n\n /still there?")).toBe(true);
    } finally {
      delete process.env.FAKE_NO_RESUME;
      delete process.env.FAKE_NO_APPEND;
    }
  });

  it("set a full model id with session/set_model, skip a level the model doesn't offer, give Gemini CLI names the default, and refuse an unknown model", async () => {
    let n = log.runs() + 1;
    expect(errors(await send(gemini("hi", { model: "gemini-4-carbon-low" })))).toEqual([]);
    expect(rpcOf(n, "session/set_model").map((m) => m.params?.modelId)).toEqual(["gemini-4-carbon-low"]);

    n = log.runs() + 1;
    expect(errors(await send(gemini("hi", { model: "gemini-pro-orchestrator", reasoning: "high" })))).toEqual([]);
    expect(rpcOf(n, "session/set_config_option").map((m) => m.params?.configId)).toEqual(["model"]);

    n = log.runs() + 1;
    expect(errors(await send(gemini("hi", { model: "flash" })))).toEqual([]);
    expect(rpcOf(n, "session/set_config_option")).toEqual([]);

    const events = await send(gemini("hi", { model: "gemini-9-ultra" }));
    expect(errors(events)).toEqual([{ code: "cli", message: "Antigravity doesn’t offer the model “gemini-9-ultra” for this Google account. Choose another model for this space." }]);
  });

  it("start afresh with the conversation when the session can't be resumed; never resume Claude's", async () => {
    fs.writeFileSync(path.join(log.dir, "stale"), `${readCliSession(school, THREAD, "gemini")}\n`);
    const n = log.runs();
    expect(errors(await send(gemini("Still there?")))).toEqual([]);
    expect(log.runs()).toBe(n + 2);
    expect(rpcOf(n + 2, "session/new")).toHaveLength(1);
    expect(log.text(`prompt-${n + 2}`)).toContain(HISTORY_INTRO);
    fs.rmSync(path.join(log.dir, "stale"));
    writeCliSession(school, THREAD, null, "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa");
    const m = log.runs() + 1;
    await send(gemini("Fresh?"));
    expect(rpcOf(m, "session/resume")).toEqual([]);
  });

  it("say a signed-out Antigravity isn't signed in, and explain an ineligible account", async () => {
    process.env.FAKE_LOGGED_IN = "0";
    const signedOut = [{ code: "notLoggedIn", message: "Antigravity isn’t signed in. Sign in with your Google account in Settings › AI & Models, then send your message again." }];
    // Resuming and starting afresh both say so.
    expect(readCliSession(school, THREAD, "gemini")).not.toBeNull();
    expect(errors(await send(gemini("hello")))).toEqual(signedOut);
    fs.rmSync(path.join(school, ".phaethon", "threads", `${THREAD}.session`));
    expect(errors(await send(gemini("hello")))).toEqual(signedOut);
    delete process.env.FAKE_LOGGED_IN;
    expect(errors(await send(gemini("ineligible")))).toEqual([{ code: "cli", message: INELIGIBLE_MESSAGE }]);
  });

  it("time out cleanly when the ACP handshake hangs and classify it as network", async () => {
    process.env.FAKE_GEMINI_HANG = "initialize";
    process.env.PHAETHON_GEMINI_HANDSHAKE_TIMEOUT_MS = "150";
    try {
      const events = await send(gemini("hello"));
      expect(errors(events)).toEqual([{ code: "network", message: "Antigravity timed out while connecting to Google." }]);
    } finally {
      delete process.env.FAKE_GEMINI_HANG;
      delete process.env.PHAETHON_GEMINI_HANDSHAKE_TIMEOUT_MS;
    }
  });

  it("cancel the prompt on stop, keep the partial reply, and end the agent", async () => {
    const n = log.runs() + 1;
    const events = await send(gemini("slow please"), (e) => {
      if (e.kind === "text") setTimeout(() => cancel(turnKey("school", THREAD)), 10);
    });
    expect(events.slice(-2)).toEqual([{ kind: "cancelled" }, { kind: "end", sessionId: readCliSession(school, THREAD, "gemini") }]);
    expect(rpcOf(n, "session/cancel")).toHaveLength(1);
    expect(load("school", THREAD).at(-1)!.content).toEqual([{ type: "text", text: "Partial" }, { type: "phaethon_record", kind: "stopped" }]);
    expect(await waitFor(() => !alive(Number(log.text(`pid-${n}`))))).toBe(true);
  });

  it("refuse a walled working folder with its own .agents, .agent or .gemini, recording nothing; full access runs there", async () => {
    for (const name of [".agents", ".agent", ".gemini"]) {
      fs.mkdirSync(path.join(school, name));
      const before = load("school", THREAD).length;
      const n = log.runs();
      const events = await send(gemini("hi"));
      expect(events).toEqual([
        { kind: "error", code: "cli", message: OWN_SETTINGS_MESSAGE },
        { kind: "end", sessionId: null },
      ]);
      expect(load("school", THREAD).length).toBe(before);
      expect(log.runs()).toBe(n);
      fs.rmdirSync(path.join(school, name));
    }
    fs.mkdirSync(path.join(school, ".agents"));
    try {
      const n = log.runs() + 1;
      expect(errors(await send(gemini("hi", { fullAccess: true })))).toEqual([]);
      expect(log.args(n)).toContain("--dangerously-skip-permissions");
      // Full access keeps Antigravity's own mode.
      expect(rpcOf(n, "session/set_mode")).toEqual([]);
      expect(JSON.parse(log.text(`config-${n}.json`)).mode).toBe("auto");
    } finally {
      fs.rmdirSync(path.join(school, ".agents"));
    }
  });

  it("refuse a walled turn when Antigravity has no plan mode, and leave plan mode alone when it is already on", async () => {
    process.env.FAKE_NO_PLAN = "1";
    try {
      const n = log.runs() + 1;
      expect(errors(await send(gemini("hi")))).toEqual([{ code: "cli", message: "This Antigravity can’t answer without changing files. Update Antigravity, or give this space full access." }]);
      expect(rpcOf(n, "session/prompt")).toEqual([]);
    } finally {
      delete process.env.FAKE_NO_PLAN;
    }
    process.env.FAKE_START_MODE = "plan";
    try {
      const n = log.runs() + 1;
      expect(errors(await send(gemini("hi")))).toEqual([]);
      expect(rpcOf(n, "session/set_mode")).toEqual([]);
      expect(JSON.parse(log.text(`config-${n}.json`)).mode).toBe("plan");
    } finally {
      delete process.env.FAKE_START_MODE;
    }
  });

  it("refuse a reasoning level Antigravity doesn't have", async () => {
    const events = await send(gemini("hi", { reasoning: "ultra" }));
    expect(errors(events)).toEqual([{ code: "cli", message: "That assistant does not support this reasoning level." }]);
  });
});

describe("Antigravity one-shot questions", () => {
  it("ask in a fresh session with no tools, the instructions in the system prompt and the model set", async () => {
    const n = log.runs() + 1;
    const answer = await askOnce({ bin, configDir: home, system: "Answer briefly.", user: "tools now", model: "gemini-4-carbon", reasoning: "medium", timeoutMs: 20_000 });
    expect(answer).toBe(`Reply ${n}.`);
    expect(log.args(n)).toEqual(["acp", `--gemini-dir=${path.join(home, ".gemini")}`, "--disable-telemetry"]);
    expect(rpcOf(n, "session/new")[0]?.params).toMatchObject({ mcpServers: [], _meta: { antigravity: { systemPrompt: { append: `${WALLED_NOTE}\n\nAnswer briefly.` } } } });
    // Every tool refused, even a read inside its folder and Phaethon's own.
    expect(Object.values(JSON.parse(log.text(`permissions-${n}.json`)))).toEqual(Array(5).fill({ outcome: { outcome: "selected", optionId: "deny" } }));
    expect(JSON.parse(log.text(`config-${n}.json`))).toEqual({ model: "gemini-4-carbon", thought_level: "medium", mode: "plan" });
    expect(await waitFor(() => !alive(Number(log.text(`pid-${n}`))))).toBe(true);
  });

  it("say when Antigravity isn't signed in", async () => {
    process.env.FAKE_LOGGED_IN = "0";
    try {
      await expect(askOnce({ bin, configDir: home, system: "s", user: "u", model: null, reasoning: null, timeoutMs: 20_000 })).rejects.toBe(
        "Antigravity isn’t signed in. Sign in with your Google account in Settings › AI & Models, then try again.",
      );
    } finally {
      delete process.env.FAKE_LOGGED_IN;
    }
  });
});

describe("Antigravity and folders outside its working folder", () => {
  it("tell the agent where course folders are on disk, since they aren't in its working folder", async () => {
    const course = path.join(env.home, "vault-courses", "CSCI-C 241");
    fs.mkdirSync(course, { recursive: true });
    const events = await send(gemini("where is HW 11", { thread: "4100", addDirs: [{ label: "courses/CSCI-C 241", path: course }] }));
    const n = log.runs();
    expect(errors(events)).toEqual([]);
    const created = rpcOf(n, "session/new")[0]!.params as { _meta: { antigravity: { systemPrompt: { append: string } } } };
    const append = created._meta.antigravity.systemPrompt.append;
    expect(append).toContain(`Your working folder is ${JSON.stringify(school)}`);
    expect(append).toContain(`- \`courses/CSCI-C 241/\` is ${JSON.stringify(course)}`);
    expect(log.args(n)).toContain(`--add-dir=${course}`);
  });
});
