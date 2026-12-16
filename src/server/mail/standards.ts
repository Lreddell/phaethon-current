import type { FetchMessageObject, ImapFlow, MessageAddressObject } from "imapflow";
import { IntegrationFailure, type Health } from "../integrations/registry.ts";
import { compileMime, MAX_INCOMING_MIME, messageIds, parseMime } from "./mime.ts";
import { standardsAccount, standardsAuth, standardsPromptAvailable } from "./standards-auth.ts";
import { standardsTransport, type StandardsTransport } from "./standards-transport.ts";
import { decodeRef, encodeRef, guessProvider, pickMailbox, type MailAccount, type MailConnector, type MailMessage, type MailQuery, type MailSummary, type Outgoing } from "./types.ts";

const app = "imap-smtp";
const specialUse: Record<string, string> = { sent: "\\Sent", drafts: "\\Drafts", archive: "\\Archive", junk: "\\Junk", trash: "\\Trash" };
const headers = { envelope: true, flags: true, internalDate: true } as const;
const normalized = (value: string) => value.trim().replace(/^(?:re:\s*)+/i, "").toLowerCase();
const addresses = (values: MessageAddressObject[] = []) => values.flatMap(({ address }) => address ? [address] : []).slice(0, 100);

export function standardsMailAccounts(): MailAccount[] {
  return standardsAuth.accounts().map((a) => ({
    key: a.key, app, name: a.email, emails: [a.email], provider: guessProvider("", [a.email]), enabled: true,
    canSend: Boolean(a.smtpHost), canOpen: false,
  }));
}

async function mailboxPath(client: ImapFlow, wanted: string): Promise<string> {
  const selector = wanted.trim().toLowerCase();
  if (!selector || selector === "inbox") return "INBOX";
  const mailboxes = (await client.list()).filter(({ flags }) => ![...flags].some((flag) => /^\\(?:noselect|nonexistent)$/i.test(flag)));
  const special = mailboxes.find((item) => item.specialUse === specialUse[selector] && item.specialUse)?.path;
  const path = special ?? pickMailbox(mailboxes.map((item) => item.path), wanted);
  if (!path) throw new IntegrationFailure("setup", "This mailbox isn’t available on the IMAP server.");
  return path;
}

function reference(ref: string, expectedAccount?: string) {
  const r = decodeRef(ref);
  const key = `${app}:${r.account}`;
  const [validity, uid] = r.id.split("/");
  if (r.app !== app || !/^[a-f0-9]{32}$/.test(r.account) || !/^[1-9]\d{0,9}\/[1-9]\d{0,9}$/.test(r.id) ||
      !r.mailbox || r.mailbox.length > 1024 || /[\x00-\x1f\x7f]/.test(r.mailbox) || (expectedAccount && expectedAccount !== key))
    throw new IntegrationFailure("restricted", "That message is from a different IMAP account or its reference is invalid.");
  return { key, path: r.mailbox, validity, uid: Number(uid) };
}

function summary(message: FetchMessageObject, account: string, mailbox: string, validity: bigint): MailSummary {
  const from = message.envelope?.from?.[0];
  const when = new Date(message.internalDate ?? message.envelope?.date ?? NaN);
  return {
    ref: encodeRef({ app, account: account.slice(app.length + 1), mailbox, id: `${validity}/${message.uid}` }),
    account, mailbox, from: from?.address ? (from.name ? `${from.name.slice(0, 200)} <${from.address}>` : from.address) : "",
    to: addresses(message.envelope?.to), subject: message.envelope?.subject?.slice(0, 1000) ?? "",
    date: Number.isFinite(when.getTime()) ? when.toISOString() : "", unread: !message.flags?.has("\\Seen"),
  };
}

export class StandardsMail implements MailConnector {
  readonly app = app;
  readonly label = "IMAP and SMTP";

  constructor(private readonly protocol: StandardsTransport = standardsTransport) {}

  async health(): Promise<Health> {
    const accounts = standardsAuth.accounts();
    if (accounts.some(({ key }) => { try { standardsAccount(key); return true; } catch { return false; } })) return { state: "ready" };
    if (!await standardsPromptAvailable()) return { state: "unsupported", reason: "A desktop app password prompt is required to set up IMAP and SMTP." };
    return { state: "not-connected", reason: "Connect a mail provider that issues app-specific passwords." };
  }

  async available() {
    const health = await this.health();
    return { ok: health.state === "ready", reason: health.reason };
  }

  async accounts(): Promise<MailAccount[]> { return standardsMailAccounts(); }

  async list(query: MailQuery, signal = new AbortController().signal): Promise<MailSummary[]> {
    const { imap, email } = standardsAccount(query.account);
    const after = query.since ? Date.parse(query.since) : NaN;
    const from = query.from?.toLowerCase();
    const find = query.text?.toLowerCase();
    return this.protocol.imap(imap, email, async (client) => {
      const path = await mailboxPath(client, query.mailbox);
      const box = await client.mailboxOpen(path, { readOnly: true });
      if (!box.exists) return [];
      // Bound the mailbox window and fetch envelopes without fetching bodies or changing flags.
      const messages = await client.fetchAll(`${Math.max(1, box.exists - 499)}:${box.exists}`, headers);
      return messages.map((message) => summary(message, query.account, path, box.uidValidity))
        .filter((item) => !Number.isFinite(after) || Date.parse(item.date) >= after)
        .filter((item) => query.unread === undefined || item.unread === query.unread)
        .filter((item) => !from || (query.mailbox.toLowerCase() === "sent" ? item.to.join(" ") : item.from).toLowerCase().includes(from))
        .filter((item) => !find || `${item.subject} ${item.from}`.toLowerCase().includes(find))
        .sort((a, b) => b.date.localeCompare(a.date)).slice(0, Math.min(100, query.limit));
    }, signal);
  }

  private async source(ref: string, signal: AbortSignal, replyFor?: string) {
    const { key, path, validity, uid } = reference(ref, replyFor);
    const { imap, email } = standardsAccount(key);
    return this.protocol.imap(imap, email, async (client) => {
      const box = await client.mailboxOpen(path, { readOnly: true });
      if (String(box.uidValidity) !== validity) throw new IntegrationFailure("restricted", "This mailbox changed. Search for the message again.");
      const data = await client.fetchOne(uid, { ...headers, size: true, ...(replyFor ? {} : { source: { start: 0, maxLength: MAX_INCOMING_MIME } }) }, { uid: true });
      if (!data || data.uid !== uid) throw new IntegrationFailure("not-connected", "This message is no longer available in its IMAP mailbox.");
      return { data, summary: summary(data, key, path, box.uidValidity) };
    }, signal);
  }

  async read(ref: string, signal = new AbortController().signal): Promise<MailMessage> {
    const { data, summary } = await this.source(ref, signal);
    if (!data.source || !data.size || data.size > MAX_INCOMING_MIME || data.source.length !== data.size)
      throw new IntegrationFailure("restricted", "The server did not return a complete message within Phaethon’s 6 MB limit.");
    const parsed = await parseMime(data.source);
    const body = parsed.text ?? "";
    return { ...summary, cc: addresses(data.envelope?.cc), body: body.slice(0, 34_000), truncated: body.length > 34_000 || (!body && Boolean(parsed.html)),
      messageId: parsed.messageId };
  }

  async send(message: Outgoing, signal = new AbortController().signal): Promise<void> {
    const { smtp, email } = standardsAccount(message.account);
    if (!smtp) throw new IntegrationFailure("permission", "Enable SMTP for this account in Settings before sending.");
    let inReplyTo: string | undefined;
    if (message.replyTo) {
      const { data } = await this.source(message.replyTo, signal, message.account);
      inReplyTo = messageIds(data.envelope?.messageId ?? "")[0];
      if (!inReplyTo || normalized(data.envelope?.subject ?? "") !== normalized(message.subject))
        throw new IntegrationFailure("restricted", "The reviewed reply does not match its IMAP message. Use the original subject or create a new message.");
    }
    const raw = await compileMime(message, email, { keepBcc: false, inReplyTo, references: inReplyTo ? [inReplyTo] : undefined });
    await this.protocol.send(smtp, email, { from: email, to: [...new Set([...message.to, ...message.cc, ...message.bcc])], raw }, signal);
  }

  async open(): Promise<void> {
    throw new IntegrationFailure("unsupported", "Keep this draft in Phaethon. This IMAP connection reads mail and does not save drafts in your mailbox.");
  }
}
