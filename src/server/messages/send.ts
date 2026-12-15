import fs from "node:fs";
import { JXA_PRELUDE, runOsascript, type ScriptRunner } from "../mail/osascript.ts";
import { chatRowid, findOwnMessage } from "./db.ts";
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
 */

const SEND = `${JXA_PRELUDE}
function run() {
  const M = Application("Messages");
  let chat;
  try { chat = M.chats.byId(args.chat); chat.id(); } catch (e) { return JSON.stringify({ ok: "noChat" }); }
  M.send(args.text, { to: chat });
  return JSON.stringify({ ok: "sent" });
}`;

export type SendOutcome = { state: "sent" | "unconfirmed" } | { state: "failed"; error: string };

let runner: ScriptRunner = runOsascript;

/** Tests: replace osascript. */
export function setMessagesRunner(r: ScriptRunner | undefined): void {
  runner = r ?? runOsascript;
}

/** Tests: `PHAETHON_FAKE_MESSAGES_SENT` collects sends as JSON lines instead of using Messages, and the fake database records them as Messages would. */
function fakeSend(file: string, chat: string, text: string): void {
  fs.appendFileSync(file, `${JSON.stringify({ chat, text, at: Date.now() })}\n`);
  if (process.env.PHAETHON_MESSAGES_DB) recordFakeSend(process.env.PHAETHON_MESSAGES_DB, chat, text);
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function sendText(chat: string, text: string, opts: { confirmMs?: number } = {}): Promise<SendOutcome> {
  const started = Date.now() - 2000;
  const fake = process.env.PHAETHON_FAKE_MESSAGES_SENT;
  if (fake) fakeSend(fake, chat, text);
  else {
    const res = JSON.parse(await runner(SEND, { chat, text }, { language: "JavaScript", app: "Messages", timeoutMs: 30_000 })) as { ok: string };
    if (res.ok === "noChat") return { state: "failed", error: "That conversation isn’t in Messages anymore, so nothing was sent." };
  }
  // Read it back from chat.db.
  const rowid = (() => {
    try {
      return chatRowid(chat);
    } catch {
      return undefined;
    }
  })();
  if (rowid === undefined) return { state: "unconfirmed" };
  const until = Date.now() + (opts.confirmMs ?? 8000);
  for (;;) {
    let hit: { failed: boolean } | null = null;
    try {
      hit = findOwnMessage(rowid, text, started);
    } catch {
      return { state: "unconfirmed" };
    }
    if (hit) return hit.failed ? { state: "failed", error: "Messages couldn’t deliver it. Check the conversation in Messages before sending again." } : { state: "sent" };
    if (Date.now() >= until) return { state: "unconfirmed" };
    await wait(400);
  }
}
