import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { HostCookie, HostEventBody, HostOp, SignInPage } from "#shared/host.ts";
import { tempHome } from "../../../tests/harness.ts";
import { clearIuCredentials, saveIuCredentials } from "../core/iu-credentials.ts";
import { ensureVault } from "../core/vault.ts";
import { keychainGet, providerAccount, resetMemoryKeychain } from "../core/secrets.ts";
import { host, setHost, type Host } from "../host.ts";
import { updateSettings, readSettings } from "../settings/settings.ts";
import { Anthropic, betasFor, checkKey, claudeTraits, echoSafe, modelsOrFallback, requestBody, ANTHROPIC_BETAS } from "./anthropic.ts";
import { OpenAiCompatible, ThinkFilter, checkKey as compatCheckKey, listModels, status, toMessages, takesReasoningEffort } from "./openai.ts";
import {
  baseUrl,
  bindCustomKey,
  checkBase,
  isLoopback,
  jwtExpiry,
  keyFor,
  keyProblem,
  modelForSpace,
  origin,
  parseRef,
  preset,
  REALLMS_EXPIRED,
  savedRef,
  unbindCustomKey,
} from "./presets.ts";
import { setReallmsLoginTimingForTests, signInReallms } from "./reallms-login.ts";
import { ProviderError, type Delta, type ModelRequest } from "./types.ts";
import { fromMetadata, modelSees, remember, resetVisionMemory, sees } from "./vision.ts";
import { anthropicReply, deadUrl, fakeServer, openaiReply } from "./testing.ts";
import { sseEvents } from "./http.ts";
import { call } from "../../../tests/harness.ts";
import "./commands.ts";
import { appFiles } from "../core/vault.ts";
import { providerSettingsView } from "./build.ts";

/** A sign-in token shaped like REALLMS's (HS256 JWT), `length` characters long, expiring at `exp` (seconds). */
function jwt(exp: number, length = 429): string {
  const head = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9";
  const sig = "s".repeat(43);
  const body = (pad: string) => Buffer.from(JSON.stringify({ id: pad, exp })).toString("base64url");
  let pad = "";
  while (`${head}.${body(pad)}.${sig}`.length < length) pad += "x";
  const t = `${head}.${body(pad)}.${sig}`;
  return t.length === length ? t : t.slice(0, head.length + 1) + body(pad).slice(0, length - head.length - sig.length - 2) + "." + sig;
}
const inDays = (d: number) => Math.floor(Date.now() / 1000) + d * 86_400;

const env = tempHome();
afterAll(() => env.cleanup());
beforeAll(() => ensureVault());
beforeEach(() => resetMemoryKeychain());

const req = (over: Partial<ModelRequest> = {}): ModelRequest => ({
  system: { stable: "STABLE", volatile: "TAIL" },
  messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
  tools: [],
  effort: "medium",
  ...over,
});
const collect = () => {
  const deltas: Delta[] = [];
  return { deltas, on: (d: Delta) => deltas.push(d), text: () => deltas.filter((d) => d.type === "text").map((d) => (d as { text: string }).text).join("") };
};
const signal = () => new AbortController().signal;

describe("model references and presets", () => {
  it("parses provider:model and plain Anthropic ids", () => {
    expect(parseRef("claude-opus-5-5")).toMatchObject({ provider: { id: "anthropic" }, model: "claude-opus-5-5" });
    expect(parseRef("openai:gpt-5")).toMatchObject({ provider: { id: "openai" }, model: "gpt-5" });
    expect(parseRef("ollama:llama3.2:3b")).toMatchObject({ provider: { id: "ollama" }, model: "llama3.2:3b" });
    expect(parseRef("anthropic:gpt-5")).toBeUndefined();
    expect(parseRef("openai:../x")).toBeUndefined();
    expect(parseRef("gpt-5")).toBeUndefined();
    expect(savedRef(parseRef("openrouter:acme/reader")!)).toBe("openrouter:acme/reader");
    expect(savedRef(parseRef("claude-sonnet-5-5")!)).toBe("claude-sonnet-5-5");
  });

  it("checks addresses and origins", () => {
    expect(checkBase(" http://127.0.0.1:11434/v1/ ")).toBe("http://127.0.0.1:11434/v1");
    for (const bad of ["ftp://x", "http://u:p@x", "https://x/v1?a=1", "https://x#f", "not a url", ""]) expect(() => checkBase(bad)).toThrow("That isn’t an address");
    expect(origin("https://example.com:443/v1")).toBe("https://example.com");
    expect(isLoopback("http://localhost:1234")).toBe(true);
    expect(isLoopback("http://127.8.0.1")).toBe(true);
    expect(isLoopback("http://[::1]:8080")).toBe(true);
    expect(isLoopback("http://localhost.evil.com")).toBe(false);
  });

  it("refuses a key with another provider's prefix before sending it", () => {
    const openai = preset("openai")!;
    expect(keyProblem(openai, openai.base, "sk-ant-abcdefghijklmnop")).toBe(
      "That looks like a key for Anthropic, not OpenAI, so it wasn’t sent anywhere. Choose Anthropic as the provider, or paste a OpenAI key.",
    );
    expect(keyProblem(openai, openai.base, "AIzaSyTestKey123456789")).toMatch(/key for Google Gemini/);
    expect(keyProblem(openai, openai.base, "short")).toMatch(/doesn’t look like a OpenAI API key/);
    const custom = preset("custom")!;
    expect(keyProblem(custom, "https://openrouter.ai/api/v1", "sk-or-abcdefghijkl")).toBeUndefined();
    expect(keyProblem(custom, "https://my.server/v1", "sk-or-abcdefghijkl")).toMatch(/key for OpenRouter/);
    const google = preset("google")!;
    expect(google).toMatchObject({ name: "Google Gemini", base: "https://generativelanguage.googleapis.com/v1beta/openai", keyPrefix: "AIza", checkPath: "/models" });
    expect(parseRef("google:gemini-2.5-pro")).toMatchObject({ provider: { id: "google" }, model: "gemini-2.5-pro" });
  });

  it("takes sign-in tokens up to 512 characters, and REALLMS only as a live token", () => {
    const token = jwt(inDays(5));
    expect(token).toHaveLength(429);
    expect(jwtExpiry(token)).toBe(inDays(5) * 1000);
    expect(jwtExpiry("sk-not-a-token")).toBeUndefined();
    expect(jwtExpiry("eyJx.eyJ!.sig")).toBeUndefined();
    const custom = preset("custom")!;
    expect(keyProblem(custom, "https://reallms.rescloud.iu.edu/api/v1", token)).toBeUndefined();
    expect(keyProblem(custom, "https://my.server/v1", "k".repeat(512))).toBeUndefined();
    expect(keyProblem(custom, "https://my.server/v1", "k".repeat(513))).toMatch(/doesn’t look like a Your own server API key/);
    expect(keyProblem(custom, "https://my.server/v1", jwt(inDays(5), 600))).toMatch(/doesn’t look like/);
    const reallms = preset("reallms")!;
    expect(reallms).toMatchObject({ name: "IU REALLMS", base: "https://reallms.rescloud.iu.edu/api/v1", key: "required", editableBase: false, keyPrefix: "", checkPath: "/auths/" });
    expect(keyProblem(reallms, reallms.base, token)).toBeUndefined();
    expect(keyProblem(reallms, reallms.base, ` ${token} `)).toBeUndefined();
    expect(keyProblem(reallms, reallms.base, "sk-1234567890abcdef")).toMatch(/doesn’t look like a REALLMS token/);
    expect(keyProblem(reallms, reallms.base, token.replace(".", ". "))).toMatch(/doesn’t look like a REALLMS token/);
    expect(keyProblem(reallms, reallms.base, jwt(inDays(-1)))).toBe(REALLMS_EXPIRED);
    // No other provider claims a token, and REALLMS's address can't be moved by settings.
    expect(keyProblem(preset("openai")!, preset("openai")!.base, token)).toBeUndefined();
    updateSettings({ providerUrls: { reallms: "https://evil.example/v1" } });
    expect(baseUrl(readSettings(), reallms)).toBe("https://reallms.rescloud.iu.edu/api/v1");
    updateSettings({ providerUrls: {} });
    expect(parseRef("reallms:gemma-4-31B-it")).toMatchObject({ provider: { id: "reallms" }, model: "gemma-4-31B-it" });
  });

  it("binds a custom server's key to its origin and never sends it over plain http", () => {
    const custom = preset("custom")!;
    const saved = bindCustomKey("https://my.server/v1", " k-12345678 ");
    expect(JSON.parse(saved)).toEqual({ origin: "https://my.server", key: "k-12345678" });
    expect(unbindCustomKey(saved, "https://my.server/v2")).toBe("k-12345678");
    expect(() => unbindCustomKey(saved, "https://other.server/v1")).toThrow("was saved for https://my.server, and the address is now https://other.server");
    const httpSaved = bindCustomKey("http://10.0.0.2/v1", "k-12345678");
    expect(() => keyFor(custom, "http://10.0.0.2/v1", () => httpSaved)).toThrow("starts with http://");
    expect(keyFor(custom, "http://127.0.0.1:9/v1", () => bindCustomKey("http://127.0.0.1:9/v1", "k-12345678"))).toBe("k-12345678");
    expect(keyFor(preset("ollama")!, "http://127.0.0.1:11434/v1", () => { throw new Error("keychain must not be read"); })).toBeUndefined();
    expect(() => keyFor(preset("openai")!, "x", () => null)).toThrow("Add your OpenAI API key in Settings to start.");
  });

  it("never lets settings move a fixed preset's address", () => {
    updateSettings({ providerUrls: { openai: "https://evil.example/v1", ollama: "http://127.0.0.1:9999/v1" } });
    const s = readSettings();
    expect(baseUrl(s, preset("openai")!)).toBe("https://api.openai.com/v1");
    expect(baseUrl(s, preset("ollama")!)).toBe("http://127.0.0.1:9999/v1");
    updateSettings({ providerUrls: {} });
    expect(() => baseUrl(readSettings(), preset("custom")!)).toThrow("Add your server’s address in Settings › AI & Models first.");
  });

  it("picks the space's model, else the default, else asks for one", () => {
    updateSettings({ provider: "openai", providerModels: {} });
    expect(() => modelForSpace(undefined)).toThrow("Choose which OpenAI model answers, in Settings › AI & Models.");
    updateSettings({ provider: null, model: null });
    expect(modelForSpace(undefined).model).toBe("claude-opus-5-5");
  });
});

describe("model sight", () => {
  it("guesses from names and learns from lists", () => {
    expect(modelSees("anthropic", "claude-opus-5-5")).toBe("yes");
    expect(modelSees("google", "gemini-2.5-pro")).toBe("yes");
    expect(modelSees("openai", "gpt-3.5-turbo")).toBe("no");
    expect(modelSees("openai", "gpt-4o-mini")).toBe("yes");
    expect(modelSees("deepseek", "deepseek-chat")).toBe("no");
    expect(modelSees("ollama", "qwen2.5vl:7b")).toBe("yes");
    expect(modelSees("ollama", "llama3.2:3b")).toBe("unknown");
    expect(fromMetadata({ architecture: { input_modalities: ["text", "IMAGE"] } })).toBe("yes");
    expect(fromMetadata({ capabilities: ["completion"] })).toBe("no");
    expect(fromMetadata({ capabilities: [] })).toBeUndefined();
    remember("openrouter", "https://openrouter.ai/api/v1/", [{ id: "acme/reader", sees: "yes" }]);
    expect(sees("openrouter", "https://openrouter.ai/api/v1", "acme/reader")).toBe("yes");
    const file = JSON.parse(fs.readFileSync(appFiles.modelPictures(), "utf8"));
    expect(file).toEqual({ lists: { "openrouter https://openrouter.ai/api/v1": { "acme/reader": "yes" } } });
    resetVisionMemory();
    expect(sees("openrouter", "https://openrouter.ai/api/v1", "acme/reader")).toBe("yes");
  });
});

describe("server-sent events", () => {
  it("reassembles an event split inside a UTF-8 character and handles CRLF", async () => {
    const bytes = Buffer.from('data: {"t":"é—"}\r\n\r\ndata: a\ndata: b\n\n: comment\n\ndata: tail', "utf8");
    const cut = bytes.indexOf(0xc3) + 1;
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(bytes.subarray(0, cut));
        c.enqueue(bytes.subarray(cut));
        c.close();
      },
    });
    const out: string[] = [];
    for await (const e of sseEvents(stream, signal())) out.push(e);
    expect(out).toEqual(['{"t":"é—"}', "a\nb", "", "tail"]);
  });
});

describe("Anthropic", () => {
  it("knows what each Claude model takes", () => {
    expect(claudeTraits("claude-opus-5-5")).toEqual({ adaptive: true, effort: true, updates: true, fallbacks: true });
    expect(claudeTraits("claude-haiku-5-5")).toEqual({ adaptive: true, effort: true, updates: false, fallbacks: false });
    expect(claudeTraits("claude-sonnet-4-5-20250929")).toEqual({ adaptive: false, effort: false, updates: false, fallbacks: false });
    expect(claudeTraits("claude-opus-4-5")).toMatchObject({ adaptive: false, effort: true });
    expect(claudeTraits("claude-fable-5-1")).toEqual({ adaptive: true, effort: true, updates: true, fallbacks: true });
    expect(claudeTraits("claude-3-5-sonnet-latest")).toEqual({ adaptive: false, effort: false, updates: false, fallbacks: false });
  });

  it("builds a cacheable request with effort, fallbacks and between-tool notes", () => {
    const body = requestBody("claude-opus-5-5", req({ effort: "high" }));
    expect(body.system).toEqual([
      { type: "text", text: "STABLE", cache_control: { type: "ephemeral" } },
      { type: "text", text: "TAIL" },
    ]);
    expect(body.cache_control).toEqual({ type: "ephemeral" });
    expect(body.output_config).toEqual({ effort: "high" });
    expect(body.fallbacks).toBe("default");
    expect(body.thinking).toEqual({ type: "adaptive", display: "updates", block_binding: { prefix_mismatch_behavior: "drop_block" } });
    expect(body.max_tokens).toBe(64000);
    expect("tools" in body).toBe(false);
    expect(betasFor("claude-opus-5-5")).toEqual([ANTHROPIC_BETAS.fallback, ANTHROPIC_BETAS.updates, ANTHROPIC_BETAS.binding]);
    const old = requestBody("claude-sonnet-4-5", req());
    expect("thinking" in old || "output_config" in old || "fallbacks" in old).toBe(false);
    expect(betasFor("claude-sonnet-4-5")).toEqual([]);
  });

  it("keeps only what's safe to echo after a fallback", () => {
    const blocks = [
      { type: "thinking", thinking: "" },
      { type: "text", text: "a" },
      { type: "tool_use", id: "t" },
      { type: "fallback" },
      { type: "text", text: "b" },
    ];
    expect(echoSafe(blocks).map((b) => b.type)).toEqual(["text", "fallback", "text"]);
  });

  it("streams over HTTP: request shape, progress notes, split characters, tool input", async () => {
    const srv = await fakeServer([
      anthropicReply(
        [
          { type: "thinking", thinking: "Looking at your notes first." },
          { type: "text", text: "Héllo — wörld" },
          { type: "tool_use", id: "toolu_1", name: "read_file", input: { path: "a.md" } },
          { type: "tool_use", id: "toolu_2", name: "read_file", raw: '{"path": ' },
        ],
        "tool_use",
      ),
    ]);
    const p = new Anthropic("sk-ant-test-key-123456", "claude-opus-5-5", srv.url);
    const c = collect();
    const turn = await p.turn(req({ tools: [{ name: "read_file", description: "d", input_schema: { type: "object" } }] }), c.on, signal());
    await srv.close();
    const s = srv.seen[0];
    expect(s.url).toBe("/v1/messages");
    expect(s.headers["x-api-key"]).toBe("sk-ant-test-key-123456");
    expect(s.headers["anthropic-version"]).toBe("2023-06-01");
    expect(String(s.headers["anthropic-beta"]).split(",")).toContain("server-side-fallback-2026-07-01");
    expect(s.json).toMatchObject({ model: "claude-opus-5-5", stream: true, fallbacks: "default", output_config: { effort: "medium" } });
    expect(c.text()).toBe("Héllo — wörld");
    expect(c.deltas).toContainEqual({ type: "progress", text: "Looking at your notes first." });
    expect(turn.stopReason).toBe("tool_use");
    expect(turn.content[0]).toMatchObject({ type: "thinking", thinking: "Looking at your notes first.", signature: "sig" });
    expect(turn.content[2]).toEqual({ type: "tool_use", id: "toolu_1", name: "read_file", input: { path: "a.md" } });
    expect(turn.invalidInputs).toEqual([["toolu_2", '{"path": ']]);
  });

  it("maps errors without the key, retries with retry-after, refuses redirects", async () => {
    const key = "sk-ant-secret-should-not-leak";
    const srv = await fakeServer([
      { status: 401, headers: { "content-type": "application/json" }, body: JSON.stringify({ error: { type: "authentication_error", message: `bad ${key}` } }) },
      { status: 529, headers: { "retry-after": "0" }, body: "{}" },
      anthropicReply([{ type: "text", text: "ok" }]),
      { status: 429, headers: { "retry-after": "120" }, body: "{}" },
      { status: 302, headers: { location: "https://elsewhere.example" }, body: "" },
      { status: 400, body: JSON.stringify({ error: { message: "Your credit balance is too low" } }) },
    ]);
    const p = new Anthropic(key, "claude-opus-5-5", srv.url);
    const e1 = await p.turn(req(), () => {}, signal()).catch((e) => e);
    expect(e1).toBeInstanceOf(ProviderError);
    expect(e1).toMatchObject({ kind: "auth", message: "Anthropic didn’t accept your API key. Check it in Settings." });
    expect(String(e1.message)).not.toContain(key);
    const ok = await p.turn(req(), () => {}, signal());
    expect(ok.content).toEqual([{ type: "text", text: "ok" }]);
    const started = Date.now();
    const e2 = await p.turn(req(), () => {}, signal()).catch((e) => e);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(e2).toMatchObject({ kind: "rateLimit", retryAfter: 120 });
    expect(e2.message).toBe("Anthropic is limiting how fast this key can send messages. Try again in 2 minutes.");
    const e3 = await p.turn(req(), () => {}, signal()).catch((e) => e);
    expect(e3.message).toBe("Anthropic redirected the request to another address. The request was not forwarded.");
    const e4 = await p.turn(req(), () => {}, signal()).catch((e) => e);
    expect(e4.kind).toBe("billing");
    expect(srv.seen.length).toBe(6);
    expect(srv.seen.filter((s) => s.url !== "/v1/messages")).toEqual([]);
    await srv.close();
  });

  it("checks keys and lists models", async () => {
    expect((await checkKey("http://127.0.0.1:9", "not-a-key")).problem).toBe("format");
    const srv = await fakeServer([
      { status: 200, body: "{}" },
      { status: 401, body: "{}" },
      { status: 402, body: "{}" },
      { status: 429, body: "{}" },
      { status: 503, body: "{}" },
      { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ data: [{ id: "claude-x-1", display_name: "X" }, { id: "gpt-5" }] }) },
      { status: 500, body: "" },
    ]);
    const key = "sk-ant-" + "a".repeat(30);
    const results = [];
    for (let i = 0; i < 5; i++) results.push(await checkKey(srv.url, key));
    expect(results.map((r) => r.problem ?? "ok")).toEqual(["ok", "rejected", "billing", "ok", "network"]);
    expect(srv.seen[0].url).toBe("/v1/models?limit=1");
    expect(await modelsOrFallback(srv.url, key)).toEqual([{ id: "claude-x-1", name: "X" }]);
    expect((await modelsOrFallback(srv.url, key))[0].id).toBe("claude-opus-5-5");
    expect((await checkKey(await deadUrl(), key)).problem).toBe("network");
    await srv.close();
  });
});

describe("OpenAI-compatible", () => {
  const openai = preset("openai")!;

  it("converts Messages-shape history at the boundary", () => {
    const out = toMessages(
      "SYS",
      [
        { role: "user", content: [{ type: "text", text: "q" }, { type: "image", source: { type: "base64", media_type: "image/png", data: "AAA" } }] },
        { role: "assistant", content: [{ type: "thinking", thinking: "x" }, { type: "tool_use", id: "t1", name: "read_file", input: { path: "a" } }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "body", is_error: true }] },
      ],
      false,
      false,
    );
    expect(out).toEqual([
      { role: "system", content: "SYS" },
      { role: "user", content: "q\n\n[An image was attached here, but this model can’t see images.]" },
      { role: "assistant", content: null, tool_calls: [{ id: "t1", type: "function", function: { name: "read_file", arguments: '{"path":"a"}' } }] },
      { role: "tool", tool_call_id: "t1", content: "Error: body" },
    ]);
    const mistral = toMessages("S", [{ role: "assistant", content: [{ type: "tool_use", id: "toolu_long_id", name: "x", input: {} }] }], true, true);
    expect((mistral[1].tool_calls as { id: string }[])[0].id).toMatch(/^[A-Za-z0-9]{9}$/);
  });

  it("hides a leading think block", () => {
    const f = new ThinkFilter();
    expect(["  <thi", "nk>secret</th", "ink>\n\nAnswer", " here"].map((t) => f.push(t)).join("") + f.flush()).toBe("Answer here");
    const g = new ThinkFilter();
    expect(["<t", "able>"].map((t) => g.push(t)).join("") + g.flush()).toBe("<table>");
    expect(takesReasoningEffort("openai/o3-mini")).toBe(true);
    expect(takesReasoningEffort("gpt-4o")).toBe(false);
  });

  it("streams text and split tool calls with the key only in the header", async () => {
    const srv = await fakeServer([openaiReply("Hello there", [{ id: "call_1", name: "read_file", args: '{"path":"notes.md"}' }])]);
    const p = new OpenAiCompatible({ preset: openai, base: srv.url, key: "sk-proj-123456789", model: "gpt-5" });
    const c = collect();
    const turn = await p.turn(req({ effort: "high", tools: [{ name: "read_file", description: "d", input_schema: { type: "object" } }] }), c.on, signal());
    await srv.close();
    expect(srv.seen[0].url).toBe("/chat/completions");
    expect(srv.seen[0].headers.authorization).toBe("Bearer sk-proj-123456789");
    expect(srv.seen[0].text.includes("sk-proj")).toBe(false);
    expect(srv.seen[0].json.reasoning_effort).toBe("high");
    expect(srv.seen[0].json.messages[0]).toEqual({ role: "system", content: "STABLE\n\nTAIL" });
    expect(srv.seen[0].json.tools[0]).toEqual({ type: "function", function: { name: "read_file", description: "d", parameters: { type: "object" } } });
    expect(c.text()).toBe("Hello there");
    expect(turn.stopReason).toBe("tool_use");
    expect(turn.content).toEqual([
      { type: "text", text: "Hello there" },
      { type: "tool_use", id: "call_1", name: "read_file", input: { path: "notes.md" } },
    ]);
  });

  it("retries 5xx three times, retries once without images when refused, refuses redirects", async () => {
    const srv = await fakeServer([
      { status: 502, body: "bad gateway" },
      { status: 502, body: "bad gateway" },
      { status: 502, body: "bad gateway" },
      { status: 400, body: JSON.stringify({ error: { message: "This model does not support image input" } }) },
      openaiReply("seen as text"),
      { status: 307, headers: { location: "http://elsewhere" }, body: "" },
    ]);
    const p = new OpenAiCompatible({ preset: preset("groq")!, base: srv.url, key: "gsk_123456789", model: "llama-4-scout" });
    const e = await p.turn(req(), () => {}, signal()).catch((x) => x);
    expect(e.message).toBe("Groq is overloaded or having problems right now. Try again in a few minutes.");
    const withImage = req({ messages: [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "AAA" } }] }] });
    const ok = await p.turn(withImage, () => {}, signal());
    expect(ok.content).toEqual([{ type: "text", text: "seen as text" }]);
    expect(srv.seen[3].text).toContain("image_url");
    expect(srv.seen[4].text).not.toContain("image_url");
    const r = await p.turn(req(), () => {}, signal()).catch((x) => x);
    expect(r.message).toMatch(/^Groq sent Phaethon to another address/);
    await srv.close();
  });

  it("gives local servers no key and says at once when nothing is running", async () => {
    const srv = await fakeServer([openaiReply("local")]);
    const p = new OpenAiCompatible({ preset: preset("ollama")!, base: `${srv.url}/v1`, model: "llama3.2" });
    await p.turn(req(), () => {}, signal());
    expect(srv.seen[0].headers.authorization).toBeUndefined();
    await srv.close();
    const dead0 = await deadUrl();
    const dead = new OpenAiCompatible({ preset: preset("ollama")!, base: `${dead0}/v1`, model: "llama3.2" });
    const started = Date.now();
    const e = await dead.turn(req(), () => {}, signal()).catch((x) => x);
    expect(Date.now() - started).toBeLessThan(1500);
    expect(e.message).toBe(`Phaethon couldn’t reach Ollama at ${dead0}. Make sure it’s open and running, then try again.`);
  });

  it("lists models with sight from metadata, checks keys and local status", async () => {
    const srv = await fakeServer([
      { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ data: [{ id: "acme/reader", architecture: { input_modalities: ["image"] } }, { id: "acme/blind", architecture: { input_modalities: ["text"] } }] }) },
      { status: 401, body: "{}" },
      { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ data: [{ id: "text-embedding-3" }, { id: "gpt-5" }] }) },
    ]);
    const models = await listModels(preset("openrouter")!, srv.url, "sk-or-123456789");
    expect(models).toEqual([
      { id: "acme/reader", name: "acme/reader", sees: "yes" },
      { id: "acme/blind", name: "acme/blind", sees: "no" },
    ]);
    expect(sees("openrouter", srv.url, "acme/blind")).toBe("no");
    expect((await compatCheckKey(preset("openrouter")!, srv.url, "sk-or-123456789")).problem).toBe("rejected");
    expect(await listModels(openai, srv.url, "sk-123456789")).toEqual([{ id: "gpt-5", name: "gpt-5" }]);
    await srv.close();
    const dead = await deadUrl();
    const st = await status(preset("lmstudio")!, `${dead}/v1`, undefined);
    expect(st).toEqual({ running: false, models: [], message: `LM Studio isn’t running at ${dead}. Open it, then check again.` });
  });

  it("handles Google Gemini 400 invalid keys, array errors, and strips models/ prefix when listing", async () => {
    const google = preset("google")!;
    const srv = await fakeServer([
      {
        status: 400,
        headers: { "content-type": "application/json" },
        body: JSON.stringify([{ error: { code: 400, status: "INVALID_ARGUMENT", message: "API key not valid. Please pass a valid API key.", details: [{ reason: "API_KEY_INVALID" }] } }]),
      },
      {
        status: 400,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ error: { status: "INVALID_ARGUMENT", message: "API key not valid." } }),
      },
      {
        status: 200,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          data: [
            { id: "models/gemini-2.0-flash" },
            { id: "models/gemini-2.5-pro" },
            { id: "models/gemini-2.5-flash" },
            { id: "models/text-embedding-004" },
            { id: "models/imagen-3.0-generate-002" },
            { id: "models/veo-2.0-generate-001" },
            { id: "models/gemini-2.0-flash-live-001" },
            { id: "models/gemini-2.5-flash-tts" },
            { id: "models/aqa" },
            { id: "models/learnlm-2.0-flash" },
            { id: "models/bisheng-1" },
          ],
        }),
      },
    ]);
    const key = "AIzaSyTestKey1234567890";
    const check = await compatCheckKey(google, srv.url, key);
    expect(check.problem).toBe("rejected");
    const p = new OpenAiCompatible({ preset: google, base: srv.url, key, model: "gemini-2.5-pro" });
    const err = await p.turn(req(), () => {}, signal()).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.kind).toBe("auth");
    const models = await listModels(google, srv.url, key);
    expect(models).toEqual([
      { id: "gemini-2.5-flash", name: "gemini-2.5-flash", sees: "yes" },
      { id: "gemini-2.5-pro", name: "gemini-2.5-pro", sees: "yes" },
      { id: "gemini-2.0-flash", name: "gemini-2.0-flash", sees: "yes" },
    ]);
    await srv.close();
  });
});

describe("IU REALLMS", () => {
  const reallms = preset("reallms")!;
  const token = jwt(inDays(6));

  it("checks the token at /auths/, since its model list doesn't prove a key", async () => {
    const srv = await fakeServer([
      { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ id: "u", token }) },
      { status: 401, headers: { "content-type": "application/json" }, body: JSON.stringify({ detail: "Your session has expired or the token is invalid. Please sign in again." }) },
    ]);
    expect(await compatCheckKey(reallms, srv.url, token)).toEqual({ ok: true, message: "This key works." });
    expect(srv.seen[0]).toMatchObject({ method: "GET", url: "/auths/" });
    expect(srv.seen[0].headers.authorization).toBe(`Bearer ${token}`);
    const bad = await compatCheckKey(reallms, srv.url, token);
    expect(bad).toMatchObject({ ok: false, problem: "rejected" });
    expect(bad.message).toMatch(/IU REALLMS didn’t accept this sign-in\. It may have expired \(sessions last 7 days\)/);
    expect(srv.seen).toHaveLength(2);
    // A malformed or expired token is refused before anything is sent.
    expect((await compatCheckKey(reallms, srv.url, "not-a-token-at-all")).problem).toBe("format");
    expect(await compatCheckKey(reallms, srv.url, jwt(inDays(-1)))).toEqual({ ok: false, problem: "format", message: REALLMS_EXPIRED });
    expect(srv.seen).toHaveLength(2);
    await srv.close();
  });

  it("streams a reply, says an expired token expired, and lists its models leniently", async () => {
    const srv = await fakeServer([
      // vLLM behind Open WebUI: a reasoning-only chunk with null content, then the text, a usage chunk, and [DONE].
      {
        chunks: [
          { choices: [{ index: 0, delta: { role: "assistant", content: null, reasoning_content: "thinking" } }] },
          { choices: [{ index: 0, delta: { content: "OK" }, finish_reason: "stop" }] },
          { choices: [], usage: { prompt_tokens: 3, completion_tokens: 1 } },
        ]
          .map((v) => `data: ${JSON.stringify(v)}\n\n`)
          .concat("data: [DONE]\n\n"),
      },
      { status: 401, headers: { "content-type": "application/json" }, body: JSON.stringify({ detail: "Your session has expired or the token is invalid. Please sign in again." }) },
      {
        status: 200,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          data: [
            { id: "glm-5.3-flash", name: "GLM 5.3 Flash", provider: "openai" },
            { id: "gemma-4-31B-it", name: "Gemma4 31B IT", object: "model", info: { meta: {} }, openai: {}, urlIdx: 0, actions: [], filters: [], tags: [], access_grants: [] },
            { id: "qwen3.8-27b", name: "Qwen3.8 27b", provider: "openai" },
            { id: "gpt-oss-120b", name: "GPT OSS 120B", provider: "openai" },
            { id: "nomic-embed-text", name: "Nomic Embed Text", provider: "openai" },
          ],
        }),
      },
    ]);
    const c = collect();
    const p = new OpenAiCompatible({ preset: reallms, base: srv.url, key: token, model: "gemma-4-31B-it" });
    const turn = await p.turn(req(), c.on, signal());
    expect(c.text()).toBe("OK");
    expect(turn.stopReason).toBe("end_turn");
    expect(srv.seen[0].url).toBe("/chat/completions");
    const err = await p.turn(req(), () => {}, signal()).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err).toMatchObject({ kind: "auth", message: REALLMS_EXPIRED });
    const models = await listModels(reallms, srv.url, token);
    expect(models.map((m) => [m.id, m.name])).toEqual([
      ["glm-5.3-flash", "GLM 5.3 Flash"],
      ["qwen3.8-27b", "Qwen3.8 27b"],
      ["gemma-4-31B-it", "Gemma4 31B IT"],
      ["gpt-oss-120b", "GPT OSS 120B"],
    ]);
    expect(models.find((m) => m.id === "glm-5.3-flash")?.sees).toBe("yes");
    expect(models.find((m) => m.id === "qwen3.8-27b")?.sees).toBe("yes");
    expect(models.find((m) => m.id === "gemma-4-31B-it")?.sees).toBe("yes");
    expect(models.find((m) => m.id === "gpt-oss-120b")?.sees).toBe("no");
    await srv.close();
  });
});

describe("commands", () => {
  it("saves keys only to the keychain, bound and validated", async () => {
    await expect(call("api_key_set", { provider: "ollama", key: "x" })).rejects.toThrow("That provider doesn’t take a key.");
    await expect(call("api_key_set", { provider: "openai", key: "sk-ant-abcdefghijk" })).rejects.toThrow("looks like a key for Anthropic");
    await expect(call("api_key_set", { provider: "anthropic", key: "sk-or-abcdefghijk" })).rejects.toThrow("looks like a key for OpenRouter");
    await call("api_key_set", { provider: "anthropic", key: " sk-ant-abcdefghijk " });
    expect(keychainGet(providerAccount("anthropic"))).toBe("sk-ant-abcdefghijk");
    await call("settings_set_provider_url", { provider: "custom", url: "https://my.server/v1/" });
    await call("api_key_set", { provider: "custom", key: "k-12345678" });
    expect(JSON.parse(keychainGet(providerAccount("custom"))!)).toEqual({ origin: "https://my.server", key: "k-12345678" });
    await call("api_key_clear", { provider: "anthropic" });
    expect(keychainGet(providerAccount("anthropic"))).toBeNull();
    const settingsFile = fs.readFileSync(path.join(env.home, "Phaethon/default/.phaethon/settings.json"), "utf8");
    expect(settingsFile).not.toContain("k-12345678");
  });

  it("saves a REALLMS token and shows when it expires, never the token", async () => {
    const exp6 = inDays(6);
    const exp2 = inDays(2);
    const token = jwt(exp6);
    await expect(call("api_key_set", { provider: "reallms", key: jwt(inDays(-1)) })).rejects.toThrow("has expired");
    expect(keychainGet(providerAccount("reallms"))).toBeNull();
    await call("api_key_set", { provider: "reallms", key: token });
    expect(keychainGet(providerAccount("reallms"))).toBe(token);
    await call("settings_set_provider_url", { provider: "custom", url: "https://reallms.rescloud.iu.edu/api/v1" });
    await call("api_key_set", { provider: "custom", key: jwt(exp2) });
    const view = providerSettingsView();
    const of = (id: string) => view.providers.find((p) => p.id === id)!;
    expect(of("reallms")).toMatchObject({ hasKey: true, ready: true, keysUrl: "https://reallms.rescloud.iu.edu", keyExpiresAt: exp6 * 1000 });
    expect(of("custom").keyExpiresAt).toBe(exp2 * 1000);
    expect(of("openai").keyExpiresAt).toBeNull();
    expect(JSON.stringify(view)).not.toContain(token.split(".")[1]);
    await call("api_key_clear", { provider: "reallms" });
    await call("api_key_clear", { provider: "custom" });
    updateSettings({ providerUrls: {} });
  });

  it("validates settings writes", async () => {
    await expect(call("settings_set_provider", { provider: "nope" })).rejects.toThrow("That isn’t a provider Phaethon knows.");
    await expect(call("settings_set_provider_model", { provider: "openai", model: "../x" })).rejects.toThrow("It’s one word");
    await call("settings_set_provider_model", { provider: "openai", model: "gpt-5" });
    expect(readSettings().providerModels).toEqual({ openai: "gpt-5" });
    await call("settings_set_provider_model", { provider: "openai", model: null });
    expect(readSettings().providerModels).toEqual({});
    await expect(call("settings_set_provider_url", { provider: "openai", url: "https://x" })).rejects.toThrow("That provider’s address can’t be changed.");
    await expect(call("settings_set_model", { model: "gpt-5" })).rejects.toThrow("That isn’t a model Phaethon knows how to use.");
    await call("settings_set_model", { model: null });
    expect(readSettings().model).toBeNull();
    await expect(call("provider_status", { provider: "openai" })).rejects.toThrow("Only a server on this computer or your own can be checked.");
    const fallback = await call<{ id: string }[]>("models_list", {});
    expect(fallback.map((m) => m.id)).toContain("claude-opus-5-5");
  });
});

class FakeLoginHost implements Host {
  readonly available = true;
  ops: HostOp[] = [];
  /** What the window's page asks for, as `windowInspect` reports it. */
  page: SignInPage | null = null;
  localStorage = new Map<string, string | null>();
  jar: HostCookie[] = [];
  listeners = new Set<(e: HostEventBody) => void>();
  open = new Set<number>();
  next = 1;

  call<T>(op: HostOp): Promise<T> {
    this.ops.push(op);
    switch (op.op) {
      case "windowOpen": {
        const id = this.next++;
        this.open.add(id);
        return Promise.resolve(id as T);
      }
      case "windowLocalStorage":
        if (!this.open.has(op.window)) return Promise.reject(new Error("That sign-in window is closed."));
        return Promise.resolve((this.localStorage.get(`${op.origin}\0${op.key}`) ?? null) as T);
      case "windowCookies":
        if (!this.open.has(op.window)) return Promise.reject(new Error("That sign-in window is closed."));
        return Promise.resolve(this.jar.map((c) => ({ ...c })) as T);
      case "windowAutofill":
        return Promise.resolve({ filled: true, submitted: Boolean(op.submit) } as T);
      case "windowInspect":
        return Promise.resolve((this.page ? { ...this.page } : null) as T);
      case "windowClose":
        if (this.open.delete(op.window)) this.emit({ kind: "windowClosed", window: op.window });
        return Promise.resolve(null as T);
      default:
        return Promise.resolve(null as T);
    }
  }

  on(listener: (e: HostEventBody) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(e: HostEventBody): void {
    for (const l of [...this.listeners]) l(e);
  }
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitForWindow(h: FakeLoginHost): Promise<number> {
  for (let i = 0; i < 200; i++) {
    if (h.ops.some((o) => o.op === "windowOpen")) return h.next - 1;
    await pause(5);
  }
  throw new Error("no sign-in window opened");
}

describe("IU REALLMS sign-in window", () => {
  const originalHost = host();
  const prevTest = process.env.PHAETHON_TEST;
  const prevReallmsBase = process.env.PHAETHON_REALLMS_BASE_URL;

  afterEach(() => {
    setHost(originalHost);
    setReallmsLoginTimingForTests(1500, 30 * 60 * 1000);
    if (prevTest === undefined) delete process.env.PHAETHON_TEST;
    else process.env.PHAETHON_TEST = prevTest;
    if (prevReallmsBase === undefined) delete process.env.PHAETHON_REALLMS_BASE_URL;
    else process.env.PHAETHON_REALLMS_BASE_URL = prevReallmsBase;
  });

  it("captures a JWT from localStorage, verifies /auths/, saves to keychain, auto-picks the top model, and closes the window", async () => {
    const exp = inDays(6);
    const token = jwt(exp);
    const srv = await fakeServer([
      (s) =>
        s.url === "/api/v1/auths/" && s.headers.authorization === `Bearer ${token}`
          ? { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ id: "u" }) }
          : { status: 401, body: "{}" },
      (s) =>
        s.url === "/api/v1/models" && s.headers.authorization === `Bearer ${token}`
          ? {
              status: 200,
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                data: [
                  { id: "glm-5.3-flash", name: "GLM 5.3 Flash" },
                  { id: "gpt-oss-120b", name: "GPT OSS 120B" },
                ],
              }),
            }
          : { status: 401, body: "{}" },
    ]);
    process.env.PHAETHON_TEST = "1";
    process.env.PHAETHON_REALLMS_BASE_URL = `${srv.url}/api/v1`;
    const h = new FakeLoginHost();
    setHost(h);
    setReallmsLoginTimingForTests(20, 60_000);

    try {
      updateSettings({ school: null, providerModels: {} });
      const done = call<{ keyExpiresAt: number | null; defaultModel: string | null }>("reallms_sign_in", {});
      const id = await waitForWindow(h);
      expect(h.ops[0]).toMatchObject({
        op: "windowOpen",
        url: `${srv.url}/`,
        title: "Sign in to IU REALLMS",
        width: 960,
        height: 780,
        show: false,
      });
      h.localStorage.set(`${srv.url}\0token`, token);
      h.emit({ kind: "windowNavigated", window: id, url: `${srv.url}/` });

      const result = await done;
      expect(result).toEqual({ keyExpiresAt: exp * 1000, defaultModel: "glm-5.3-flash" });
      expect(keychainGet(providerAccount("reallms"))).toBe(token);
      expect(readSettings().school).toBe("iu");
      expect((readSettings().providerModels as Record<string, string>).reallms).toBe("glm-5.3-flash");
      expect(srv.seen.map((s) => s.url)).toEqual(["/api/v1/auths/", "/api/v1/models"]);
      expect(h.ops.some((o) => o.op === "windowClose" && o.window === id)).toBe(true);
    } finally {
      await srv.close();
    }
  });

  it("falls back to the token cookie when localStorage is empty", async () => {
    const exp = inDays(5);
    const token = jwt(exp);
    const srv = await fakeServer([
      { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ id: "u" }) },
    ]);
    process.env.PHAETHON_TEST = "1";
    process.env.PHAETHON_REALLMS_BASE_URL = `${srv.url}/api/v1`;
    const h = new FakeLoginHost();
    setHost(h);
    setReallmsLoginTimingForTests(20, 60_000);

    try {
      const done = signInReallms();
      const id = await waitForWindow(h);
      h.jar = [{ name: "token", value: token, domain: "127.0.0.1", path: "/", secure: false, httpOnly: true }];
      h.emit({ kind: "windowNavigated", window: id, url: `${srv.url}/` });

      const result = await done;
      expect(result).toEqual({ keyExpiresAt: exp * 1000 });
      expect(keychainGet(providerAccount("reallms"))).toBe(token);
      expect(h.ops.some((o) => o.op === "windowClose" && o.window === id)).toBe(true);
    } finally {
      await srv.close();
    }
  });

  it("ignores expired and rejected JWTs without hammering /auths/ until a valid one appears", async () => {
    const expired = jwt(inDays(-1));
    const rejected = jwt(inDays(4));
    const exp = inDays(6);
    const valid = jwt(exp);
    const srv = await fakeServer([
      (s) =>
        s.headers.authorization === `Bearer ${valid}`
          ? { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ id: "u" }) }
          : { status: 401, body: "{}" },
      (s) =>
        s.headers.authorization === `Bearer ${valid}`
          ? { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ id: "u" }) }
          : { status: 401, body: "{}" },
    ]);
    process.env.PHAETHON_TEST = "1";
    process.env.PHAETHON_REALLMS_BASE_URL = `${srv.url}/api/v1`;
    const h = new FakeLoginHost();
    setHost(h);
    setReallmsLoginTimingForTests(20, 60_000);

    try {
      const done = signInReallms();
      const id = await waitForWindow(h);
      // Expired token: skipped before calling /auths/.
      h.localStorage.set(`${srv.url}\0token`, expired);
      h.emit({ kind: "windowNavigated", window: id, url: `${srv.url}/` });
      await pause(60);
      expect(srv.seen).toHaveLength(0);

      // Rejected token: checked once, then not re-sent on subsequent polls.
      h.localStorage.set(`${srv.url}\0token`, rejected);
      await pause(90);
      expect(srv.seen).toHaveLength(1);
      expect(srv.seen[0].headers.authorization).toBe(`Bearer ${rejected}`);

      // Valid token arrives: checked once and accepted.
      h.localStorage.set(`${srv.url}\0token`, valid);
      const result = await done;
      expect(result).toEqual({ keyExpiresAt: exp * 1000 });
      expect(srv.seen).toHaveLength(2);
      expect(keychainGet(providerAccount("reallms"))).toBe(valid);
    } finally {
      await srv.close();
    }
  });

  it("autofills saved IU credentials once when redirected to idp.login.iu.edu", async () => {
    const exp = inDays(6);
    const token = jwt(exp);
    saveIuCredentials({ username: "jstudent", password: "secret-password", autoFill: true });
    const srv = await fakeServer([
      { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ id: "u" }) },
    ]);
    process.env.PHAETHON_TEST = "1";
    process.env.PHAETHON_REALLMS_BASE_URL = `${srv.url}/api/v1`;
    const h = new FakeLoginHost();
    setHost(h);
    setReallmsLoginTimingForTests(20, 60_000);

    try {
      const done = signInReallms();
      const id = await waitForWindow(h);
      h.emit({ kind: "windowNavigated", window: id, url: "https://idp.login.iu.edu/idp/profile/SAML2/Redirect/SSO" });
      await pause(70);
      // Navigate back to idp.login.iu.edu again: must not autofill a second time.
      h.emit({ kind: "windowNavigated", window: id, url: "https://idp.login.iu.edu/idp/profile/SAML2/Redirect/SSO?retry=1" });
      await pause(70);

      const autofills = h.ops.filter((o) => o.op === "windowAutofill");
      expect(autofills).toHaveLength(1);
      expect(autofills[0]).toMatchObject({
        op: "windowAutofill",
        window: id,
        username: "jstudent",
        password: "secret-password",
        submit: true,
      });

      h.localStorage.set(`${srv.url}\0token`, token);
      h.emit({ kind: "windowNavigated", window: id, url: `${srv.url}/` });
      expect(await done).toEqual({ keyExpiresAt: exp * 1000 });
    } finally {
      await srv.close();
    }
  });

  it("signs in with the saved IU login out of sight, and shows the window only when IU waits for the person", async () => {
    const exp = inDays(6);
    const token = jwt(exp);
    const srv = await fakeServer([
      { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ id: "u" }) },
      { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ id: "u" }) },
    ]);
    process.env.PHAETHON_TEST = "1";
    process.env.PHAETHON_REALLMS_BASE_URL = `${srv.url}/api/v1`;
    const FORM: SignInPage = { password: true, username: true, duo: false, frames: [] };
    const IU = "https://idp.login.iu.edu/idp/profile/SAML2/Redirect/SSO";
    const shows = (h: FakeLoginHost) => h.ops.filter((o) => o.op === "windowShow").length;
    try {
      // A saved login: filled in and sent with nothing shown, the form up a while as IU answers.
      saveIuCredentials({ username: "jstudent", password: "secret-password", autoFill: true });
      let h = new FakeLoginHost();
      setHost(h);
      setReallmsLoginTimingForTests(15, 60_000, { duoGrace: 60, formGrace: 40, stall: 300, submittedStall: 900 });
      let done = signInReallms();
      let id = await waitForWindow(h);
      h.page = FORM;
      h.emit({ kind: "windowNavigated", window: id, url: IU });
      await pause(150);
      expect(h.ops.filter((o) => o.op === "windowAutofill")).toHaveLength(1);
      expect(shows(h)).toBe(0);
      h.page = null;
      h.localStorage.set(`${srv.url}\0token`, token);
      h.emit({ kind: "windowNavigated", window: id, url: `${srv.url}/` });
      expect(await done).toEqual({ keyExpiresAt: exp * 1000 });
      expect(shows(h)).toBe(0);

      // No saved login: IU's form is shown to the person straight away.
      clearIuCredentials();
      h = new FakeLoginHost();
      setHost(h);
      done = signInReallms();
      id = await waitForWindow(h);
      h.page = FORM;
      h.emit({ kind: "windowNavigated", window: id, url: IU });
      await expect.poll(() => shows(h), { timeout: 400 }).toBe(1);
      expect(h.ops.some((o) => o.op === "windowAutofill")).toBe(false);
      h.page = null;
      h.localStorage.set(`${srv.url}\0token`, token);
      h.emit({ kind: "windowNavigated", window: id, url: `${srv.url}/` });
      expect(await done).toEqual({ keyExpiresAt: exp * 1000 });
    } finally {
      clearIuCredentials();
      await srv.close();
    }
  });

  it("throws cancelled when the sign-in window is closed", async () => {
    const h = new FakeLoginHost();
    setHost(h);
    setReallmsLoginTimingForTests(20, 60_000);

    const done = signInReallms();
    const id = await waitForWindow(h);
    h.open.delete(id);
    h.emit({ kind: "windowClosed", window: id });
    await expect(done).rejects.toThrow("cancelled");
  });
});
