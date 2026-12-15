import type { DatabaseSync as Db } from "node:sqlite";

export type DatabaseSync = Db;

/**
 * Node's built-in SQLite, loaded only when Messages or Contacts is read: on
 * Node 22 before 22.13 it needs a flag, and the rest of the core must still
 * start there.
 */
export function openSqlite(file: string, options?: { readOnly?: boolean }): Db {
  const sqlite = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite") | undefined;
  if (!sqlite?.DatabaseSync) throw new Error("This version of Node can’t read Messages; it needs Node 22.13 or later.");
  return options ? new sqlite.DatabaseSync(file, options) : new sqlite.DatabaseSync(file);
}
