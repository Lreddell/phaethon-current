import { describe, expect, it } from "vitest";
import { AppleMailOps, _scripts as apple } from "./apple-mail-ops.ts";
import { OutlookOps, _scripts as outlook } from "./outlook-ops.ts";
import type { ScriptRunner } from "./osascript.ts";
import { decodeRef, encodeRef } from "./types.ts";

/**
 * The Apple Mail and Outlook operations, with the script runner replaced: no
 * script here reaches a mail app. What is checked is what would be sent (the
 * arguments, never in the script text) and how an answer is read.
 */

function runner(answer: (script: string, args: any) => unknown) {
  const calls: { script: string; args: any; app: string }[] = [];
  const run: ScriptRunner = async (script, args, opts) => {
    calls.push({ script, args, app: opts.app });
    return JSON.stringify(answer(script, args));
  };
  return { run, calls };
}

const ref = (app: "apple-mail" | "outlook", id: number, mailbox = "INBOX") => encodeRef({ app, account: "ACC-1", mailbox, id });

describe("the scripts", () => {
  it("are valid JavaScript with a run function, and none of them deletes", () => {
    for (const [name, src] of [...Object.entries(apple), ...Object.entries(outlook)]) {
      expect(() => new Function(`${src}\nreturn run;`), name).not.toThrow();
      expect(src, name).not.toMatch(/\.delete\(|\bdelete\s*\(|deleted messages"\s*\)|emptyTrash|\.send\(/i);
    }
  });

  it("only the move script moves, and it takes its destination by name from the arguments", () => {
    expect(apple.MOVE).toContain("Mail.move(");
    expect(apple.MOVE).toContain("boxAt(acc, args.to)");
    for (const [name, src] of Object.entries(apple)) if (name !== "MOVE") expect(src, name).not.toContain("Mail.move(");
    for (const [name, src] of Object.entries(outlook)) if (name !== "MOVE") expect(src, name).not.toContain("O.move(");
  });
});

describe("Apple Mail", () => {
  it("searches with every filter as an argument and reads the hits", async () => {
    const r = runner(() => ({ mailbox: "INBOX", items: [{ id: 7, from: "Dana <dana@corp.com>", to: ["me@corp.com"], subject: "Hi", date: "2026-12-01T10:00:00.000Z", unread: true, flagged: false, attachments: 2 }] }));
    const hits = await new AppleMailOps(r.run).search({ account: "apple-mail:ACC-1", mailbox: "inbox", since: "2026-11-01T00:00:00.000Z", before: "2026-12-05T00:00:00.000Z", from: "dana", subject: "hi", unread: true, flagged: true, hasAttachment: true, limit: 5 });
    expect(r.calls[0]!.script).toBe(apple.SEARCH);
    expect(r.calls[0]!.args).toMatchObject({ account: "ACC-1", mailbox: "inbox", before: "2026-12-05T00:00:00.000Z", from: "dana", subject: "hi", unread: true, flagged: true, hasAttachment: true, limit: 5 });
    expect(hits).toEqual([{ ref: ref("apple-mail", 7), account: "apple-mail:ACC-1", mailbox: "INBOX", from: "Dana <dana@corp.com>", to: ["me@corp.com"], subject: "Hi", date: "2026-12-01T10:00:00.000Z", unread: true, flagged: false, attachments: 2 }]);
    // Nothing a sender wrote is ever part of the script text.
    expect(r.calls[0]!.script).not.toContain("dana");
  });

  it("names the mailboxes when the one asked for isn't there", async () => {
    const r = runner(() => ({ error: "noMailbox", names: ["INBOX", "Archive"] }));
    await expect(new AppleMailOps(r.run).search({ account: "apple-mail:ACC-1", mailbox: "Receipts", limit: 5 })).rejects.toThrow(/no “Receipts” mailbox in that account\. It has: INBOX, Archive/);
  });

  it("reads a message with its attachments", async () => {
    const r = runner(() => ({ from: "Dana <dana@corp.com>", to: ["me@corp.com"], cc: [], subject: "Hi", date: "2026-12-01T10:00:00.000Z", unread: false, flagged: true, body: "Hello", long: true, messageId: "<m1@corp.com>", attachments: [{ name: "a.pdf", size: 2048, mime: "application/pdf" }, { name: "b", size: 0, mime: "" }] }));
    const m = await new AppleMailOps(r.run).readFull(ref("apple-mail", 7), 500);
    expect(r.calls[0]!.args).toEqual({ account: "ACC-1", mailbox: "INBOX", id: "7", max: 500 });
    expect(m).toMatchObject({ account: "apple-mail:ACC-1", flagged: true, truncated: true, messageId: "<m1@corp.com>", attachments: [{ name: "a.pdf", size: 2048, mime: "application/pdf" }, { name: "b" }] });
  });

  it("marks, moves and saves by id, and notices an attachment that changed", async () => {
    const r = runner((script) => (script === apple.SAVE ? { error: "changed", name: "other.pdf" } : { done: 2 }));
    const ops = new AppleMailOps(r.run);
    expect(await ops.setFlags([ref("apple-mail", 1), ref("apple-mail", 2, "Archive")], { read: true })).toBe(2);
    expect(r.calls[0]!.args).toEqual({ items: [{ account: "ACC-1", mailbox: "INBOX", id: "1" }, { account: "ACC-1", mailbox: "Archive", id: "2" }], read: true });
    expect(await ops.move("apple-mail:ACC-1", [ref("apple-mail", 1)], "Archive")).toBe(2);
    expect(r.calls[1]!.args).toEqual({ account: "ACC-1", items: [{ mailbox: "INBOX", id: "1" }], to: "Archive" });
    await expect(ops.saveAttachment(ref("apple-mail", 1), 0, "a.pdf", "/tmp/x/a.pdf")).rejects.toThrow(/attachments changed/);
    expect(r.calls[2]!.args).toEqual({ account: "ACC-1", mailbox: "INBOX", id: "1", index: 0, name: "a.pdf", dest: "/tmp/x/a.pdf" });
    expect(r.calls.every((c) => c.app === "Mail")).toBe(true);
  });
});

describe("Outlook", () => {
  it("searches, reads, marks and moves through its own scripts", async () => {
    const r = runner((script) =>
      script === outlook.SEARCH
        ? { mailbox: "Inbox", items: [{ id: 9, from: "Sam <sam@corp.com>", to: [], subject: "Yo", date: "2026-12-01T10:00:00.000Z", unread: false, flagged: true, attachments: 0 }] }
        : script === outlook.MAILBOXES
          ? ["Inbox", "Archive", "Deleted Items"]
          : { done: 1 },
    );
    const ops = new OutlookOps(r.run);
    const hits = await ops.search({ account: "outlook:ACC-1", mailbox: "inbox", flagged: true, limit: 3 });
    expect(decodeRef(hits[0]!.ref)).toEqual({ app: "outlook", account: "ACC-1", mailbox: "Inbox", id: "9" });
    expect(await ops.mailboxes("outlook:ACC-1")).toEqual(["Inbox", "Archive", "Deleted Items"]);
    expect(await ops.setFlags([hits[0]!.ref], { flagged: false })).toBe(1);
    expect(r.calls[2]!.args).toEqual({ ids: ["9"], flagged: false });
    expect(await ops.move("outlook:ACC-1", [hits[0]!.ref], "Archive")).toBe(1);
    expect(r.calls[3]!.args).toEqual({ account: "ACC-1", ids: ["9"], to: "Archive" });
    expect(r.calls.every((c) => c.app === "Outlook")).toBe(true);
  });
});
