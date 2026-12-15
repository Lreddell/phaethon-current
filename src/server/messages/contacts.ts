import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openSqlite, type DatabaseSync } from "./sqlite.ts";
import { handleKey } from "../people/people.ts";

/**
 * Names for phone numbers and addresses from the Contacts app's own
 * databases (`~/Library/Application Support/AddressBook`, one per account
 * under `Sources/`), read only. They need the same Full Disk Access as
 * Messages. Read at most every five minutes; a database that can't be read
 * is skipped, so the worst case is a number shown without a name.
 */

export function contactsDir(): string {
  return process.env.PHAETHON_CONTACTS_DIR || path.join(os.homedir(), "Library", "Application Support", "AddressBook");
}

function databases(dir: string): string[] {
  const out: string[] = [];
  const add = (f: string) => {
    if (fs.existsSync(f)) out.push(f);
  };
  add(path.join(dir, "AddressBook-v22.abcddb"));
  try {
    for (const s of fs.readdirSync(path.join(dir, "Sources"))) add(path.join(dir, "Sources", s, "AddressBook-v22.abcddb"));
  } catch {
    // no accounts
  }
  return out;
}

function readOne(file: string, into: Map<string, string>): void {
  let db: DatabaseSync | undefined;
  try {
    db = openSqlite(file, { readOnly: true });
    const names = new Map<number, string>();
    for (const r of db.prepare("SELECT Z_PK AS id, ZFIRSTNAME AS first, ZLASTNAME AS last, ZORGANIZATION AS org, ZNICKNAME AS nick FROM ZABCDRECORD").all() as {
      id: number;
      first: string | null;
      last: string | null;
      org: string | null;
      nick: string | null;
    }[]) {
      const n = [r.first, r.last].filter((x) => x?.trim()).join(" ").trim() || r.org?.trim() || r.nick?.trim();
      if (n) names.set(r.id, n);
    }
    for (const p of db.prepare("SELECT ZOWNER AS owner, ZFULLNUMBER AS v FROM ZABCDPHONENUMBER").all() as { owner: number; v: string | null }[]) {
      const n = names.get(p.owner);
      const k = p.v ? handleKey(p.v) : "";
      if (n && k && !into.has(k)) into.set(k, n);
    }
    for (const e of db.prepare("SELECT ZOWNER AS owner, ZADDRESS AS v FROM ZABCDEMAILADDRESS").all() as { owner: number; v: string | null }[]) {
      const n = names.get(e.owner);
      const k = e.v ? handleKey(e.v) : "";
      if (n && k && !into.has(k)) into.set(k, n);
    }
  } catch {
    // a locked or older database: its names are simply missing
  } finally {
    db?.close();
  }
}

let cache: { at: number; dir: string; names: Map<string, string> } | undefined;
const TTL = 5 * 60_000;

/** handle key → name, from every Contacts account on this Mac. */
export function contactNames(): Map<string, string> {
  const dir = contactsDir();
  if (cache && cache.dir === dir && Date.now() - cache.at < TTL) return cache.names;
  const names = new Map<string, string>();
  for (const f of databases(dir)) readOne(f, names);
  cache = { at: Date.now(), dir, names };
  return names;
}

export function contactName(handle: string): string | undefined {
  return contactNames().get(handleKey(handle));
}

/** Tests: read Contacts again. */
export function forgetContacts(): void {
  cache = undefined;
}
