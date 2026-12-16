import { canSymlinkFiles, symlink } from "../../../tests/fs.ts";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { afterAll, describe, expect, it, vi } from "vitest";
import { tempHome } from "../../../tests/harness.ts";
import type { Block } from "../core/thread.ts";
import { EMAIL_LIMITS, overLimit } from "../mail/outbox.ts";
import { TEXT_LIMITS } from "../messages/outbox.ts";
import { DOCX_TYPE, FOLDER, cleanName, cliNote, expandIn, removeAttachmentsIn, saveFilesIn, saveUploadsIn, today, type Upload } from "./attachments.ts";
import { docxText, unescapeXml, zipEntry } from "./docx.ts";
import { zipPreview } from "./zip-preview.ts";

const env = tempHome();
afterAll(() => env.cleanup());

let n = 0;
function tempSpace(): string {
  const d = path.join(env.home, `attach-${n++}`);
  fs.mkdirSync(d, { recursive: true });
  return d;
}

const up = (name: string, mediaType: string, bytes: Uint8Array | string): Upload => ({ name, mediaType, data: Buffer.from(bytes).toString("base64") });
const PNG = Buffer.from("\x89PNG\r\n\x1a\n\0\0\0\rIHDR", "latin1");
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]);
const MB = 1024 * 1024;

/** A zip archive with the given entries, stored or deflated (CRC left zero: not checked). */
function zip(entries: [string, Uint8Array | string, boolean][]): Buffer {
  const out: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, raw, deflate] of entries) {
    const data = Buffer.from(raw);
    const packed = deflate ? zlib.deflateRawSync(data) : data;
    const nameB = Buffer.from(name);
    const sizes = Buffer.alloc(16);
    sizes.writeUInt32LE(0, 0);
    sizes.writeUInt32LE(packed.length, 4);
    sizes.writeUInt32LE(data.length, 8);
    sizes.writeUInt16LE(nameB.length, 12);
    const method = Buffer.alloc(2);
    method.writeUInt16LE(deflate ? 8 : 0);
    const local = Buffer.concat([Buffer.from("PK\x03\x04\x14\0\0\0", "latin1"), method, Buffer.alloc(4), sizes, nameB, packed]);
    const off = Buffer.alloc(4);
    off.writeUInt32LE(offset);
    central.push(Buffer.concat([Buffer.from("PK\x01\x02\x14\0\x14\0\0\0", "latin1"), method, Buffer.alloc(4), sizes, Buffer.alloc(10), off, nameB]));
    out.push(local);
    offset += local.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06", 0, "latin1");
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...out, cd, end]);
}

const DOC_XML =
  '<?xml version="1.0"?><w:document xmlns:w="x"><w:body><w:p><w:r><w:t>Test 1</w:t></w:r><w:r><w:tab/><w:t xml:space="preserve"> Oct 14 &amp; 16 </w:t></w:r></w:p><w:p><w:r><w:t>Line</w:t><w:br/><w:t>two &#x2014; &lt;ok&gt; &#233;</w:t><w:t/></w:r></w:p></w:body></w:document>';

const LIMIT = { maxBytes: 1024, tooBig: "Too big" };
const EMAIL = { maxBytes: EMAIL_LIMITS.maxBytes, tooBig: overLimit(EMAIL_LIMITS) };
const TEXT = { maxBytes: TEXT_LIMITS.maxBytes, tooBig: overLimit(TEXT_LIMITS) };

const paths = (refs: Block[]) => refs.map((r) => r.path as string);

describe("files added to an email or a text from its card", () => {
  it("saves any kind of file under attachments/<date>, unique names, all or none", () => {
    const dir = tempSpace();
    const f = (name: string, body: string) => ({ name, data: Buffer.from(body).toString("base64") });
    const paths = saveFilesIn(dir, [f("budget.xlsx", "cells"), f("budget.xlsx", "more cells"), f("../escape.sh", "#!")], LIMIT);
    expect(paths).toEqual([`${FOLDER}/${today()}/budget.xlsx`, `${FOLDER}/${today()}/budget (2).xlsx`, `${FOLDER}/${today()}/escape.sh`]);
    expect(fs.readFileSync(path.join(dir, paths[1]!), "utf8")).toBe("more cells");
    expect(() => saveFilesIn(dir, [f("ok.txt", "x"), f("empty.txt", "")], LIMIT)).toThrow("empty.txt is empty, so nothing was added.");
    expect(fs.readdirSync(path.join(dir, FOLDER, today()))).toHaveLength(3);
    expect(() => saveFilesIn(dir, Array.from({ length: 11 }, (_, i) => f(`${i}.txt`, "x")), LIMIT)).toThrow(/at most 10/);
  });

  it("holds files to the channel's own limit, not a fixed one", () => {
    const dir = tempSpace();
    const big = { name: "video.mov", data: Buffer.alloc(31 * 1024 * 1024, 1).toString("base64") };
    // 31 MB goes in a text (up to 100 MB)…
    expect(saveFilesIn(dir, [big], TEXT)).toEqual([`${FOLDER}/${today()}/video.mov`]);
    // …but not an email, and the reason is the email's.
    expect(() => saveFilesIn(dir, [big], EMAIL)).toThrow("Those files are over 20 MB together, more than most mail services accept. Attach fewer, or share a link instead. Nothing was added.");
    expect(fs.readdirSync(path.join(dir, FOLDER, today()))).toEqual(["video.mov"]);
  });
});

describe("attachments", () => {
  it("dates are UTC days", () => {
    expect(today(0)).toBe("1970-01-01");
    expect(today(20_735 * 86_400_000)).toBe("2026-10-09");
    expect(today(11_016 * 86_400_000 + 86_399_999)).toBe("2000-02-29");
  });

  it("saves, checks and expands", () => {
    const space = tempSpace();
    const refs = saveUploadsIn(space, [up("../../evil notes.md", "", "# hi"), up("pic.png", "image/png", PNG), up("pic.png", "image/png", JPEG)]);
    const ps = paths(refs);
    expect(ps[0]!.startsWith("attachments/") && ps[0]!.endsWith("/evil notes.md")).toBe(true);
    expect(ps[2]!.endsWith("/pic (2).png")).toBe(true);
    expect(refs[2]!.media_type).toBe("image/jpeg");
    expect(refs[0]).toEqual({ type: "phaethon_attachment", path: ps[0], media_type: "text/plain", name: "../../evil notes.md" });
    expect(fs.readFileSync(path.join(space, ps[0]!), "utf8")).toBe("# hi");
    const msgs = [{ role: "user" as const, content: [refs[0]!, refs[1]!, { type: "text", text: "look" }], at: 5 }];
    const wire = expandIn(space, msgs);
    const c = wire[0]!.content;
    expect(c[0]).toMatchObject({ type: "document", source: { type: "text", data: "# hi" } });
    expect((c[1]!.source as { data: string }).data).toBe(PNG.toString("base64"));
    expect(c[2]!.text).toBe("look");
    expect("at" in wire[0]!).toBe(false);
    // A model that can't see pictures gets a note instead.
    expect(expandIn(space, msgs, { images: false, pdf: true })[0]!.content[1]!.type).toBe("text");
    fs.rmSync(path.join(space, ps[1]!));
    expect(expandIn(space, msgs)[0]!.content[1]).toEqual({ type: "text", text: "[The attached file pic.png is no longer in this space.]" });
    const dayDir = path.dirname(path.join(space, ps[0]!));
    const local = saveUploadsIn(space, [up("ok.txt", "text/plain", "x"), up("a.exe", "application/x-msdownload", Buffer.from("MZ\0\0", "latin1")), up("bin.txt", "text/plain", Buffer.from([0xff, 0xfe, 0]))]);
    expect(local.map((r) => r.media_type)).toEqual(["text/plain", "application/octet-stream", "application/octet-stream"]);
    const before = fs.readdirSync(dayDir).length;
    expect(() => saveUploadsIn(space, [up("ok.txt", "text/plain", "x"), up("broken.pdf", "application/pdf", "bad")])).toThrow();
    expect(() => saveUploadsIn(space, [up("big.png", "image/png", Buffer.alloc(5 * MB + 1))])).toThrow("it’s too large (the limit is 5 MB for images)");
    expect(() => saveUploadsIn(space, [up("fake.png", "image/png", "not an image")])).toThrow("it isn’t a PNG, JPEG, GIF or WebP image");
    expect(() => saveUploadsIn(space, [up("fake.pdf", "application/pdf", "hello")])).toThrow("fake.pdf: it isn’t a PDF.");
    expect(() => saveUploadsIn(space, [{ name: "x.txt", mediaType: "", data: "not base64!" }])).toThrow("x.txt: it couldn’t be read.");
    expect(() => saveUploadsIn(space, Array.from({ length: 11 }, (_, i) => up(`${i}.txt`, "", "x")))).toThrow("You can attach up to 10 files to one message.");
    expect(fs.readdirSync(dayDir).length).toBe(before);
  });

  it("accepts any UTF-8 text by its bytes and names every refused file", () => {
    const space = tempSpace();
    const refs = saveUploadsIn(space, [
      up("main.rs", "", "fn main() {}\n"),
      up("Cargo.toml", "application/toml", '[package]\nname = "x"\n'),
      up(".env.example", "application/octet-stream", "API_URL=https://example.com\n"),
      up("Makefile", "", "build:\n\tcargo build # ✓\n"),
      up("notes.weird", "application/x-unknown", ""),
    ]);
    expect(refs.length).toBe(5);
    expect(refs.every((r) => r.media_type === "text/plain")).toBe(true);
    expect(refs[2]!.name).toBe(".env.example");
    expect((refs[2]!.path as string).endsWith("/env.example")).toBe(true);
    const wire = expandIn(space, [{ role: "user" as const, content: refs }]);
    expect(wire[0]!.content[1]).toMatchObject({ title: "Cargo.toml", source: { data: '[package]\nname = "x"\n' } });
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("hi", "utf16le")]);
    const uploads = [
      up("ok.md", "", "fine"),
      up("program", "", Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 1])),
      up("latin1.csv", "text/csv", Buffer.from([0x63, 0xe9])),
      up("utf16.txt", "text/plain", utf16),
      up("huge.log", "", Buffer.alloc(MB + 1, "a")),
      up("a.bin", "", Buffer.from([0, 1, 2])),
    ];
    const saved = saveUploadsIn(space, uploads);
    expect(saved.slice(1).every((r) => r.media_type === "application/octet-stream")).toBe(true);
    for (const [i, ref] of saved.entries()) expect(fs.readFileSync(path.join(space, String(ref.path))).toString("base64")).toBe(uploads[i]!.data);
    const broken = [uploads[0]!, up("bad.png", "image/png", "bad"), up("bad.pdf", "application/pdf", "bad")];
    expect(() => saveUploadsIn(space, broken)).toThrow(/^These files weren’t attached[^]*bad\.png:[^]*bad\.pdf:/);
    expect(() => saveUploadsIn(space, [broken[1]!])).toThrow(/^This file wasn’t attached[^]*bad\.png:/);
  });

  it("turns a Word document into text", () => {
    expect(docxText(zip([["word/document.xml", DOC_XML, false]]))).toBe("Test 1\t Oct 14 & 16 \nLine\ntwo — <ok> é");
    const deflated = zip([
      ["[Content_Types].xml", "<Types/>", true],
      ["word/styles.xml", "<w:styles/>", true],
      ["word/document.xml", DOC_XML, true],
    ]);
    expect(docxText(deflated).startsWith("Test 1\t Oct 14 & 16")).toBe(true);
    expect(() => docxText(Buffer.from("PK\x03\x04 nope", "latin1"))).toThrow();
    expect(() => docxText(zip([["other.xml", "<x/>", false]]))).toThrow("it couldn’t be read as a Word document (.docx)");
    // A bomb larger than the limit is refused, not unpacked.
    expect(zipEntry(zip([["word/document.xml", Buffer.alloc(4096, "a"), true]]), "word/document.xml", 1024)).toBeUndefined();
    expect(unescapeXml("a &amp;&amp; b &unknown; &#65;&#x42; & c")).toBe("a && b &unknown; AB & c");
    const space = tempSpace();
    const refs = saveUploadsIn(space, [up("Essay draft.docx", "", deflated)]);
    expect(refs[0]!.media_type).toBe(DOCX_TYPE);
    expect((refs[0]!.path as string).endsWith(".docx")).toBe(true);
    const wire = expandIn(space, [{ role: "user" as const, content: refs }]);
    expect((wire[0]!.content[0]!.source as { type: string; data: string }).type).toBe("text");
    expect((wire[0]!.content[0]!.source as { data: string }).data).toContain("Oct 14 & 16");
    expect(() => saveUploadsIn(space, [up("broken.docx", DOCX_TYPE, "not a zip")])).toThrow("broken.docx: it couldn’t be read as a Word document");
  });

  it("refuses HEIC off macOS with a plain reason", () => {
    if (process.platform === "darwin") return;
    const heic = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypheic", "latin1"), Buffer.alloc(8)]);
    expect(() => saveUploadsIn(tempSpace(), [up("IMG_1.jpg", "image/jpeg", heic)])).toThrow("HEIC photos can be attached only on a Mac for now.");
  });

  it.skipIf(!canSymlinkFiles)("never writes through a symlink", () => {
    const space = tempSpace();
    const outside = tempSpace();
    const day = path.join(space, FOLDER, today());
    fs.mkdirSync(day, { recursive: true });
    symlink(path.join(outside, "planted.md"), path.join(day, "notes.md"));
    const refs = saveUploadsIn(space, [up("notes.md", "", "mine")]);
    expect(path.basename(refs[0]!.path as string)).toBe("notes (2).md");
    expect(fs.existsSync(path.join(outside, "planted.md"))).toBe(false);
    fs.rmSync(path.join(space, FOLDER), { recursive: true });
    symlink(outside, path.join(space, FOLDER));
    expect(() => saveUploadsIn(space, [up("a.md", "", "x")])).toThrow();
    expect(fs.readdirSync(outside)).toEqual([]);
  });

  it.skipIf(!canSymlinkFiles)("removes only attachments inside the space", () => {
    const space = tempSpace();
    const outside = tempSpace();
    const ps = paths(saveUploadsIn(space, [up("a.md", "", "a"), up("b.md", "", "b")]));
    fs.writeFileSync(path.join(space, "notes.md"), "mine");
    fs.writeFileSync(path.join(outside, "x.md"), "theirs");
    const bad = ["notes.md", "../x.md", "attachments", "attachments/../notes.md", ".phaethon/thread.json", "/etc/hosts"];
    expect(removeAttachmentsIn(space, bad)).toEqual({ removed: 0, failed: bad.length });
    expect(fs.existsSync(path.join(space, "notes.md")) && fs.existsSync(path.join(outside, "x.md"))).toBe(true);
    expect(removeAttachmentsIn(space, ps.slice(0, 1))).toEqual({ removed: 1, failed: 0 });
    expect(fs.existsSync(path.join(space, ps[0]!))).toBe(false);
    expect(fs.existsSync(path.join(space, ps[1]!))).toBe(true);
    expect(removeAttachmentsIn(space, ps.slice(1))).toEqual({ removed: 1, failed: 0 });
    expect(fs.existsSync(path.join(space, FOLDER, today()))).toBe(false);
    expect(fs.statSync(path.join(space, FOLDER)).isDirectory()).toBe(true);
    expect(removeAttachmentsIn(space, ps.slice(0, 1))).toEqual({ removed: 1, failed: 0 });
    const day = path.join(space, FOLDER, "2026-01-01");
    fs.mkdirSync(day, { recursive: true });
    symlink(path.join(outside, "x.md"), path.join(day, "link.md"));
    expect(removeAttachmentsIn(space, ["attachments/2026-01-01/link.md"])).toEqual({ removed: 0, failed: 1 });
    expect(fs.existsSync(path.join(outside, "x.md"))).toBe(true);
  });

  it("names files safely and tells a CLI where they are", () => {
    expect(cleanName(".env.example")).toBe("env.example");
    expect(cleanName("../../evil notes.md")).toBe("evil notes.md");
    expect(cleanName("..")).toBe("file");
    expect(cleanName("a:b*c?.txt")).toBe("a-b-c-.txt");
    const long = cleanName(`${"x".repeat(150)}.pdf`);
    expect([...long].length).toBe(100);
    expect(long.endsWith(".pdf")).toBe(true);
    expect(cliNote([])).toBe("");
    expect(cliNote([{ type: "phaethon_attachment", path: "attachments/d/a.md" }])).toBe("\n\nThe user attached these files, saved in this folder:\n- attachments/d/a.md");
  });
});

/** Builds a zip with optional per-entry flags and forged uncompressed size for testing security bounds. */
function customZip(entries: { name: string; raw: Uint8Array | string; deflate?: boolean; flags?: number; declaredSize?: number }[]): Buffer {
  const out: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const data = Buffer.from(e.raw);
    const packed = e.deflate ? zlib.deflateRawSync(data) : data;
    const nameB = Buffer.from(e.name, "utf8");
    const flags = Buffer.alloc(2);
    flags.writeUInt16LE(e.flags ?? 0);
    const method = Buffer.alloc(2);
    method.writeUInt16LE(e.deflate ? 8 : 0);
    const sizes = Buffer.alloc(16);
    sizes.writeUInt32LE(0, 0);
    sizes.writeUInt32LE(packed.length, 4);
    sizes.writeUInt32LE(e.declaredSize ?? data.length, 8);
    sizes.writeUInt16LE(nameB.length, 12);
    const local = Buffer.concat([Buffer.from("PK\x03\x04\x14\0", "latin1"), flags, method, Buffer.alloc(4), sizes, nameB, packed]);
    const off = Buffer.alloc(4);
    off.writeUInt32LE(offset);
    central.push(Buffer.concat([Buffer.from("PK\x01\x02\x14\0\x14\0", "latin1"), flags, method, Buffer.alloc(4), sizes, Buffer.alloc(10), off, nameB]));
    out.push(local);
    offset += local.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06", 0, "latin1");
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...out, cd, end]);
}

describe("zipPreview and archive expansion", () => {
  it("filters traversal, dotfiles, __MACOSX, bidi, control characters, and duplicates", () => {
    const archive = zip([
      ["../escape.txt", "bad", false],
      ["sub/../escape2.txt", "bad", false],
      ["dir\\win.txt", "bad", false],
      ["C:drive.txt", "bad", false],
      [".env", "SECRET=1", false],
      ["sub/.hidden.txt", "hidden", false],
      ["__MACOSX/._notes.txt", "mac", false],
      ["bidi\u202etxt.md", "bidi", false],
      ["bidi2\u2066.txt", "bidi2", false],
      ["ctrl\x07.txt", "ctrl", false],
      ["ok/notes.md", "hello world", true],
      ["ok/notes.md", "duplicate body", true],
    ]);
    const preview = zipPreview(archive);
    expect(preview).toContain('Visible entries (12 total including directories): "ok/notes.md"');
    expect(preview).toContain("hello world");
    for (const leaked of ["escape", "win.txt", "drive.txt", ".env", "hidden", "__MACOSX", "bidi", "ctrl", "duplicate body"]) {
      expect(preview).not.toContain(leaked);
    }
  });

  it("hides sensitive files and prefixed secrets from both names and excerpts while keeping normal code files", () => {
    const archive = zip([
      ["credentials.json", '{"pw":"1"}', false],
      ["id_rsa", "PRIVATE KEY", false],
      ["ssh/id_ed25519", "SSH KEY", false],
      ["my_credentials.json", '{"pw":"2"}', false],
      ["prod-secrets.json", '{"s":"3"}', false],
      ["gcp_service_account.json", '{"k":"4"}', false],
      ["app_private_key.txt", "KEY5", false],
      ["firebase-adminsdk-abc123.json", '{"fb":"6"}', false],
      ["auth_token.json", '{"tok":"7"}', false],
      ["myCredentials.json", '{"pw":"8"}', false],
      ["secrets/config.txt", "SECRET9", false],
      ["README.md", "# Project\n", false],
      ["src/tokenizer.py", "def tokenize(s): return s.split()\n", false],
      ["src/secretary.ts", "export const ok = true;\n", false],
    ]);
    const preview = zipPreview(archive);
    expect(preview).toContain('"README.md", "src/tokenizer.py", "src/secretary.ts"');
    expect(preview).toContain("# Project");
    expect(preview).toContain("def tokenize(s):");
    expect(preview).toContain("export const ok = true;");
    for (const forbidden of [
      "credentials",
      "id_rsa",
      "id_ed25519",
      "secrets",
      "service_account",
      "private_key",
      "firebase-adminsdk",
      "auth_token",
      "myCredentials",
      "PRIVATE KEY",
      "SECRET9",
    ]) {
      expect(preview).not.toContain(forbidden);
    }
    expect(zipPreview(zip([["credentials.json", "x", false], [".env", "y", false]]))).toBe("");
  });

  it("enforces the 8-file, 16 KB per-file, and 32 KB total excerpt limits without burning budget on invalid UTF-8", () => {
    // 8-file cap: all 10 names appear, only the first 8 get excerpts.
    const ten = zip(Array.from({ length: 10 }, (_, i) => [`f${i}.txt`, `body-${i}`, false] as [string, string, boolean]));
    const tenPreview = zipPreview(ten);
    expect(tenPreview).toContain('"f9.txt"');
    expect(tenPreview).toContain("body-7");
    expect(tenPreview).not.toContain("body-8");
    expect(tenPreview).not.toContain("body-9");

    // 16 KB per-file cap: 20 KB file is listed by name, skipped for excerpt; small file after it is excerpted.
    const perFile = zip([
      ["large.txt", "a".repeat(20 * 1024), true],
      ["small.txt", "still included", false],
    ]);
    const perFilePreview = zipPreview(perFile);
    expect(perFilePreview).toContain('"large.txt", "small.txt"');
    expect(perFilePreview).not.toContain("a".repeat(100));
    expect(perFilePreview).toContain("still included");

    // 32 KB total budget: two 14 KB files (28 KB) fit, a 14 KB third is skipped, and a 3 KB fourth fits in the remaining 4 KB.
    const budgeted = zip([
      ["a.txt", "A".repeat(14 * 1024), false],
      ["b.txt", "B".repeat(14 * 1024), false],
      ["c.txt", "C".repeat(14 * 1024), false],
      ["d.txt", "D".repeat(3 * 1024), false],
    ]);
    const budgetPreview = zipPreview(budgeted);
    expect(budgetPreview).toContain("A".repeat(64));
    expect(budgetPreview).toContain("B".repeat(64));
    expect(budgetPreview).not.toContain("C".repeat(64));
    expect(budgetPreview).toContain("D".repeat(64));

    // Invalid UTF-8 entries (no NUL bytes, invalid UTF-8 sequences) do not burn the 32 KB excerpt budget.
    const invalidUtf8 = Buffer.alloc(16 * 1024, 0xff);
    const utf8Budget = zip([
      ["bad1.txt", invalidUtf8, false],
      ["bad2.txt", invalidUtf8, false],
      ["good.txt", "G".repeat(16 * 1024), false],
    ]);
    const utf8Preview = zipPreview(utf8Budget);
    expect(utf8Preview).toContain('"good.txt"');
    expect(utf8Preview).toContain("G".repeat(16 * 1024));
  });

  it("handles corrupt archives, encrypted entries, and stored or deflate ZIP bombs safely", () => {
    expect(zipPreview(Buffer.from("not a zip archive"))).toBe("");
    expect(zipPreview(Buffer.alloc(10))).toBe("");

    // Encrypted entry is omitted from both Visible entries and excerpts.
    const enc = customZip([
      { name: "locked.txt", raw: "top secret", flags: 1 },
      { name: "open.txt", raw: "public text", flags: 0 },
    ]);
    const encPreview = zipPreview(enc);
    expect(encPreview).not.toContain("locked.txt");
    expect(encPreview).not.toContain("top secret");
    expect(encPreview).toContain('"open.txt"');
    expect(encPreview).toContain("public text");

    // Stored bomb (> 16 KB) and deflate bomb (both honest and forged small declaredSize) are never unpacked.
    const bombs = customZip([
      { name: "stored-bomb.txt", raw: Buffer.alloc(20 * 1024, "S"), deflate: false },
      { name: "deflate-bomb.txt", raw: Buffer.alloc(64 * 1024, "Z"), deflate: true },
      { name: "forged-bomb.txt", raw: Buffer.alloc(64 * 1024, "F"), deflate: true, declaredSize: 128 },
      { name: "safe.txt", raw: "safe content", deflate: true },
    ]);
    const bombPreview = zipPreview(bombs);
    expect(bombPreview).toContain('"safe.txt"');
    expect(bombPreview).toContain("safe content");
    expect(bombPreview).not.toContain("S".repeat(64));
    expect(bombPreview).not.toContain("Z".repeat(64));
    expect(bombPreview).not.toContain("F".repeat(64));
  });

  it("expands application/zip (with caching) and application/octet-stream attachments", () => {
    const space = tempSpace();
    const archive = zip([["hello.txt", "from zip", true], ["credentials.json", "hidden", false]]);
    const refs = saveUploadsIn(space, [
      up("bundle.zip", "application/zip", archive),
      up("blob.bin", "application/octet-stream", Buffer.from([0, 1, 2, 3])),
    ]);
    expect(refs.map((r) => r.media_type)).toEqual(["application/zip", "application/octet-stream"]);

    const msg = [{ role: "user" as const, content: refs }];
    const first = expandIn(space, msg)[0]!.content;
    expect(first[0]!.type).toBe("text");
    expect(first[0]!.text).toContain("Partial ZIP preview.");
    expect(first[0]!.text).toContain('"hello.txt"');
    expect(first[0]!.text).toContain("from zip");
    expect(first[0]!.text).not.toContain("credentials.json");
    expect(first[1]).toEqual({
      type: "text",
      text: `Attached file ${JSON.stringify(refs[1]!.path)} (4 bytes). Stored in the space. Contents were not sent to the model.`,
    });

    // Second expandIn reuses the cached zip preview without re-reading the file from disk.
    const spy = vi.spyOn(fs, "readFileSync");
    try {
      const second = expandIn(space, msg)[0]!.content;
      expect(second[0]!.text).toBe(first[0]!.text);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }

    // Replacing the zip changes size/mtime and invalidates the cache entry.
    const zipPath = path.join(space, String(refs[0]!.path));
    fs.writeFileSync(zipPath, zip([["updated.txt", "new zip body", false]]));
    const third = expandIn(space, msg)[0]!.content;
    expect(third[0]!.text).toContain("new zip body");
    expect(third[0]!.text).not.toContain("from zip");
  });
});
