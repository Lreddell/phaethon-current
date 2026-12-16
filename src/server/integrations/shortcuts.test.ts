import fs from "node:fs";
import path from "node:path";
import { afterAll, expect, it, vi } from "vitest";
import { tempHome } from "../../../tests/harness.ts";
import type { ApprovalAnswer, Approver } from "../mcp/manager.ts";
import { ensureVault } from "../core/vault.ts";
import { runShortcut, setAllowedShortcuts, setShortcutsRunner, type Runner } from "../shortcuts/shortcuts.ts";
import { workflowState } from "./workflow-runs.ts";

const env = tempHome();
afterAll(env.cleanup);

it("keeps the space's allowed shortcuts and runs one only after its card is allowed", async () => {
  ensureVault();
  setAllowedShortcuts("school", ["Write a fixture"]);
  let answer: ApprovalAnswer = "deny";
  const approve = vi.fn<Approver>(async () => answer);
  const shortcut = vi.fn<Runner>(async (args) => {
    if (args[0] === "list") return { code: 0, out: "Write a fixture\n", err: "" };
    const input = fs.readFileSync(args[args.indexOf("--input-path") + 1]!, "utf8");
    expect(input).toBe("Only the reviewed input");
    fs.writeFileSync(args[args.indexOf("--output-path") + 1]!, "Fixture completed");
    return { code: 0, out: "", err: "" };
  });
  setShortcutsRunner(shortcut);
  try {
    await expect(runShortcut("home", "Write a fixture", "Only the reviewed input", approve)).rejects.toThrow("this space may run");
    expect(approve).not.toHaveBeenCalled();
    await expect(runShortcut("school", "Write a fixture", "Only the reviewed input", undefined)).rejects.toThrow("only in a conversation");
    await expect(runShortcut("school", "Write a fixture", "Only the reviewed input", approve)).rejects.toThrow("declined");
    expect(shortcut.mock.calls.map(([args]) => args[0])).toEqual(["list", "list"]);
    expect(approve).toHaveBeenLastCalledWith({ server: "Shortcuts", tool: "Write a fixture", title: "Run the shortcut “Write a fixture”", input: "Only the reviewed input", shortcut: true });
    answer = "once";
    await expect(runShortcut("school", "Write a fixture", "Only the reviewed input", approve)).resolves.toBe("Fixture completed");
    expect(workflowState().runs).toMatchObject([{ provider: "apple-shortcuts", status: "completed", space: "school", name: "Write a fixture" }]);
    const audit = fs.readFileSync(path.join(env.appData, "local-workflows.json"), "utf8");
    expect(audit).not.toContain("Only the reviewed input");
    expect(audit).not.toContain("Fixture completed");
  } finally {
    setShortcutsRunner(undefined);
  }
});
