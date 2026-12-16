import { describe, expect, it } from "vitest";
import { AppleMail, _scripts } from "./apple-mail.ts";
import { encodeRef, type Outgoing } from "./types.ts";

/**
 * Runs the real COMPOSE script against a stand-in for Mail that behaves as
 * Mail does on macOS 27 (measured): `content = …` on a reply is ignored and the
 * reply starts empty, while a pushed paragraph is kept.
 */
function fakeMail(opts: { replyTakesParagraphs?: boolean; sendThrows?: number; goneAfterThrow?: boolean; reflow?: boolean } = {}) {
  const takes = opts.replyTakesParagraphs ?? true;
  let throws = opts.sendThrows ?? 0;
  const state: { sent: Record<string, unknown>[]; closed: number } = { sent: [], closed: 0 };
  const recipients = (list: string[]) => {
    const f = () => list.map((address) => ({ address }));
    return Object.assign(f, { address: () => [...list], push: (r: { address: string }) => list.push(r.address) });
  };
  const original = { content: () => "Can you send the files?\nThanks", dateSent: () => new Date("2026-11-02T23:13:05Z"), sender: () => "Dana Reyes <dana@corp.com>" };
  function compose(isReply: boolean, init: { subject?: string; content?: string }) {
    let content = isReply ? "" : (init.content ?? "");
    const to: string[] = isReply ? ["dana@corp.com"] : [];
    const msg: Record<string, unknown> = {
      subject: init.subject ?? "Re: Files",
      sender: "",
      toRecipients: recipients(to),
      ccRecipients: recipients([]),
      bccRecipients: recipients([]),
      close: () => state.closed++,
      exists: () => !opts.goneAfterThrow,
      send: () => {
        if (throws-- > 0) throw new Error("Error: Can't get object.");
        state.sent.push({ subject: msg.subject, sender: msg.sender, to: [...to], body: content });
        return true;
      },
    };
    Object.defineProperty(msg, "content", {
      get: () =>
        Object.assign(() => content, {
          // Mail's own spacing (a space on blank lines, a leading newline) is not a lost body.
          paragraphs: { push: (p: { text: string }) => takes && (content += opts.reflow ? "\n" + p.text.replace(/\n\n/g, "\n \n") : p.text) },
          attachments: { push: () => {} },
        }),
      set: (v: string) => {
        if (!isReply) content = v;
      },
    });
    return { msg, to };
  }
  let last: ReturnType<typeof compose> | undefined;
  const Mail = {
    accounts: { byId: () => ({ mailboxes: Object.assign([{ messages: { byId: () => original } }], { name: () => ["INBOX"] }) }) },
    reply: () => (last = compose(true, {})).msg,
    OutgoingMessage: (init: { subject: string; content: string }) => (last = compose(false, init)).msg,
    outgoingMessages: { push: () => {} },
    Recipient: (r: { address: string }) => r,
    CcRecipient: (r: { address: string }) => r,
    BccRecipient: (r: { address: string }) => r,
    Paragraph: (_props: unknown, text: string) => ({ text }),
    Attachment: (a: unknown) => a,
    delete: (r: { address: string }) => {
      const i = last!.to.indexOf(r.address);
      if (i >= 0) last!.to.splice(i, 1);
    },
    activate: () => {},
  };
  const run = async (script: string, args: unknown) => {
    const env = { ObjC: { import: () => {}, unwrap: (x: unknown) => x }, $: { NSProcessInfo: { processInfo: { environment: { objectForKey: () => JSON.stringify(args) } } } }, Application: () => Mail, Path: (p: string) => p, delay: () => {} };
    const fn = new Function(...Object.keys(env), `${script}\nreturn run();`);
    return String(fn(...Object.values(env)));
  };
  return { state, run };
}

const reply: Outgoing = {
  account: "apple-mail:ACC",
  sender: "Me <me@corp.com>",
  to: ["dana@corp.com"],
  cc: [],
  bcc: [],
  subject: "Re: Files",
  body: "Hi Dana,\n\nAttached.\n\nMe",
  replyTo: encodeRef({ app: "apple-mail", account: "ACC", mailbox: "INBOX", id: 7 }),
};

describe("Apple Mail replies", () => {
  it("sends the reply's text, with the original quoted under it", async () => {
    const { state, run } = fakeMail();
    await new AppleMail(run).send(reply);
    expect(state.sent).toHaveLength(1);
    const body = String(state.sent[0]!.body);
    expect(body.startsWith("Hi Dana,\n\nAttached.\n\nMe\n\nOn Nov 2, 2026")).toBe(true);
    expect(body).toContain("Dana Reyes <dana@corp.com> wrote:\n\n> Can you send the files?\n> Thanks");
    expect(state.sent[0]!.to).toEqual(["dana@corp.com"]);
  });

  it("doesn't mistake Mail's spacing for a lost body", async () => {
    const { state, run } = fakeMail({ reflow: true });
    await new AppleMail(run).send(reply);
    expect(state.sent).toHaveLength(1);
  });

  it("goes to the recipients on the card, not Mail's guess", async () => {
    const { state, run } = fakeMail();
    await new AppleMail(run).send({ ...reply, to: ["team@corp.com", "dana@corp.com"] });
    expect(state.sent[0]!.to).toEqual(["team@corp.com", "dana@corp.com"]);
  });

  it("refuses rather than sending a blank reply when Mail drops the text", async () => {
    const { state, run } = fakeMail({ replyTakesParagraphs: false });
    await expect(new AppleMail(run).send(reply)).rejects.toThrow(/wouldn’t take the reply’s text, so nothing was sent/);
    expect(state.sent).toHaveLength(0);
    expect(state.closed).toBe(1);
  });

  it("tries once more when Mail refuses a send but still has the message", async () => {
    const { state, run } = fakeMail({ sendThrows: 1 });
    await new AppleMail(run).send(reply);
    expect(state.sent).toHaveLength(1);
  });

  it("never sends twice when the message left Mail's outbox before the error", async () => {
    const { state, run } = fakeMail({ sendThrows: 1, goneAfterThrow: true });
    await expect(new AppleMail(run).send(reply)).rejects.toThrow(/Check Mail’s Sent mailbox/);
    expect(state.sent).toHaveLength(0);
  });

  it("still sends a new message as before", async () => {
    const { state, run } = fakeMail();
    const { replyTo: _, ...fresh } = reply;
    await new AppleMail(run).send({ ...fresh, subject: "Files" });
    expect(state.sent[0]).toMatchObject({ subject: "Files", to: ["dana@corp.com"], body: reply.body });
  });

  it("compiles as JavaScript for Automation", () => {
    expect(() => new Function(_scripts.COMPOSE)).not.toThrow();
  });
});
