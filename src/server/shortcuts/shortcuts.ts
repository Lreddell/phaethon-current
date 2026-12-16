import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SHORTCUT_INPUT_LIMIT } from "../../shared/workflows.ts";
import { readJson, writeJsonAtomic } from "../core/fsx.ts";
import { vaultStateDir } from "../core/vault.ts";
import { Refusal } from "../rpc/registry.ts";
import { isTest } from "../env.ts";
import type { Approver } from "../mcp/manager.ts";
import { trackWorkflow, workflowActive } from "../integrations/workflow-runs.ts";

/**
 * Shortcuts as a connector: anything the person has built in the Shortcuts
 * app (send an iMessage, add a calendar event, log hours) becomes a tool, but
 * only the shortcuts they allowed for a space, in
 * `<vault>/.phaethon/shortcuts.json`. Run with `/usr/bin/shortcuts`; input
 * and output go through files, never argv.
 */

export const SHORTCUTS_BIN = "/usr/bin/shortcuts";
const MAX_OUTPUT = 20_000;
const validName = (name: string) => name.length > 0 && name.length <= 200 && !/^-|[\x00-\x1f\x7f]/.test(name);

export type ShortcutsSettings = { allowed: Record<string, string[]> };

export function shortcutsFile(): string {
  return path.join(vaultStateDir(), "shortcuts.json");
}

export function readShortcutsSettings(): ShortcutsSettings {
  try {
    const o = readJson<Record<string, unknown>>(shortcutsFile(), {});
    const allowed: Record<string, string[]> = {};
    if (o.allowed && typeof o.allowed === "object") for (const [k, v] of Object.entries(o.allowed as Record<string, unknown>)) if (Array.isArray(v)) allowed[k] = v.filter((s): s is string => typeof s === "string");
    return { allowed };
  } catch {
    return { allowed: {} };
  }
}

export function setAllowedShortcuts(space: string, names: string[]): ShortcutsSettings {
  const s = readShortcutsSettings();
  s.allowed[space] = [...new Set(names.map((n) => n.trim()).filter(Boolean))].slice(0, 100);
  if (!s.allowed[space]!.length) delete s.allowed[space];
  writeJsonAtomic(shortcutsFile(), s, { newline: true });
  return s;
}

export function allowedShortcuts(space: string): string[] {
  return shortcutsAvailable() ? (readShortcutsSettings().allowed[space] ?? []).filter(validName) : [];
}

const MAX_STREAM = 1024 * 1024;
export type Runner = (args: string[], timeoutMs: number, signal?: AbortSignal) => Promise<{ code: number; out: string; err: string }>;

const run: Runner = (args, timeoutMs, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("cancelled"));
    if (process.platform !== "darwin" || !fs.existsSync(SHORTCUTS_BIN)) return reject(new Refusal("Shortcuts is only on a Mac."));
    const child = spawn(SHORTCUTS_BIN, args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    let settled = false;
    const done = (f: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(t);
      signal?.removeEventListener("abort", onAbort);
      f();
    };
    const onAbort = () =>
      done(() => {
        child.kill("SIGKILL");
        reject(new Error("cancelled"));
      });
    signal?.addEventListener("abort", onAbort, { once: true });
    const t = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout.on("data", (d) => {
      if (out.length < MAX_STREAM) out += String(d).slice(0, MAX_STREAM - out.length);
    });
    child.stderr.on("data", (d) => {
      if (err.length < MAX_STREAM) err += String(d).slice(0, MAX_STREAM - err.length);
    });
    child.on("error", (e) => done(() => reject(e)));
    child.on("close", (code) => done(() => resolve({ code: code ?? -1, out, err })));
  });

/**
 * Tests never touch this computer's Shortcuts app: PHAETHON_FAKE_SHORTCUTS
 * (comma-separated names) is the list, and running one echoes its input.
 */
const fake: Runner = async (args) => {
  if (args[0] === "list") return { code: 0, out: (process.env.PHAETHON_FAKE_SHORTCUTS ?? "").split(",").map((s) => s.trim()).filter(Boolean).join("\n"), err: "" };
  const inFile = args[args.indexOf("--input-path") + 1];
  const outFile = args[args.indexOf("--output-path") + 1];
  if (inFile && outFile) fs.writeFileSync(outFile, `ran ${args[1]}: ${fs.readFileSync(inFile, "utf8")}`);
  return { code: 0, out: "", err: "" };
};

let runner: Runner | undefined;
const current = (): Runner => runner ?? (isTest() ? fake : run);
export function shortcutsAvailable(): boolean {
  return Boolean(runner) || isTest() || (process.platform === "darwin" && fs.existsSync(SHORTCUTS_BIN));
}
export function setShortcutsRunner(r: Runner | undefined): void {
  runner = r;
}

export async function listShortcuts(signal?: AbortSignal): Promise<string[]> {
  const r = await current()(["list"], 20_000, signal);
  if (r.code !== 0) throw new Refusal("Phaethon couldn’t list shortcuts. Check the Shortcuts app and its permissions.");
  return r.out.split("\n").map((s) => s.trim()).filter(validName).sort((a, b) => a.localeCompare(b));
}

/** Runs a shortcut the space allows, once the person allows this run on its card in the conversation (`approve`). */
export async function runShortcut(space: string, name: string, input: string, approve: Approver | undefined, signal = new AbortController().signal): Promise<string> {
  if (!allowedShortcuts(space).includes(name)) throw new Refusal(`“${name}” isn’t a shortcut this space may run. The user can allow it in Settings › Automations.`);
  if (input.length > SHORTCUT_INPUT_LIMIT || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(input))
    throw new Refusal(`Use up to ${SHORTCUT_INPUT_LIMIT} characters of plain text so the entire shortcut input can be reviewed.`);
  const id = `shortcut:${createHash("sha256").update(name).digest("hex")}`;
  if (workflowActive(id)) throw new Refusal("This shortcut is already running.");
  const names = await listShortcuts(signal);
  if (names.filter((item) => item === name).length !== 1) throw new Refusal("Choose a shortcut with a unique name in the Shortcuts app.");
  if (!approve) throw new Refusal("Shortcuts run only in a conversation, where you can review each run.");
  signal.throwIfAborted();
  const answer = await approve({ server: "Shortcuts", tool: name, title: `Run the shortcut “${name}”`, input, shortcut: true });
  signal.throwIfAborted();
  // Allowing a shortcut for the space is the standing choice; each run is reviewed, so "always" counts as this once.
  if (answer === "deny") throw new Refusal("The user declined this shortcut.");
  if (!allowedShortcuts(space).includes(name)) throw new Refusal("This space no longer allows this shortcut.");
  const result = await trackWorkflow({ id, name, provider: "apple-shortcuts", space }, signal, async (attempt) => ({
    output: await performShortcut(name, input, attempt),
  }), (error) => error instanceof Refusal ? error.message : "The shortcut did not finish. Check it in the Shortcuts app.");
  if (result.error) throw new Refusal(result.error);
  return result.output || "(The shortcut ran and returned nothing.)";
}

async function performShortcut(name: string, input: string, signal: AbortSignal): Promise<string> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "phaethon-shortcut-"));
  try {
    const inFile = path.join(dir, "input.txt");
    const outFile = path.join(dir, "output.txt");
    fs.writeFileSync(inFile, input, { mode: 0o600 });
    signal.throwIfAborted();
    const r = await current()(["run", name, "--input-path", inFile, "--output-path", outFile, "--output-type", "public.plain-text"], 120_000, signal);
    if (r.code !== 0) throw new Refusal(`The shortcut “${name}” failed. Open Shortcuts to check its result.`);
    let out = "";
    try {
      const fd = fs.openSync(outFile, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
      try {
        const stat = fs.fstatSync(fd);
        if (stat.isFile()) {
          const bytes = Buffer.alloc(Math.min(stat.size, 4 * (MAX_OUTPUT + 1)));
          out = bytes.subarray(0, fs.readSync(fd, bytes)).toString("utf8");
        }
      } finally { fs.closeSync(fd); }
    } catch {
      out = r.out;
    }
    out = out.trim();
    return out.length > MAX_OUTPUT ? `${out.slice(0, MAX_OUTPUT - 16)}\n[… output cut]` : out;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
