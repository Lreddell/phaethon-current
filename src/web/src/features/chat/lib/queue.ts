/**
 * Messages queued in a conversation while it is still replying (after T3
 * Code's queued turns): each waits its turn and is sent, in order, when the
 * reply before it finishes. A reply the person stopped, or one that failed,
 * holds the queue until they resume it, so nothing goes out after something
 * went wrong. One being edited in the composer is skipped until it is saved.
 *
 * Plain data and pure functions; the chat store keeps one per conversation.
 */

export type Queued = { id: string; text: string; files: File[]; at: number };

/** Why the queue waits for the person: they stopped the reply, it failed, or it asked them something. */
export type Held = "stopped" | "failed" | "asked" | null;

export type Queue = { items: Queued[]; held: Held; editing: string | null };

export const EMPTY_QUEUE: Queue = { items: [], held: null, editing: null };

let n = 0;
export const queuedId = () => `q${Date.now().toString(36)}${(n++).toString(36)}`;

export function enqueue(q: Queue, item: Queued): Queue {
  return { ...q, items: [...q.items, item] };
}

export function update(q: Queue, id: string, patch: Partial<Pick<Queued, "text" | "files">>): Queue {
  return { ...q, items: q.items.map((x) => (x.id === id ? { ...x, ...patch } : x)) };
}

/** Takes one out; `index` puts it back where it was (Undo). */
export function remove(q: Queue, id: string): { queue: Queue; item?: Queued; index: number } {
  const index = q.items.findIndex((x) => x.id === id);
  if (index < 0) return { queue: q, index };
  return { queue: { ...q, items: q.items.filter((x) => x.id !== id), editing: q.editing === id ? null : q.editing }, item: q.items[index], index };
}

export function restore(q: Queue, item: Queued, index: number): Queue {
  if (q.items.some((x) => x.id === item.id)) return q;
  const items = [...q.items];
  items.splice(Math.min(Math.max(0, index), items.length), 0, item);
  return { ...q, items };
}

/** One place earlier (-1) or later (1); the ends stay put. */
export function move(q: Queue, id: string, by: -1 | 1): Queue {
  const i = q.items.findIndex((x) => x.id === id);
  const j = i + by;
  if (i < 0 || j < 0 || j >= q.items.length) return q;
  const items = [...q.items];
  [items[i], items[j]] = [items[j]!, items[i]!];
  return { ...q, items };
}

/** To the front, for Send now. */
export function toFront(q: Queue, id: string): Queue {
  const i = q.items.findIndex((x) => x.id === id);
  if (i <= 0) return q;
  return { ...q, items: [q.items[i]!, ...q.items.slice(0, i), ...q.items.slice(i + 1)] };
}

/** The message to send now that the conversation is free, if the queue isn't held: the first one not being edited. */
export function next(q: Queue): Queued | undefined {
  if (q.held) return undefined;
  return q.items.find((x) => x.id !== q.editing);
}
