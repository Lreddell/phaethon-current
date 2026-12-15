import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { isNotFound, readJson, writeJsonAtomic } from "../core/fsx.ts";
import { spaceDir } from "../core/vault.ts";
import { Refusal, messageOf } from "../rpc/registry.ts";
import { log } from "../log.ts";
import { notifyLater } from "../background/background.ts";
import { logInteraction } from "../people/people.ts";
import { readMessagesSettings, resolveConversation, verifiedConversation, type Who } from "./access.ts";
import { attachmentFile, checkAttachments, type DraftAttachment, type FileLimits } from "../mail/outbox.ts";
import { sendText } from "./send.ts";

/**
 * Texts waiting to go, one file each in `<space>/.phaethon/messages-outbox/`,
 * sent the way email is (`mail/outbox.ts`): the agent's "send" is a time on
 * the draft and a timer in the core, never in the renderer, so a reload or a
 * second window can't lose or double it. The person can stop it (back to
 * draft), edit it (which stops it) or send it now; a draft never sends by
 * itself; an unattended run only drafts; a send whose time passed while
 * Phaethon was closed goes back to draft. At the moment of sending, the
 * conversation must still be verified for the space.
 */

export type TextStatus = "draft" | "scheduled" | "sending" | "sent" | "discarded" | "failed";

export type TextDraft = {
  id: string;
  space: string;
  thread?: string;
  /** The conversation's chat guid. */
  chat: string;
  /** Its ref, as the tools show it. */
  ref: string;
  chatName: string;
  group: boolean;
  members: Who[];
  service: string;
  /** May be empty when files go alone. */
  text: string;
  /** Files from the space, sent before the words. */
  attachments?: DraftAttachment[];
  intent: "draft" | "send";
  status: TextStatus;
  sendAt?: number;
  sentAt?: number;
  created: number;
  updated: number;
  note?: string;
  error?: string;
};

const isTextId = (id: unknown): id is string => typeof id === "string" && /^t_[a-z0-9]{6,32}$/.test(id);
/** Messages splits longer texts; this keeps one well under any carrier's limit for an iMessage. */
export const MAX_TEXT = 4000;
/** iMessage takes much bigger files than mail does; this keeps a send to a size it reliably carries. */
export const MAX_TEXT_FILE_BYTES = 100 * 1024 * 1024;
export const TEXT_LIMITS: FileLimits = { noun: "text", maxBytes: MAX_TEXT_FILE_BYTES, tooBig: "more than a text reliably carries. Send fewer, or share a link instead" };
/** The undo window when the person presses Send themselves. */
export const MANUAL_DELAY_SECONDS = 5;

function outboxDir(space: string): string {
  return path.join(spaceDir(space), ".phaethon", "messages-outbox");
}

function fileOf(space: string, id: string): string {
  if (!isTextId(id)) throw new Refusal("That isn’t a message draft id.");
  return path.join(outboxDir(space), `${id}.json`);
}

export function readText(space: string, id: string): TextDraft {
  let d: TextDraft | null;
  try {
    d = readJson<TextDraft | null>(fileOf(space, id), null);
  } catch (e) {
    throw new Refusal(`That message couldn’t be read: ${messageOf(e)}`);
  }
  if (!d) throw new Refusal("That message no longer exists.");
  return d;
}

const listeners = new Set<(d: TextDraft) => void>();

/** Tests and live views: every saved change. */
export function onTextChange(f: (d: TextDraft) => void): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}

function save(d: TextDraft): TextDraft {
  d.updated = Date.now();
  writeJsonAtomic(fileOf(d.space, d.id), d, { newline: true });
  for (const l of listeners) l(d);
  return d;
}

export function listTexts(space: string): TextDraft[] {
  let names: string[];
  try {
    names = fs.readdirSync(outboxDir(space));
  } catch (e) {
    if (isNotFound(e)) return [];
    throw e;
  }
  return names
    .filter((n) => n.endsWith(".json") && isTextId(n.slice(0, -5)))
    .map((n) => {
      try {
        return readText(space, n.slice(0, -5));
      } catch {
        return null;
      }
    })
    .filter((d): d is TextDraft => d !== null)
    .sort((a, b) => b.created - a.created);
}

function checkText(text: unknown, withFiles = false): string {
  // eslint-disable-next-line no-control-regex
  const t = String(text ?? "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim();
  if (!t && !withFiles) throw new Refusal("the message is empty");
  if (t.length > MAX_TEXT) throw new Refusal(`that message is too long for a text (over ${MAX_TEXT} characters); shorten it or send it as an email`);
  return t;
}

// ---- Timers -------------------------------------------------------------------

const timers = new Map<string, NodeJS.Timeout>();
const key = (space: string, id: string) => `${space}/${id}`;

function disarm(space: string, id: string): void {
  const t = timers.get(key(space, id));
  if (t) clearTimeout(t);
  timers.delete(key(space, id));
}

function arm(d: TextDraft): void {
  disarm(d.space, d.id);
  if (d.status !== "scheduled" || d.sendAt === undefined) return;
  const t = setTimeout(() => void fire(d.space, d.id), Math.max(0, d.sendAt - Date.now()));
  t.unref?.();
  timers.set(key(d.space, d.id), t);
}

async function fire(space: string, id: string): Promise<void> {
  timers.delete(key(space, id));
  let d: TextDraft;
  try {
    d = readText(space, id);
  } catch {
    return;
  }
  if (d.status !== "scheduled" || d.sendAt === undefined) return;
  if (d.sendAt > Date.now() + 250) return arm(d);
  await deliver(d);
}

const target = (d: TextDraft) => (d.thread ? { kind: "thread" as const, space: d.space, thread: d.thread } : { kind: "space" as const, space: d.space });

async function deliver(d: TextDraft): Promise<TextDraft> {
  const s = readMessagesSettings();
  let still: ReturnType<typeof verifiedConversation>;
  try {
    still = verifiedConversation(d.space, d.chat);
  } catch (e) {
    return save({ ...d, status: "failed", sendAt: undefined, error: messageOf(e) });
  }
  if (!still) return save({ ...d, status: "failed", sendAt: undefined, error: "That conversation is no longer verified for this space, so nothing was sent." });
  if (!s.allowSend) return save({ ...d, status: "draft", sendAt: undefined, note: "Sending is turned off in Settings › Messages, so it wasn’t sent." });
  // Files are found again now: one moved or deleted since stops the send with its name.
  let files: string[];
  try {
    files = (d.attachments ?? []).map((a) => {
      try {
        return attachmentFile(d.space, a.path);
      } catch {
        throw new Refusal(`“${a.name}” isn’t at ${a.path} anymore, so nothing was sent. Remove it or put it back, then send again.`);
      }
    });
  } catch (e) {
    return save({ ...d, status: "failed", sendAt: undefined, error: messageOf(e) });
  }
  save({ ...d, status: "sending", error: undefined });
  let outcome: Awaited<ReturnType<typeof sendText>>;
  try {
    outcome = await sendText(d.chat, d.text, { files });
  } catch (e) {
    outcome = { state: "failed", error: messageOf(e) };
  }
  if (outcome.state === "failed") {
    log.warn("message send failed", { error: outcome.error });
    notifyLater({ kind: "mail", title: `Not sent to ${d.chatName}`, body: outcome.error.slice(0, 200), target: target(d) });
    return save({ ...readText(d.space, d.id), status: "failed", sendAt: undefined, error: outcome.error });
  }
  const sent = save({
    ...readText(d.space, d.id),
    status: "sent",
    sendAt: undefined,
    sentAt: Date.now(),
    error: undefined,
    note: outcome.state === "unconfirmed" ? "Messages hasn’t shown it as sent yet; check the conversation in Messages." : undefined,
  });
  for (const m of sent.members) {
    if (!m.personId) continue;
    try {
      logInteraction(m.personId, { at: sent.sentAt!, channel: "message", direction: "out", summary: `Texted${sent.group ? ` in ${sent.chatName}` : ""}: ${summaryOf(sent)}`, ...(sent.thread ? { ref: { space: sent.space, thread: sent.thread } } : {}) });
    } catch {
      // the send matters more than the log
    }
  }
  notifyLater({ kind: "mail", title: `Sent to ${sent.chatName}`, body: sent.text ? sent.text.slice(0, 200) : filesLine(sent), whenAway: true, target: target(sent) });
  return sent;
}

const filesLine = (d: TextDraft) => {
  const n = d.attachments?.length ?? 0;
  return n === 1 ? d.attachments![0]!.name : `${n} files`;
};

/** One line for People's history: the words, or what was sent. */
function summaryOf(d: TextDraft): string {
  const words = d.text.replace(/\s+/g, " ");
  const quoted = words ? `“${words.slice(0, 80)}${words.length > 80 ? "…" : ""}”` : "";
  const files = d.attachments?.length ? filesLine(d) : "";
  return [quoted, files && (quoted ? `with ${files}` : files)].filter(Boolean).join(" ");
}

// ---- Operations ---------------------------------------------------------------

/** A new text from the agent, to a verified conversation. With intent "send" (allowed, a person there) it counts down first. */
export function createText(space: string, f: { to: string; text: string; attachments?: string[] }, opts: { intent: "draft" | "send"; thread?: string; unattended?: boolean }): TextDraft {
  const c = resolveConversation(space, f.to);
  const attachments = checkAttachments(space, f.attachments, TEXT_LIMITS);
  const text = checkText(f.text, attachments.length > 0);
  const s = readMessagesSettings();
  const now = Date.now();
  const canSend = opts.intent === "send" && s.allowSend && !opts.unattended;
  const d: TextDraft = {
    id: `t_${now.toString(36)}${randomBytes(4).toString("hex")}`,
    space,
    ...(opts.thread ? { thread: opts.thread } : {}),
    chat: c.guid,
    ref: c.ref,
    chatName: c.name,
    group: c.group,
    members: c.members,
    service: c.service,
    text,
    ...(attachments.length ? { attachments } : {}),
    intent: opts.intent,
    status: canSend ? "scheduled" : "draft",
    ...(canSend ? { sendAt: now + s.sendDelaySeconds * 1000 } : {}),
    created: now,
    updated: now,
    ...(opts.intent === "send" && !canSend ? { note: opts.unattended ? "Written while you were away, so it waits for you." : "Sending is turned off in Settings › Messages." } : {}),
  };
  save(d);
  arm(d);
  return d;
}

const editable = (d: TextDraft) => d.status === "draft" || d.status === "scheduled" || d.status === "failed";

/** Changes the words or the files; a countdown stops, so nothing goes that the person hasn't seen. */
export function updateText(space: string, id: string, patch: { text?: string; attachments?: string[] }): TextDraft {
  const d = readText(space, id);
  if (!editable(d)) throw new Refusal(d.status === "sent" ? "That message was already sent." : "That message can’t be changed now.");
  disarm(space, id);
  const attachments = patch.attachments === undefined ? (d.attachments ?? []) : checkAttachments(space, patch.attachments, TEXT_LIMITS);
  // Words may be cleared while files stay, and the last file removed while words stay; never both.
  const text = checkText(patch.text === undefined ? d.text : patch.text, attachments.length > 0);
  return save({ ...d, text, attachments: attachments.length ? attachments : undefined, status: "draft", sendAt: undefined, note: d.status === "scheduled" ? "Paused while you edit." : d.note, error: undefined });
}

/** Starts (or restarts) the countdown; 0 sends now. */
export async function sendTextDraft(space: string, id: string, delaySeconds: number): Promise<TextDraft> {
  const d = readText(space, id);
  if (!editable(d)) throw new Refusal(d.status === "sent" ? "That message was already sent." : "That message can’t be sent now.");
  if (!readMessagesSettings().allowSend) throw new Refusal("Sending is turned off in Settings › Messages.");
  if (!d.text.trim() && !d.attachments?.length) throw new Refusal("There’s nothing to send yet: write a message or add a file.");
  disarm(space, id);
  if (delaySeconds <= 0) return deliver(d);
  const next = save({ ...d, status: "scheduled", sendAt: Date.now() + Math.min(delaySeconds, 600) * 1000, note: undefined, error: undefined });
  arm(next);
  return next;
}

export function stopText(space: string, id: string): TextDraft {
  const d = readText(space, id);
  disarm(space, id);
  if (d.status !== "scheduled") return d;
  return save({ ...d, status: "draft", sendAt: undefined, note: "Stopped. Nothing was sent." });
}

export function discardText(space: string, id: string): TextDraft {
  const d = readText(space, id);
  if (d.status === "sent" || d.status === "sending") throw new Refusal("That message was already sent.");
  disarm(space, id);
  return save({ ...d, status: "discarded", sendAt: undefined });
}

/** At startup: a send whose time passed while Phaethon was closed goes back to draft; a future one is armed again. */
export function recoverTexts(spaces: string[]): { reverted: number; armed: number } {
  let reverted = 0;
  let armed = 0;
  const now = Date.now();
  for (const space of spaces) {
    let list: TextDraft[];
    try {
      list = listTexts(space);
    } catch {
      continue;
    }
    for (const d of list) {
      if (d.status === "sending") {
        save({ ...d, status: "failed", error: "Phaethon closed while this was sending; check the conversation in Messages before sending again." });
        reverted++;
      } else if (d.status === "scheduled") {
        if ((d.sendAt ?? 0) <= now) {
          save({ ...d, status: "draft", sendAt: undefined, note: "Phaethon was closed before it was sent, so it wasn’t sent." });
          reverted++;
        } else {
          arm(d);
          armed++;
        }
      }
    }
  }
  return { reverted, armed };
}

export function disarmAllTexts(): void {
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
}
