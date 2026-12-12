import { Channel, invoke, onCoreStatus } from "@/lib/core";

/**
 * Live updates for the files open in the viewer. The core watches exactly the
 * files named here (src/server/files/watch.ts) and says when one changed or
 * went, whoever did it; each open file listens for its own. One stream serves
 * the whole window, and the watched set follows what is listening.
 */

export type FileChange = "changed" | "deleted";
type WatchEvent = { space: string; path: string; kind: FileChange };
type Listener = (kind: FileChange) => void;

const listeners = new Map<string, { space: string; path: string; on: Set<Listener> }>();
let channel: Channel<WatchEvent> | undefined;
let id = "";
let n = 0;

const keyOf = (space: string, path: string) => `${space}\n${path}`;

function sync(): void {
  if (!listeners.size && !channel) return;
  if (!channel) {
    id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}-${n++}`;
    channel = new Channel<WatchEvent>((e) => {
      for (const on of [...(listeners.get(keyOf(e.space, e.path))?.on ?? [])]) on(e.kind);
    });
    void invoke("viewer_watch", { id, onEvent: channel }).catch(() => {});
  }
  const files = [...listeners.values()].map(({ space, path }) => ({ space, path }));
  void invoke("viewer_watch_set", { id, files }).catch(() => {});
  if (!listeners.size) {
    channel.close();
    channel = undefined;
  }
}

// A stream doesn't survive the connection: once the core is back, watch again and look at every file once.
onCoreStatus((status) => {
  if (status === "lost") channel = undefined;
  else if (status === "open" && listeners.size && !channel) {
    sync();
    for (const l of [...listeners.values()]) for (const on of [...l.on]) on("changed");
  }
});

/**
 * Calls `on` whenever the file changes or goes. Returns the way to stop.
 * The watch is in place before this returns' next command is handled, so a
 * read made right after it misses nothing.
 */
export function watchFile(space: string, path: string, on: Listener): () => void {
  const key = keyOf(space, path);
  let l = listeners.get(key);
  if (!l) {
    listeners.set(key, (l = { space, path, on: new Set() }));
    l.on.add(on);
    sync();
  } else l.on.add(on);
  return () => {
    const cur = listeners.get(key);
    if (!cur?.on.delete(on) || cur.on.size) return;
    listeners.delete(key);
    sync();
  };
}
