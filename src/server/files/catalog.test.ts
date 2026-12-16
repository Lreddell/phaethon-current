import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { tempHome } from "../../../tests/harness.ts";
import { realpath } from "../core/fsx.ts";
import { catalogItem, searchFileCatalog, searchNativeFiles, spotlightSearchQuery, windowsSearchQuery, type NativeIndex } from "./catalog.ts";

const env = tempHome("phaethon-file-catalog-");
const root = path.join(realpath(env.home), "space");
const outside = path.join(realpath(env.home), "outside");
const file = path.join(root, "notes", "Résumé.txt");
const settings = { dir: root, prefix: "shared/", skipRootCourses: true, skip: (relative: string) => relative === "private" };

beforeAll(() => {
  for (const directory of [path.dirname(file), path.join(root, "private"), path.join(root, ".phaethon"), path.join(root, "courses"), outside]) {
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, "resume-private.txt"), "content");
  }
  fs.writeFileSync(file, "example");
  fs.rmSync(path.join(path.dirname(file), "resume-private.txt"));
});
afterAll(env.cleanup);

describe("file catalog", () => {
  it("uses the bounded local name search with path and current file metadata", async () => {
    const snapshot = fs.statSync(file);
    await expect(searchFileCatalog(() => [settings], "resume")).resolves.toEqual({
      items: [{ path: "shared/notes/Résumé.txt", size: snapshot.size, modified: Math.trunc(snapshot.mtimeMs), source: "local" }],
      providers: ["local"], truncated: false,
    });
  });

  it("refuses stale, excluded, state and out-of-scope index results", () => {
    for (const target of [path.join(root, "deleted"), path.join(outside, "resume-private.txt"), path.join(root, "private/resume-private.txt"),
      path.join(root, ".phaethon/resume-private.txt"), path.join(root, "courses/resume-private.txt"), "notes/Résumé.txt"]) {
      expect(catalogItem(settings, target, "windows-search")).toBeUndefined();
    }
    const link = path.join(root, "link");
    fs.symlinkSync(outside, link, process.platform === "win32" ? "junction" : "dir");
    expect(catalogItem(settings, path.join(link, "resume-private.txt"), "spotlight")).toBeUndefined();
  });

  it("normalizes the granted root while skipping links inside it", async () => {
    const alias = path.join(realpath(env.home), "space-alias");
    fs.symlinkSync(root, alias, process.platform === "win32" ? "junction" : "dir");
    await expect(searchFileCatalog(() => [{ ...settings, dir: alias }], "résumé")).resolves.toMatchObject({
      items: [{ path: "shared/notes/Résumé.txt" }],
    });
  });

  it("keeps Windows Search input bounded and escapes the local scope while allowing underscores in Spotlight", () => {
    expect(windowsSearchQuery("C:\\Users\\O'Brien\\space", "Week 2")).toContain("SCOPE='file:C:/Users/O''Brien/space' AND System.FileName LIKE '%Week 2%'");
    expect(windowsSearchQuery("C:\\folder", "Week's plan_%?")).toBeUndefined();
    expect(windowsSearchQuery("C:\\folder", "week_2")).toBeUndefined();
    expect(windowsSearchQuery("\\\\host\\share", "Week 2")).toBeUndefined();

    expect(spotlightSearchQuery("week_2_notes.md")).toBe('kMDItemFSName ==[cd] "*week_2_notes.md*"');
    expect(spotlightSearchQuery('bad"quote')).toBeUndefined();
    expect(spotlightSearchQuery("wild*card")).toBeUndefined();
  });

  it("skips the native index on small spaces and falls back only when the local walk truncates", async () => {
    const find = vi.fn(async () => []);
    const index: NativeIndex = { id: "spotlight", installed: () => true, find };

    const small = await searchFileCatalog(() => [settings], "resume", undefined, index);
    expect(small.truncated).toBe(false);
    expect(small.providers).toEqual(["local"]);
    expect(find).not.toHaveBeenCalled();

    // Create > 100 matching files to trigger local walk truncation.
    const big = path.join(realpath(env.home), "big-space");
    fs.mkdirSync(big, { recursive: true });
    for (let i = 0; i < 105; i++) fs.writeFileSync(path.join(big, `lecture_${String(i).padStart(3, "0")}.txt`), "x");
    const extra = path.join(big, "lecture_newest.txt");
    fs.writeFileSync(extra, "newest");
    const future = new Date(Date.now() + 60_000);
    fs.utimesSync(extra, future, future);

    const truncatedFind = vi.fn(async (dir: string) => [path.join(dir, "lecture_newest.txt")]);
    const truncatedIndex: NativeIndex = { id: "spotlight", installed: () => true, find: truncatedFind };
    const result = await searchFileCatalog(() => [{ dir: big, prefix: "" }], "lecture_", undefined, truncatedIndex);
    expect(truncatedFind).toHaveBeenCalledTimes(1);
    expect(truncatedFind.mock.calls[0]![0]).toBe(realpath(big));
    expect(result.providers).toEqual(["local", "spotlight"]);
    expect(result.truncated).toBe(true);
    expect(result.items[0]!.path).toBe("lecture_newest.txt");
  });

  it("canonicalizes symlinked roots in searchNativeFiles and supports underscores for Spotlight", async () => {
    const alias = path.join(realpath(env.home), "space-native-alias");
    fs.symlinkSync(root, alias, process.platform === "win32" ? "junction" : "dir");
    const underFile = path.join(root, "notes", "week_1_notes.txt");
    fs.writeFileSync(underFile, "week 1");

    const find = vi.fn(async (dir: string) => [path.join(dir, "notes", "week_1_notes.txt")]);
    const spotlight: NativeIndex = { id: "spotlight", installed: () => true, find };
    const found = await searchNativeFiles(() => [{ ...settings, dir: alias }], "week_1", undefined, spotlight);
    expect(find).toHaveBeenCalledTimes(1);
    expect(find.mock.calls[0]![0]).toBe(root);
    expect(found.providers).toEqual(["spotlight"]);
    expect(found.items.map((item) => item.path)).toEqual(["shared/notes/week_1_notes.txt"]);

    // Windows Search still refuses underscores in query.
    const winFind = vi.fn(async () => []);
    const winIndex: NativeIndex = { id: "windows-search", installed: () => true, find: winFind };
    const winResult = await searchNativeFiles(() => [{ ...settings, dir: alias }], "week_1", undefined, winIndex);
    expect(winFind).not.toHaveBeenCalled();
    expect(winResult).toEqual({ items: [], providers: [], truncated: false });
  });
});
