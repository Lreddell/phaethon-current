import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { call, tempHome } from "../../../tests/harness.ts";
import { ensureVault } from "../core/vault.ts";
import { preset } from "../providers/presets.ts";
import "../settings/commands.ts";
import { readSettings, setSetting } from "../settings/settings.ts";
import { resetTitleModels, smallest, smallTier, titlePick } from "./title-model.ts";

const env = tempHome("phaethon-title-model-");
afterAll(() => env.cleanup());
beforeAll(() => ensureVault());
beforeEach(() => {
  resetTitleModels();
  setSetting("titleModel", undefined);
});

const ids = (...names: string[]) => names.map((id) => ({ id }));

describe("which model is small", () => {
  it("goes by the family word in the name, not by a substring", () => {
    expect(smallTier("claude-haiku-5-5")).toBe(1);
    expect(smallTier("gpt-5.5-mini")).toBe(1);
    expect(smallTier("gpt-5.5-nano")).toBe(0);
    expect(smallTier("gemini-3.5-flash")).toBe(1);
    expect(smallTier("gemini-3.5-flash-lite")).toBe(0);
    // "gemini" holds "mini"; a large model is not small for it.
    expect(smallTier("gemini-3.5-pro")).toBeNull();
    expect(smallTier("claude-opus-5-5")).toBeNull();
    expect(smallTier("gpt-5.5")).toBeNull();
    // A family whose "Flash" is its largest, and models that aren't for chat.
    expect(smallTier("glm-5.3-flash")).toBeNull();
    expect(smallTier("text-embedding-3-small")).toBeNull();
  });

  it("picks the smallest tier, then its newest released version", () => {
    expect(smallest(ids("claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-haiku-4-5"))?.id).toBe("claude-haiku-5-5");
    expect(smallest(ids("gpt-4.1-nano", "gpt-5.5", "gpt-5.5-mini", "gpt-5.5-nano", "o4-mini"))?.id).toBe("gpt-5.5-nano");
    expect(smallest(ids("gemini-3.5-flash-preview", "gemini-3.5-flash", "gemini-3.5-pro"))?.id).toBe("gemini-3.5-flash");
    expect(smallest(ids("gpt-5.5", "claude-opus-5-5"))).toBeUndefined();
  });
});

describe("the model that writes titles", () => {
  const lists = {
    provider: async (p: { id: string }) =>
      p.id === "anthropic" ? ids("claude-opus-5-5", "claude-haiku-5-5") : p.id === "openai" ? ids("gpt-5.5", "gpt-5.5-mini") : p.id === "openrouter" ? ids("openai/gpt-5.5", "openai/gpt-5.5-mini", "google/gemini-3.5-flash-lite") : ids("big-model"),
    cli: async (cli: string) => (cli === "codex" ? [{ id: "gpt-5.5-codex", reasoningEfforts: ["low", "high"] }, { id: "gpt-5.5-codex-mini", reasoningEfforts: ["medium", "low", "minimal"] }] : [{ id: "only-model", reasoningEfforts: ["high", "low"] }]),
  };

  it("is never the conversation's large model when its provider has a smaller one", async () => {
    // Claude Code: its small model by alias, no list needed.
    expect(await titlePick("school", { backend: "claude-cli", model: "opus", effort: "max" }, lists)).toEqual({ backend: "claude-cli", model: "haiku", effort: null });
    // Codex: the smallest it lists, at that model's lowest effort.
    expect(await titlePick("school", { backend: "codex-cli", model: "gpt-5.5-codex", effort: "high" }, lists)).toEqual({ backend: "codex-cli", model: "gpt-5.5-codex-mini", effort: "minimal" });
    // API providers: the same provider's small model.
    expect(await titlePick("school", { backend: "phaethon", model: "claude-opus-5-5", effort: "high" }, lists)).toEqual({ backend: "phaethon", model: "claude-haiku-5-5", effort: "low" });
    expect(await titlePick("school", { backend: "phaethon", model: "openai:gpt-5.5", effort: "high" }, lists)).toEqual({ backend: "phaethon", model: "openai:gpt-5.5-mini", effort: "low" });
  });

  it("stays with the conversation's vendor on a router that lists everyone's models", async () => {
    if (!preset("openrouter")) return;
    expect((await titlePick("school", { backend: "phaethon", model: "openrouter:openai/gpt-5.5", effort: null }, lists)).model).toBe("openrouter:openai/gpt-5.5-mini");
  });

  it("is the conversation's own model at its lowest effort only when nothing smaller is listed", async () => {
    expect(await titlePick("school", { backend: "gemini-cli", model: "only-model", effort: "high" }, lists)).toEqual({ backend: "gemini-cli", model: "only-model", effort: "low" });
    // A list that can't be read doesn't stop a title.
    const broken = { cli: async () => Promise.reject(new Error("offline")), provider: async () => Promise.reject(new Error("offline")) };
    resetTitleModels();
    expect(await titlePick("school", { backend: "phaethon", model: "openai:gpt-5.5", effort: "high" }, broken)).toEqual({ backend: "phaethon", model: "openai:gpt-5.5", effort: "low" });
  });

  it("is the one chosen in settings when there is one, whatever answers the conversation", async () => {
    await call("settings_set_title_model", { pick: { backend: "phaethon", model: "openai:gpt-5.5-mini", effort: "high" } });
    // Only the model is kept; titles are written at low effort.
    expect(readSettings().titleModel).toEqual({ backend: "phaethon", model: "openai:gpt-5.5-mini", effort: null });
    expect((await call<{ titleModel: unknown }>("settings_get")).titleModel).toEqual({ backend: "phaethon", model: "openai:gpt-5.5-mini", effort: null });
    expect(await titlePick("school", { backend: "claude-cli", model: "opus", effort: null }, lists)).toEqual({ backend: "phaethon", model: "openai:gpt-5.5-mini", effort: "low" });
    await expect(call("settings_set_title_model", { pick: { backend: "nope", model: "x" } })).rejects.toThrow();
    await call("settings_set_title_model", { pick: null });
    expect(readSettings().titleModel).toBeUndefined();
    expect((await titlePick("school", { backend: "claude-cli", model: "opus", effort: null }, lists)).model).toBe("haiku");
  });
});
