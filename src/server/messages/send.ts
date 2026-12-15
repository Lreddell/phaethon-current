import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { JXA_PRELUDE, runOsascript, type ScriptRunner } from "../mail/osascript.ts";
import { chatRowid, findOwnAttachment, findOwnMessage } from "./db.ts";
import { recordFakeSend } from "./fake.ts";

/**
 * Sends a text into one existing conversation of the Messages app, by the
 * conversation's id (the chat guid in chat.db, which is also its id in
 * Messages' scripting dictionary, for one person and for groups alike). Only
 * a conversation already in Messages can be texted, never a number typed in,
 * so a message can only go where the person has already been talking.
 *
 * Messages' `send` returns nothing either way, so afterwards chat.db is read
 * for the message: found and not marked failed is sent; marked failed is
 * not; not there yet after a few seconds is reported as sent but unconfirmed.
 *
 * Files go first, each as its own message, then the words. Messages only
 * sends a scripted file reliably from the Pictures folder (it shows a file
 * from anywhere else as "Not Delivered"), so each is copied into a staging
 * folder there; a copy stays a day, since Messages may still be uploading it
 * after chat.db shows the message, and the next send clears older ones.
 */

const SEND = `${JXA_PRELUDE}
function run() {
  const M = Application("Messages");
  let chat;
  try { chat = M.chats.byId(args.chat); chat.id(); } catch (e) { return JSON.stringify({ ok: "noChat" }); }
  if (args.file) M.send(Path(args.file), { to: chat });
  else M.send(args.text, { to: chat });
  return JSON.stringify({ ok: "sent" });
}`;

/** Where files wait while Messages sends them. */
export function stagingDir(): string {
  return path.join(os.homedir(), "Pictures", "Phaethon sending");
}

/** A copy of the file, under its own name, in a fresh folder of the staging area; staged copies from earlier sends over a day old go. */
function stage(file: string): string {
  const root = stagingDir();
  try {
    for (const old of fs.readdirSync(root)) {
      const p = path.join(root, old);
      if (Date.now() - fs.statSync(p).mtimeMs > 86_400_000) fs.rmSync(p, { recursive: true, force: true });
    }
  } catch {
    // nothing staged yet
  }
  const dir = path.join(root, randomBytes(6).toString("hex"));
  fs.mkdirSync(dir, { recursive: true });
  const copy = path.join(dir, path.basename(file));
  fs.copyFileSync(file, copy);
  return copy;
}

export type SendOutcome = { state: "sent" | "unconfirmed" } | { state: "failed"; error: string };

let runner: ScriptRunner = runOsascript;

/** Tests: replace osascript. */
export function setMessagesRunner(r: ScriptRunner | undefined): void {
  runner = r ?? runOsascript;
}

/** Tests: `PHAETHON_FAKE_MESSAGES_SENT` collects sends as JSON lines instead of using Messages, and the fake database records them as Messages would. */
function fakeSend(file: string, chat: string, text: string, files: string[]): void {
  const sent = files.map((f) => ({ name: path.basename(f), bytes: fs.statSync(f).size }));
  fs.appendFileSync(file, `${JSON.stringify({ chat, text, ...(sent.length ? { files: sent.map((f) => f.name) } : {}), at: Date.now() })}\n`);
  if (process.env.PHAETHON_MESSAGES_DB) recordFakeSend(process.env.PHAETHON_MESSAGES_DB, chat, text, sent);
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function sendText(chat: string, text: string, opts: { confirmMs?: number; files?: string[] } = {}): Promise<SendOutcome> {
  const started = Date.now() - 2000;
  const files = opts.files ?? [];
  const fake = process.env.PHAETHON_FAKE_MESSAGES_SENT;
  if (fake) fakeSend(fake, chat, text, files);
  else {
    for (const f of files) {
      const res = JSON.parse(await runner(SEND, { chat, file: stage(f) }, { language: "JavaScript", app: "Messages", timeoutMs: 60_000 })) as { ok: string };
      if (res.ok === "noChat") return { state: "failed", error: "That conversation isn’t in Messages anymore, so nothing was sent." };
    }
    if (text) {
      const res = JSON.parse(await runner(SEND, { chat, text }, { language: "JavaScript", app: "Messages", timeoutMs: 30_000 })) as { ok: string };
      if (res.ok === "noChat") return { state: "failed", error: "That conversation isn’t in Messages anymore, so nothing was sent." };
    }
  }
  return confirm(chat, text, files.map((f) => path.basename(f)), started, opts.confirmMs ?? (files.length ? 30_000 : 8000));
}

/** Reads the sends back from chat.db: every file and the words found, and none marked failed, is sent. */
async function confirm(chat: string, text: string, names: string[], since: number, confirmMs: number): Promise<SendOutcome> {
  const rowid = (() => {
    try {
      return chatRowid(chat);
    } catch {
      return undefined;
    }
  })();
  if (rowid === undefined) return { state: "unconfirmed" };
  const until = Date.now() + confirmMs;
  for (;;) {
    let hits: ({ failed: boolean } | null)[];
    try {
      hits = [...names.map((n) => findOwnAttachment(rowid, n, since)), ...(text ? [findOwnMessage(rowid, text, since)] : [])];
    } catch {
      return { state: "unconfirmed" };
    }
    const failedFile = names.find((_, i) => hits[i]?.failed);
    if (failedFile) return { state: "failed", error: `Messages couldn’t deliver “${failedFile}”. Check the conversation in Messages before sending again.` };
    if (text && hits.at(-1)?.failed) return { state: "failed", error: "Messages couldn’t deliver it. Check the conversation in Messages before sending again." };
    if (hits.every(Boolean)) return { state: "sent" };
    if (Date.now() >= until) return { state: "unconfirmed" };
    await wait(400);
  }
}
