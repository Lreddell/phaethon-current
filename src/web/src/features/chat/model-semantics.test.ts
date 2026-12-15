import { describe, expect, it } from "vitest";
import { cleanModelTitle, modelSemantics } from "./model-semantics";

describe("modelSemantics", () => {
  it("cleans IU REALLMS slugs while keeping exact model identity recognizable", () => {
    expect(cleanModelTitle("GPT OSS 120B", "gpt-oss-120b")).toBe("GPT-OSS 120B");
    expect(cleanModelTitle("Gemma4 31B IT", "gemma-4-31B-it")).toBe("Gemma 4 31B");
    expect(cleanModelTitle("Qwen3.8 27b", "qwen3.8-27b")).toBe("Qwen 3.8 27B");
    expect(cleanModelTitle("GLM 5.3 Flash", "glm-5.3-flash")).toBe("GLM 5.3 Flash");
    // Raw hyphenated IDs (before display names load) also format and classify cleanly.
    expect(cleanModelTitle("gemma-4-31B-it", "gemma-4-31B-it")).toBe("Gemma 4 31B");
    expect(cleanModelTitle("qwen-3.8-27b", "qwen-3.8-27b")).toBe("Qwen 3.8 27B");
    expect(modelSemantics({ id: "gemma-4-31B-it", name: "gemma-4-31B-it", provider: "reallms" }).badge).toBe("Balanced");
    expect(modelSemantics({ id: "qwen-3.8-27b", name: "qwen-3.8-27b", provider: "reallms" }).badge).toBe("Reasoning");
  });

  it("assigns clear semantic badges and plain-English summaries for IU REALLMS models", () => {
    const glm = modelSemantics({ id: "glm-5.3-flash", name: "GLM 5.3 Flash", provider: "reallms", rankIndex: 0, sees: "yes" });
    expect(glm.badge).toBe("Best");
    expect(glm.summary).toMatch(/all-around/i);

    const qwen = modelSemantics({ id: "qwen3.8-27b", name: "Qwen3.8 27b", provider: "reallms", rankIndex: 1, sees: "yes" });
    expect(qwen.badge).toBe("Reasoning");
    expect(qwen.summary).toMatch(/math/i);

    const gemma = modelSemantics({ id: "gemma-4-31B-it", name: "Gemma4 31B IT", provider: "reallms", rankIndex: 2, sees: "yes" });
    expect(gemma.badge).toBe("Balanced");
    expect(gemma.summary).toMatch(/screenshots|slides/i);

    const gptOss = modelSemantics({ id: "gpt-oss-120b", name: "GPT OSS 120B", provider: "reallms", rankIndex: 3, sees: "no" });
    expect(gptOss.badge).toBe("Fast");
    expect(gptOss.summary).toMatch(/text-only|quick/i);
  });

  it("assigns helpful summaries for Claude, OpenAI, and Gemini families", () => {
    expect(modelSemantics({ id: "claude-opus-5-5", name: "Claude Opus 5.5" }).badge).toBe("Best");
    expect(modelSemantics({ id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5" }).badge).toBe("Balanced");
    expect(modelSemantics({ id: "claude-haiku-5-5", name: "Claude Haiku 5.5" }).badge).toBe("Fast");
    expect(modelSemantics({ id: "gpt-5.5-mini", name: "GPT-5.5 Mini" }).badge).toBe("Fast");
    expect(modelSemantics({ id: "o5", name: "o5" }).badge).toBe("Reasoning");
    expect(modelSemantics({ id: "gemini-2.5-pro", name: "Gemini 2.5 Pro" }).badge).toBe("Best");
    // Antigravity's orchestrators coordinate agents; they're not "the best Gemini".
    expect(modelSemantics({ id: "gemini-pro-orchestrator", name: "Orchestrator (Carbon)", provider: "gemini" })).toMatchObject({ badge: null, summary: expect.stringMatching(/agents/) });
  });
});
