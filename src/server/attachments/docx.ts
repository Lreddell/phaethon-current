import zlib from "node:zlib";

/**
 * Text from a Word document (.docx), and the minimal zip reader it needs
 * (stored or deflated, no zip64, CRC not checked) with a cap on the unpacked
 * size, so a zip bomb is refused rather than unpacked. ZIP previews use it too.
 */

const MAX_DOCX_XML = 64 * 1024 * 1024;

function u16(b: Uint8Array, i: number): number | undefined {
  return i + 2 <= b.length ? b[i]! | (b[i + 1]! << 8) : undefined;
}

function u32(b: Uint8Array, i: number): number | undefined {
  return i + 4 <= b.length ? (b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16)) + b[i + 3]! * 0x1000000 : undefined;
}

function startsWith(b: Uint8Array, at: number, sig: number[]): boolean {
  if (at < 0 || at + sig.length > b.length) return false;
  return sig.every((x, k) => b[at + k] === x);
}

const EOCD = [0x50, 0x4b, 0x05, 0x06];
const CENTRAL = [0x50, 0x4b, 0x01, 0x02];
const LOCAL = [0x50, 0x4b, 0x03, 0x04];

/** One entry of a zip's central directory. `name` is the raw bytes (normally UTF-8). */
export type ZipItem = { name: Uint8Array; flags: number; method: number; compressed: number; size: number; local: number };

/**
 * The central directory: `total` as the end record says, and up to `max`
 * entries, every one checked to lie before the end record. `whole` says the
 * archive is the plain kind (one disk, no zip64, the directory right before
 * the end record). Undefined when there is no end record or an entry is damaged.
 */
export function zipEntries(zip: Uint8Array, max = Infinity): { total: number; whole: boolean; items: ZipItem[] } | undefined {
  if (zip.length < 22) return undefined;
  const floor = Math.max(0, zip.length - (22 + 0xffff));
  let eocd = -1;
  for (let i = zip.length - 22; i >= floor; i--) {
    if (startsWith(zip, i, EOCD)) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return undefined;
  const total = u16(zip, eocd + 10)!;
  const dirSize = u32(zip, eocd + 12)!;
  let at = u32(zip, eocd + 16)!;
  const whole = u16(zip, eocd + 4) === 0 && u16(zip, eocd + 6) === 0 && total !== 0xffff && at + dirSize === eocd;
  const items: ZipItem[] = [];
  for (let n = 0; n < Math.min(total, max); n++) {
    if (at + 46 > eocd || !startsWith(zip, at, CENTRAL)) return undefined;
    const nameLen = u16(zip, at + 28)!;
    const next = at + 46 + nameLen + u16(zip, at + 30)! + u16(zip, at + 32)!;
    if (next > eocd) return undefined;
    items.push({ name: zip.subarray(at + 46, at + 46 + nameLen), flags: u16(zip, at + 8)!, method: u16(zip, at + 10)!, compressed: u32(zip, at + 20)!, size: u32(zip, at + 24)!, local: u32(zip, at + 42)! });
    at = next;
  }
  return { total, whole, items };
}

/** One entry's bytes, or undefined (encrypted, larger than `limit`, damaged, unknown method). */
export function zipRead(zip: Uint8Array, item: ZipItem, limit: number): Uint8Array | undefined {
  if (item.flags & 1 || item.size > limit) return undefined;
  if (!startsWith(zip, item.local, LOCAL)) return undefined;
  const ln = u16(zip, item.local + 26);
  const le = u16(zip, item.local + 28);
  if (ln === undefined || le === undefined) return undefined;
  const start = item.local + 30 + ln + le;
  if (start + item.compressed > zip.length) return undefined;
  const data = zip.subarray(start, start + item.compressed);
  if (item.method === 0) return data.length === item.size && data.length <= limit ? Uint8Array.from(data) : undefined;
  if (item.method === 8) {
    try {
      return zlib.inflateRawSync(data, { maxOutputLength: Math.max(1, limit) });
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** The bytes of entry `wanted`, or undefined (missing, encrypted, too large, damaged, unknown method). */
export function zipEntry(zip: Uint8Array, wanted: string, limit: number): Uint8Array | undefined {
  const want = Buffer.from(wanted, "utf8");
  const item = zipEntries(zip)?.items.find((i) => Buffer.compare(Buffer.from(i.name), want) === 0);
  return item && zipRead(zip, item, limit);
}

const UNREADABLE = "it couldn’t be read as a Word document (.docx)";

/** The document's text: runs, tabs, breaks and paragraphs. Throws with the attachment refusal reason. */
export function docxText(bytes: Uint8Array): string {
  const xmlBytes = zipEntry(bytes, "word/document.xml", MAX_DOCX_XML);
  if (!xmlBytes) throw new Error(UNREADABLE);
  let xml: string;
  try {
    xml = new TextDecoder("utf-8", { fatal: true }).decode(xmlBytes);
  } catch {
    throw new Error(UNREADABLE);
  }
  let out = "";
  let inText = false;
  let pos = 0;
  for (;;) {
    const open = xml.indexOf("<", pos);
    if (open < 0) break;
    if (inText) out += unescapeXml(xml.slice(pos, open));
    const close = xml.indexOf(">", open);
    if (close < 0) break;
    const tag = xml.slice(open + 1, close);
    pos = close + 1;
    const selfClosing = tag.endsWith("/");
    const name = tag.replace(/\/+$/, "").split(/\s/u)[0] ?? "";
    switch (name) {
      case "w:t":
        inText = !selfClosing;
        break;
      case "/w:t":
        inText = false;
        break;
      case "w:tab":
        out += "\t";
        break;
      case "w:br":
      case "w:cr":
      case "/w:p":
        out += "\n";
        break;
    }
  }
  return out.replace(/\p{White_Space}+$/u, "");
}

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** XML entities; an unknown one, or one whose `;` is more than 12 bytes on, stays as written. */
export function unescapeXml(s: string): string {
  if (!s.includes("&")) return s;
  let out = "";
  let rest = s;
  for (;;) {
    const i = rest.indexOf("&");
    if (i < 0) break;
    out += rest.slice(0, i);
    rest = rest.slice(i);
    const end = rest.indexOf(";");
    if (end < 0 || Buffer.byteLength(rest.slice(0, end)) > 12) {
      out += "&";
      rest = rest.slice(1);
      continue;
    }
    const entity = rest.slice(1, end);
    let ch: string | undefined = NAMED[entity];
    if (ch === undefined) {
      let code: number | undefined;
      if (/^#[xX][0-9a-fA-F]+$/.test(entity)) code = parseInt(entity.slice(2), 16);
      else if (/^#[0-9]+$/.test(entity)) code = parseInt(entity.slice(1), 10);
      if (code !== undefined && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)) ch = String.fromCodePoint(code);
    }
    if (ch !== undefined) {
      out += ch;
      rest = rest.slice(end + 1);
    } else {
      out += "&";
      rest = rest.slice(1);
    }
  }
  return out + rest;
}
