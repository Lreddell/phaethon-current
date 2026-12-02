import fs from "node:fs";
import path from "node:path";
import { afterAll, expect, it, vi } from "vitest";
import { tempHome } from "../../../tests/harness.ts";
import type { HostOp } from "../../shared/host.ts";
import { host, setHost } from "../host.ts";
import { ensureVault } from "../core/vault.ts";
import { runShortcut, setAllowedShortcuts, setShortcutsRunner, type Runner } from "../shortcuts/shortcuts.ts";
import { workflowState } from "./workflow-runs.ts";

const env = tempHome();
afterAll(env.cleanup);

it("preserves Space grants and requires a reviewed run before launching the Shortcut adapter", async () => {
  ensureVault();
  setAllowedShortcuts("school", ["Write a fixture"]);
  const original = host();
  let approve = false;
  const confirm = vi.fn<(op: HostOp) => boolean>(() => approve);
  setHost({ available: true, call: async <T,>(op: HostOp) => confirm(op) as T, on: () => () => {} });
  const shortcut = vi.fn<Runner>(async (args) => {
    if (args[0] === "list") return { code: 0, out: "Write a fixture\n", err: "" };
    const input = fs.readFileSync(args[args.indexOf("--input-path") + 1]!, "utf8");
    expect(input).toBe("Only the reviewed input");
    fs.writeFileSync(args[args.indexOf("--output-path") + 1]!, "Fixture completed");
    return { code: 0, out: "", err: "" };
  });
  setShortcutsRunner(shortcut);
  try {
    await expect(runShortcut("home", "Write a fixture", "Only the reviewed input")).rejects.toThrow("this space may run");
    expect(confirm).not.toHaveBeenCalled();
    await expect(runShortcut("school", "Write a fixture", "Only the reviewed input")).rejects.toThrow("declined");
    expect(shortcut.mock.calls.map(([args]) => args[0])).toEqual(["list"]);
    approve = true;
    await expect(runShortcut("school", "Write a fixture", "Only the reviewed input")).resolves.toBe("Fixture completed");
    expect(confirm).toHaveBeenLastCalledWith({ op: "confirmShortcut", space: "school", name: "Write a fixture", input: "Only the reviewed input" });
    expect(workflowState().runs).toMatchObject([{ provider: "apple-shortcuts", status: "completed", space: "school", name: "Write a fixture" }]);
    const audit = fs.readFileSync(path.join(env.appData, "local-workflows.json"), "utf8");
    expect(audit).not.toContain("Only the reviewed input");
    expect(audit).not.toContain("Fixture completed");
  } finally {
    setShortcutsRunner(undefined);
    setHost(original);
  }
});
