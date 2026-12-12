import { JXA_PRELUDE, runOsascript, type ScriptRunner } from "./osascript.ts";
import { decodeRef, encodeRef } from "./types.ts";
import type { MailFull, MailHit, MailOps, MailSearch } from "./ops.ts";

/**
 * The agent's mail operations in classic Outlook for Mac (see ops.ts). Like
 * the connector in outlook.ts it is written against Outlook's documented
 * scripting dictionary and has not been run against a real Outlook (none on
 * the development Mac). Nothing here deletes.
 */

const FOLDER = `function findAccount(O, id) {
  for (const k of ["exchangeAccounts", "imapAccounts", "popAccounts"]) { try { for (const a of O[k]()) if (String(a.id()) === id) return a; } catch (e) {} }
  throw new Error("That account is no longer in Outlook.");
}
function folderOf(acc, want) {
  const w = String(want || "inbox").toLowerCase();
  const names = { inbox: ["inbox"], sent: ["sent items", "sent"], drafts: ["drafts"], archive: ["archive"], junk: ["junk email", "junk"], trash: ["deleted items", "trash"] }[w] || [w];
  for (const f of acc.mailFolders()) if (names.includes(String(f.name()).toLowerCase())) return f;
  return null;
}
function who(s) { s = s || {}; return s.name ? s.name + " <" + s.address + ">" : s.address || ""; }
function flagged(m) { try { return String(m.todoFlag()) === "marked"; } catch (e) { return false; } }
`;

const SEARCH = `${JXA_PRELUDE}${FOLDER}
function run() {
  const O = Application("Microsoft Outlook");
  const f = folderOf(findAccount(O, args.account), args.mailbox);
  if (!f) return JSON.stringify({ error: "noMailbox" });
  const ids = f.messages.id(), dates = f.messages.timeReceived();
  const since = args.since ? new Date(args.since) : null, before = args.before ? new Date(args.before) : null;
  let idx = []; for (let i = 0; i < ids.length; i++) if ((!since || dates[i] >= since) && (!before || dates[i] < before)) idx.push(i);
  const lower = s => String(s || "").toLowerCase();
  const from = lower(args.from), text = lower(args.text), subject = lower(args.subject);
  if (from || text || subject) {
    const senders = f.messages.sender().map(s => s ? (s.address || "") + " " + (s.name || "") : "");
    const subjects = f.messages.subject();
    idx = idx.filter(i => (!from || lower(senders[i]).includes(from)) && (!subject || lower(subjects[i]).includes(subject)) && (!text || lower(subjects[i]).includes(text) || lower(senders[i]).includes(text)));
  }
  if (args.unread) { const read = f.messages.isRead(); idx = idx.filter(i => !read[i]); }
  idx.sort((a, b) => dates[b] - dates[a]);
  const limit = Math.max(1, Math.min(args.limit || 20, 100));
  const out = [];
  let looked = 0;
  for (const i of idx) {
    if (out.length >= limit) break;
    if ((args.hasAttachment || args.flagged) && ++looked > 300) break;
    const m = f.messages.byId(ids[i]);
    let n = 0; try { n = m.attachments.length; } catch (e) {}
    const fl = flagged(m);
    if ((args.hasAttachment && !n) || (args.flagged && !fl)) continue;
    let to = []; try { to = m.toRecipients().map(r => r.emailAddress().address); } catch (e) {}
    out.push({ id: ids[i], from: who(m.sender()), to: to, subject: m.subject(), date: dates[i].toISOString(), unread: !m.isRead(), flagged: fl, attachments: n });
  }
  return JSON.stringify({ mailbox: String(f.name()), items: out });
}`;

const READ = `${JXA_PRELUDE}${FOLDER}
function run() {
  const O = Application("Microsoft Outlook");
  const m = O.messages.byId(Number(args.id));
  let to = [], cc = []; try { to = m.toRecipients().map(r => r.emailAddress().address); } catch (e) {} try { cc = m.ccRecipients().map(r => r.emailAddress().address); } catch (e) {}
  let body = ""; try { body = m.plainTextContent(); } catch (e) { try { body = m.content(); } catch (e2) {} }
  const files = [];
  try {
    const n = m.attachments.length;
    for (let i = 0; i < Math.min(n, 30); i++) {
      const a = m.attachments[i];
      let size = 0, mime = ""; try { size = a.fileSize(); } catch (e) {} try { mime = String(a.contentType() || ""); } catch (e) {}
      files.push({ name: String(a.name()), size: size, mime: mime });
    }
  } catch (e) {}
  return JSON.stringify({ from: who(m.sender()), to: to, cc: cc, subject: m.subject(), date: m.timeReceived().toISOString(), unread: !m.isRead(), flagged: flagged(m), body: String(body).slice(0, args.max), long: String(body).length > args.max, attachments: files });
}`;

const MAILBOXES = `${JXA_PRELUDE}${FOLDER}
function run() {
  const O = Application("Microsoft Outlook");
  return JSON.stringify(findAccount(O, args.account).mailFolders().map(f => String(f.name())));
}`;

const SAVE = `${JXA_PRELUDE}
function run() {
  const O = Application("Microsoft Outlook");
  const a = O.messages.byId(Number(args.id)).attachments[args.index];
  const name = String(a.name());
  if (name !== args.name) return JSON.stringify({ error: "changed", name: name });
  O.save(a, { in: Path(args.dest) });
  return JSON.stringify({ ok: true });
}`;

const FLAGS = `${JXA_PRELUDE}
function run() {
  const O = Application("Microsoft Outlook");
  let done = 0;
  for (const id of args.ids) {
    const m = O.messages.byId(Number(id));
    if (args.read === true || args.read === false) m.isRead = args.read;
    if (args.flagged === true || args.flagged === false) m.todoFlag = args.flagged ? "marked" : "not flagged";
    done++;
  }
  return JSON.stringify({ done: done });
}`;

const MOVE = `${JXA_PRELUDE}${FOLDER}
function run() {
  const O = Application("Microsoft Outlook");
  const want = String(args.to).toLowerCase();
  let dest = null;
  for (const f of findAccount(O, args.account).mailFolders()) if (String(f.name()).toLowerCase() === want) dest = f;
  if (!dest) throw new Error("There is no folder called " + args.to + " in that account.");
  let done = 0;
  for (const id of args.ids) { O.move(O.messages.byId(Number(id)), { to: dest }); done++; }
  return JSON.stringify({ done: done });
}`;

const bare = (account: string) => account.replace(/^outlook:/, "");

export class OutlookOps implements MailOps {
  constructor(private readonly run: ScriptRunner = runOsascript) {}

  async #script<T>(script: string, args: unknown, timeoutMs = 60_000): Promise<T> {
    return JSON.parse(await this.run(script, args, { language: "JavaScript", app: "Outlook", timeoutMs })) as T;
  }

  async search(q: MailSearch): Promise<MailHit[]> {
    const id = bare(q.account);
    const res = await this.#script<{ error: string } | { mailbox: string; items: { id: number; from: string; to: string[]; subject: string; date: string; unread: boolean; flagged: boolean; attachments: number }[] }>(SEARCH, { ...q, account: id }, 90_000);
    if ("error" in res) throw new Error(`There’s no “${q.mailbox}” folder in that Outlook account.`);
    return res.items.map((m) => ({ ref: encodeRef({ app: "outlook", account: id, mailbox: res.mailbox, id: m.id }), account: q.account, mailbox: res.mailbox, from: m.from, to: m.to, subject: m.subject, date: m.date, unread: m.unread, flagged: m.flagged, attachments: m.attachments }));
  }

  async readFull(ref: string, maxBody: number): Promise<MailFull> {
    const r = decodeRef(ref);
    const m = await this.#script<{ from: string; to: string[]; cc: string[]; subject: string; date: string; unread: boolean; flagged: boolean; body: string; long: boolean; attachments: { name: string; size: number; mime: string }[] }>(READ, { id: r.id, max: maxBody });
    return { ref, account: `outlook:${r.account}`, mailbox: r.mailbox, from: m.from, to: m.to, cc: m.cc, subject: m.subject, date: m.date, unread: m.unread, flagged: m.flagged, body: m.body, truncated: m.long, attachments: m.attachments.map((a) => ({ name: a.name, ...(a.size ? { size: a.size } : {}), ...(a.mime ? { mime: a.mime } : {}) })) };
  }

  mailboxes(account: string): Promise<string[]> {
    return this.#script<string[]>(MAILBOXES, { account: bare(account) }, 30_000);
  }

  async saveAttachment(ref: string, index: number, name: string, dest: string): Promise<void> {
    const res = await this.#script<{ ok: true } | { error: "changed" }>(SAVE, { id: decodeRef(ref).id, index, name, dest }, 120_000);
    if ("error" in res) throw new Error("That message’s attachments changed since it was read. Read it again.");
  }

  async setFlags(refs: string[], change: { read?: boolean; flagged?: boolean }): Promise<number> {
    return (await this.#script<{ done: number }>(FLAGS, { ids: refs.map((x) => decodeRef(x).id), ...change })).done;
  }

  async move(account: string, refs: string[], mailbox: string): Promise<number> {
    return (await this.#script<{ done: number }>(MOVE, { account: bare(account), ids: refs.map((x) => decodeRef(x).id), to: mailbox }, 120_000)).done;
  }
}

/** The JXA scripts, for tests that parse and inspect them. */
export const _scripts = { SEARCH, READ, MAILBOXES, SAVE, FLAGS, MOVE };
