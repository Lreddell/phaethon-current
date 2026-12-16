import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { mailCredentialService as service, mailCredentialSlot } from "../../shared/mail-credential.ts";
import { prettyJson, readJson, writeFileAtomic } from "../core/fsx.ts";
import { integrationSecrets } from "../core/secrets.ts";
import { vaultRoot } from "../core/vault.ts";
import { appDataDir } from "../env.ts";
import { host } from "../host.ts";
import { onStop } from "../lifecycle.ts";
import { IntegrationFailure } from "../integrations/registry.ts";
import { mailHostname, standardsTransport, type ImapEndpoint, type SmtpEndpoint, type StandardsTransport } from "./standards-transport.ts";
import { isAddress } from "./types.ts";

export type StandardsAccount = { key: string; email: string; imapHost: string; smtpHost?: string; smtpPort?: 465 | 587 };
type Secret = { email: string; imap: ImapEndpoint; smtp?: SmtpEndpoint };
const keyPattern = /^imap-smtp:[a-f0-9]{32}$/;
const file = (vault: string) => path.join(appDataDir(), `standards-mail-${vault}.json`);
const secretKey = (vault: string, key: string) => `${vault}/standards-mail/${key}`;
let activeConnect: AbortController | undefined;

function namespace() {
  const dir = path.resolve(vaultRoot());
  return createHash("sha256").update(process.platform === "win32" ? dir.toLowerCase() : dir).digest("hex");
}

function emailAddress(raw: unknown): string {
  const email = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (!email || email.length > 200 || !isAddress(email) || /[\x00-\x1f]/.test(email))
    throw new IntegrationFailure("setup", "Enter your mail account’s full email address.");
  return email;
}

function usable(entry: StandardsAccount): boolean {
  try {
    return !!entry && keyPattern.test(entry.key) && emailAddress(entry.email) === entry.email && mailHostname(entry.imapHost) === entry.imapHost &&
      (entry.smtpHost === undefined ? entry.smtpPort === undefined : mailHostname(entry.smtpHost) === entry.smtpHost && (entry.smtpPort === 465 || entry.smtpPort === 587));
  } catch { return false; }
}

function accounts(vault = namespace()): StandardsAccount[] {
  const raw = readJson<{ version: number; accounts: StandardsAccount[] }>(file(vault), { version: 1, accounts: [] });
  if (raw.version !== 1 || !Array.isArray(raw.accounts)) throw new IntegrationFailure("setup", "The local standards mail connection file is unreadable.");
  return raw.accounts.filter(usable);
}

function account(vault: string, key: string): StandardsAccount {
  const entry = accounts(vault).find((item) => item.key === key);
  if (!entry) throw new IntegrationFailure("not-connected", "Connect this mail account in Settings.");
  return entry;
}

function password(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 256 && !/[\x00-\x1f\x7f]/.test(value);
}

function readSecret(vault: string, entry: StandardsAccount): Secret {
  try {
    const raw = integrationSecrets().get(service, secretKey(vault, entry.key));
    const item = JSON.parse(raw ?? "null") as Secret | null;
    // The account identity and endpoints are bound inside the system keychain.
    if (!item || item.email !== entry.email || item.imap?.host !== entry.imapHost || !password(item.imap.password))
      throw new IntegrationFailure("not-connected", "Reconnect this mail account to verify its IMAP credentials.");
    const smtp = item.smtp?.host === entry.smtpHost && item.smtp?.port === entry.smtpPort && password(item.smtp?.password) ? item.smtp : undefined;
    return { email: item.email, imap: item.imap, ...(smtp ? { smtp } : {}) };
  } catch (error) {
    if (error instanceof IntegrationFailure) throw error;
    throw new IntegrationFailure("not-connected", "The mail app password could not be read from the system keychain.");
  }
}

export function standardsAccount(key: string): Secret {
  const vault = namespace();
  return readSecret(vault, account(vault, key));
}

export async function standardsPromptAvailable() {
  return host().available && await host().call<boolean>({ op: "mailCredentialAvailable" }).catch(() => false);
}

async function ask(user: string, server: string, method: "IMAP" | "SMTP", signal: AbortSignal) {
  if (!await standardsPromptAvailable()) throw new IntegrationFailure("unsupported", "This desktop cannot open the secure app password prompt.");
  signal.throwIfAborted();
  const ticket = randomUUID();
  const store = integrationSecrets();
  try { store.delete(service, mailCredentialSlot); }
  catch { throw new IntegrationFailure("setup", "Phaethon could not prepare the system keychain for the mail connection."); }
  if (!await host().call<boolean>({ op: "mailCredential", user, server, method, ticket }))
    throw new IntegrationFailure("not-connected", "Mail connection was cancelled.");
  let item: { ticket?: unknown; secret?: unknown } | null;
  try {
    try { item = JSON.parse(store.get(service, mailCredentialSlot) ?? "null"); }
    finally { store.delete(service, mailCredentialSlot); }
  } catch { throw new IntegrationFailure("setup", "Phaethon could not retrieve the app password from the system keychain."); }
  signal.throwIfAborted();
  if (item?.ticket !== ticket || !password(item.secret)) throw new IntegrationFailure("setup", "Enter a valid app-specific password from your mail provider.");
  return item.secret;
}

function save(vault: string, entry: StandardsAccount, secret: Secret): void {
  const all = accounts(vault);
  if (!all.some((item) => item.key === entry.key) && all.length >= 50)
    throw new IntegrationFailure("setup", "Disconnect an existing mail account before adding another.");
  const store = integrationSecrets();
  const target = secretKey(vault, entry.key);
  try {
    const previous = store.get(service, target);
    store.set(service, target, JSON.stringify(secret));
    try { writeFileAtomic(file(vault), prettyJson({ version: 1, accounts: [...all.filter((item) => item.key !== entry.key), entry] }) + "\n", { mode: 0o600 }); }
    catch (error) {
      if (previous === null) store.delete(service, target);
      else store.set(service, target, previous);
      throw error;
    }
  } catch { throw new IntegrationFailure("setup", "Phaethon could not save this mail connection in the system keychain."); }
}

async function connect(input: { key?: unknown; email?: unknown; server?: unknown; smtp?: unknown; port?: unknown }, signal: AbortSignal, protocol: StandardsTransport = standardsTransport) {
  if (activeConnect) throw new IntegrationFailure("restricted", "A mail connection is already in progress.");
  const vault = namespace();
  const existing = typeof input.key === "string" ? account(vault, input.key) : undefined;
  const sending = input.smtp === true;
  if (sending && !existing) throw new IntegrationFailure("setup", "Connect IMAP for this account before enabling SMTP.");
  const email = existing?.email ?? emailAddress(input.email);
  const server = sending || !existing ? mailHostname(input.server) : existing.imapHost;
  const port = input.port === 587 ? 587 : input.port === 465 ? 465 : undefined;
  if (sending && !port) throw new IntegrationFailure("setup", "Choose SMTP port 465 (TLS) or 587 (required STARTTLS).");
  const key = existing?.key ?? `imap-smtp:${createHash("sha256").update(email + "\0" + server).digest("hex").slice(0, 32)}`;
  if (!existing && accounts(vault).some((item) => item.key === key))
    throw new IntegrationFailure("setup", "This mail account is already connected. Use Reconnect on its row.");
  const controller = new AbortController();
  activeConnect = controller;
  const lifetime = AbortSignal.any([controller.signal, signal]);
  try {
    let entry = existing ?? { key, email, imapHost: server };
    let previous: Secret | undefined;
    if (existing) {
      try { previous = readSecret(vault, existing); }
      catch (error) { if (sending) throw error; }
    }
    await protocol.checkServer(server, lifetime);
    const credential = await ask(email, server, sending ? "SMTP" : "IMAP", lifetime);
    let secret: Secret;
    if (sending && port && previous) {
      const smtp: SmtpEndpoint = { host: server, port, password: credential };
      await protocol.verifySmtp(smtp, email, lifetime);
      entry = { ...entry, smtpHost: server, smtpPort: port };
      secret = { email, imap: previous.imap, smtp };
    } else {
      const imap = { host: server, password: credential };
      await protocol.imap(imap, email, async (client) => { await client.mailboxOpen("INBOX", { readOnly: true }); }, lifetime);
      entry = previous?.smtp ? entry : { key, email, imapHost: server };
      secret = { email, imap, ...(previous?.smtp ? { smtp: previous.smtp } : {}) };
    }
    lifetime.throwIfAborted();
    if (namespace() !== vault || (existing && !accounts(vault).some((item) => item.key === key)))
      throw new IntegrationFailure("restricted", "Return to the original vault before connecting this account.");
    save(vault, entry, secret);
    return entry;
  } finally { activeConnect = undefined; }
}

function cancel(): void {
  activeConnect?.abort();
}

function disconnect(key: string) {
  if (activeConnect) throw new IntegrationFailure("restricted", "Finish the current mail connection before disconnecting an account.");
  const vault = namespace();
  account(vault, key);
  try {
    integrationSecrets().delete(service, secretKey(vault, key));
    writeFileAtomic(file(vault), prettyJson({ version: 1, accounts: accounts(vault).filter((entry) => entry.key !== key) }) + "\n", { mode: 0o600 });
  } catch { throw new IntegrationFailure("setup", "The system keychain could not remove this mail connection."); }
}

function disableSmtp(key: string) {
  if (activeConnect) throw new IntegrationFailure("restricted", "Finish the current mail connection before changing sending permissions.");
  const vault = namespace();
  const { email, imapHost } = account(vault, key);
  const { imap } = standardsAccount(key);
  save(vault, { key, email, imapHost }, { email, imap });
}

onStop("cancel standards mail connection", () => cancel());

export const standardsAuth = { accounts, connect, disconnect, disableSmtp, cancel };
