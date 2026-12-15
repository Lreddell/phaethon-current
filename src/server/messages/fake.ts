import fs from "node:fs";
import path from "node:path";
import { openSqlite, type DatabaseSync } from "./sqlite.ts";

/**
 * A small Messages database and Contacts database with the columns Phaethon
 * reads, for tests and the end-to-end suite (`PHAETHON_MESSAGES_DB`,
 * `PHAETHON_CONTACTS_DIR`). Never used against the real ones: a fake send
 * (`PHAETHON_FAKE_MESSAGES_SENT`) writes its message into this database the
 * way Messages would, so reading it back is tested too.
 */

const NS = 1_000_000n;
const EPOCH_2001 = 978_307_200_000;
/** Messages' own date: nanoseconds since 2001. */
export const appleDate = (ms: number) => BigInt(ms - EPOCH_2001) * NS;

/** An `attributedBody` as Messages writes one: enough of a typedstream for the decoder. */
export function attributedBody(text: string): Uint8Array {
  const bytes = Buffer.from(text, "utf8");
  const len = bytes.length < 0x80 ? Buffer.from([bytes.length]) : Buffer.concat([Buffer.from([0x81]), Buffer.from([bytes.length & 0xff, bytes.length >> 8])]);
  return Buffer.concat([Buffer.from([0x04, 0x0b]), Buffer.from("streamtyped"), Buffer.from([0x81, 0xe8, 0x03, 0x84, 0x01, 0x40, 0x84, 0x84, 0x84]), Buffer.from("NSMutableAttributedString"), Buffer.from([0x00, 0x84, 0x84]), Buffer.from("NSAttributedString"), Buffer.from([0x00, 0x84, 0x84]), Buffer.from("NSObject"), Buffer.from([0x00, 0x85, 0x92, 0x84, 0x84, 0x84]), Buffer.from("NSString"), Buffer.from([0x01, 0x94, 0x84, 0x01, 0x2b]), len, bytes, Buffer.from([0x86, 0x84, 0x02, 0x69, 0x49])]);
}

export type FakeChat = { guid: string; group?: boolean; name?: string; service?: string; members: string[] };
export type FakeMessage = { chat: string; from?: string; text: string; at: number; read?: boolean; inBody?: boolean; attachment?: { name: string; mime: string; bytes: number }; reactionTo?: { guid: string; type: number }; guid?: string };

const SCHEMA = `
CREATE TABLE chat (ROWID INTEGER PRIMARY KEY AUTOINCREMENT, guid TEXT UNIQUE NOT NULL, style INTEGER, chat_identifier TEXT, service_name TEXT, display_name TEXT);
CREATE TABLE handle (ROWID INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL, service TEXT);
CREATE TABLE chat_handle_join (chat_id INTEGER, handle_id INTEGER);
CREATE TABLE message (ROWID INTEGER PRIMARY KEY AUTOINCREMENT, guid TEXT UNIQUE NOT NULL, text TEXT, attributedBody BLOB, handle_id INTEGER DEFAULT 0, service TEXT, date INTEGER, is_from_me INTEGER DEFAULT 0, is_read INTEGER DEFAULT 0, item_type INTEGER DEFAULT 0, associated_message_type INTEGER DEFAULT 0, associated_message_guid TEXT, associated_message_emoji TEXT, cache_has_attachments INTEGER DEFAULT 0, error INTEGER DEFAULT 0);
CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER, message_date INTEGER);
CREATE TABLE attachment (ROWID INTEGER PRIMARY KEY AUTOINCREMENT, guid TEXT, filename TEXT, mime_type TEXT, transfer_name TEXT, total_bytes INTEGER);
CREATE TABLE message_attachment_join (message_id INTEGER, attachment_id INTEGER);
CREATE INDEX cmj ON chat_message_join (chat_id, message_date);
`;

let seq = 0;

export function writeFakeMessages(file: string, chats: FakeChat[], messages: FakeMessage[]): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.rmSync(file, { force: true });
  const db = openSqlite(file);
  try {
    db.exec(SCHEMA);
    const handles = new Map<string, number | bigint>();
    const handleId = (h: string) => {
      let id = handles.get(h);
      if (id === undefined) {
        id = db.prepare("INSERT INTO handle (id, service) VALUES (?, 'iMessage')").run(h).lastInsertRowid;
        handles.set(h, id);
      }
      return id;
    };
    const chatIds = new Map<string, number | bigint>();
    for (const c of chats) {
      const id = db.prepare("INSERT INTO chat (guid, style, chat_identifier, service_name, display_name) VALUES (?, ?, ?, ?, ?)").run(c.guid, c.group ? 43 : 45, c.group ? c.guid.split(";").pop()! : c.members[0]!, c.service ?? "iMessage", c.name ?? "").lastInsertRowid;
      chatIds.set(c.guid, id);
      for (const m of c.members) db.prepare("INSERT INTO chat_handle_join VALUES (?, ?)").run(id, handleId(m));
    }
    for (const m of messages) insertMessage(db, chatIds.get(m.chat)!, m.from ? handleId(m.from) : 0, m);
  } finally {
    db.close();
  }
}

function insertMessage(db: DatabaseSync, chat: number | bigint, handle: number | bigint, m: FakeMessage): void {
  const guid = m.guid ?? `fake-${Date.now().toString(36)}-${++seq}`;
  const date = appleDate(m.at);
  const id = db
    .prepare(
      "INSERT INTO message (guid, text, attributedBody, handle_id, service, date, is_from_me, is_read, associated_message_type, associated_message_guid, cache_has_attachments) VALUES (?, ?, ?, ?, 'iMessage', ?, ?, ?, ?, ?, ?)",
    )
    .run(guid, m.inBody ? null : m.text, m.inBody ? attributedBody(m.text) : null, handle, date, m.from ? 0 : 1, m.read === false ? 0 : 1, m.reactionTo?.type ?? 0, m.reactionTo ? `p:0/${m.reactionTo.guid}` : null, m.attachment ? 1 : 0).lastInsertRowid;
  db.prepare("INSERT INTO chat_message_join VALUES (?, ?, ?)").run(chat, id, date);
  if (m.attachment) {
    const a = db.prepare("INSERT INTO attachment (guid, filename, mime_type, transfer_name, total_bytes) VALUES (?, ?, ?, ?, ?)").run(`${guid}-a`, `~/Library/Messages/Attachments/${m.attachment.name}`, m.attachment.mime, m.attachment.name, m.attachment.bytes).lastInsertRowid;
    db.prepare("INSERT INTO message_attachment_join VALUES (?, ?)").run(id, a);
  }
}

/** A fake send: the person's own message (and each file, as its own message), written into the fake database as Messages would. */
export function recordFakeSend(file: string, chat: string, text: string, files: { name: string; bytes: number }[] = []): void {
  const db = openSqlite(file);
  try {
    const row = db.prepare("SELECT ROWID AS id FROM chat WHERE guid = ?").get(chat) as { id: number } | undefined;
    if (!row) return;
    for (const f of files) insertMessage(db, row.id, 0, { chat, text: "\uFFFC", at: Date.now(), attachment: { name: f.name, mime: "", bytes: f.bytes } });
    if (text) insertMessage(db, row.id, 0, { chat, text, at: Date.now() });
  } finally {
    db.close();
  }
}

/** A Contacts database with these people. */
export function writeFakeContacts(dir: string, people: { first: string; last?: string; phones?: string[]; emails?: string[] }[]): void {
  const file = path.join(dir, "Sources", "fake", "AddressBook-v22.abcddb");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.rmSync(file, { force: true });
  const db = openSqlite(file);
  try {
    db.exec(`CREATE TABLE ZABCDRECORD (Z_PK INTEGER PRIMARY KEY, ZFIRSTNAME TEXT, ZLASTNAME TEXT, ZORGANIZATION TEXT, ZNICKNAME TEXT);
      CREATE TABLE ZABCDPHONENUMBER (Z_PK INTEGER PRIMARY KEY, ZOWNER INTEGER, ZFULLNUMBER TEXT);
      CREATE TABLE ZABCDEMAILADDRESS (Z_PK INTEGER PRIMARY KEY, ZOWNER INTEGER, ZADDRESS TEXT);`);
    people.forEach((p, i) => {
      db.prepare("INSERT INTO ZABCDRECORD (Z_PK, ZFIRSTNAME, ZLASTNAME) VALUES (?, ?, ?)").run(i + 1, p.first, p.last ?? null);
      for (const n of p.phones ?? []) db.prepare("INSERT INTO ZABCDPHONENUMBER (ZOWNER, ZFULLNUMBER) VALUES (?, ?)").run(i + 1, n);
      for (const e of p.emails ?? []) db.prepare("INSERT INTO ZABCDEMAILADDRESS (ZOWNER, ZADDRESS) VALUES (?, ?)").run(i + 1, e);
    });
  } finally {
    db.close();
  }
}
