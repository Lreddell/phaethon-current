import { describe, expect, test } from "vitest";
import { baseName, linkTarget, looksLikeFilePath } from "./links.ts";

describe("links in replies", () => {
  test("web and mail links open outside, anchors and other schemes do nothing", () => {
    expect(linkTarget("https://example.com/a?b")).toEqual({ kind: "external", url: "https://example.com/a?b" });
    expect(linkTarget("mailto:prof@uni.edu")).toEqual({ kind: "external", url: "mailto:prof@uni.edu" });
    expect(linkTarget("#section")).toEqual({ kind: "anchor" });
    expect(linkTarget("javascript:alert(1)")).toEqual({ kind: "none" });
    expect(linkTarget("")).toEqual({ kind: "none" });
  });

  test("relative, rooted and app:// links are files in the space", () => {
    expect(linkTarget("notes/week%206.md")).toEqual({ kind: "file", path: "notes/week 6.md" });
    expect(linkTarget("./notes/a.md#h")).toEqual({ kind: "file", path: "notes/a.md" });
    expect(linkTarget("/courses/math301/problem-set-6.pdf")).toEqual({ kind: "file", path: "courses/math301/problem-set-6.pdf" });
    expect(linkTarget("app://phaethon/notes/b.md")).toEqual({ kind: "file", path: "notes/b.md" });
  });

  test("real paths agents write open as files: file:// URLs, escapes, line anchors and suffixes", () => {
    expect(linkTarget("file:///Users/me/Downloads/main.c")).toEqual({ kind: "file", path: "/Users/me/Downloads/main.c" });
    expect(linkTarget("file://localhost/Users/me/a.md")).toEqual({ kind: "file", path: "/Users/me/a.md" });
    expect(linkTarget("file:///Users/me/Desktop/Clip%20at%201.00%E2%80%AFPM.mov")).toEqual({
      kind: "file",
      path: "/Users/me/Desktop/Clip at 1.00\u202fPM.mov",
    });
    expect(linkTarget("file:///Users/me/repo/src/store.ts#L10-L29")).toEqual({ kind: "file", path: "/Users/me/repo/src/store.ts" });
    expect(linkTarget("/Users/me/repo/src/chat.rs:42")).toEqual({ kind: "file", path: "/Users/me/repo/src/chat.rs" });
    expect(linkTarget("/Users/me/repo/src/chat.rs:42:7")).toEqual({ kind: "file", path: "/Users/me/repo/src/chat.rs" });
    expect(linkTarget("/Users/me/50%off.txt")).toEqual({ kind: "file", path: "/Users/me/50%off.txt" });
    // A Windows path, as markdown hands it over: backslashes percent-escaped.
    expect(linkTarget("C:%5CUsers%5Cme%5Cnotes%5Cweek6.md:2")).toEqual({ kind: "file", path: "C:\\Users\\me\\notes\\week6.md" });
    expect(linkTarget("C:\\Users\\me\\a.md")).toEqual({ kind: "file", path: "C:\\Users\\me\\a.md" });
  });

  test("a link that climbs out of the space is not a file", () => {
    expect(linkTarget("../other/secret.md")).toEqual({ kind: "none" });
  });

  test("inline code reads as a file only when it is a plain relative path with a known extension", () => {
    expect(looksLikeFilePath("notes/week-6.md")).toBe(true);
    expect(looksLikeFilePath("problem-set-6.pdf")).toBe(true);
    expect(looksLikeFilePath("npm run build")).toBe(false);
    expect(looksLikeFilePath("/etc/passwd")).toBe(false);
    expect(looksLikeFilePath("../x.md")).toBe(false);
    expect(looksLikeFilePath("x = a.md")).toBe(false);
    expect(looksLikeFilePath("Array.map")).toBe(false);
  });

  test("base names", () => {
    expect(baseName("a/b/c.pdf")).toBe("c.pdf");
    expect(baseName("c.pdf")).toBe("c.pdf");
    expect(baseName("a/b/")).toBe("b");
  });
});
