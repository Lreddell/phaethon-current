import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { ImapFlow } from "imapflow";
import type SMTPConnection from "nodemailer/lib/smtp-connection";
import { IntegrationFailure } from "../integrations/registry.ts";
import { isPublic } from "../lms/session.ts";
import { MAX_INCOMING_MIME } from "./mime.ts";
import { SendOutcomeUnknown } from "./types.ts";

export type ImapEndpoint = { host: string; password: string };
export type SmtpEndpoint = ImapEndpoint & { port: 465 | 587 };
type Resolve = (host: string) => Promise<{ address: string; family: number }[]>;
const lookupAll: Resolve = (host) => lookup(host, { all: true, verbatim: true });

export function mailHostname(raw: unknown): string {
  const host = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (!host || host.length > 150 || isIP(host) || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/.test(host))
    throw new IntegrationFailure("setup", "Enter the full mail server hostname from your provider.");
  return host;
}

async function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) { void work.catch(() => {}); signal.throwIfAborted(); }
  let reject!: (reason: unknown) => void;
  const stop = new Promise<never>((_, refuse) => { reject = refuse; });
  const abort = () => reject(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  try { return await Promise.race([work, stop]); }
  finally { signal.removeEventListener("abort", abort); }
}

export async function pinnedMailEndpoint(host: string, signal: AbortSignal, resolve: Resolve = lookupAll) {
  const name = mailHostname(host);
  try {
    const addresses = await abortable(resolve(name), signal);
    if (!addresses.length || !addresses.every(({ address }) => isPublic(address)))
      throw new IntegrationFailure("restricted", "This mail server must resolve to public addresses.");
    return { host: addresses[0]!.address, tls: { servername: name, rejectUnauthorized: true as const, minVersion: "TLSv1.2" as const } };
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof IntegrationFailure) throw error;
    throw new IntegrationFailure("offline", "Phaethon could not resolve this mail server.");
  }
}

function failure(error: unknown, protocol: "IMAP" | "SMTP"): IntegrationFailure {
  if (error instanceof IntegrationFailure) return error;
  const problem = error as { code?: string; authenticationFailed?: boolean; responseStatus?: string; serverResponseCode?: string };
  if (problem?.authenticationFailed || problem?.code === "EAUTH" || problem?.serverResponseCode === "AUTHENTICATIONFAILED")
    return new IntegrationFailure("not-connected", `${protocol} did not accept the app password. Check it with your mail provider.`);
  if (problem?.code?.includes("CERT") || problem?.code?.includes("TLS") || problem?.code?.includes("SSL"))
    return new IntegrationFailure("permission", `${protocol} could not verify the mail server’s TLS certificate or encryption settings.`);
  return new IntegrationFailure("offline", `Phaethon could not complete the ${protocol} operation. Check the server and its encrypted port.`);
}

type Sender = { from: string; to: string[]; raw: Buffer };

export interface StandardsTransport {
  checkServer(host: string, signal: AbortSignal): Promise<void>;
  imap<T>(endpoint: ImapEndpoint, user: string, action: (client: ImapFlow) => Promise<T>, signal: AbortSignal): Promise<T>;
  verifySmtp(endpoint: SmtpEndpoint, user: string, signal: AbortSignal): Promise<void>;
  send(endpoint: SmtpEndpoint, user: string, message: Sender, signal: AbortSignal): Promise<void>;
}

async function withSmtp(endpoint: SmtpEndpoint, user: string, signal: AbortSignal, message?: Sender): Promise<void> {
  const time = AbortSignal.any([signal, AbortSignal.timeout(25_000)]);
  const target = await pinnedMailEndpoint(endpoint.host, time);
  const { default: Connection } = await import("nodemailer/lib/smtp-connection");
  const client = new Connection({
    ...target, name: "phaethon.local", port: endpoint.port, secure: endpoint.port === 465, requireTLS: endpoint.port === 587,
    logger: false, debug: false, connectionTimeout: 8_000, greetingTimeout: 8_000, socketTimeout: 15_000,
  });
  const abort = () => client.close();
  time.addEventListener("abort", abort, { once: true });
  let transmitting = false;
  const lost = new Promise<never>((_, reject) => {
    client.on("error", reject);
    client.on("end", () => reject(new Error("The SMTP connection ended.")));
  });
  const step = <T>(work: Promise<T>) => abortable(Promise.race([work, lost]), time);
  try {
    if (time.aborted) { void lost.catch(() => {}); time.throwIfAborted(); }
    await step(new Promise<void>((resolve, reject) => {
      client.connect((error) => error ? reject(error) : resolve());
    }));
    await step(new Promise<void>((resolve, reject) => {
      client.login({ user, pass: endpoint.password }, (error) => error ? reject(error) : resolve());
    }));
    if (!message) return;
    time.throwIfAborted();
    transmitting = true;
    const result = await step(new Promise<SMTPConnection.SentMessageInfo>((resolve, reject) => {
      client.send({ from: message.from, to: message.to }, message.raw, (error, info) => error ? reject(error) : resolve(info));
    }));
    if (result.rejected.length) throw new SendOutcomeUnknown("The SMTP server accepted the message for only some recipients. Review delivery before sending again.");
  } catch (error) {
    if (error instanceof SendOutcomeUnknown) throw error;
    const smtp = error as { responseCode?: number; command?: string };
    const response = smtp?.responseCode ?? 0;
    const refused = response >= 400 && response < 600;
    const beforeData = /^(MAIL FROM|RCPT TO)$/i.test(smtp?.command ?? "");
    if (transmitting && !refused && !beforeData)
      throw new SendOutcomeUnknown("The SMTP server did not confirm delivery. Check with the mailbox before trying again.");
    signal.throwIfAborted();
    throw failure(error, "SMTP");
  } finally {
    time.removeEventListener("abort", abort);
    client.close();
  }
}

export const standardsTransport: StandardsTransport = {
  async checkServer(host, signal) {
    await pinnedMailEndpoint(host, AbortSignal.any([signal, AbortSignal.timeout(10_000)]));
  },
  async imap(endpoint, user, action, signal) {
    const time = AbortSignal.any([signal, AbortSignal.timeout(25_000)]);
    const target = await pinnedMailEndpoint(endpoint.host, time);
    const { ImapFlow } = await import("imapflow");
    const client = new ImapFlow({
      ...target, servername: endpoint.host, port: 993, secure: true, auth: { user, pass: endpoint.password },
      logger: false, disableCompression: true, disableAutoIdle: true, connectionTimeout: 9_000, greetingTimeout: 9_000, socketTimeout: 15_000,
      maxLineLength: 64 * 1024, maxLiteralSize: MAX_INCOMING_MIME, maxResponseSize: MAX_INCOMING_MIME + 128 * 1024,
    });
    client.on("error", () => {});
    const abort = () => client.close();
    time.addEventListener("abort", abort, { once: true });
    try {
      time.throwIfAborted();
      await abortable(client.connect(), time);
      return await abortable(action(client), time);
    } catch (error) {
      signal.throwIfAborted();
      throw failure(error, "IMAP");
    } finally {
      time.removeEventListener("abort", abort);
      client.close();
    }
  },
  async verifySmtp(endpoint, user, signal) {
    await withSmtp(endpoint, user, signal);
  },
  async send(endpoint, user, message, signal) {
    await withSmtp(endpoint, user, signal, message);
  },
};
