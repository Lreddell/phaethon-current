import { Refusal } from "../rpc/registry.ts";
import { log } from "../log.ts";
import { onStop } from "../lifecycle.ts";
import { reportGroups } from "../host.ts";
import { killWindowsChild } from "./windows-jobs.ts";

/**
 * At most one running thing per key: a reply in a conversation
 * (`turnKey(space, thread)`), a sign-in (`"\0sign-in:<cli>"`), a
 * conversation clear (its turn key too). Different conversations, even in the
 * same space, run at the same time. A run can be cancelled, and every child
 * process group it started is killed when the core stops.
 */

export const BUSY = "Phaethon is still replying in this conversation. Stop the reply or wait for it to finish, then try again.";
export const SPACE_BUSY = "Phaethon is still replying in this space. Stop the replies or wait for them to finish, then try again.";

/** The run key of a reply in conversation `thread` of `space`. */
export function turnKey(space: string, thread: string): string {
  return `${space}\0${thread}`;
}

/** How many replies are being written right now, in every space. */
export function runCount(): number {
  let n = 0;
  for (const key of runs.keys()) if (!key.startsWith("\0")) n++;
  return n;
}

/** The conversations of `space` replying right now. */
export function runningIn(space: string): string[] {
  const prefix = `${space}\0`;
  const out: string[] = [];
  for (const key of runs.keys()) if (key.startsWith(prefix)) out.push(key.slice(prefix.length));
  return out;
}

/** Whether anything replies in `space` (any of its conversations). */
export function isSpaceBusy(space: string): boolean {
  return runs.has(space) || runningIn(space).length > 0;
}

export type Run = {
  key: string;
  abort: AbortController;
  /** Process group ids (= leader pids) this run started. */
  groups: Set<number>;
};

const runs = new Map<string, Run>();
const countListeners = new Set<() => void>();

/** A conversation can start after the renderer has already reported its queue. */
export function onRunCountChange(listener: () => void): () => void {
  countListeners.add(listener);
  return () => countListeners.delete(listener);
}

function countChanged(key: string): void {
  if (key.startsWith("\0")) return;
  for (const listener of [...countListeners]) {
    try {
      listener();
    } catch {
      // Never let a listener break run claim/release accounting.
    }
  }
}

function report(): void {
  const all: number[] = [];
  for (const run of runs.values()) all.push(...run.groups);
  reportGroups(all);
}

/** A set of process groups that tells the desktop shell whenever it changes. */
class GroupSet extends Set<number> {
  override add(pgid: number): this {
    super.add(pgid);
    report();
    return this;
  }
  override delete(pgid: number): boolean {
    const had = super.delete(pgid);
    if (had) report();
    return had;
  }
}

/** Claims `key`, or returns undefined when something already runs there. */
export function claim(key: string): Run | undefined {
  if (runs.has(key)) return undefined;
  const run: Run = { key, abort: new AbortController(), groups: new GroupSet() };
  runs.set(key, run);
  countChanged(key);
  return run;
}

export function release(run: Run): void {
  if (runs.get(run.key) === run) {
    runs.delete(run.key);
    countChanged(run.key);
    if (run.groups.size) report();
  }
}

export function isRunning(key: string): boolean {
  return runs.has(key);
}

export function current(key: string): Run | undefined {
  return runs.get(key);
}

/** Asks the run at `key` to stop. False when nothing runs there. */
export function cancel(key: string): boolean {
  const run = runs.get(key);
  if (!run) return false;
  run.abort.abort();
  return true;
}

/** Runs `f` with `key` claimed, refusing with BUSY if it's taken; always releases. */
export async function whileIdle<T>(key: string, f: (run: Run) => Promise<T> | T): Promise<T> {
  const run = claim(key);
  if (!run) throw new Refusal(BUSY);
  try {
    return await f(run);
  } finally {
    release(run);
  }
}

/** SIGKILL to a whole process group; ignores groups that are already gone. */
export function killGroup(pgid: number, signal: NodeJS.Signals = "SIGKILL"): void {
  try {
    if (process.platform === "win32") {
      if (!killWindowsChild(pgid)) process.kill(pgid, signal);
    }
    else process.kill(-pgid, signal);
  } catch {
    // Already exited.
  }
}

export function killAll(): void {
  for (const run of runs.values()) {
    run.abort.abort();
    for (const pgid of run.groups) killGroup(pgid);
  }
}

onStop("kill child process groups", () => {
  if (runs.size) log.info("killing running children", { runs: runs.size });
  killAll();
});
