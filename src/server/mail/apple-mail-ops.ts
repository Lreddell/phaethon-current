import { JXA_PRELUDE, runOsascript, type ScriptRunner } from "./osascript.ts";
import { decodeRef, encodeRef } from "./types.ts";
import type { MailFull, MailHit, MailOps, MailSearch } from "./ops.ts";

/**
 * The agent's mail operations in Apple Mail (see ops.ts), through JavaScript
 * for Automation like the connector in apple-mail.ts and with the same rule
 * for large mailboxes: read one property of every message in bulk, filter in
 * JavaScript, and touch single messages only by id. Nothing here deletes: a
 * move is refused for the trash and junk before it reaches a script.
 */

const BOXES = `const ALIASES = { inbox: ["inbox"], sent: ["sent messages", "sent mail", "sent items", "sent"], drafts: ["drafts"], archive: ["archive", "all mail"], junk: ["junk", "spam", "junk email", "junk e-mail"], trash: ["deleted messages", "trash", "deleted items", "bin"] };
function pick(names, want) {
  const w = String(want || "inbox").trim().toLowerCase();
  for (const a of (ALIASES[w] || [])) { const hit = names.find(n => n.toLowerCase() === a); if (hit) return hit; }
  return names.find(n => n.toLowerCase() === w);
}
// Nested mailboxes list by their own name but can't be found by it: go by position.
function boxAt(acc, name) {
  const i = acc.mailboxes.name().indexOf(name);
  if (i < 0) throw new Error("There is no mailbox called " + name + " in that account.");
  return acc.mailboxes[i];
}
function count(m) { try { return m.mailAttachments.length; } catch (e) { return 0; } }
`;

const SEARCH = `${JXA_PRELUDE}${BOXES}
function run() {
  const Mail = Application("Mail");
  const acc = Mail.accounts.byId(args.account);
  const names = acc.mailboxes.name();
  const box = pick(names, args.mailbox);
  if (!box) return JSON.stringify({ error: "noMailbox", names: names });
  const mb = boxAt(acc, box);
  const ids = mb.messages.id();
  const dates = mb.messages.dateReceived();
  const since = args.since ? new Date(args.since) : null;
  const before = args.before ? new Date(args.before) : null;
  let idx = [];
  for (let i = 0; i < ids.length; i++) if ((!since || dates[i] >= since) && (!before || dates[i] < before)) idx.push(i);
  const lower = s => String(s || "").toLowerCase();
  const from = lower(args.from), text = lower(args.text), subject = lower(args.subject);
  if (from || text || subject) {
    const senders = (from || text) ? mb.messages.sender() : null;
    const subjects = (text || subject) ? mb.messages.subject() : null;
    idx = idx.filter(i => (!from || lower(senders[i]).includes(from)) && (!subject || lower(subjects[i]).includes(subject)) && (!text || lower(subjects[i]).includes(text) || lower(senders[i]).includes(text)));
  }
  if (args.unread) { const read = mb.messages.readStatus(); idx = idx.filter(i => !read[i]); }
  if (args.flagged) { const flagged = mb.messages.flaggedStatus(); idx = idx.filter(i => flagged[i]); }
  idx.sort((a, b) => dates[b] - dates[a]);
  const limit = Math.max(1, Math.min(args.limit || 20, 100));
  const out = [];
  let looked = 0;
  for (const i of idx) {
    if (out.length >= limit) break;
    // Attachments can only be asked one message at a time: look at the newest few hundred.
    if (args.hasAttachment && ++looked > 300) break;
    const m = mb.messages.byId(ids[i]);
    const n = count(m);
    if (args.hasAttachment && !n) continue;
    let to = []; try { to = m.toRecipients.address(); } catch (e) {}
    let flag = false; try { flag = !!m.flaggedStatus(); } catch (e) {}
    out.push({ id: ids[i], from: m.sender(), to: to, subject: m.subject(), date: dates[i].toISOString(), unread: !m.readStatus(), flagged: flag, attachments: n });
  }
  return JSON.stringify({ mailbox: box, items: out });
}`;

const READ = `${JXA_PRELUDE}${BOXES}
function run() {
  const Mail = Application("Mail");
  const m = boxAt(Mail.accounts.byId(args.account), args.mailbox).messages.byId(Number(args.id));
  let to = [], cc = []; try { to = m.toRecipients.address(); } catch (e) {} try { cc = m.ccRecipients.address(); } catch (e) {}
  let body = ""; try { body = m.content(); } catch (e) {}
  let mid = ""; try { mid = m.messageId(); } catch (e) {}
  let flag = false; try { flag = !!m.flaggedStatus(); } catch (e) {}
  const files = [];
  try {
    const n = m.mailAttachments.length;
    for (let i = 0; i < Math.min(n, 30); i++) {
      const a = m.mailAttachments[i];
      let size = 0, mime = ""; try { size = a.fileSize(); } catch (e) {} try { mime = String(a.mimeType() || ""); } catch (e) {}
      files.push({ name: String(a.name()), size: size, mime: mime });
    }
  } catch (e) {}
  return JSON.stringify({ from: m.sender(), to: to, cc: cc, subject: m.subject(), date: m.dateReceived().toISOString(), unread: !m.readStatus(), flagged: flag, body: String(body).slice(0, args.max), long: String(body).length > args.max, messageId: mid, attachments: files });
}`;

const MAILBOXES = `${JXA_PRELUDE}
function run() {
  return JSON.stringify(Application("Mail").accounts.byId(args.account).mailboxes.name());
}`;

const SAVE = `${JXA_PRELUDE}${BOXES}
function run() {
  const Mail = Application("Mail");
  const m = boxAt(Mail.accounts.byId(args.account), args.mailbox).messages.byId(Number(args.id));
  const a = m.mailAttachments[args.index];
  const name = String(a.name());
  if (name !== args.name) return JSON.stringify({ error: "changed", name: name });
  Mail.save(a, { in: Path(args.dest) });
  return JSON.stringify({ ok: true });
}`;

const FLAGS = `${JXA_PRELUDE}${BOXES}
function run() {
  const Mail = Application("Mail");
  let done = 0;
  for (const r of args.items) {
    const m = boxAt(Mail.accounts.byId(r.account), r.mailbox).messages.byId(Number(r.id));
    if (args.read === true || args.read === false) m.readStatus = args.read;
    if (args.flagged === true || args.flagged === false) m.flaggedStatus = args.flagged;
    done++;
  }
  return JSON.stringify({ done: done });
}`;

const MOVE = `${JXA_PRELUDE}${BOXES}
function run() {
  const Mail = Application("Mail");
  const acc = Mail.accounts.byId(args.account);
  const dest = boxAt(acc, args.to);
  let done = 0;
  for (const r of args.items) {
    Mail.move(boxAt(acc, r.mailbox).messages.byId(Number(r.id)), { to: dest });
    done++;
  }
  return JSON.stringify({ done: done });
}`;

const bare = (account: string) => account.replace(/^apple-mail:/, "");

export class AppleMailOps implements MailOps {
  constructor(private readonly run: ScriptRunner = runOsascript) {}

  async #script<T>(script: string, args: unknown, timeoutMs = 60_000): Promise<T> {
    return JSON.parse(await this.run(script, args, { language: "JavaScript", app: "Mail", timeoutMs })) as T;
  }

  async search(q: MailSearch): Promise<MailHit[]> {
    const id = bare(q.account);
    const res = await this.#script<{ error: "noMailbox"; names: string[] } | { mailbox: string; items: { id: number; from: string; to: string[]; subject: string; date: string; unread: boolean; flagged: boolean; attachments: number }[] }>(SEARCH, { ...q, account: id }, 90_000);
    if ("error" in res) throw new Error(`There’s no “${q.mailbox}” mailbox in that account. It has: ${res.names.slice(0, 30).join(", ")}.`);
    return res.items.map((m) => ({ ref: encodeRef({ app: "apple-mail", account: id, mailbox: res.mailbox, id: m.id }), account: q.account, mailbox: res.mailbox, from: m.from, to: m.to, subject: m.subject, date: m.date, unread: m.unread, flagged: m.flagged, attachments: m.attachments }));
  }

  async readFull(ref: string, maxBody: number): Promise<MailFull> {
    const r = decodeRef(ref);
    const m = await this.#script<{ from: string; to: string[]; cc: string[]; subject: string; date: string; unread: boolean; flagged: boolean; body: string; long: boolean; messageId: string; attachments: { name: string; size: number; mime: string }[] }>(READ, { account: r.account, mailbox: r.mailbox, id: r.id, max: maxBody });
    return {
      ref,
      account: `apple-mail:${r.account}`,
      mailbox: r.mailbox,
      from: m.from,
      to: m.to,
      cc: m.cc,
      subject: m.subject,
      date: m.date,
      unread: m.unread,
      flagged: m.flagged,
      body: m.body,
      truncated: m.long,
      ...(m.messageId ? { messageId: m.messageId } : {}),
      attachments: m.attachments.map((a) => ({ name: a.name, ...(a.size ? { size: a.size } : {}), ...(a.mime ? { mime: a.mime } : {}) })),
    };
  }

  mailboxes(account: string): Promise<string[]> {
    return this.#script<string[]>(MAILBOXES, { account: bare(account) }, 30_000);
  }

  async saveAttachment(ref: string, index: number, name: string, dest: string): Promise<void> {
    const r = decodeRef(ref);
    const res = await this.#script<{ ok: true } | { error: "changed"; name: string }>(SAVE, { account: r.account, mailbox: r.mailbox, id: r.id, index, name, dest }, 120_000);
    if ("error" in res) throw new Error("That message’s attachments changed since it was read. Read it again.");
  }

  async setFlags(refs: string[], change: { read?: boolean; flagged?: boolean }): Promise<number> {
    const items = refs.map((x) => decodeRef(x)).map((r) => ({ account: r.account, mailbox: r.mailbox, id: r.id }));
    return (await this.#script<{ done: number }>(FLAGS, { items, ...change })).done;
  }

  async move(account: string, refs: string[], mailbox: string): Promise<number> {
    const items = refs.map((x) => decodeRef(x)).map((r) => ({ mailbox: r.mailbox, id: r.id }));
    return (await this.#script<{ done: number }>(MOVE, { account: bare(account), items, to: mailbox }, 120_000)).done;
  }
}

/** The JXA scripts, for tests that parse and inspect them. */
export const _scripts = { SEARCH, READ, MAILBOXES, SAVE, FLAGS, MOVE };
