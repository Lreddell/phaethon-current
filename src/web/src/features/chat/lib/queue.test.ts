import { describe, expect, test } from "vitest";
import { EMPTY_QUEUE, enqueue, move, next, remove, restore, toFront, update, type Queue, type Queued } from "./queue.ts";

const item = (id: string, text = id): Queued => ({ id, text, files: [], at: 1 });
const of = (...ids: string[]): Queue => ids.reduce((q, id) => enqueue(q, item(id)), EMPTY_QUEUE);
const ids = (q: Queue) => q.items.map((x) => x.id);

describe("queued messages", () => {
  test("they go out in the order they were queued", () => {
    const q = of("a", "b", "c");
    expect(next(q)?.id).toBe("a");
    expect(next(remove(q, "a").queue)?.id).toBe("b");
  });

  test("a held queue sends nothing until it is resumed", () => {
    const q = of("a");
    expect(next({ ...q, held: "stopped" })).toBeUndefined();
    expect(next({ ...q, held: "failed" })).toBeUndefined();
    expect(next({ ...q, held: null })?.id).toBe("a");
  });

  test("the one being edited waits; the next goes first", () => {
    const q = { ...of("a", "b"), editing: "a" };
    expect(next(q)?.id).toBe("b");
    expect(next({ ...of("a"), editing: "a" })).toBeUndefined();
  });

  test("an edit changes the text in place", () => {
    const q = update(of("a", "b"), "a", { text: "new words" });
    expect(q.items.map((x) => x.text)).toEqual(["new words", "b"]);
  });

  test("taken back, then undone, it returns to its place; removing the edited one ends the edit", () => {
    const q = { ...of("a", "b", "c"), editing: "b" };
    const r = remove(q, "b");
    expect(ids(r.queue)).toEqual(["a", "c"]);
    expect(r.queue.editing).toBeNull();
    expect(r.index).toBe(1);
    expect(ids(restore(r.queue, r.item!, r.index))).toEqual(["a", "b", "c"]);
    // Undo twice is a no-op, and an index past the end goes last.
    expect(ids(restore(restore(r.queue, r.item!, r.index), r.item!, r.index))).toEqual(["a", "b", "c"]);
    expect(ids(restore(of("a"), item("z"), 9))).toEqual(["a", "z"]);
    expect(remove(q, "nope").item).toBeUndefined();
  });

  test("moving up and down stops at the ends; Send now moves to the front", () => {
    const q = of("a", "b", "c");
    expect(ids(move(q, "b", -1))).toEqual(["b", "a", "c"]);
    expect(ids(move(q, "b", 1))).toEqual(["a", "c", "b"]);
    expect(move(q, "a", -1)).toBe(q);
    expect(move(q, "c", 1)).toBe(q);
    expect(ids(toFront(q, "c"))).toEqual(["c", "a", "b"]);
    expect(toFront(q, "a")).toBe(q);
  });
});
