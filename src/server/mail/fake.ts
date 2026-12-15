import fs from "node:fs";
import { decodeRef, encodeRef, guessProvider, pickMailbox, type MailAccount, type MailConnector, type MailMessage, type MailQuery, type MailSummary, type Outgoing } from "./types.ts";
import type { MailFull, MailHit, MailOps, MailSearch } from "./ops.ts";

/**
 * A scripted mail app for tests, used only when PHAETHON_FAKE_MAIL names a
 * JSON file:
 *
 *   { "accounts": [{ "id": "work", "name": "Work", "emails": ["me@corp.com"], "fullName": "Me", "type": "exchange" }],
 *     "messages": [{ "account": "work", "mailbox": "INBOX", "id": 1, "from": "Dana <dana@corp.com>", "to": ["me@corp.com"],
 *                    "subject": "…", "date": "2026-10-01T15:00:00Z", "body": "…", "unread": false }],
 *     "failSend": false }
 *
 * A message may also have "flagged" and "attachments" ([{ "name": "a.pdf", "content": "…", "mime": "application/pdf" }]).
 * Marking and moving mail rewrite the file, as the real app would change the mailbox.
 *
 * Sends append to `<file>.sent.jsonl`, opened compose windows to `<file>.opened.jsonl`.
 */

type FakeAccount = { id: string; name: string; emails: string[]; fullName?: string; type?: string };
type FakeMessage = { account: string; mailbox: string; id: number; from: string; to: string[]; cc?: string[]; subject: string; date: string; body: string; unread?: boolean; flagged?: boolean; attachments?: { name: string; content?: string; mime?: string; size?: number }[] };
type Script = { accounts: FakeAccount[]; messages: FakeMessage[]; failSend?: boolean };

const sizeOf = (a: { content?: string; size?: number }) => a.size ?? Buffer.byteLength(a.content ?? "");

export function fakeMailPath(): string | undefined {
  return process.env.PHAETHON_FAKE_MAIL || undefined;
}

export class FakeMail implements MailConnector, MailOps {
  readonly app = "fake" as const;
  readonly label = "Test mail";
  constructor(private readonly file: string) {}

  #read(): Script {
    const s = JSON.parse(fs.readFileSync(this.file, "utf8")) as Script;
    return { accounts: s.accounts ?? [], messages: s.messages ?? [], failSend: s.failSend };
  }

  async available() {
    return { ok: true };
  }

  async accounts(): Promise<MailAccount[]> {
    return this.#read().accounts.map((a) => ({
      key: `fake:${a.id}`,
      app: "fake",
      name: a.name,
      emails: a.emails,
      ...(a.fullName ? { fullName: a.fullName } : {}),
      provider: guessProvider(a.type ?? "", a.emails, a.name),
      enabled: true,
    }));
  }

  async list(q: MailQuery): Promise<MailSummary[]> {
    const id = q.account.replace(/^fake:/, "");
    const s = this.#read();
    const names = [...new Set(s.messages.filter((m) => m.account === id).map((m) => m.mailbox))];
    const box = pickMailbox(names.length ? names : ["INBOX"], q.mailbox) ?? q.mailbox;
    const since = q.since ? Date.parse(q.since) : 0;
    const lower = (x: string) => x.toLowerCase();
    return s.messages
      .filter((m) => m.account === id && m.mailbox === box && Date.parse(m.date) >= since)
      .filter((m) => !q.from || lower(m.from).includes(lower(q.from)))
      .filter((m) => !q.text || lower(m.subject).includes(lower(q.text)) || lower(m.from).includes(lower(q.text)))
      .filter((m) => !q.unread || m.unread)
      .sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
      .slice(0, q.limit)
      .map((m) => ({ ref: encodeRef({ app: "fake", account: id, mailbox: box, id: m.id }), account: q.account, mailbox: box, from: m.from, to: m.to, subject: m.subject, date: m.date, unread: !!m.unread }));
  }

  async read(ref: string): Promise<MailMessage> {
    const r = decodeRef(ref);
    const m = this.#read().messages.find((x) => x.account === r.account && x.mailbox === r.mailbox && String(x.id) === r.id);
    if (!m) throw new Error("That message is no longer in Mail.");
    return { ref, account: `fake:${r.account}`, mailbox: r.mailbox, from: m.from, to: m.to, cc: m.cc ?? [], subject: m.subject, date: m.date, unread: !!m.unread, body: m.body, truncated: false };
  }

  // ---- The agent's operations (ops.ts) ----

  #boxes(s: Script, id: string): string[] {
    const names = [...new Set(s.messages.filter((m) => m.account === id).map((m) => m.mailbox))];
    for (const n of ["INBOX", "Sent", "Archive", "Trash"]) if (!names.some((x) => x.toLowerCase() === n.toLowerCase())) names.push(n);
    return names;
  }

  #find(s: Script, ref: string): FakeMessage {
    const r = decodeRef(ref);
    const m = s.messages.find((x) => x.account === r.account && x.mailbox === r.mailbox && String(x.id) === r.id);
    if (!m) throw new Error("That message is no longer in Mail.");
    return m;
  }

  #write(s: Script): void {
    fs.writeFileSync(this.file, JSON.stringify(s));
  }

  async search(q: MailSearch): Promise<MailHit[]> {
    const id = q.account.replace(/^fake:/, "");
    const s = this.#read();
    const box = pickMailbox(this.#boxes(s, id), q.mailbox);
    if (!box) throw new Error(`There’s no “${q.mailbox}” mailbox in that account. It has: ${this.#boxes(s, id).join(", ")}.`);
    const since = q.since ? Date.parse(q.since) : 0;
    const before = q.before ? Date.parse(q.before) : Infinity;
    const has = (x: string, part: string | undefined) => !part || x.toLowerCase().includes(part.toLowerCase());
    return s.messages
      .filter((m) => m.account === id && m.mailbox === box && Date.parse(m.date) >= since && Date.parse(m.date) < before)
      .filter((m) => has(m.from, q.from) && has(m.subject, q.subject) && (has(m.subject, q.text) || has(m.from, q.text)))
      .filter((m) => (!q.unread || m.unread) && (!q.flagged || m.flagged) && (!q.hasAttachment || (m.attachments?.length ?? 0) > 0))
      .sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
      .slice(0, q.limit)
      .map((m) => ({ ref: encodeRef({ app: "fake", account: id, mailbox: box, id: m.id }), account: q.account, mailbox: box, from: m.from, to: m.to, subject: m.subject, date: m.date, unread: !!m.unread, flagged: !!m.flagged, attachments: m.attachments?.length ?? 0 }));
  }

  async readFull(ref: string, maxBody: number): Promise<MailFull> {
    const m = this.#find(this.#read(), ref);
    const base = await this.read(ref);
    return { ...base, body: m.body.slice(0, maxBody), truncated: m.body.length > maxBody, flagged: !!m.flagged, attachments: (m.attachments ?? []).map((a) => ({ name: a.name, size: sizeOf(a), ...(a.mime ? { mime: a.mime } : {}) })) };
  }

  async mailboxes(account: string): Promise<string[]> {
    return this.#boxes(this.#read(), account.replace(/^fake:/, ""));
  }

  async saveAttachment(ref: string, index: number, name: string, dest: string): Promise<void> {
    const a = this.#find(this.#read(), ref).attachments?.[index];
    if (!a || a.name !== name) throw new Error("That message’s attachments changed since it was read. Read it again.");
    fs.writeFileSync(dest, a.content ?? "", { flag: "wx" });
  }

  async setFlags(refs: string[], change: { read?: boolean; flagged?: boolean }): Promise<number> {
    const s = this.#read();
    for (const ref of refs) {
      const m = this.#find(s, ref);
      if (change.read !== undefined) m.unread = !change.read;
      if (change.flagged !== undefined) m.flagged = change.flagged;
    }
    this.#write(s);
    return refs.length;
  }

  async move(account: string, refs: string[], mailbox: string): Promise<number> {
    const s = this.#read();
    const id = account.replace(/^fake:/, "");
    if (!this.#boxes(s, id).includes(mailbox)) throw new Error(`There is no mailbox called ${mailbox} in that account.`);
    for (const ref of refs) this.#find(s, ref).mailbox = mailbox;
    this.#write(s);
    return refs.length;
  }

  async send(m: Outgoing): Promise<void> {
    if (this.#read().failSend) throw new Error("Mail didn’t send the message. Check that the account is online in Mail.");
    fs.appendFileSync(`${this.file}.sent.jsonl`, `${JSON.stringify({ ...m, at: Date.now() })}\n`);
  }

  async open(m: Outgoing): Promise<void> {
    fs.appendFileSync(`${this.file}.opened.jsonl`, `${JSON.stringify({ ...m, at: Date.now() })}\n`);
  }
}
