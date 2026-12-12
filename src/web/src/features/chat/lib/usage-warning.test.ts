import { describe, expect, it } from "vitest";
import { cliOfBackend, resetMs, resetText, switchTarget, usageWarning, warningKey, warningLine, windowName } from "./usage-warning.ts";

const NOW = new Date(2026, 11, 12, 13, 0, 0).getTime();
const HOUR = 3_600_000;
const win = (label: string, usedPercent: number, resetsAt: string | number | null = NOW + 2 * HOUR) => ({ label, usedPercent, resetsAt });

describe("usageWarning", () => {
  it("is quiet under 80%", () => {
    expect(usageWarning([win("5 hours", 79.9), win("7 days", 12)], NOW)).toBeNull();
    expect(usageWarning([], NOW)).toBeNull();
  });

  it("warns from 80% and turns critical at 95%", () => {
    expect(usageWarning([win("5 hours", 80)], NOW)).toMatchObject({ level: "near", percent: 80, label: "5 hours" });
    expect(usageWarning([win("5 hours", 94.9)], NOW)).toMatchObject({ level: "near", percent: 94 });
    expect(usageWarning([win("5 hours", 95)], NOW)).toMatchObject({ level: "critical", percent: 95 });
    expect(usageWarning([win("5 hours", 140)], NOW)).toMatchObject({ level: "critical", percent: 100 });
  });

  it("picks the fullest window, and the longer wait between equals", () => {
    expect(usageWarning([win("5 hours", 85), win("7 days", 97), win("Sonnet · 7 days", 20)], NOW)).toMatchObject({ label: "7 days", level: "critical" });
    expect(usageWarning([win("5 hours", 90, NOW + HOUR), win("7 days", 90, NOW + 50 * HOUR)], NOW)).toMatchObject({ label: "7 days" });
  });

  it("ignores a window that has started over since it was read", () => {
    expect(usageWarning([win("5 hours", 99, NOW - 1000)], NOW)).toBeNull();
    expect(usageWarning([win("5 hours", 99, NOW - 1000), win("7 days", 83)], NOW)).toMatchObject({ label: "7 days", level: "near" });
  });

  it("still warns when the CLI gives no reset time", () => {
    expect(usageWarning([win("Session", 96, null)], NOW)).toMatchObject({ level: "critical", resetsAt: null });
  });
});

describe("resets", () => {
  it("reads seconds, milliseconds and ISO times", () => {
    expect(resetMs(1_765_600_000)).toBe(1_765_600_000_000);
    expect(resetMs(1_765_600_000_000)).toBe(1_765_600_000_000);
    expect(resetMs("2026-12-13T02:42:58Z")).toBe(Date.parse("2026-12-13T02:42:58Z"));
    expect(resetMs("soon")).toBeNull();
    expect(resetMs(null)).toBeNull();
  });

  it("says a reset the way a person would", () => {
    expect(resetText(NOW + 30_000, NOW, "en-US")).toBe("in a minute");
    expect(resetText(NOW + 40 * 60_000, NOW, "en-US")).toBe("in 40 min");
    expect(resetText(NOW + 2 * HOUR + 40 * 60_000, NOW, "en-US")).toBe("at 3:40 PM");
    expect(resetText(new Date(2026, 11, 15, 9, 0).getTime(), NOW, "en-US")).toBe("Tuesday at 9:00 AM");
    expect(resetText(new Date(2027, 0, 2, 9, 0).getTime(), NOW, "en-US")).toBe("on Jan 2");
    expect(resetText(null, NOW)).toBeNull();
  });

  it("names a window as a kind of limit", () => {
    expect(windowName("5 hours")).toBe("5-hour");
    expect(windowName("7 days")).toBe("weekly");
    expect(windowName("Weekly")).toBe("weekly");
    expect(windowName("Session")).toBe("session");
    expect(windowName("Sonnet · 7 days")).toBe("weekly Sonnet");
    expect(windowName("Gemini Models · 5 hours")).toBe("5-hour Gemini Models");
    expect(windowName("Monthly credit limit")).toBe("monthly credit");
  });
});

describe("warningLine", () => {
  it("says how full, which limit and when it resets", () => {
    const at = NOW + 2 * HOUR + 40 * 60_000;
    expect(warningLine("Claude", { level: "near", percent: 82, label: "5 hours", resetsAt: at }, NOW, "en-US")).toBe("Claude has used 82% of its 5-hour limit · resets at 3:40 PM");
    expect(warningLine("Claude", { level: "critical", percent: 96, label: "7 days", resetsAt: at }, NOW, "en-US")).toBe("Claude has almost reached its weekly limit (96%) · resets at 3:40 PM");
    expect(warningLine("ChatGPT", { level: "critical", percent: 100, label: "Session", resetsAt: null }, NOW, "en-US")).toBe("ChatGPT has reached its session limit");
  });

  it("is a new warning once the window or its level changes", () => {
    const a = warningKey("claude-cli", { level: "near", percent: 82, label: "5 hours", resetsAt: 1 });
    expect(warningKey("claude-cli", { level: "near", percent: 90, label: "5 hours", resetsAt: 1 })).toBe(a);
    expect(warningKey("claude-cli", { level: "critical", percent: 96, label: "5 hours", resetsAt: 1 })).not.toBe(a);
    expect(warningKey("claude-cli", { level: "near", percent: 82, label: "5 hours", resetsAt: 2 })).not.toBe(a);
  });
});

describe("switching", () => {
  const group = (id: string, backend: "phaethon" | "claude-cli" | "codex-cli" | "gemini-cli", ready: boolean, models: (string | null)[] = []) => ({ id, name: id, backend, ready, models: models.map((model) => ({ model })) });

  it("only coding agents have plan windows", () => {
    expect(cliOfBackend("claude-cli")).toBe("claude");
    expect(cliOfBackend("codex-cli")).toBe("codex");
    expect(cliOfBackend("gemini-cli")).toBe("gemini");
    expect(cliOfBackend("phaethon")).toBeNull();
    expect(cliOfBackend(undefined)).toBeNull();
  });

  it("offers the first other assistant that can answer now", () => {
    const groups = [group("claude-cli", "claude-cli", true), group("openai", "phaethon", false, ["openai:gpt"]), group("codex-cli", "codex-cli", true)];
    expect(switchTarget(groups, "claude-cli")).toEqual({ name: "codex-cli", pick: { backend: "codex-cli", model: null, effort: null } });
  });

  it("switches to a provider's chosen model, and skips one without", () => {
    const groups = [group("claude-cli", "claude-cli", true), group("groq", "phaethon", true), group("anthropic", "phaethon", true, ["anthropic:claude-opus-5-5"])];
    expect(switchTarget(groups, "claude-cli")).toEqual({ name: "anthropic", pick: { backend: "phaethon", model: "anthropic:claude-opus-5-5", effort: null } });
  });

  it("offers nothing when nothing else is ready", () => {
    expect(switchTarget([group("claude-cli", "claude-cli", true), group("codex-cli", "codex-cli", false)], "claude-cli")).toBeNull();
  });
});
