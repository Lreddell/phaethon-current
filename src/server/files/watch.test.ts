import { canSymlinkFiles, symlink } from "../../../tests/fs.ts";
import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { call, channel, tempHome } from "../../../tests/harness.ts";
import { ensureVault, spaceDir, vaultRoot } from "../core/vault.ts";
import { createWatcher, type WatchEvent, type Watcher } from "./watch.ts";

vi.mock("../lms/access.ts", () => ({
  visibleCourses: () => ({ courses: [] }),
  resolveCoursePath: () => {
    throw new Error("not visible");
  },
}));
const { closeWatches } = await import("./commands.ts");

const env = tempHome();
afterAll(() => env.cleanup());

let school = "";
let events: WatchEvent[] = [];
let watcher: Watcher | undefined;

const file = (rel: string) => path.join(school, rel);
const start = (opts: { pollMs?: number; max?: number } = {}) => (watcher = createWatcher((e) => events.push(e), spaceDir, { debounceMs: 20, pollMs: opts.pollMs ?? 60_000, max: opts.max }));
const seen = (kind: WatchEvent["kind"], p: string) => events.some((e) => e.kind === kind && e.path === p && e.space === "school");
async function until(ok: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out; saw ${JSON.stringify(events)}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}
const quiet = (ms = 250) => new Promise((r) => setTimeout(r, ms));
/** The system's folder watch takes a moment to start; a change made before it has is left to the poll (off in these tests). */
const settle = () => quiet(300);

beforeEach(() => {
  fs.rmSync(vaultRoot(), { recursive: true, force: true });
  ensureVault();
  school = spaceDir("school");
  fs.mkdirSync(file("notes"), { recursive: true });
  fs.writeFileSync(file("notes/plan.md"), "# Plan");
  fs.writeFileSync(file("notes/other.md"), "other");
  fs.writeFileSync(file("top.txt"), "top");
  events = [];
});

afterEach(() => {
  watcher?.close();
  watcher = undefined;
  closeWatches();
});

describe("watching the viewer's files", () => {
  it("says a watched file changed, and stays quiet about its neighbours", async () => {
    const w = start();
    expect(w.set([{ space: "school", path: "notes/plan.md" }])).toEqual([]);
    await settle();
    fs.writeFileSync(file("notes/other.md"), "other, edited");
    fs.writeFileSync(file("notes/plan.md"), "# Plan, edited");
    await until(() => seen("changed", "notes/plan.md"));
    await quiet();
    expect(events).toEqual([{ space: "school", path: "notes/plan.md", kind: "changed" }]);
  });

  it("sees a save that replaces the file (written beside it, then renamed over)", async () => {
    start().set([{ space: "school", path: "notes/plan.md" }]);
    await settle();
    fs.writeFileSync(file("notes/plan.md.tmp"), "# Plan, rewritten");
    fs.renameSync(file("notes/plan.md.tmp"), file("notes/plan.md"));
    await until(() => seen("changed", "notes/plan.md"));
    expect(seen("deleted", "notes/plan.md")).toBe(false);
  });

  it("says a deleted file went, and that it changed when it comes back", async () => {
    start().set([{ space: "school", path: "notes/plan.md" }]);
    await settle();
    fs.rmSync(file("notes/plan.md"));
    await until(() => seen("deleted", "notes/plan.md"));
    fs.writeFileSync(file("notes/plan.md"), "# Back");
    await until(() => seen("changed", "notes/plan.md"));
  });

  it("says a renamed file went", async () => {
    start().set([{ space: "school", path: "notes/plan.md" }]);
    await settle();
    fs.renameSync(file("notes/plan.md"), file("notes/plan-2.md"));
    await until(() => seen("deleted", "notes/plan.md"));
    expect(events.every((e) => e.path === "notes/plan.md")).toBe(true);
  });

  it("notices by polling when the file's folder is replaced", async () => {
    start({ pollMs: 40 }).set([{ space: "school", path: "notes/plan.md" }]);
    fs.renameSync(file("notes"), file("notes-old"));
    await until(() => seen("deleted", "notes/plan.md"));
    fs.mkdirSync(file("notes"));
    fs.writeFileSync(file("notes/plan.md"), "# New folder");
    await until(() => seen("changed", "notes/plan.md"));
    events = [];
    fs.writeFileSync(file("notes/plan.md"), "# New folder, edited");
    await until(() => seen("changed", "notes/plan.md"));
  });

  it("watches for a file that isn't there yet", async () => {
    const w = start({ pollMs: 40 });
    expect(w.set([{ space: "school", path: "notes/later.md" }])).toEqual([]);
    fs.writeFileSync(file("notes/later.md"), "here now");
    await until(() => seen("changed", "notes/later.md"));
  });

  it("stops when a file leaves the set, and when it is closed", async () => {
    const w = start({ pollMs: 40 });
    w.set([
      { space: "school", path: "notes/plan.md" },
      { space: "school", path: "top.txt" },
    ]);
    expect(w.size()).toBe(2);
    w.set([{ space: "school", path: "top.txt" }]);
    expect(w.size()).toBe(1);
    fs.writeFileSync(file("notes/plan.md"), "# Plan, unwatched");
    fs.writeFileSync(file("top.txt"), "top, edited");
    await until(() => seen("changed", "top.txt"));
    await quiet();
    expect(seen("changed", "notes/plan.md")).toBe(false);

    w.close();
    events = [];
    expect(w.size()).toBe(0);
    fs.writeFileSync(file("top.txt"), "top, after close");
    await quiet();
    expect(events).toEqual([]);
    expect(w.set([{ space: "school", path: "top.txt" }])).toHaveLength(1);
  });

  it("refuses what the viewer may not open, and never reports on it", async () => {
    const outside = path.join(env.home, "secret.txt");
    fs.writeFileSync(outside, "secret");
    fs.mkdirSync(path.join(spaceDir("work"), "w"), { recursive: true });
    fs.writeFileSync(path.join(spaceDir("work"), "w/plan.md"), "work");
    const walls = [
      { space: "school", path: "../work/w/plan.md" },
      { space: "school", path: outside },
      { space: "school", path: "@work/w/plan.md" },
      { space: "school", path: "courses/Calculus/week1/notes.md" },
      { space: "school", path: "" },
      { space: "no such space!", path: "notes/plan.md" },
    ];
    const w = start({ pollMs: 40 });
    expect(w.set(walls)).toEqual(walls);
    expect(w.size()).toBe(0);
    fs.writeFileSync(outside, "secret, edited");
    fs.writeFileSync(path.join(spaceDir("work"), "w/plan.md"), "work, edited");
    await quiet();
    expect(events).toEqual([]);
  });

  it.skipIf(!canSymlinkFiles)("reads a file swapped for a link out of the space as gone, and says no more about it", async () => {
    const outside = path.join(env.home, "secret.txt");
    fs.writeFileSync(outside, "secret");
    start({ pollMs: 40 }).set([{ space: "school", path: "notes/plan.md" }]);
    fs.rmSync(file("notes/plan.md"));
    symlink(outside, file("notes/plan.md"), "file");
    await until(() => seen("deleted", "notes/plan.md"));
    events = [];
    fs.writeFileSync(outside, "secret, edited");
    await quiet();
    expect(events).toEqual([]);
  });

  it("watches no more than its limit", () => {
    const w = start({ max: 2 });
    const refused = w.set([
      { space: "school", path: "notes/plan.md" },
      { space: "school", path: "notes/other.md" },
      { space: "school", path: "top.txt" },
    ]);
    expect(refused).toEqual([{ space: "school", path: "top.txt" }]);
    expect(w.size()).toBe(2);
  });
});

describe("the viewer_watch commands", () => {
  it("streams changes to the window's channel and ends with it", async () => {
    const ch = channel<WatchEvent>();
    await call("viewer_watch", { id: "w1", onEvent: ch });
    expect(await call("viewer_watch_set", { id: "w1", files: [{ space: "school", path: "top.txt" }, { space: "school", path: "../work/x.md" }] })).toEqual({
      refused: [{ space: "school", path: "../work/x.md" }],
    });
    await settle();
    fs.writeFileSync(file("top.txt"), "top, edited");
    await until(() => ch.messages.some((m) => m.kind === "changed" && m.path === "top.txt"));
    ch.close();
    await expect(call("viewer_watch_set", { id: "w1", files: [] })).rejects.toThrow("That watch has ended.");
    await expect(call("viewer_watch_set", { id: "nope", files: [] })).rejects.toThrow("That watch has ended.");
  });
});
