import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, tempHome } from "../../../../tests/harness.ts";
import { cancel, claim, release } from "../../core/runs.ts";
import { ensureVault } from "../../core/vault.ts";
import "../commands.ts";
import { INELIGIBLE_MESSAGE } from "../cli.ts";
import { claudeFallback, listModels, parseAntigravityModels, parseClaudeModels, parseCodexAppModels, parseCodexDebug } from "../models.ts";
import { catalogSupportsReasoning } from "../reasoning.ts";
import { geminiOutcome, instanceRunKey, runKey, signIn } from "../signin.ts";
import { alive, FakeLog, fakeBin, waitFor } from "./helpers.ts";

const env = tempHome("phaethon-cli-signin-");
afterAll(() => env.cleanup());
let log: FakeLog;

beforeAll(() => {
  ensureVault();
  log = new FakeLog(path.join(env.home, "fake"));
  fs.mkdirSync(log.dir, { recursive: true });
  process.env.FAKE_DIR = log.dir;
  const bins = path.join(env.home, "bin");
  process.env.PHAETHON_CLAUDE_BIN = fakeBin(bins, "claude");
  process.env.PHAETHON_CODEX_BIN = fakeBin(bins, "codex");
  process.env.PHAETHON_GEMINI_BIN = fakeBin(bins, "gemini");
});

describe("sign-in", () => {
  it("keeps its run under a NUL-prefixed key, and a second one is busy", async () => {
    expect(runKey("codex")).toBe("\0sign-in:codex");
    expect(instanceRunKey("claude-work")).toBe("\0sign-in:instance:claude-work");
    const held = claim(runKey("codex"))!;
    expect(await signIn("codex", path.join(env.home, "codex-home"))).toEqual({ status: "busy", message: "Phaethon is already waiting for you to sign in to Codex." });
    release(held);
  });

  it("signs in to Codex with the vault's home and checks with codex login status", async () => {
    const home = path.join(env.appData, "claude-config", "default-codex");
    expect(await call("agent_cli_sign_in", { cli: "codex" })).toEqual({ status: "signedIn", message: "Signed in to Codex for this Phaethon folder." });
    const calls = log.text("login.log").trim().split("\n").map((l) => JSON.parse(l));
    expect(calls.map((c) => c.args)).toEqual([["login"], ["login", "status"]]);
    expect(calls.every((c) => c.home === home)).toBe(true);
    process.env.FAKE_LOGGED_IN = "0";
    expect((await call<{ status: string }>("agent_cli_sign_in", { cli: "codex" })).status).toBe("notSignedIn");
    delete process.env.FAKE_LOGGED_IN;
    await expect(call("agent_cli_sign_in", { cli: "claude" })).rejects.toThrow("Phaethon signs in only to Codex and Antigravity.");
  });

  it("signs in to Antigravity with agy login, its own browser sign-in, and checks with agy login --status", async () => {
    const signedOut = path.join(log.dir, "signed-out");
    // Already signed in: nothing to do, no browser.
    let n = log.runs() + 1;
    expect(await call("agent_cli_sign_in", { cli: "gemini" })).toEqual({ status: "signedIn", message: "Signed in to Antigravity." });
    expect(log.args(n)).toEqual(["login", "--status"]);
    expect(log.runs()).toBe(n);
    fs.writeFileSync(signedOut, "");
    n = log.runs() + 1;
    expect(await call("agent_cli_sign_in", { cli: "gemini" })).toEqual({ status: "signedIn", message: "Signed in to Antigravity." });
    expect([log.args(n), log.args(n + 1), log.args(n + 2)]).toEqual([["login", "--status"], ["login"], ["login", "--status"]]);
    // The person's own sign-in: their home, not the vault's folder.
    expect(log.env(n + 1).HOME).toBe(process.env.HOME ?? null);
    fs.writeFileSync(signedOut, "");
    process.env.FAKE_SIGN_IN = "fail";
    expect(await call("agent_cli_sign_in", { cli: "gemini" })).toEqual({ status: "notSignedIn", message: "Antigravity didn’t finish signing in: login cancelled: the browser sign-in was closed" });
    delete process.env.FAKE_SIGN_IN;
  });

  it("stops promptly when cancelled, and the group is gone", async () => {
    process.env.FAKE_SIGN_IN = "hang";
    fs.writeFileSync(path.join(log.dir, "signed-out"), "");
    // The status check first, then the sign-in that hangs.
    const n = log.runs() + 2;
    const pending = call<{ status: string; message: string }>("agent_cli_sign_in", { cli: "gemini" });
    expect(await waitFor(() => log.has(`pid-${n}`))).toBe(true);
    const started = Date.now();
    expect(await call("agent_cli_sign_in_cancel", { cli: "gemini" })).toBe(true);
    expect(await pending).toEqual({ status: "cancelled", message: "Signing in to Antigravity was stopped." });
    expect(Date.now() - started).toBeLessThan(3000);
    // Gone within a moment: a killed process is a zombie until it's reaped, and macOS answers kill(0) for one.
    expect(await waitFor(() => !alive(Number(log.text(`pid-${n}`))), 2000)).toBe(true);
    expect(cancel(runKey("gemini"))).toBe(false);
    delete process.env.FAKE_SIGN_IN;
    fs.rmSync(path.join(log.dir, "signed-out"), { force: true });
  });

  it("signs in a named Claude Code connection with claude auth login and its own folder", async () => {
    await call("agent_instance_save", { instance: { id: "claude-work", cli: "claude", name: "Work" } });
    const out = await call("agent_instance_sign_in", { id: "claude-work" });
    expect(out).toEqual({ status: "signedIn", message: "Signed in to Claude Code." });
    const calls = log.text("auth.log").trim().split("\n").map((l) => JSON.parse(l));
    expect(calls.map((c) => c.args.slice(0, 2))).toEqual([
      ["auth", "login"],
      ["auth", "status"],
    ]);
    expect(calls[0].configDir).toBe(path.join(env.appData, "claude-config", "default-instance-claude-work"));
    process.env.FAKE_LOGGED_IN = "0";
    expect(await call("agent_instance_sign_in", { id: "claude-work" })).toEqual({ status: "notSignedIn", message: "Claude Code did not finish signing in." });
    delete process.env.FAKE_LOGGED_IN;
    await expect(call("agent_instance_sign_in", { id: "nope" })).rejects.toThrow("Assistant instance not found.");
  });

  it("signs in to Claude Code through a school's own login page when asked", async () => {
    fs.rmSync(path.join(log.dir, "auth.log"), { force: true });
    expect(await call("agent_instance_sign_in", { id: "claude-work", sso: true, email: "sam@school.edu" })).toEqual({ status: "signedIn", message: "Signed in to Claude Code." });
    const first = JSON.parse(log.text("auth.log").trim().split("\n")[0]!);
    expect(first.args).toEqual(["auth", "login", "--sso", "--email", "sam@school.edu"]);
    await expect(call("agent_instance_sign_in", { id: "claude-work", sso: true, email: "--console" })).rejects.toThrow("That doesn’t look like an email address.");
  });

  it("reads Antigravity's words when a sign-in didn't finish", () => {
    expect(geminiOutcome("x IneligibleTierError y")).toEqual({ status: "notSignedIn", message: INELIGIBLE_MESSAGE });
    expect(geminiOutcome("Opening your browser...\nError: login cancelled: no authorization code was entered\n").message).toBe("Antigravity didn’t finish signing in: login cancelled: no authorization code was entered");
    expect(geminiOutcome("\u001b[31mError: token exchange failed\u001b[0m\n").message).toBe("Antigravity didn’t finish signing in: token exchange failed");
    // The sign-in address is never repeated.
    expect(geminiOutcome("  https://accounts.google.com/o/oauth2/auth?x=1\n")).toEqual({ status: "notSignedIn", message: "Antigravity didn’t finish signing in. Try again." });
    expect(geminiOutcome("")).toEqual({ status: "notSignedIn", message: "Antigravity didn’t finish signing in. Try again." });
  });
});

describe("model catalogs", () => {
  it("come from Claude Code's initialize only, with canonical ids, names, aliases and its own levels", async () => {
    const models = await listModels("claude", null);
    expect(models).toEqual({
      defaultModel: "claude-opus-5-5",
      models: [
        { id: "claude-opus-5-5", name: "Claude Opus 5.5", description: "Most capable", aliases: ["opus", "claude-opus-5.5"], reasoningEfforts: ["low", "high", "max"], defaultReasoningEffort: "high" },
        { id: "claude-haiku-5-5", name: "Claude Haiku 5.5", aliases: ["haiku"] },
      ],
    });
    const sent = log.text("control.log").trim().split("\n").map((l) => JSON.parse(l));
    expect(sent).toEqual([{ type: "control_request", request_id: "phaethon-models", request: { subtype: "initialize" } }]);
    expect(parseClaudeModels({ models: [] })).toBeNull();
    expect(catalogSupportsReasoning(models, null, "max")).toBe(true);
    expect(catalogSupportsReasoning(models, "opus", "medium")).toBe(false);
  });

  it("fall back to a version-gated list for Claude Code", () => {
    const old = claudeFallback("2.1.200 (Claude Code)").map((m) => m.id);
    expect(old).toContain("claude-opus-4-8");
    expect(old).not.toContain("claude-opus-5-5");
    expect(claudeFallback(null).every((m) => m.id !== "claude-fable-5")).toBe(true);
    expect(claudeFallback("v2.1.300").find((m) => m.id === "claude-opus-5-5")).toEqual({ id: "claude-opus-5-5", name: "Claude Opus 5.5", aliases: ["opus", "opus-5.5", "claude-opus-5.5"], reasoningEfforts: ["low", "medium", "high", "xhigh", "max"] });
  });

  it("page through Codex's app-server catalog without starting a turn", async () => {
    const n = log.runs() + 1;
    const models = await call("agent_cli_models", { cli: "codex" });
    expect(models).toEqual({
      defaultModel: "gpt-6.1-sol",
      models: [
        { id: "gpt-6.1-sol", name: "GPT-6.1 Sol", description: "Flagship", reasoningEfforts: ["low", "ultra"], defaultReasoningEffort: "ultra" },
        { id: "gpt-6.1-mini", name: "gpt-6.1-mini", aliases: ["mini"] },
      ],
    });
    expect(log.rpc(n).map((m) => m.method)).toEqual(["initialize", "initialized", "model/list", "model/list"]);
    process.env.FAKE_CYCLE = "1";
    const cyclic = await listModels("codex", path.join(env.appData, "claude-config", "default-codex"));
    delete process.env.FAKE_CYCLE;
    // A cycling catalog is refused; `codex debug models` is the fallback, in Codex's own order.
    expect(cyclic).toEqual({ models: [{ id: "gpt-a", name: "gpt-a", reasoningEfforts: ["high"] }, { id: "gpt-b", name: "B" }] });
    expect(parseCodexAppModels({ data: [{ model: "a", isDefault: true }, { model: "b", isDefault: true }] })).toBeNull();
    expect(parseCodexDebug("not json")).toBeNull();
    await expect(call("agent_cli_models", { cli: "opencode" })).rejects.toThrow("Phaethon doesn’t know that assistant.");
  });

  it("come from agy models, grouped into models with the thinking levels each lists", async () => {
    const models = await call("agent_cli_models", { cli: "gemini" });
    expect(models).toEqual({
      defaultModel: "gemini-4-neon",
      models: [
        { id: "gemini-4-neon", name: "Gemini 4 Neon", reasoningEfforts: ["low", "medium", "high", "xhigh"], defaultReasoningEffort: "high" },
        { id: "gemini-4-carbon", name: "Gemini 4 Carbon", reasoningEfforts: ["low", "medium", "high"], defaultReasoningEffort: "medium" },
        { id: "gemini-pro-orchestrator", name: "Orchestrator (Carbon)" },
        { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", reasoningEfforts: ["low", "high"], defaultReasoningEffort: "low" },
      ],
    });
    expect(catalogSupportsReasoning(models as never, "gemini-4-carbon", "xhigh")).toBe(false);
    expect(catalogSupportsReasoning(models as never, "gemini-4-neon", "xhigh")).toBe(true);
    expect(parseAntigravityModels("Fetching available models...\n")).toBeNull();
    fs.writeFileSync(path.join(log.dir, "signed-out"), "");
    expect(await call("agent_cli_models", { cli: "gemini" })).toEqual({ models: [], note: "Sign in to Antigravity to see its models." });
    fs.rmSync(path.join(log.dir, "signed-out"));
  });

  it("say when a CLI isn't installed", async () => {
    await call("agent_instance_save", { instance: { id: "gemini-gone", cli: "gemini", name: "Gone", binary: path.join(env.home, "none", "gemini") } });
    expect(await call("agent_instance_models", { id: "gemini-gone" })).toEqual({ models: [], note: "The Antigravity CLI isn’t installed." });
  });
});

describe("status", () => {
  it("lists every CLI with what it can say about its sign-in", async () => {
    const info = await call<{ id: string; installed: boolean; loggedIn: boolean | null; loginCommand: string; ownHome: boolean }[]>("agent_clis_status");
    expect(info.map((i) => i.id)).toEqual(["claude", "codex", "gemini", "opencode"]);
    expect(info[0]).toMatchObject({ installed: true, loggedIn: true, loginCommand: "claude", ownHome: false });
    expect(info[1]).toMatchObject({ installed: true, loggedIn: true, ownHome: true, loginCommand: `CODEX_HOME="${path.join(env.appData, "claude-config", "default-codex")}" codex login` });
    expect(info[2]).toMatchObject({ installed: true, loggedIn: true, ownHome: true, loginCommand: "agy login" });
    expect(info[3]).toMatchObject({ name: "OpenCode", supported: false, loginCommand: "opencode auth login" });
    expect(await call("claude_cli_status")).toEqual({ installed: true, path: process.env.PHAETHON_CLAUDE_BIN });
    // Antigravity's own `agy login --status` says when it's signed out.
    fs.writeFileSync(path.join(log.dir, "signed-out"), "");
    const after = await call<{ id: string; loggedIn: boolean | null }[]>("agent_clis_status");
    expect(after[2]).toMatchObject({ id: "gemini", loggedIn: false });
    fs.rmSync(path.join(log.dir, "signed-out"));
  });
});
