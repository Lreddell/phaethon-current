import { describe, expect, it } from "vitest";
import { closeIn, closeOthersIn, MAX_FILES, NO_TABS, openIn, parseTabs, personOfTab, personTab, showIn, withSpace } from "./tabs";

describe("a space's file tabs", () => {
  it("opens a file after the one on show, and shows one already open instead of adding it", () => {
    let t = openIn(NO_TABS, "a.md");
    t = openIn(t, "b.md");
    t = showIn(t, "a.md");
    t = openIn(t, "c.md");
    expect(t).toEqual({ files: ["a.md", "c.md", "b.md"], active: "c.md" });
    expect(openIn(t, "b.md")).toEqual({ files: ["a.md", "c.md", "b.md"], active: "b.md" });
    expect(openIn(t, "c.md")).toBe(t);
    expect(showIn(t, "missing.md")).toBe(t);
  });

  it("closes the oldest tab not on show past the limit", () => {
    let t = NO_TABS;
    for (let i = 0; i < MAX_FILES; i++) t = openIn(t, `${i}.md`);
    t = openIn(t, "new.md");
    expect(t.files).toHaveLength(MAX_FILES);
    expect(t.files).not.toContain("0.md");
    expect(t.files).toContain(`${MAX_FILES - 1}.md`);
    expect(t.active).toBe("new.md");
  });

  it("shows the neighbour when the one on show closes, and shuts with the last", () => {
    const t = { files: ["a", "b", "c"], active: "b" };
    expect(closeIn(t, "b")).toEqual({ files: ["a", "c"], active: "c" });
    expect(closeIn({ ...t, active: "c" }, "c")).toEqual({ files: ["a", "b"], active: "b" });
    expect(closeIn(t, "a")).toEqual({ files: ["b", "c"], active: "b" });
    expect(closeIn({ files: ["a"], active: "a" }, "a")).toEqual({ files: [], active: null });
    expect(closeIn(t, "zzz")).toBe(t);
    expect(closeOthersIn(t, "c")).toEqual({ files: ["c"], active: "c" });
  });

  it("drops a space left with no tabs", () => {
    const all = withSpace({}, "school", { files: ["a"], active: "a" });
    expect(all).toEqual({ school: { files: ["a"], active: "a" } });
    expect(withSpace(all, "school", NO_TABS)).toEqual({});
    expect(withSpace(all, "school", all.school!)).toBe(all);
  });
});

describe("saved tabs read back", () => {
  it("keeps well-formed tabs as they were", () => {
    const saved = { school: { files: ["a.md", "notes/b.md"], active: "notes/b.md" }, work: { files: ["x.pdf"], active: "x.pdf" } };
    expect(parseTabs(JSON.parse(JSON.stringify(saved)))).toEqual(saved);
  });

  it("drops what is malformed and repairs the file on show", () => {
    expect(parseTabs(null)).toEqual({});
    expect(parseTabs("x")).toEqual({});
    expect(parseTabs([1])).toEqual({});
    expect(
      parseTabs({
        a: { files: ["one", 2, "", "one", "two"], active: "gone" },
        b: { files: [], active: null },
        c: "nope",
        d: { files: ["p"], active: null },
        e: { files: Array.from({ length: 40 }, (_, i) => `${i}`), active: "39" },
      }),
    ).toEqual({
      a: { files: ["one", "two"], active: "one" },
      d: { files: ["p"], active: null },
      e: { files: Array.from({ length: MAX_FILES }, (_, i) => `${i}`), active: "0" },
    });
  });

  it("keeps only the spaces that still exist", () => {
    const saved = { school: { files: ["a"], active: "a" }, old: { files: ["b"], active: "b" } };
    expect(parseTabs(saved, ["school", "work"])).toEqual({ school: { files: ["a"], active: "a" } });
  });

  it("a person's card is a tab beside the files, told apart by its form", () => {
    const tabs = openIn(openIn(NO_TABS, "notes/a.md"), personTab("morgan-lee"));
    expect(tabs).toEqual({ files: ["notes/a.md", "person:morgan-lee"], active: "person:morgan-lee" });
    expect(personOfTab("person:morgan-lee")).toBe("morgan-lee");
    expect(personOfTab("notes/a.md")).toBeNull();
    expect(personOfTab("person:notes/a.md")).toBeNull();
    expect(personOfTab("person:")).toBeNull();
  });
});
