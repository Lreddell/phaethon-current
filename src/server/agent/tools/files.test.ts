import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { tempHome } from "../../../../tests/harness.ts";
import { symlink } from "../../../../tests/fs.ts";
import { ensureVault, spaceDir, vaultRoot } from "../../core/vault.ts";
import { updateFilesSettings } from "../../files/settings.ts";
import { set as setCourseAccess } from "../../lms/access.ts";
import { save as saveCourses } from "../../lms/store.ts";
import { describeWrite, findSpaceFiles, listFiles, readFile, readPage, runWrite, searchFiles, type ToolCtx } from "./files.ts";

/**
 * Folders a space's Files settings exclude are closed to Phaethon's own
 * agent: every file tool refuses them (by name, by real path through a link,
 * and through a grant from another space), listings leave them out and
 * searches skip them.
 */

const env = tempHome();
afterAll(() => env.cleanup());

let school = "";
let work = "";
const ctx = (once: ToolCtx["once"] = []): ToolCtx => ({ space: "school", root: school, once });
const found = async (c: ToolCtx, query: string, p = "") => (await findSpaceFiles(c, query, p)).items.map((i) => i.path);
const REFUSED = /is inside "private\/", a folder this space's settings keep from Phaethon's agent \(Settings › Spaces › Files\)/;

beforeEach(() => {
  fs.rmSync(vaultRoot(), { recursive: true, force: true });
  ensureVault();
  school = spaceDir("school");
  work = spaceDir("work");
  fs.mkdirSync(path.join(school, "private/deep"), { recursive: true });
  fs.mkdirSync(path.join(school, "notes"), { recursive: true });
  fs.writeFileSync(path.join(school, "private/diary.md"), "secret banana");
  fs.writeFileSync(path.join(school, "private/deep/scan.pdf"), "%PDF-1.4");
  fs.writeFileSync(path.join(school, "notes/week1.md"), "public banana");
  updateFilesSettings("school", { excluded: ["private"] });
});

describe("approved file writes", () => {
  it("does not replace a destination created or changed since the approval was shown", () => {
    const create = describeWrite(ctx(), "notes/new.md", "agent draft");
    const replace = describeWrite(ctx(), "notes/week1.md", "agent update");
    fs.writeFileSync(path.join(school, "notes/new.md"), "user draft");
    fs.writeFileSync(path.join(school, "notes/week1.md"), "user updated this note");
    expect(() => runWrite(ctx(), create, "agent draft")).toThrow("changed after review");
    expect(() => runWrite(ctx(), replace, "agent update")).toThrow("changed after review");
    expect(fs.readFileSync(path.join(school, "notes/new.md"), "utf8")).toBe("user draft");
    expect(fs.readFileSync(path.join(school, "notes/week1.md"), "utf8")).toBe("user updated this note");
  });

  it("catches a same-size, same-mtime in-place overwrite using the content hash", () => {
    const target = path.join(school, "notes/week1.md");
    const stamp = new Date(1_700_000_000_000);
    fs.utimesSync(target, stamp, stamp);
    const before = fs.statSync(target, { bigint: true });
    const plan = describeWrite(ctx(), "notes/week1.md", "agent update");
    const oldHash = createHash("sha256").update("public banana").digest("hex");
    expect(plan.fingerprint).toContain(`:${oldHash}`);

    // Overwrite in place with the exact same byte length and restore atime/mtime to the exact nanosecond.
    const next = "public orange";
    expect(BigInt(Buffer.byteLength(next))).toBe(before.size);
    const fd = fs.openSync(target, "r+");
    try {
      fs.writeSync(fd, next, 0, "utf8");
    } finally {
      fs.closeSync(fd);
    }
    fs.utimesSync(target, stamp, stamp);

    const after = fs.statSync(target, { bigint: true });
    expect(after.size).toBe(before.size);
    expect(after.mtimeNs).toBe(before.mtimeNs);
    expect(after.ino).toBe(before.ino);

    expect(() => runWrite(ctx(), plan, "agent update")).toThrow("changed after review");
    expect(fs.readFileSync(target, "utf8")).toBe(next);

    const refreshed = describeWrite(ctx(), "notes/week1.md", "agent update");
    const newHash = createHash("sha256").update(next).digest("hex");
    expect(refreshed.fingerprint).toContain(`:${newHash}`);
    expect(newHash).not.toBe(oldHash);
  });
});

describe("excluded folders", () => {
  it("are refused by read_file, read_page and list_files, by name in any case", async () => {
    expect(() => readFile(ctx(), "private/diary.md")).toThrow(REFUSED);
    expect(() => readFile(ctx(), "./Private/diary.md")).toThrow(/a folder this space's settings keep from Phaethon's agent/);
    expect(() => listFiles(ctx(), "private")).toThrow(REFUSED);
    expect(() => listFiles(ctx(), "private/deep")).toThrow(REFUSED);
    await expect(readPage(ctx(), "private/deep/scan.pdf", 1)).rejects.toThrow(REFUSED);
    expect(readFile(ctx(), "notes/week1.md")).toBe("public banana");
  });

  it("are left out of listings, which say how many, and skipped by search", () => {
    const root = listFiles(ctx(), "");
    expect(root).toContain("notes/");
    expect(root).not.toContain("private");
    expect(root).toContain("(1 folder left out: the user keeps it from Phaethon's agent)");
    const hits = searchFiles(ctx(), "banana", "");
    expect(hits).toContain("notes/week1.md");
    expect(hits).not.toContain("diary");
    expect(() => searchFiles(ctx(), "banana", "private")).toThrow(REFUSED);
  });

  it("are skipped by a search for file names", async () => {
    expect(await found(ctx(), "week1")).toEqual(["notes/week1.md"]);
    expect(await found(ctx(), "diary")).toEqual([]);
    expect(await found(ctx(), "scan")).toEqual([]);
    await expect(found(ctx(), "diary", "private")).rejects.toThrow(REFUSED);
  });

  it("can't be written, before asking or after", () => {
    expect(() => describeWrite(ctx(), "private/new.md", "x")).toThrow(REFUSED);
    const plan = describeWrite(ctx(), "notes/new.md", "x");
    updateFilesSettings("school", { excluded: ["private", "notes"] });
    expect(() => runWrite(ctx(), plan, "x")).toThrow(/is inside "notes\/"/);
    expect(fs.existsSync(path.join(school, "notes/new.md"))).toBe(false);
  });

  it("can't be reached through a link inside the space", () => {
    symlink(path.join(school, "private"), path.join(school, "shortcut"), "dir");
    expect(() => readFile(ctx(), "shortcut/diary.md")).toThrow(REFUSED);
    expect(() => listFiles(ctx(), "shortcut")).toThrow(REFUSED);
    expect(() => searchFiles(ctx(), "banana", "shortcut")).toThrow(REFUSED);
  });

  it("can't be found by name through a link inside the space", async () => {
    symlink(path.join(school, "private"), path.join(school, "shortcut"), "dir");
    expect(await found(ctx(), "diary")).toEqual([]);
    await expect(found(ctx(), "diary", "shortcut")).rejects.toThrow(REFUSED);
  });

  it("are refused through a grant from another space, and left out of its listing", () => {
    fs.mkdirSync(path.join(work, "shared/hr"), { recursive: true });
    fs.writeFileSync(path.join(work, "shared/hr/salary.md"), "numbers");
    fs.writeFileSync(path.join(work, "shared/plan.md"), "plan");
    updateFilesSettings("work", { excluded: ["shared/hr"] });
    const once = [{ from: "work", path: "shared" }];
    expect(readFile(ctx(once), "@work/shared/plan.md")).toBe("plan");
    expect(() => readFile(ctx(once), "@work/shared/hr/salary.md")).toThrow(/is inside "shared\/hr\/"/);
    expect(listFiles(ctx(once), "@work/shared")).not.toContain("hr/");
    expect(searchFiles(ctx(once), "numbers", "@work/shared")).not.toContain("salary");
  });

  it("are skipped by a name search through a grant from another space", async () => {
    fs.mkdirSync(path.join(work, "shared/hr"), { recursive: true });
    fs.writeFileSync(path.join(work, "shared/hr/salary.md"), "numbers");
    fs.writeFileSync(path.join(work, "shared/plan.md"), "plan");
    updateFilesSettings("work", { excluded: ["shared/hr"] });
    const once = [{ from: "work", path: "shared" }];
    expect(await found(ctx(once), "plan", "@work/shared")).toEqual(["@work/shared/plan.md"]);
    expect(await found(ctx(once), "salary", "@work/shared")).toEqual([]);
    await expect(found(ctx(once), "salary", "@work/shared/hr")).rejects.toThrow(/is inside "shared\/hr\/"/);
    await expect(found(ctx(), "plan", "@work/shared")).rejects.toThrow();
  });

  it("stop applying when the setting is cleared", () => {
    updateFilesSettings("school", { excluded: [] });
    expect(readFile(ctx(), "private/diary.md")).toBe("secret banana");
  });
});

describe("a search for file names in courses", () => {
  beforeEach(() => {
    const calc = path.join(vaultRoot(), "courses/Calculus II");
    fs.mkdirSync(path.join(calc, "files"), { recursive: true });
    fs.writeFileSync(path.join(calc, "files/series.pdf.md"), "Ratio test.");
    fs.writeFileSync(path.join(calc, "grades.md"), "91%");
    fs.mkdirSync(path.join(vaultRoot(), "courses/Matrix Algebra"), { recursive: true });
    fs.writeFileSync(path.join(vaultRoot(), "courses/Matrix Algebra/series.md"), "eigenvalues");
    fs.mkdirSync(path.join(school, "courses"), { recursive: true });
    fs.writeFileSync(path.join(school, "courses/series-own.md"), "a space folder named courses");
    saveCourses(vaultRoot(), {
      connections: [{
        id: "canvas-x", kind: "canvas", address: "https://x", signedIn: false,
        courses: {
          "1": { name: "Calculus II", folder: "Calculus II", files: {}, links: {}, due: [] },
          "2": { name: "Matrix Algebra", folder: "Matrix Algebra", files: {}, links: {}, due: [] },
        },
      }],
    });
    setCourseAccess("school", "canvas-x/1", ["files"]);
  });

  it("finds only the parts of the courses this space was given", async () => {
    expect(await found(ctx(), "series")).toEqual(["courses/Calculus II/files/series.pdf.md"]);
    expect(await found(ctx(), "grades")).toEqual([]);
    expect(await found(ctx(), "grades", "courses/Calculus II")).toEqual([]);
    await expect(found(ctx(), "series", "courses/Matrix Algebra")).rejects.toThrow();
  });

  it("finds nothing in courses for a space that wasn't given any", async () => {
    const other: ToolCtx = { space: "work", root: work, once: [] };
    expect(await found(other, "series")).toEqual([]);
    expect(await found(other, "series", "courses")).toEqual([]);
  });
});
