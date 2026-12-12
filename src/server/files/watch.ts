import fs from "node:fs";
import path from "node:path";
import { messageOf } from "../rpc/registry.ts";
import { resolveLoosely } from "./find.ts";
import { locate } from "./viewer.ts";

/**
 * Watching the files open in the viewer, so a tab shows what is on disk the
 * moment an agent (Phaethon's own, or a CLI with full access) or anything else
 * changes it. Only a path the viewer may open is watched: each one goes
 * through the viewer's own walls (`locate`) when it is added and again on
 * every check, so a link swapped to point outside reads as gone and says
 * nothing about what it points at. An event names the file and whether it
 * changed or went; the viewer then reads it again through `file_view`.
 *
 * A file's folder is watched rather than the file, so a save that replaces
 * the file (write a copy, rename it over) is seen; a slow poll covers a
 * folder that can't be watched and one that was itself replaced.
 */

export type WatchedFile = { space: string; path: string };
export type WatchEvent = WatchedFile & { kind: "changed" | "deleted" };

/** The most files one window watches. */
export const MAX_WATCHED = 48;
const DEBOUNCE_MS = 60;
const POLL_MS = 2000;

type Entry = WatchedFile & {
  root: string;
  /** The path as the space knows it (a reply may have written it differently). */
  shown: string;
  real: string | null;
  /** The folder watched for it: the file's own, kept while the file is gone so its return is seen. */
  dir: string | null;
  /** What was last seen there; null when the file wasn't there. */
  sig: string | null;
  timer?: NodeJS.Timeout;
};

type DirWatch = { watcher: fs.FSWatcher; entries: Set<Entry> };

export type Watcher = {
  /** Watches exactly `files`; returns the ones that were refused (a wall, or one past the limit). */
  set(files: WatchedFile[]): WatchedFile[];
  /** Looks at every watched file now. */
  check(): void;
  size(): number;
  close(): void;
};

/** The viewer's refusal for a file inside the walls that just isn't there (open.ts › target). */
const GONE = /isn’t in this space any more|isn’t there any more/;

const keyOf = (f: WatchedFile) => `${f.space}\n${f.path}`;

function signature(real: string): string | null {
  try {
    const st = fs.statSync(real);
    return st.isFile() ? `${st.ino}:${st.size}:${st.mtimeMs}` : null;
  } catch {
    return null;
  }
}

export function createWatcher(
  send: (e: WatchEvent) => void,
  rootOf: (space: string) => string,
  opts: { debounceMs?: number; pollMs?: number; max?: number } = {},
): Watcher {
  const debounce = opts.debounceMs ?? DEBOUNCE_MS;
  const max = opts.max ?? MAX_WATCHED;
  const entries = new Map<string, Entry>();
  const dirs = new Map<string, DirWatch>();
  let poll: NodeJS.Timeout | undefined;
  let closed = false;

  /** The file behind an entry right now, after the walls; null when it isn't there or may no longer be seen. */
  const resolve = (e: Entry): string | null => {
    try {
      return locate(e.space, e.root, e.shown).real;
    } catch {
      return null;
    }
  };

  const unwatchDir = (e: Entry) => {
    const w = e.dir ? dirs.get(e.dir) : undefined;
    e.dir = null;
    if (!w) return;
    w.entries.delete(e);
    if (!w.entries.size) {
      w.watcher.close();
      for (const [dir, x] of dirs) if (x === w) dirs.delete(dir);
    }
  };

  const watchDir = (e: Entry, dir: string) => {
    let w = dirs.get(dir);
    if (!w) {
      try {
        const watcher = fs.watch(dir, { persistent: false }, (_event, name) => {
          const mine = dirs.get(dir);
          if (!mine || mine.watcher !== watcher) return;
          for (const x of mine.entries) if (!name || path.basename(x.real ?? x.shown) === String(name)) schedule(x);
        });
        // The folder went, or can't be watched any more: the poll takes over until it is back.
        watcher.on("error", () => {
          watcher.close();
          const mine = dirs.get(dir);
          if (mine?.watcher !== watcher) return;
          for (const x of mine.entries) x.dir = null;
          dirs.delete(dir);
        });
        w = { watcher, entries: new Set() };
        dirs.set(dir, w);
      } catch {
        return;
      }
    }
    w.entries.add(e);
    e.dir = dir;
  };

  const look = (e: Entry) => {
    if (closed || entries.get(keyOf(e)) !== e) return;
    const real = resolve(e);
    e.real = real;
    if (real && e.dir !== path.dirname(real)) {
      unwatchDir(e);
      watchDir(e, path.dirname(real));
    }
    const sig = real ? signature(real) : null;
    if (sig === e.sig) return;
    e.sig = sig;
    send({ space: e.space, path: e.path, kind: sig ? "changed" : "deleted" });
  };

  const schedule = (e: Entry) => {
    clearTimeout(e.timer);
    e.timer = setTimeout(() => look(e), debounce);
    e.timer.unref?.();
  };

  const drop = (e: Entry) => {
    clearTimeout(e.timer);
    unwatchDir(e);
    entries.delete(keyOf(e));
  };

  const check = () => {
    for (const e of [...entries.values()]) look(e);
  };

  return {
    set(files) {
      if (closed) return files;
      const want = new Map<string, WatchedFile>();
      for (const f of files) {
        if (f && typeof f.space === "string" && typeof f.path === "string") want.set(keyOf(f), { space: f.space, path: f.path });
      }
      for (const [k, e] of [...entries]) if (!want.has(k)) drop(e);
      const refused: WatchedFile[] = [];
      for (const [k, f] of want) {
        if (entries.has(k)) continue;
        if (entries.size >= max) {
          refused.push(f);
          continue;
        }
        let root: string;
        try {
          root = rootOf(f.space);
        } catch {
          refused.push(f);
          continue;
        }
        let shown = f.path.trim();
        let real: string | null = null;
        try {
          const hit = resolveLoosely(f.space, root, f.path, (q) => ({ q: q.trim(), real: locate(f.space, root, q).real }));
          shown = hit.q;
          real = hit.real;
        } catch (err) {
          // A file that isn't there yet is watched for; anything else is a wall.
          if (!shown || !GONE.test(messageOf(err))) {
            refused.push(f);
            continue;
          }
        }
        const e: Entry = { ...f, root, shown, real, dir: null, sig: real ? signature(real) : null };
        entries.set(k, e);
        if (real) watchDir(e, path.dirname(real));
      }
      if (entries.size && !poll) {
        poll = setInterval(check, opts.pollMs ?? POLL_MS);
        poll.unref?.();
      } else if (!entries.size && poll) {
        clearInterval(poll);
        poll = undefined;
      }
      return refused;
    },
    check,
    size: () => entries.size,
    close() {
      if (closed) return;
      closed = true;
      clearInterval(poll);
      poll = undefined;
      for (const e of [...entries.values()]) drop(e);
      for (const w of dirs.values()) w.watcher.close();
      dirs.clear();
    },
  };
}
