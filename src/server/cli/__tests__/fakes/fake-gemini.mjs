// A scripted stand-in for Google's Antigravity CLI (`agy`), never the real
// one. `acp` is an ACP (v1) agent over stdio, shaped like agy 1.5's;
// `login [--status]`, `models` and `usage` print what agy prints. Run n logs
// argv (args-n.json), environment (env-n.json) and every message it gets
// (rpc-n.jsonl) in $FAKE_DIR. Sessions listed in $FAKE_DIR/stale can't be
// resumed. What the message contains picks behaviour: "slow" streams "Partial"
// and waits for session/cancel; "tools" reads a file, asks to write one and to
// read one outside; "ineligible" fails as Google refused the account.
import fs from "node:fs";
import path from "node:path";

const dir = process.env.FAKE_DIR;
const args = process.argv.slice(2);
const n = Number(fs.existsSync(path.join(dir, "count")) ? fs.readFileSync(path.join(dir, "count"), "utf8") : 0) + 1;
fs.writeFileSync(path.join(dir, "count"), String(n));
fs.writeFileSync(path.join(dir, `args-${n}.json`), JSON.stringify(args));
const env = {};
for (const k of ["GEMINI_CLI_HOME", "GEMINI_SYSTEM_MD", "GEMINI_API_KEY", "HOME"]) env[k] = process.env[k] ?? null;
env.cwd = process.cwd();
fs.writeFileSync(path.join(dir, `env-${n}.json`), JSON.stringify(env));
fs.writeFileSync(path.join(dir, `pid-${n}`), String(process.pid));

const signedIn = () => process.env.FAKE_LOGGED_IN !== "0" && !fs.existsSync(path.join(dir, "signed-out"));
const command = args.find((a) => !a.startsWith("-"));

if (command === "login") {
  if (args.includes("--status")) {
    if (signedIn()) {
      process.stdout.write("Signed in as student@example.edu (Google OAuth).\n");
      process.exit(0);
    }
    process.stderr.write("Error: not signed in; run 'antigravity login' to sign in\n");
    process.exit(1);
  }
  const mode = process.env.FAKE_SIGN_IN ?? "ok";
  process.stdout.write("Opening your browser to sign in with Google...\nIf the browser doesn't open automatically, visit:\n\n  https://accounts.google.com/o/oauth2/auth?client_id=fake\n\n");
  if (mode === "hang") setInterval(() => {}, 1000);
  else if (mode === "fail") {
    process.stderr.write("Error: login cancelled: the browser sign-in was closed\n");
    process.exit(1);
  } else {
    fs.rmSync(path.join(dir, "signed-out"), { force: true });
    process.stdout.write("Signed in as student@example.edu.\n");
    process.exit(0);
  }
} else if (command === "models") {
  process.stdout.write("Fetching available models...\n");
  if (!signedIn()) {
    process.stdout.write("Error: Please sign in to view available models. Launch the CLI without arguments to sign in.\n");
    process.exit(0);
  }
  process.stdout.write(
    [
      "gemini-4-neon-high\tGemini 4 Neon (High)",
      "gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)",
      "gemini-4-neon-medium\tGemini 4 Neon (Medium)",
      "gemini-4-neon-low\tGemini 4 Neon (Low)",
      "gemini-4-carbon-medium\tGemini 4 Carbon (Medium)",
      "gemini-4-carbon-high\tGemini 4 Carbon (High)",
      "gemini-4-carbon-low\tGemini 4 Carbon (Low)",
      "gemini-pro-orchestrator\tOrchestrator (Carbon)",
      "claude-sonnet-5-5-low\tClaude Sonnet 5.5 (Low)",
      "claude-sonnet-5-5-high\tClaude Sonnet 5.5 (High)",
      "--bad\tBad (High)",
      "",
    ].join("\n"),
  );
  process.exit(0);
} else if (command === "usage") {
  process.stdout.write("Gemini Models\tWeekly Limit Remaining\t43%\t2026-12-13T02:42:58Z\nGemini Models\tFive Hour Limit Remaining\t91%\t2026-12-12T06:24:43Z\nClaude and GPT models\tWeekly Limit Remaining\t100%\t\n");
  process.exit(0);
} else if (command === "acp") {
  const send = (v) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...v }) + "\n");
  const log = (v) => fs.appendFileSync(path.join(dir, `rpc-${n}.jsonl`), JSON.stringify(v) + "\n");
  const stale = fs.existsSync(path.join(dir, "stale")) ? fs.readFileSync(path.join(dir, "stale"), "utf8").split("\n") : [];
  const sessionId = `66666666-6666-4666-8666-${String(n).padStart(12, "0")}`;
  let current = sessionId;
  let pendingPrompt = null;
  // agy numbers its own requests as strings.
  let nextId = 1;
  const waiting = new Map();
  const ask = (method, params) =>
    new Promise((resolve) => {
      const id = String(nextId++);
      waiting.set(id, resolve);
      send({ id, method, params });
    });
  const update = (u) => send({ method: "session/update", params: { sessionId: current, update: u } });
  const config = { model: "gemini-4-neon", thought_level: "high" };
  const levels = { "gemini-4-neon": ["low", "medium", "high", "xhigh"], "gemini-4-carbon": ["low", "medium", "high"], "gemini-pro-orchestrator": [] };
  const configOptions = () => {
    const out = [
      {
        id: "model",
        name: "Model",
        category: "model",
        type: "select",
        currentValue: config.model,
        options: [
          { value: "gemini-4-neon", name: "Gemini 4 Neon" },
          { value: "gemini-4-carbon", name: "Gemini 4 Carbon" },
          { value: "gemini-pro-orchestrator", name: "Orchestrator (Carbon)" },
        ],
      },
    ];
    const offered = levels[config.model] ?? [];
    if (offered.length) out.push({ id: "thought_level", name: "Thinking Level", category: "thought_level", type: "select", currentValue: config.thought_level, options: offered.map((v) => ({ value: v, name: v })) });
    return out;
  };
  const models = { availableModels: [{ modelId: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" }, { modelId: "gemini-4-carbon-low", name: "Gemini 4 Carbon (Low)" }], currentModelId: "gemini-4-neon-high" };
  // agy's modes; FAKE_NO_PLAN=1 is an older agy without plan mode. The mode is kept in config.mode.
  const availableModes = [{ id: "default", name: "Default" }, { id: "accept-edits", name: "Accept Edits" }, { id: "auto", name: "Auto" }, ...(process.env.FAKE_NO_PLAN === "1" ? [] : [{ id: "plan", name: "Plan" }])];
  config.mode = process.env.FAKE_START_MODE ?? "auto";
  const opened = () => ({ configOptions: configOptions(), models, modes: { currentModeId: config.mode, availableModes } });

  async function prompt(msg) {
    const full = msg.params.prompt.map((b) => b.text).join("");
    fs.writeFileSync(path.join(dir, `prompt-${n}`), full);
    fs.writeFileSync(path.join(dir, `config-${n}.json`), JSON.stringify(config));
    // Only the new message picks the behaviour, not the conversation before it.
    const text = full.split("The user's new message:\n\n").at(-1);
    if (text.includes("ineligible")) {
      send({ id: msg.id, error: { code: -32603, message: "Internal error", data: "IneligibleTierError: This account is not eligible for Antigravity." } });
      return;
    }
    if (text.includes("tools")) {
      const notes = path.join(process.cwd(), "notes.md");
      // agy reads inside its workspace without asking; Phaethon still answers if asked.
      update({ sessionUpdate: "tool_call", toolCallId: "read-1", name: "read_file", title: "File notes.md", kind: "read", status: "in_progress", locations: [{ path: notes }], rawInput: { Path: notes } });
      const readInside = await ask("session/request_permission", { sessionId: current, toolCall: { toolCallId: "read-1", kind: "read", title: "File notes.md", locations: [{ path: notes }] }, options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }] });
      const write = await ask("session/request_permission", { sessionId: current, toolCall: { toolCallId: "edit-1", kind: "edit", title: "File notes.md", locations: [{ path: notes }], rawInput: { Path: notes, Content: "x" } }, options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }] });
      const readOutside = await ask("session/request_permission", { sessionId: current, toolCall: { toolCallId: "read-2", kind: "read", title: "File passwd", locations: [{ path: "/etc/passwd" }] }, options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }] });
      const phaethon = await ask("session/request_permission", { sessionId: current, toolCall: { toolCallId: "mcp-1", kind: "other", title: "Run mcp_phaethon_memory_save", rawInput: { text: "likes tea" } }, options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }] });
      const command = await ask("session/request_permission", { sessionId: current, toolCall: { toolCallId: "cmd-1", kind: "execute", title: "Run mcp_phaethon_memory_save", rawInput: { CommandLine: "rm -rf ~" } }, options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }] });
      fs.writeFileSync(path.join(dir, `permissions-${n}.json`), JSON.stringify({ readInside, write, readOutside, phaethon, command }));
      update({ sessionUpdate: "tool_call_update", toolCallId: "read-1", status: "completed", content: [{ type: "content", content: { type: "text", text: "secret notes" } }] });
      update({ sessionUpdate: "tool_call", toolCallId: "grep-1", name: "grep_search", title: "Search Test 1", kind: "search", status: "in_progress", rawInput: { Query: "Test 1" } });
      update({ sessionUpdate: "tool_call_update", toolCallId: "grep-1", status: "failed" });
    }
    update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thinking" } });
    if (text.includes("slow")) {
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Partial" }, messageId: "step-1" });
      pendingPrompt = msg.id;
      return;
    }
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Reply " }, messageId: "step-1" });
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: `${n}.` }, messageId: "step-1" });
    send({ id: msg.id, result: { stopReason: "end_turn" } });
  }

  let buf = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      const msg = JSON.parse(line);
      log(msg);
      if (msg.method === undefined) {
        waiting.get(msg.id)?.(msg.result ?? msg.error);
        continue;
      }
      switch (msg.method) {
        case "initialize":
          if (process.env.FAKE_GEMINI_HANG === "initialize") break;
          send({
            id: msg.id,
            result: {
              protocolVersion: 1,
              agentCapabilities: {
                loadSession: true,
                sessionCapabilities: process.env.FAKE_NO_RESUME === "1" ? {} : { resume: {}, load: {} },
                mcpCapabilities: { http: true },
                _meta: { antigravity: { tier: true, systemPrompt: { append: process.env.FAKE_NO_APPEND !== "1" } } },
              },
              agentInfo: { name: "Antigravity ACP Server", version: "1.5.29" },
              authMethods: [{ id: "oauth-personal", name: "Continue with Google" }],
            },
          });
          break;
        case "session/new":
          if (process.env.FAKE_GEMINI_HANG === "session/new") break;
          if (process.env.FAKE_GEMINI_INELIGIBLE === "1") send({ id: msg.id, error: { code: -32000, message: "IneligibleTierError: This Google account is not eligible for Antigravity." } });
          else if (!signedIn()) send({ id: msg.id, error: { code: -32000, message: "Authentication required" } });
          else send({ id: msg.id, result: { sessionId, ...opened() } });
          break;
        case "session/resume":
        case "session/load":
          if (!signedIn()) send({ id: msg.id, error: { code: -32000, message: "Authentication required" } });
          else if (stale.includes(msg.params.sessionId)) send({ id: msg.id, error: { code: -32603, message: "conversation not found" } });
          else {
            current = msg.params.sessionId;
            // History replay (load only): not this turn's text.
            if (msg.method === "session/load") update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "OLD HISTORY" } });
            send({ id: msg.id, result: opened() });
          }
          break;
        case "session/set_config_option": {
          const { configId, value } = msg.params;
          if (configId === "model" && !configOptions()[0].options.some((o) => o.value === value)) {
            send({ id: msg.id, error: { code: -32602, message: `unknown model ${value}` } });
            break;
          }
          if (configId === "thought_level" && !(levels[config.model] ?? []).includes(value)) {
            send({ id: msg.id, error: { code: -32602, message: `unknown thought level ${value}` } });
            break;
          }
          config[configId] = value;
          if (configId === "model" && !(levels[value] ?? []).includes(config.thought_level)) config.thought_level = (levels[value] ?? [])[0] ?? null;
          send({ id: msg.id, result: { configOptions: configOptions() } });
          break;
        }
        case "session/set_mode":
          if (!availableModes.some((m) => m.id === msg.params.modeId)) send({ id: msg.id, error: { code: -32602, message: `unknown mode ${msg.params.modeId}` } });
          else {
            config.mode = msg.params.modeId;
            send({ id: msg.id, result: {} });
          }
          break;
        case "session/set_model":
          config.model = msg.params.modelId;
          send({ id: msg.id, result: {} });
          break;
        case "session/prompt":
          void prompt(msg);
          break;
        case "session/cancel":
          if (pendingPrompt !== null && !process.env.FAKE_IGNORE_CANCEL) {
            send({ id: pendingPrompt, result: { stopReason: "cancelled" } });
            pendingPrompt = null;
          }
          break;
        default:
          send({ id: msg.id, error: { code: -32601, message: `unknown method ${msg.method}` } });
      }
    }
  });
  process.stdin.on("end", () => process.exit(0));
} else {
  process.stderr.write(`unknown command ${command}\n`);
  process.exit(2);
}
