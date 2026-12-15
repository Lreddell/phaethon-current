import os from "node:os";
import path from "node:path";
import { openSqlite, type DatabaseSync } from "./sqlite.ts";

/**
 * Reads the Messages app's own database, `~/Library/Messages/chat.db`, read
 * only. macOS guards that folder: the app needs Full Disk Access, and without
 * it opening the file fails with "authorization denied", which is turned into
 * {@link MessagesAccessError} so Settings can say what to do.
 *
 * Measured on a Mac with 158,000 messages in 660 conversations: listing the
 * conversations with their newest message takes about 40 ms, reading one
 * conversation's latest 50 messages a few ms. Dates are nanoseconds since
 * 2001 (seconds on Macs before 10.13), too large for a JavaScript number,
 * so SQL turns them into milliseconds since 1970 before they're read. Newer
 * messages keep their text only in `attributedBody`, a serialized
 * NSAttributedString, which {@link decodeAttributedBody} reads.
 */

export class MessagesAccessError extends Error {
  constructor(
    message: string,
    readonly code: "fullDiskAccess" | "missing" | "unreadable",
  ) {
    super(message);
  }
}

export const FULL_DISK_ACCESS =
  "Phaethon needs Full Disk Access to read your messages. Turn it on for Phaethon in System Settings › Privacy & Security › Full Disk Access, then check again.";

export function messagesDbPath(): string {
  return process.env.PHAETHON_MESSAGES_DB || path.join(os.homedir(), "Library", "Messages", "chat.db");
}

/** Milliseconds since 1970 from a Messages date column (ns since 2001, or seconds before macOS 10.13). */
const at = (col: string) => `((CASE WHEN ${col} > 1000000000000 THEN ${col} / 1000000 ELSE ${col} * 1000 END) + 978307200000)`;

/** Opens chat.db read only, for one read; the caller closes it. */
export function openMessagesDb(file = messagesDbPath()): DatabaseSync {
  try {
    const db = openSqlite(file, { readOnly: true });
    // Fails here, not at open, when macOS withholds the file.
    db.prepare("SELECT 1 FROM chat LIMIT 1").get();
    return db;
  } catch (e) {
    const m = String((e as Error).message ?? e);
    if (/authori[sz]ation denied|not permitted|EPERM|EACCES/i.test(m)) throw new MessagesAccessError(FULL_DISK_ACCESS, "fullDiskAccess");
    if (/unable to open|no such file|ENOENT|SQLITE_CANTOPEN/i.test(m)) {
      // The folder is there but the file can't be opened: on a Mac, that is the privacy guard too.
      if (process.platform === "darwin" && !process.env.PHAETHON_MESSAGES_DB) throw new MessagesAccessError(FULL_DISK_ACCESS, "fullDiskAccess");
      throw new MessagesAccessError("The Messages database isn’t on this computer. Messages has to be set up here first.", "missing");
    }
    throw new MessagesAccessError(`The Messages database couldn’t be read: ${m.slice(0, 200)}`, "unreadable");
  }
}

export function withDb<T>(f: (db: DatabaseSync, has: (table: string, col: string) => boolean) => T): T {
  const db = openMessagesDb();
  const cols = new Map<string, Set<string>>();
  const has = (table: string, col: string) => {
    let s = cols.get(table);
    if (!s) {
      s = new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name));
      cols.set(table, s);
    }
    return s.has(col);
  };
  try {
    return f(db, has);
  } finally {
    db.close();
  }
}

/**
 * The text of an `attributedBody`: a typedstream holding an NSAttributedString,
 * whose string follows the class name "NSString", a "+" and its length (one
 * byte, or 0x81 and two bytes, 0x82 and four). Inline attachments stand in the
 * text as U+FFFC; they are dropped here (the attachments are listed apart).
 */
export function decodeAttributedBody(blob: Uint8Array | null | undefined): string | null {
  if (!blob || !blob.length) return null;
  const b = Buffer.from(blob.buffer, blob.byteOffset, blob.byteLength);
  const name = b.indexOf("NSString");
  if (name < 0) return null;
  const plus = b.indexOf(0x2b, name + 8);
  if (plus < 0 || plus - name > 24) return null;
  let i = plus + 1;
  let len = b[i];
  if (len === undefined) return null;
  i++;
  if (len === 0x81) {
    if (i + 2 > b.length) return null;
    len = b.readUInt16LE(i);
    i += 2;
  } else if (len === 0x82) {
    if (i + 4 > b.length) return null;
    len = b.readUInt32LE(i);
    i += 4;
  } else if (len > 0x7f) return null;
  if (i + len > b.length) return null;
  return b.subarray(i, i + len).toString("utf8").replace(/\uFFFC/g, "");
}

export type ChatRow = {
  rowid: number;
  guid: string;
  /** 43: a group; 45: one other person. */
  group: boolean;
  identifier: string;
  service: string;
  displayName: string;
  /** Handles (phone numbers, addresses) of the others in it. */
  members: string[];
  /** Milliseconds since 1970 of its newest message, or 0. */
  last: number;
  unread: number;
};

/** Conversations newest first; with `guids`, only those. */
export function listChats(opts: { limit?: number; guids?: string[]; unreadSinceMs?: number } = {}): ChatRow[] {
  return withDb((db) => {
    const where = opts.guids ? `WHERE c.guid IN (${opts.guids.map(() => "?").join(",") || "NULL"})` : "";
    const rows = db
      .prepare(
        `SELECT c.ROWID AS rowid, c.guid AS guid, c.style AS style, c.chat_identifier AS identifier, c.service_name AS service, c.display_name AS displayName,
           (SELECT MAX(${at("cm.message_date")}) FROM chat_message_join cm WHERE cm.chat_id = c.ROWID) AS last
         FROM chat c ${where} ORDER BY last IS NULL, last DESC LIMIT ?`,
      )
      .all(...(opts.guids ?? []), opts.limit ?? 500) as { rowid: number; guid: string; style: number; identifier: string | null; service: string | null; displayName: string | null; last: number | null }[];
    if (!rows.length) return [];
    const ids = rows.map((r) => r.rowid);
    const marks = ids.map(() => "?").join(",");
    const members = new Map<number, string[]>();
    for (const m of db.prepare(`SELECT j.chat_id AS chat, h.id AS handle FROM chat_handle_join j JOIN handle h ON h.ROWID = j.handle_id WHERE j.chat_id IN (${marks})`).all(...ids) as { chat: number; handle: string }[]) {
      const l = members.get(m.chat) ?? [];
      if (!l.includes(m.handle)) l.push(m.handle);
      members.set(m.chat, l);
    }
    const unread = new Map<number, number>();
    const since = opts.unreadSinceMs ?? Date.now() - 30 * 86_400_000;
    for (const u of db
      .prepare(
        `SELECT cm.chat_id AS chat, COUNT(*) AS n FROM chat_message_join cm JOIN message m ON m.ROWID = cm.message_id
         WHERE cm.chat_id IN (${marks}) AND m.is_from_me = 0 AND m.is_read = 0 AND ${at("cm.message_date")} >= ? GROUP BY cm.chat_id`,
      )
      .all(...ids, since) as { chat: number; n: number }[])
      unread.set(u.chat, u.n);
    return rows.map((r) => ({
      rowid: r.rowid,
      guid: r.guid,
      group: r.style === 43,
      identifier: r.identifier ?? "",
      service: r.service ?? "",
      displayName: (r.displayName ?? "").trim(),
      members: members.get(r.rowid) ?? (r.style === 43 || !r.identifier ? [] : [r.identifier]),
      last: r.last ?? 0,
      unread: unread.get(r.rowid) ?? 0,
    }));
  });
}

export type MessageRow = {
  id: number;
  guid: string;
  at: number;
  mine: boolean;
  /** The sender's handle; "" for the person's own messages. */
  from: string;
  text: string;
  read: boolean;
  service: string;
  attachments: { name: string; mime: string; bytes: number }[];
  /** A reaction to another message ("Loved", "Liked", an emoji), with what it reacted to. */
  reaction?: { verb: string; to: string };
  /** Sending failed (only the person's own messages). */
  failed: boolean;
};

const REACTIONS: Record<number, string> = { 2000: "Loved", 2001: "Liked", 2002: "Disliked", 2003: "Laughed at", 2004: "Emphasized", 2005: "Questioned", 2006: "Reacted to" };

/** Messages of one conversation, newest first, at most `limit`, in [since, before). */
export function readMessages(chatRowid: number, opts: { since?: number; before?: number; limit: number; text?: string; from?: string[] }): MessageRow[] {
  return readMessagesIn([chatRowid], opts).map((m) => m.row);
}

/** Messages of several conversations, newest first. `text` keeps those containing it (case ignored). */
export function readMessagesIn(chatRowids: number[], opts: { since?: number; before?: number; limit: number; text?: string; from?: string[] }): { chat: number; row: MessageRow }[] {
  if (!chatRowids.length) return [];
  return withDb((db, has) => {
    const opt = (col: string, as: string, fallback = "NULL") => (has("message", col) ? `m.${col} AS ${as}` : `${fallback} AS ${as}`);
    const conds = [`cm.chat_id IN (${chatRowids.map(() => "?").join(",")})`];
    const params: (number | string)[] = [...chatRowids];
    if (has("message", "item_type")) conds.push("m.item_type = 0");
    if (opts.since !== undefined) {
      conds.push(`${at("cm.message_date")} >= ?`);
      params.push(opts.since);
    }
    if (opts.before !== undefined) {
      conds.push(`${at("cm.message_date")} < ?`);
      params.push(opts.before);
    }
    if (opts.from?.length) {
      conds.push(`m.is_from_me = 0 AND h.id IN (${opts.from.map(() => "?").join(",")})`);
      params.push(...opts.from);
    }
    // Text kept only in attributedBody can't be matched in SQL: those rows are read and matched below.
    const want = opts.text?.trim().toLowerCase();
    if (want) {
      conds.push(`(m.text LIKE ? ESCAPE '\\' ${has("message", "attributedBody") ? "OR ((m.text IS NULL OR m.text = '') AND m.attributedBody IS NOT NULL)" : ""})`);
      params.push(`%${want.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    }
    const scan = want ? Math.max(opts.limit * 20, 2000) : opts.limit;
    const rows = db
      .prepare(
        `SELECT cm.chat_id AS chat, m.ROWID AS id, m.guid AS guid, ${at("cm.message_date")} AS at, m.is_from_me AS mine, h.id AS sender, m.text AS text,
           ${opt("attributedBody", "body")}, ${opt("is_read", "isRead", "1")}, ${opt("service", "service", "''")},
           ${opt("associated_message_type", "atype", "0")}, ${opt("associated_message_guid", "aguid")}, ${has("message", "associated_message_emoji") ? "m.associated_message_emoji" : "NULL"} AS aemoji,
           ${opt("cache_has_attachments", "hasFiles", "0")}, ${opt("error", "err", "0")}
         FROM chat_message_join cm JOIN message m ON m.ROWID = cm.message_id LEFT JOIN handle h ON h.ROWID = m.handle_id
         WHERE ${conds.join(" AND ")} ORDER BY cm.message_date DESC LIMIT ?`,
      )
      .all(...params, scan) as {
      chat: number;
      id: number;
      guid: string;
      at: number;
      mine: number;
      sender: string | null;
      text: string | null;
      body: Uint8Array | null;
      isRead: number;
      service: string | null;
      atype: number | null;
      aguid: string | null;
      aemoji: string | null;
      hasFiles: number;
      err: number | null;
    }[];
    const out: { chat: number; row: MessageRow; aguid?: string; atype: number; aemoji?: string }[] = [];
    for (const r of rows) {
      const atype = r.atype ?? 0;
      // A reaction taken back, or one of Messages' own bookkeeping rows.
      if (atype >= 3000) continue;
      const text = (r.text && r.text.replace(/\uFFFC/g, "").trim()) || decodeAttributedBody(r.body)?.trim() || "";
      if (want && !text.toLowerCase().includes(want)) continue;
      out.push({
        chat: r.chat,
        row: { id: r.id, guid: r.guid, at: r.at, mine: r.mine === 1, from: r.mine === 1 ? "" : (r.sender ?? ""), text, read: r.isRead === 1, service: r.service ?? "", attachments: [], failed: r.mine === 1 && (r.err ?? 0) !== 0 },
        atype,
        ...(r.aguid ? { aguid: r.aguid } : {}),
        ...(r.aemoji ? { aemoji: r.aemoji } : {}),
      });
      if (out.length >= opts.limit) break;
    }
    // Attachments, by message.
    const withFiles = rows.filter((r) => r.hasFiles).map((r) => r.id);
    if (withFiles.length && has("attachment", "transfer_name")) {
      const byMessage = new Map<number, MessageRow["attachments"]>();
      for (const a of db
        .prepare(
          `SELECT j.message_id AS message, a.transfer_name AS name, a.filename AS file, a.mime_type AS mime, a.total_bytes AS bytes FROM message_attachment_join j JOIN attachment a ON a.ROWID = j.attachment_id WHERE j.message_id IN (${withFiles.map(() => "?").join(",")})`,
        )
        .all(...withFiles) as { message: number; name: string | null; file: string | null; mime: string | null; bytes: number | null }[]) {
        const l = byMessage.get(a.message) ?? [];
        l.push({ name: a.name || path.basename(a.file ?? "") || "attachment", mime: a.mime ?? "", bytes: a.bytes ?? 0 });
        byMessage.set(a.message, l);
      }
      for (const o of out) o.row.attachments = byMessage.get(o.row.id) ?? [];
    }
    // What each reaction was to.
    const targets = [...new Set(out.filter((o) => o.atype >= 2000 && o.aguid).map((o) => o.aguid!.replace(/^(p:\d+\/|bp:)/, "")))];
    if (targets.length) {
      const texts = new Map<string, string>();
      for (const t of db.prepare(`SELECT m.guid AS guid, m.text AS text, ${opt("attributedBody", "body")} FROM message m WHERE m.guid IN (${targets.map(() => "?").join(",")})`).all(...targets) as { guid: string; text: string | null; body: Uint8Array | null }[])
        texts.set(t.guid, (t.text && t.text.replace(/\uFFFC/g, "").trim()) || decodeAttributedBody(t.body)?.trim() || "an attachment");
      for (const o of out) {
        if (o.atype < 2000 || !o.aguid) continue;
        const verb = o.atype === 2006 && o.aemoji ? `Reacted ${o.aemoji} to` : (REACTIONS[o.atype] ?? "Reacted to");
        o.row.reaction = { verb, to: texts.get(o.aguid.replace(/^(p:\d+\/|bp:)/, "")) ?? "a message" };
      }
    }
    return out.map((o) => ({ chat: o.chat, row: o.row }));
  });
}

/** The person's own message of this text in the conversation since `since`, if Messages has recorded it. */
export function findOwnMessage(chatRowid: number, text: string, since: number): { failed: boolean } | null {
  const hit = readMessages(chatRowid, { since, limit: 30 }).find((m) => m.mine && m.text.trim() === text.trim());
  return hit ? { failed: hit.failed } : null;
}

/** The person's own message since `since` carrying a file of this name (Messages keeps the name it was sent with), or null. */
export function findOwnAttachment(chatRowid: number, name: string, since: number): { failed: boolean } | null {
  const hit = readMessages(chatRowid, { since, limit: 30 }).find((m) => m.mine && m.attachments.some((a) => a.name === name));
  return hit ? { failed: hit.failed } : null;
}

export function chatRowid(guid: string): number | undefined {
  return withDb((db) => (db.prepare("SELECT ROWID AS id FROM chat WHERE guid = ?").get(guid) as { id: number } | undefined)?.id);
}
