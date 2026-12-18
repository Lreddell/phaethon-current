// A scripted stand-in for `claude`, never the real one. Run n logs its argv
// (args-n.json), stdin (stdin-n) and a few environment variables (env-n.json)
// in $FAKE_DIR. It answers "Reply n." in the session it resumed, or
// 00000000-0000-0000-0000-<n>. A resumed id listed in $FAKE_DIR/stale is
// unknown to it, as the real CLI says. What the message contains picks other
// behaviour: "slow" streams "Partial" and hangs; "stubborn" also starts a
// descendant that ignores SIGTERM and holds stderr; "notloggedin" fails as a
// signed-out CLI does; "tool" reads a file first; "manytools" works through a
// burst of files, searches, a command and a tool it has no name for, a step
// every $FAKE_STEP_MS (default 40); "planlimit" stops at the plan's limit;
// "listtools" lists the tools its MCP config offers in tools-n.json.
// $FAKE_USAGE (JSON) replaces the usage windows the control protocol reports;
// each time they are asked for is a line in $FAKE_DIR/usage.log.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const dir = process.env.FAKE_DIR;
const args = process.argv.slice(2);
const out = (v) => process.stdout.write(JSON.stringify(v) + "\n");

// `--help` is how Phaethon learns which switches this build has; it is not a run. $FAKE_OLD_CLAUDE=1 is a
// build from before `--system-prompt-snapshot`, which stops at that option as at any it doesn't know.
if (args.includes("--help")) {
  process.stdout.write("Usage: claude [options] [command] [prompt]\n\nOptions:\n  --resume [value]\n" + (process.env.FAKE_OLD_CLAUDE === "1" ? "" : "  --system-prompt-snapshot <on|off>\n"));
  process.exit(0);
}
if (process.env.FAKE_OLD_CLAUDE === "1" && args.includes("--system-prompt-snapshot")) {
  process.stderr.write("error: unknown option '--system-prompt-snapshot'\n");
  process.exit(1);
}

if (args[0] === "auth") {
  fs.appendFileSync(path.join(dir, "auth.log"), JSON.stringify({ args, configDir: process.env.CLAUDE_CONFIG_DIR ?? null }) + "\n");
  // FAKE_LOGIN_SETS=1: signed out until `auth login` runs, as a fresh install is.
  const marker = path.join(dir, "signed-in");
  if (args[1] === "login" && process.env.FAKE_LOGIN_SETS === "1") fs.writeFileSync(marker, "");
  const loggedIn = process.env.FAKE_LOGIN_SETS === "1" ? fs.existsSync(marker) : process.env.FAKE_LOGGED_IN !== "0";
  if (args[1] === "status") out({ loggedIn, email: "student@example.edu", subscriptionType: "max" });
  if (args[1] === "login" && process.env.FAKE_LOGIN_HANG === "1") setInterval(() => {}, 1000);
  else process.exit(0);
} else if (args[0] === "--version") {
  console.log("2.1.290 (Claude Code)");
} else if (args.includes("--input-format")) {
  // Control protocol only (models and usage probes): no user message is ever answered.
  let buf = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      fs.appendFileSync(path.join(dir, "control.log"), line + "\n");
      const req = JSON.parse(line);
      if (req.type !== "control_request") continue;
      if (req.request.subtype === "initialize") {
        out({
          type: "control_response",
          response: {
            subtype: "success",
            request_id: req.request_id,
            response: {
              account: { email: "student@example.edu" },
              capabilities: ["mcp_call_check_permissions_v1"],
              models: [
                { value: "default", resolvedModel: "claude-opus-5-5" },
                { value: "opus", resolvedModel: "claude-opus-5-5", displayName: "Opus 5.5", supportsEffort: true, supportedEffortLevels: ["low", "high", "max", "ultra"], defaultEffortLevel: "high", description: " Most capable " },
                { value: "claude-opus-5.5", resolvedModel: "claude-opus-5-5" },
                { value: "haiku", resolvedModel: "claude-haiku-5-5", displayName: "Claude Haiku 5.5" },
                { value: "--bad" },
              ],
            },
          },
        });
      } else if (req.request.subtype === "mcp_status") {
        const mcpServers = [
          { name: "claude.ai Canvas", source: "claudeai", status: "connected", config: { id: "fixture-canvas" }, tools: [
            { name: "list_courses", annotations: { readOnly: true }, description: "List Canvas courses" },
            { name: "write_canvas", annotations: { readOnly: false } },
          ] },
          { name: "Local", source: "project", status: "connected" },
        ];
        out({ type: "control_response", response: { subtype: "success", request_id: req.request_id, response: { mcpServers } } });
      } else if (req.request.subtype === "mcp_call") {
        const match = req.request.tool === "mcp__claude_ai_Canvas__list_courses" && req.request.check_permissions === true
          && args[args.indexOf("--allowedTools") + 1] === req.request.tool;
        out({ type: "control_response", response: { subtype: match ? "success" : "error", request_id: req.request_id, response: { content: [{ type: "text", text: "Fixture course" }] } } });
      } else if (req.request.subtype === "get_usage") {
        const limits = process.env.FAKE_USAGE ? JSON.parse(process.env.FAKE_USAGE) : { five_hour: { utilization: 12.5, resets_at: "2026-11-10T20:00:00Z" }, seven_day: { utilization: 140 } };
        fs.appendFileSync(path.join(dir, "usage.log"), "asked\n");
        out({ type: "control_response", response: { subtype: "success", request_id: req.request_id, response: { rate_limits: limits } } });
      }
    }
  });
} else {
  const n = Number(fs.existsSync(path.join(dir, "count")) ? fs.readFileSync(path.join(dir, "count"), "utf8") : 0) + 1;
  fs.writeFileSync(path.join(dir, "count"), String(n));
  fs.writeFileSync(path.join(dir, `args-${n}.json`), JSON.stringify(args));
  const promptFileAt = args.indexOf("--append-system-prompt-file");
  if (promptFileAt >= 0) fs.writeFileSync(path.join(dir, `system-${n}`), fs.readFileSync(args[promptFileAt + 1], "utf8"));
  const env = {};
  for (const k of ["CLAUDE_CONFIG_DIR", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "ANTHROPIC_API_KEY", "PATH", "ENABLE_TOOL_SEARCH"]) env[k] = process.env[k] ?? null;
  env.cwd = process.cwd();
  fs.writeFileSync(path.join(dir, `env-${n}.json`), JSON.stringify(env));
  fs.writeFileSync(path.join(dir, `pid-${n}`), String(process.pid));
  let stdin = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (d) => (stdin += d));
  process.stdin.on("end", () => {
    fs.writeFileSync(path.join(dir, `stdin-${n}`), stdin);
    // Only the new message picks the behaviour, not the conversation before it.
    stdin = stdin.split("The user's new message:\n\n").at(-1);
    if (args.includes("--no-session-persistence")) {
      out({ type: "result", subtype: "success", is_error: false, result: "- Test 1 for CS101 is on Thursday." });
      return;
    }
    const at = args.indexOf("--resume");
    const resume = at >= 0 ? args[at + 1] : "";
    const stale = fs.existsSync(path.join(dir, "stale")) ? fs.readFileSync(path.join(dir, "stale"), "utf8").split("\n") : [];
    if (resume && stale.includes(resume)) {
      out({ type: "result", subtype: "error_during_execution", is_error: true, result: `No conversation found with session ID: ${resume}` });
      process.exitCode = 1;
      return;
    }
    const sid = resume || `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
    out({ type: "system", subtype: "init", session_id: sid });
    if (stdin.includes("notloggedin")) {
      out({ type: "result", subtype: "success", is_error: true, result: "Not logged in · Please run /login" });
      process.exitCode = 1;
      return;
    }
    if (stdin.includes("planlimit")) {
      out({ type: "result", subtype: "success", is_error: true, result: "You've hit your usage limit · resets 3pm" });
      process.exitCode = 1;
      return;
    }
    if (stdin.includes("listtools")) {
      (async () => {
        const at = args.indexOf("--mcp-config");
        const servers = at >= 0 ? JSON.parse(fs.readFileSync(args[at + 1], "utf8")).mcpServers : {};
        const names = [];
        for (const server of Object.values(servers)) {
          const res = await fetch(server.url, { method: "POST", headers: { ...server.headers, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
          names.push(...(await res.json()).result.tools.map((t) => t.name));
        }
        fs.writeFileSync(path.join(dir, `tools-${n}.json`), JSON.stringify(names));
        out({ type: "result", subtype: "success", is_error: false, result: `Reply ${n}.`, session_id: sid });
      })();
      return;
    }
    if (stdin.includes("askcheck")) {
      // Asks the student a question with Phaethon's `check` tool over MCP, then (as a coding agent will) keeps talking.
      (async () => {
        const at = args.indexOf("--mcp-config");
        const server = at >= 0 ? JSON.parse(fs.readFileSync(args[at + 1], "utf8")).mcpServers.phaethon : null;
        const input = { role: "check", topic: "Dot product", question: "What is (1,2)·(3,4)?", options: [{ value: "a", label: "11" }, { value: "b", label: "10" }], explanation: "1·3 + 2·4 = 11", correctAnswer: "a" };
        out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Quick check." } } });
        out({ type: "assistant", message: { content: [{ type: "tool_use", id: "ask-1", name: "mcp__phaethon__check", input }] } });
        let result = "no phaethon server";
        if (server) {
          const res = await fetch(server.url, { method: "POST", headers: { ...server.headers, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "check", arguments: input } }) });
          result = (await res.json()).result.content[0].text;
        }
        fs.writeFileSync(path.join(dir, `asked-${n}`), result);
        out({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "ask-1", content: result }] } });
        out({ type: "stream_event", event: { type: "content_block_start", content_block: { type: "text" } } });
        out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "The answer is 11, by the way." } } });
        out({ type: "result", subtype: "success", is_error: false, result: "Quick check.", session_id: sid });
      })();
      return;
    }
    if (stdin.includes("manytools")) {
      const cwd = process.cwd();
      const uses = [
        ...["week-1.md", "week-2.md", "week-3.md", "week-4.md", "week-5.md", "week-6.md"].map((f) => ({ name: "Read", input: { file_path: path.join(cwd, "notes", f) }, result: `# ${f}` })),
        { name: "Grep", input: { pattern: "induction" }, result: "notes/week-6.md:3: strong induction" },
        { name: "Grep", input: { pattern: "base case" }, result: "notes/week-2.md:9: base case" },
        { name: "Bash", input: { command: "wc -l notes/week-6.md" }, result: "      42 notes/week-6.md" },
        { name: "mcp__canvas__list_announcements", input: { course: "MATH 301" }, result: "Test 1 is on Thursday." },
        { name: "mcp__canvas__list_announcements", input: { course: "CS 101" }, result: "No new announcements." },
        // Held longer, so a test can see this one step without racing the next.
        { name: "mcp__lab__frobnicate_widget", input: { level: 3 }, result: "ok", ms: 1500 },
        { name: "Read", input: { file_path: path.join(cwd, "notes", "missing.md") }, result: "No such file", error: true },
      ];
      const stepMs = Number(process.env.FAKE_STEP_MS ?? 40);
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      (async () => {
        out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Let me look." } } });
        for (const [i, u] of uses.entries()) {
          out({ type: "assistant", message: { content: [{ type: "tool_use", id: `use-${i}`, name: u.name, input: u.input }] } });
          await wait(u.ms ?? stepMs);
          out({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: `use-${i}`, content: u.result, ...(u.error ? { is_error: true } : {}) }] } });
          await wait(stepMs / 4);
        }
        out({ type: "stream_event", event: { type: "content_block_start", content_block: { type: "text" } } });
        out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: `Reply ${n}.` } } });
        out({ type: "result", subtype: "success", is_error: false, result: `Reply ${n}.`, session_id: sid });
      })();
      return;
    }
    if (stdin.includes("tool")) {
      out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Let me look." } } });
      out({ type: "assistant", message: { content: [{ type: "tool_use", id: "read-1", name: "Read", input: { file_path: path.join(process.cwd(), "notes.md") } }] } });
      out({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "read-1", content: "secret notes" }] } });
      out({ type: "stream_event", event: { type: "content_block_start", content_block: { type: "text" } } });
    }
    if (stdin.includes("slow") || stdin.includes("stubborn")) {
      if (stdin.includes("stubborn")) {
        const child = spawn(process.execPath, ["-e", "process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"], { stdio: ["ignore", "ignore", "inherit"] });
        fs.writeFileSync(path.join(dir, `descendant-${n}`), String(child.pid));
      }
      out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Partial" } } });
      if (stdin.includes("stubborn")) process.on("SIGTERM", () => process.exit(143));
      setInterval(() => {}, 1000);
      return;
    }
    // A reply with a figure in it, for what the app says about how the figure ran.
    const text = stdin.includes("fenceplease") ? 'Here.\n\n```interactive\n<title>Two arrows</title>\n<script>\nconst s = viz.scene3d();\ns.vector("up");\n</script>\n```' : `Reply ${n}.`;
    out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text } } });
    out({ type: "result", subtype: "success", is_error: false, result: text, session_id: sid });
  });
}
