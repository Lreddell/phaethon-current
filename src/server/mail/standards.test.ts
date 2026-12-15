import fs from "node:fs";
import path from "node:path";
import type { ImapFlow } from "imapflow";
import { afterAll, expect, it, vi } from "vitest";
import { tempHome } from "../../../tests/harness.ts";
import { mailCredentialService, mailCredentialSlot } from "../../shared/mail-credential.ts";
import type { HostOp } from "../../shared/host.ts";
import { integrationSecrets } from "../core/secrets.ts";
import { host, setHost } from "../host.ts";
import { StandardsMail } from "./standards.ts";
import { standardsAuth } from "./standards-auth.ts";
import { pinnedMailEndpoint, type StandardsTransport } from "./standards-transport.ts";
import type { Outgoing } from "./types.ts";

const env = tempHome();
const originalHost = host();
afterAll(env.cleanup);

it("pins a public mail address while verifying the original TLS hostname", async () => {
  const signal = new AbortController().signal;
  const publicAddress = { address: "1.1.1.1", family: 4 };
  await expect(pinnedMailEndpoint("imap.example.com", signal, async () => [publicAddress])).resolves.toEqual({
    host: publicAddress.address, tls: { servername: "imap.example.com", rejectUnauthorized: true, minVersion: "TLSv1.2" },
  });
  await expect(pinnedMailEndpoint("imap.example.com", signal, async () => [publicAddress, { address: "::ffff:127.0.0.1", family: 6 }]))
    .rejects.toThrow("public addresses");
  await expect(pinnedMailEndpoint("imap.example.com:143", signal)).rejects.toThrow("hostname");
});

it("enrolls mail through the native prompt, scopes reads to a mailbox lifetime, and sends only after separate SMTP verification", async () => {
  const raw = Buffer.from("From: Example <from@example.com>\r\nTo: me@example.com\r\nSubject: Example\r\nMessage-ID: <original@example.com>\r\n\r\nHello from the fixture.\r\n");
  let validity = 842n;
  const message = { uid: 45, seq: 1, flags: new Set(), internalDate: new Date("2026-09-01T10:00:00Z"),
    envelope: { from: [{ name: "Example", address: "from@example.com" }], subject: "Example", messageId: "<original@example.com>" } };
  const client = {
    mailboxOpen: vi.fn(async () => ({ exists: 501, uidValidity: validity })),
    fetchAll: vi.fn(async () => [message]),
    fetchOne: vi.fn(async () => ({ ...message, size: raw.length, source: raw })),
  };
  const send = vi.fn<StandardsTransport["send"]>(async () => {});
  const verifySmtp = vi.fn<StandardsTransport["verifySmtp"]>(async () => {});
  const transport: StandardsTransport = {
    checkServer: async () => {}, imap: async (_, __, action) => action(client as unknown as ImapFlow), verifySmtp, send,
  };
  const mail = new StandardsMail(transport);
  const password = "provider-issued-fixture";
  setHost({ available: true, call: async <T,>(op: HostOp) => {
    if (op.op === "mailCredential") integrationSecrets().set(mailCredentialService, mailCredentialSlot, JSON.stringify({ ticket: op.ticket, secret: password }));
    return true as T;
  }, on: () => () => {} });
  const signal = new AbortController().signal;
  try {
    const { key } = await standardsAuth.connect({ email: "me@example.com", server: "imap.example.com" }, signal, transport);
    expect(integrationSecrets().get(mailCredentialService, mailCredentialSlot)).toBeNull();
    const metadata = fs.readdirSync(env.appData).find((name) => name.startsWith("standards-mail-"))!;
    expect(fs.readFileSync(path.join(env.appData, metadata), "utf8")).not.toContain(password);
    expect(await mail.accounts()).toEqual([expect.objectContaining({ key, canSend: false, canOpen: false })]);
    const [summary] = await mail.list({ account: key, mailbox: "inbox", from: "Example", unread: true, limit: 5 });
    expect(client.fetchAll).toHaveBeenCalledWith("2:501", { envelope: true, flags: true, internalDate: true });
    expect(client.mailboxOpen).toHaveBeenLastCalledWith("INBOX", { readOnly: true });
    expect((await mail.read(summary!.ref)).body).toContain("Hello from the fixture.");
    validity++;
    await expect(mail.read(summary!.ref)).rejects.toThrow("mailbox changed");
    validity--;

    const reply: Outgoing = { account: key, sender: "me@example.com", subject: "Re: Example", body: "Hello", to: ["from@example.com"],
      cc: [], bcc: ["private@example.com"], replyTo: summary!.ref };
    await expect(mail.send(reply)).rejects.toThrow("Enable SMTP");
    await standardsAuth.connect({ key, smtp: true, server: "smtp.example.com", port: 587 }, signal, transport);
    expect(verifySmtp).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
    await mail.send(reply);
    const delivery = send.mock.calls[0]![2];
    expect(delivery.to).toEqual(["from@example.com", "private@example.com"]);
    expect(delivery.raw.toString()).toContain("In-Reply-To: <original@example.com>");
    expect(delivery.raw.toString()).not.toContain("private@example.com");
    standardsAuth.disableSmtp(key);
    await expect(mail.send(reply)).rejects.toThrow("Enable SMTP");
    standardsAuth.disconnect(key);
    await expect(mail.read(summary!.ref)).rejects.toThrow("Connect this mail account");
  } finally { setHost(originalHost); }
});
