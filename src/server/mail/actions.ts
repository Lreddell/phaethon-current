import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { isNotFound, readJson, writeJsonAtomic } from "../core/fsx.ts";
import { spaceDir } from "../core/vault.ts";
import { Refusal, messageOf } from "../rpc/registry.ts";
import { log } from "../log.ts";
import { resolveLocal } from "../agent/tools/files.ts";
import { accountsFor } from "./access.ts";
import { accountOfRef, destinationMailbox, opsOf } from "./ops.ts";

/**
 * Changes to mail and files that the agent may only propose: moving messages
 * to another mailbox, and saving an attachment into the space. Each is one
 * file in `<space>/.phaethon/mail-actions/`, shown in the conversation as a
 * card that says exactly what would happen. Nothing is done until the person
 * approves it there; approving checks again that the account is still this
 * space's, and that the destination isn't the trash. There is no way to
 * approve one from a tool.
 */

export type MailActionStatus = "proposed" | "running" | "done" | "declined" | "failed";

export type MailActionItem = { ref: string; from: string; subject: string; date: string };

export type MailAction = {
  id: string;
  space: string;
  thread?: string;
  account: string;
  accountName: string;
  kind: "move" | "saveAttachment";
  items: MailActionItem[];
  /** move: the destination mailbox, by its own name in the account. */
  mailbox?: string;
  /** saveAttachment: which file of the message, and the folder in the space it goes to. */
  attachment?: { index: number; name: string; size?: number };
  folder?: string;
  /** saveAttachment, once done: where it was saved, relative to the space. */
  saved?: string;
  status: MailActionStatus;
  created: number;
  updated: number;
  error?: string;
};

export const MAX_ACTION_ITEMS = 25;
/** The largest attachment saved into a space. */
export const MAX_SAVE_BYTES = 50 * 1024 * 1024;
export const DEFAULT_SAVE_FOLDER = "mail-attachments";

const isActionId = (id: unknown): id is string => typeof id === "string" && /^a_[a-z0-9]{6,32}$/.test(id);

function dir(space: string): string {
  return path.join(spaceDir(space), ".phaethon", "mail-actions");
}

function fileOf(space: string, id: string): string {
  if (!isActionId(id)) throw new Refusal("That isn’t a mail action.");
  return path.join(dir(space), `${id}.json`);
}

export function readAction(space: string, id: string): MailAction {
  let a: MailAction | null;
  try {
    a = readJson<MailAction | null>(fileOf(space, id), null);
  } catch (e) {
    throw new Refusal(`That couldn’t be read: ${messageOf(e)}`);
  }
  if (!a) throw new Refusal("That no longer exists.");
  return a;
}

function save(a: MailAction): MailAction {
  a.updated = Date.now();
  writeJsonAtomic(fileOf(a.space, a.id), a, { newline: true });
  return a;
}

export function listActions(space: string): MailAction[] {
  let names: string[];
  try {
    names = fs.readdirSync(dir(space));
  } catch (e) {
    if (isNotFound(e)) return [];
    throw e;
  }
  return names
    .filter((n) => n.endsWith(".json") && isActionId(n.slice(0, -5)))
    .flatMap((n) => {
      try {
        return [readAction(space, n.slice(0, -5))];
      } catch {
        return [];
      }
    })
    .sort((a, b) => b.created - a.created);
}

/** A file name safe to create in the space: no folders, no leading dots, no control characters. */
export function safeFileName(name: string): string {
  const base = String(name)
    .split(/[\\/]/)
    .pop()!
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f:*?"<>|]/g, "_")
    .replace(/^[.\s]+/, "")
    .trim();
  const ext = path.extname(base).slice(0, 16);
  const stem = base.slice(0, base.length - path.extname(base).length).slice(0, 100);
  return stem ? `${stem}${ext}` : `attachment${ext}`;
}

/** Where a file would go: inside the space, under the file tools' rules (never Phaethon's own state, an excluded folder or course files). */
function folderIn(space: string, rel: string): string {
  const clean = rel.trim().replace(/^\.\//, "").replace(/\/+$/, "") || DEFAULT_SAVE_FOLDER;
  const r = resolveLocal({ space, root: spaceDir(space), once: [] }, clean, false);
  if (r.course) throw new Refusal("attachments can't be saved among course files; choose another folder");
  return r.real;
}

function fresh(space: string, a: Omit<MailAction, "id" | "space" | "status" | "created" | "updated">): MailAction {
  if (!a.items.length) throw new Refusal("no messages were given");
  if (a.items.length > MAX_ACTION_ITEMS) throw new Refusal(`at most ${MAX_ACTION_ITEMS} messages at a time`);
  const now = Date.now();
  return save({ ...a, id: `a_${now.toString(36)}${randomBytes(4).toString("hex")}`, space, status: "proposed", created: now, updated: now });
}

const sameAccount = (space: string, items: MailActionItem[]) => {
  const accounts = items.map((i) => accountOfRef(space, i.ref));
  if (new Set(accounts.map((a) => a.key)).size > 1) throw new Refusal("those messages are in different accounts; move each account's messages separately");
  return accounts[0]!;
};

export function proposeMove(space: string, o: { items: MailActionItem[]; mailbox: string; thread?: string }): MailAction {
  if (!o.items.length) throw new Refusal("no messages were given");
  const account = sameAccount(space, o.items);
  return fresh(space, { ...(o.thread ? { thread: o.thread } : {}), account: account.key, accountName: account.name, kind: "move", items: o.items, mailbox: o.mailbox });
}

export function proposeSave(space: string, o: { item: MailActionItem; attachment: { index: number; name: string; size?: number }; folder?: string; thread?: string }): MailAction {
  const account = accountOfRef(space, o.item.ref);
  if ((o.attachment.size ?? 0) > MAX_SAVE_BYTES) throw new Refusal(`that attachment is over ${MAX_SAVE_BYTES / 1024 / 1024} MB, too large to save here`);
  const folder = (o.folder ?? "").trim().replace(/^\.\//, "").replace(/\/+$/, "") || DEFAULT_SAVE_FOLDER;
  folderIn(space, folder);
  return fresh(space, { ...(o.thread ? { thread: o.thread } : {}), account: account.key, accountName: account.name, kind: "saveAttachment", items: [o.item], attachment: o.attachment, folder });
}

async function runSave(a: MailAction): Promise<string> {
  const folder = folderIn(a.space, a.folder ?? DEFAULT_SAVE_FOLDER);
  fs.mkdirSync(folder, { recursive: true });
  const name = safeFileName(a.attachment!.name);
  const ext = path.extname(name);
  let dest = path.join(folder, name);
  // Never over a file that is already there.
  for (let n = 2; fs.existsSync(dest); n++) dest = path.join(folder, `${name.slice(0, name.length - ext.length)} (${n})${ext}`);
  const account = accountOfRef(a.space, a.items[0]!.ref);
  await opsOf(account).saveAttachment(a.items[0]!.ref, a.attachment!.index, a.attachment!.name, dest);
  let st: fs.Stats;
  try {
    st = fs.lstatSync(dest);
  } catch {
    throw new Error("The mail app didn’t save the file. It may not be downloaded yet: open the message in the mail app, then try again.");
  }
  if (!st.isFile() || st.size > MAX_SAVE_BYTES) {
    fs.rmSync(dest, { force: true });
    throw new Error(st.isFile() ? "That attachment is too large to save here." : "The mail app didn’t save a file.");
  }
  return path.relative(fs.realpathSync(spaceDir(a.space)), fs.realpathSync(dest)).split(path.sep).join("/");
}

async function runMove(a: MailAction): Promise<void> {
  const account = sameAccount(a.space, a.items);
  const ops = opsOf(account);
  // Checked again now: the mailbox must still be there, and never the trash or junk.
  const mailbox = destinationMailbox(await ops.mailboxes(account.key), a.mailbox ?? "");
  await ops.move(account.key, a.items.map((i) => i.ref), mailbox);
}

/** The person said yes: do it now. Only they can call this (it is not a tool). */
export async function approveAction(space: string, id: string): Promise<MailAction> {
  const a = readAction(space, id);
  if (a.status !== "proposed" && a.status !== "failed") throw new Refusal(a.status === "done" ? "That was already done." : a.status === "declined" ? "That was declined." : "That is already under way.");
  if (!accountsFor(space).some((x) => x.key === a.account)) return save({ ...a, status: "failed", error: "That account is no longer set up for this space, so nothing was changed." });
  save({ ...a, status: "running", error: undefined });
  try {
    if (a.kind === "move") await runMove(a);
    else return save({ ...readAction(space, id), status: "done", saved: await runSave(a), error: undefined });
    return save({ ...readAction(space, id), status: "done", error: undefined });
  } catch (e) {
    log.warn("mail action failed", { kind: a.kind, error: messageOf(e) });
    return save({ ...readAction(space, id), status: "failed", error: messageOf(e) });
  }
}

export function declineAction(space: string, id: string): MailAction {
  const a = readAction(space, id);
  if (a.status !== "proposed" && a.status !== "failed") return a;
  return save({ ...a, status: "declined", error: undefined });
}

/** At startup: one that was under way when Phaethon closed may or may not have happened. */
export function recoverActions(spaces: string[]): number {
  let n = 0;
  for (const space of spaces) {
    let list: MailAction[] = [];
    try {
      list = listActions(space);
    } catch {
      continue;
    }
    for (const a of list) {
      if (a.status !== "running") continue;
      save({ ...a, status: "failed", error: "Phaethon closed while this was under way; check your mail app before trying again." });
      n++;
    }
  }
  return n;
}
