import { Refusal } from "../rpc/registry.ts";
import { accountsFor, appOf, connector } from "./access.ts";
import { AppleMailOps } from "./apple-mail-ops.ts";
import { OutlookOps } from "./outlook-ops.ts";
import { MAILBOX_NAMES, decodeRef, pickMailbox, type MailAccount, type MailApp, type MailConnector, type MailMessage, type MailQuery, type MailSummary } from "./types.ts";

/**
 * What the agent's mail tools need beyond a connector's list, read and send:
 * a richer search, a message with its attachments, saving one, and the safe
 * changes (read, flag, move). It is one interface for every kind of mail
 * account, so a backend that talks to a service directly (Gmail, Microsoft
 * Graph, IMAP) plugs in by implementing it: on its connector, or registered
 * here for its app. A connector with neither still searches and reads through
 * `list` and `read`; the rest say they aren't supported for that account.
 */

export type MailHit = MailSummary & { flagged?: boolean; attachments?: number };

export type MailAttachment = { name: string; size?: number; mime?: string };

export type MailFull = MailMessage & { flagged?: boolean; attachments: MailAttachment[] };

export type MailSearch = MailQuery & {
  /** ISO time; only mail received before it. */
  before?: string;
  /** Matches the subject only. */
  subject?: string;
  flagged?: boolean;
  hasAttachment?: boolean;
};

export interface MailOps {
  search(q: MailSearch): Promise<MailHit[]>;
  readFull(ref: string, maxBody: number): Promise<MailFull>;
  /** The account's mailbox names, as the app has them. */
  mailboxes(account: string): Promise<string[]>;
  /** Writes attachment `index` of the message to `dest` (an absolute path that doesn't exist yet). `name` is checked against the attachment found there. */
  saveAttachment(ref: string, index: number, name: string, dest: string): Promise<void>;
  /** Marks messages read or unread, flagged or not. Returns how many were changed. */
  setFlags(refs: string[], change: { read?: boolean; flagged?: boolean }): Promise<number>;
  /** Moves messages of one account to one of its mailboxes, by the mailbox's own name. Returns how many moved. */
  move(account: string, refs: string[], mailbox: string): Promise<number>;
}

const OPS_METHODS = ["search", "readFull", "mailboxes", "saveAttachment", "setFlags", "move"] as const;

function isOps(c: unknown): c is MailOps {
  return !!c && OPS_METHODS.every((m) => typeof (c as Record<string, unknown>)[m] === "function");
}

const unsupported = (what: string) => new Refusal(`${what} isn’t supported for this kind of mail account yet`);

/** Search and read through a plain connector; nothing else. */
export function basicOps(c: MailConnector): MailOps {
  return {
    async search(q) {
      if (q.flagged) throw unsupported("Searching flagged mail");
      if (q.hasAttachment) throw unsupported("Searching by attachment");
      const { before, subject, flagged: _f, hasAttachment: _h, ...base } = q;
      const narrowed = !!before || !!subject;
      const list = await c.list({ ...base, ...(subject && !base.text ? { text: subject } : {}), limit: narrowed ? 100 : q.limit });
      const end = before ? Date.parse(before) : Infinity;
      const s = subject?.toLowerCase();
      return list.filter((m) => Date.parse(m.date) < end && (!s || m.subject.toLowerCase().includes(s))).slice(0, q.limit);
    },
    async readFull(ref, maxBody) {
      const m = await c.read(ref);
      const long = m.body.length > maxBody;
      return { ...m, body: long ? m.body.slice(0, maxBody) : m.body, truncated: m.truncated || long, attachments: [] };
    },
    async mailboxes() {
      throw unsupported("Listing mailboxes");
    },
    async saveAttachment() {
      throw unsupported("Saving an attachment");
    },
    async setFlags() {
      throw unsupported("Marking mail");
    },
    async move() {
      throw unsupported("Moving mail");
    },
  };
}

const registered = new Map<MailApp, () => MailOps>([
  ["apple-mail", () => new AppleMailOps()],
  ["outlook", () => new OutlookOps()],
]);
const built = new Map<MailApp, MailOps>();

/** A backend's operations for its app (a later Gmail, Graph or IMAP backend registers here). */
export function registerMailOps(app: MailApp, make: () => MailOps): void {
  registered.set(app, make);
  built.delete(app);
}

export function opsFor(app: MailApp): MailOps {
  const c = connector(app);
  if (isOps(c)) return c;
  let o = built.get(app);
  if (!o) {
    o = registered.get(app)?.() ?? basicOps(c);
    built.set(app, o);
  }
  return o;
}

/** The account a message ref belongs to, when this space may use it; refuses any other. */
export function accountOfRef(space: string, ref: string): MailAccount {
  const r = decodeRef(ref);
  const key = `${r.app}:${r.account}`;
  const a = accountsFor(space).find((x) => x.key === key);
  if (!a) throw new Refusal("that message is in an account this space can't use");
  return a;
}

export const opsOf = (a: MailAccount): MailOps => opsFor(appOf(a.key));

/** Mailboxes mail is deleted into: a move there is a delete, which the agent never does. */
export function isDeletion(mailbox: string): boolean {
  const w = mailbox.trim().toLowerCase();
  return w === "trash" || w === "junk" || [...MAILBOX_NAMES.trash!, ...MAILBOX_NAMES.junk!].includes(w);
}

/** The mailbox a move means among an account's, by alias ("archive") or its own name; refuses the trash and junk. */
export function destinationMailbox(names: string[], want: string): string {
  if (isDeletion(want)) throw new Refusal("moving mail to the trash or junk deletes it, which you can't do; the user can delete it in their mail app");
  const hit = pickMailbox(names, want);
  if (!hit) throw new Refusal(`there is no “${want}” mailbox in that account. It has: ${names.slice(0, 40).join(", ")}`);
  if (isDeletion(hit)) throw new Refusal("moving mail to the trash or junk deletes it, which you can't do; the user can delete it in their mail app");
  return hit;
}
