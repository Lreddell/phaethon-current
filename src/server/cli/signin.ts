import os from "node:os";
import { claim, release, type Run } from "../core/runs.ts";
import { CLI, cliName, INELIGIBLE_MESSAGE, isGeminiIneligible, stderrSummary, type CliId } from "./cli.ts";
import { abortion } from "./drive.ts";
import { account, antigravityLoggedIn, binary, cliCommand, codexLoggedIn, type CliCommand } from "./instances.ts";
import { spawnInGroup, stopGroup } from "./process.ts";

/**
 * Signing in through each CLI's own sign-in, with the chosen home: Phaethon
 * starts it, the CLI opens the browser itself, and Phaethon learns how it
 * went only from what the CLI says. It never reads, copies or passes on what
 * the CLI saves. A sign-in is kept as a run (`"\0sign-in:<cli>"`, or
 * `"\0sign-in:instance:<id>"` for Claude Code) so Stop and quitting reach it.
 */

export type SignInStatus = "signedIn" | "notSignedIn" | "cancelled" | "busy" | "missing";
export type SignInOutcome = { status: SignInStatus; message: string };

/** How long a sign-in may wait for the person in the browser. */
export const SIGN_IN_WAIT_MS = 15 * 60 * 1000;
const outcome = (status: SignInStatus, message: string): SignInOutcome => ({ status, message });

/** The run key of a CLI's sign-in. A space id never starts with NUL. */
export function runKey(cli: CliId): string {
  return `\0sign-in:${cli}`;
}

export function instanceRunKey(id: string): string {
  return `\0sign-in:instance:${id}`;
}

type Ended = { kind: "exited"; said: string; success: boolean } | { kind: "cancelled" } | { kind: "timedOut" } | { kind: "failed"; error: string };

/** Runs a sign-in to its end, a stop, or the wait limit. When `consent` shows up in its output, answers yes once. */
async function runSignIn(cmd: CliCommand, args: string[], run: Run, consent: string | null, extraEnv: Record<string, string> = {}, waitMs = SIGN_IN_WAIT_MS): Promise<Ended> {
  let gc;
  try {
    gc = await spawnInGroup(cmd.file, [...cmd.args, ...args], { cwd: cmd.cwd, env: { ...cmd.env, ...extraEnv }, run });
  } catch (e) {
    return { kind: "failed", error: (e as Error).message };
  }
  let said = "";
  let answered = false;
  const hear = (d: Buffer) => {
    said += d.toString("utf8");
    if (said.length > 64 * 1024) said = said.slice(-48 * 1024);
    if (consent && !answered && said.includes(consent)) {
      answered = true;
      gc.stdin?.write("y\n");
    }
  };
  gc.stdout.on("data", hear);
  gc.child.stderr?.on("data", hear);
  const pipesClosed = Promise.all([new Promise((r) => gc.stdout.once("close", r)), new Promise((r) => gc.child.stderr?.once("close", r) ?? r(null))]);
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<"timeout">((r) => (timer = setTimeout(() => r("timeout"), waitMs)));
  const done = await Promise.race([Promise.all([pipesClosed, gc.exited]).then(() => "done" as const), abortion(run.abort.signal), timedOut]);
  clearTimeout(timer);
  if (done !== "done") {
    await stopGroup(gc, run);
    return done === "abort" ? { kind: "cancelled" } : { kind: "timedOut" };
  }
  const exit = await gc.exited;
  await stopGroup(gc, run);
  return { kind: "exited", said, success: exit.code === 0 };
}

/**
 * How a Claude Code sign-in starts. `sso` asks Claude Code for its single
 * sign-on flow (`--sso`): claude.ai sends the person to their school's or
 * company's own login page, so it's the school that lets them in, to their
 * own Claude account. `email`, if given, is filled in on that page.
 */
export type ClaudeSignInOptions = { sso?: boolean; email?: string };

/** A plausible email address that can't be read as a flag; anything else is refused. */
export function signInEmail(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const email = String(value).trim();
  if (email.length > 254 || !/^[^\s@-][^\s@]*@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("That doesn’t look like an email address.");
  return email;
}

export function claudeLoginArgs(opts: ClaudeSignInOptions = {}): string[] {
  return ["auth", "login", ...(opts.sso ? ["--sso"] : []), ...(opts.email ? ["--email", opts.email] : [])];
}

/** Claude Code's own browser sign-in (`claude auth login`) with the instance's config folder. */
export async function claudeSignIn(dir: string | null, instance: string, opts: ClaudeSignInOptions = {}): Promise<SignInOutcome> {
  const bin = binary("claude", dir);
  if (!bin) return outcome("missing", CLI.claude.missing);
  const run = claim(instanceRunKey(instance));
  if (!run) return outcome("busy", "Sign-in is already running.");
  try {
    const ended = await runSignIn(cliCommand("claude", bin, os.tmpdir(), dir), claudeLoginArgs(opts), run, null);
    switch (ended.kind) {
      case "cancelled":
        return outcome("cancelled", "Sign-in stopped.");
      case "timedOut":
        return outcome("notSignedIn", "Sign-in timed out.");
      case "failed":
        return outcome("notSignedIn", `Claude Code couldn’t start: ${ended.error}`);
      case "exited":
        if (!ended.success) return outcome("notSignedIn", "Claude Code did not finish signing in.");
        return (await account("claude", dir)).loggedIn === true ? outcome("signedIn", "Signed in to Claude Code.") : outcome("notSignedIn", "Claude Code did not finish signing in.");
    }
  } finally {
    release(run);
  }
}

/** Signs in to `cli` with `home` as its home, waiting for the person to finish in the browser (or a stop). */
export async function signIn(cli: CliId, home: string): Promise<SignInOutcome> {
  if (!CLI[cli].ownHome) return claudeSignIn(home, "claude");
  const bin = binary(cli, home);
  if (!bin) return outcome("missing", CLI[cli].missing);
  const run = claim(runKey(cli));
  if (!run) return outcome("busy", `Phaethon is already waiting for you to sign in to ${cliName(cli)}.`);
  try {
    return cli === "codex" ? await codexSignIn(bin, home, run) : await geminiSignIn(bin, home, run);
  } finally {
    release(run);
  }
}

function codexNotFinished(said: string): SignInOutcome {
  const why = stderrSummary(said);
  return outcome("notSignedIn", why ? `Codex didn’t finish signing in: ${why}` : "Codex didn’t finish signing in. Try again.");
}

async function codexSignIn(bin: string, home: string, run: Run): Promise<SignInOutcome> {
  const ended = await runSignIn(cliCommand("codex", bin, os.tmpdir(), home), ["login"], run, null);
  switch (ended.kind) {
    case "cancelled":
      return outcome("cancelled", "Signing in to Codex was stopped.");
    case "failed":
      return outcome("notSignedIn", `Codex couldn’t start: ${ended.error}`);
    case "timedOut":
      return outcome("notSignedIn", "Codex waited too long for you to sign in. Try again.");
    case "exited":
      if (!ended.success) return codexNotFinished(ended.said);
      // Only Codex's own status says whether it worked.
      return (await codexLoggedIn(bin, home)) === true ? outcome("signedIn", "Signed in to Codex for this Phaethon folder.") : codexNotFinished(ended.said);
  }
}

/** What Antigravity's words at the end of a sign-in that didn't finish mean. */
export function geminiOutcome(said: string): SignInOutcome {
  const clean = said.replace(/\u001b\[[0-9;]*m/g, "");
  if (isGeminiIneligible(clean)) return outcome("notSignedIn", INELIGIBLE_MESSAGE);
  const line = clean
    .split(/\r?\n/)
    .map((l) => l.trim())
    .reverse()
    .find((l) => l.startsWith("Error:"));
  const why = (line ?? stderrSummary(clean)).replace(/^Error:\s*/, "").trim();
  // The sign-in address is for the browser, never repeated in a message.
  if (!why || /https?:\/\//.test(why)) return outcome("notSignedIn", "Antigravity didn’t finish signing in. Try again.");
  return outcome("notSignedIn", `Antigravity didn’t finish signing in: ${why}`);
}

/**
 * Antigravity's own Google sign-in (`agy login`): it opens the browser and
 * waits for Google to send the person back. The sign-in belongs to the person's
 * account on this computer, as when they run `agy login` themselves; only
 * `agy login --status` says whether it worked.
 */
async function geminiSignIn(bin: string, home: string, run: Run): Promise<SignInOutcome> {
  if ((await antigravityLoggedIn(bin, home)).loggedIn === true) return outcome("signedIn", "Signed in to Antigravity.");
  const ended = await runSignIn(cliCommand("gemini", bin, os.tmpdir(), home), ["login"], run, null);
  switch (ended.kind) {
    case "cancelled":
      return outcome("cancelled", "Signing in to Antigravity was stopped.");
    case "failed":
      return outcome("notSignedIn", `Antigravity couldn’t start: ${ended.error}`);
    case "timedOut":
      return outcome("notSignedIn", "Antigravity waited too long for you to sign in. Try again.");
    case "exited":
      if ((await antigravityLoggedIn(bin, home)).loggedIn === true) return outcome("signedIn", "Signed in to Antigravity.");
      return geminiOutcome(ended.said);
  }
}
