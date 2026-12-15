import { spawn } from "node:child_process";
import { commands, Refusal } from "../rpc/registry.ts";
import { isValidSpaceId } from "../core/vault.ts";
import { onStart, onStop } from "../lifecycle.ts";
import { log } from "../log.ts";
import { telemetry } from "../telemetry/client.ts";
import { listSpaces } from "../spaces/meta.ts";
import { findByHandle, newPerson } from "../people/people.ts";
import { forgetContacts } from "./contacts.ts";
import { listChats, MessagesAccessError } from "./db.ts";
import { messagesStatus, readMessagesSettings, toConversation, updateMessagesSettings, whoIs, type MessagesSettings } from "./access.ts";
import { removeAttachments, saveFiles } from "../attachments/attachments.ts";
import { MANUAL_DELAY_SECONDS, TEXT_LIMITS, discardText, disarmAllTexts, readText, recoverTexts, sendTextDraft, stopText, updateText } from "./outbox.ts";
import { overLimit } from "../mail/outbox.ts";
import { SEND_DELAYS } from "../mail/access.ts";

/** Settings › Messages, and the text card's buttons. */

function spaceIds(): string[] {
  try {
    return listSpaces().map((s) => s.id);
  } catch {
    return [];
  }
}

const space_ = (s: unknown) => {
  if (!isValidSpaceId(s)) throw new Refusal("That isn’t a space.");
  return s;
};

/** How many conversations Settings lists (the verified ones always, and the newest of the rest). */
const LISTED = 150;

commands({
  messages_settings_get: () => {
    const settings = readMessagesSettings();
    const status = messagesStatus();
    let conversations: ReturnType<typeof toConversation>[] = [];
    let error: string | undefined;
    if (status.ok && settings.enabled) {
      try {
        forgetContacts();
        const newest = listChats({ limit: LISTED });
        const verified = Object.keys(settings.access).filter((g) => !newest.some((c) => c.guid === g));
        const rest = verified.length ? listChats({ guids: verified, limit: verified.length }) : [];
        conversations = [...newest, ...rest].map((c) => toConversation(c, settings));
      } catch (e) {
        error = e instanceof MessagesAccessError ? e.message : `The conversations couldn’t be read: ${(e as Error).message}`;
      }
    }
    return { settings, status, conversations, delays: SEND_DELAYS, ...(error ? { error } : {}), mac: process.platform === "darwin" || Boolean(process.env.PHAETHON_MESSAGES_DB) };
  },

  messages_settings_set: ({ patch }: { patch: Partial<Pick<MessagesSettings, "enabled" | "allowSend" | "sendDelaySeconds">> }) => {
    if (patch?.enabled === true) {
      const s = messagesStatus();
      if (!s.ok) throw new Refusal(s.reason ?? "Messages can’t be read here.");
    }
    const next = updateMessagesSettings((s) => {
      for (const k of ["enabled", "allowSend"] as const) if (typeof patch?.[k] === "boolean") s[k] = patch[k]!;
      if (typeof patch?.sendDelaySeconds === "number") s.sendDelaySeconds = patch.sendDelaySeconds;
    });
    if (patch?.enabled === true) telemetry.capture("usage", "action_completed", { action: "messages_connected" });
    return next;
  },

  /** Verifies a conversation for these spaces (none: no space can use it). */
  messages_access_set: ({ chat, spaces }: { chat: string; spaces: string[] }) => {
    if (typeof chat !== "string" || !chat || chat.length > 200) throw new Refusal("That isn’t a conversation.");
    if (!listChats({ guids: [chat], limit: 1 }).length) throw new Refusal("That conversation isn’t in Messages.");
    return updateMessagesSettings((s) => {
      const list = (Array.isArray(spaces) ? spaces : []).filter((x) => isValidSpaceId(x));
      if (list.length) s.access[chat] = [...new Set(list)];
      else delete s.access[chat];
    });
  },

  /** A person from a one-to-one conversation, named as Contacts has them, added to People with their number. */
  messages_add_person: ({ chat, space }: { chat: string; space?: string }) => {
    const c = listChats({ guids: [String(chat ?? "")], limit: 1 })[0];
    if (!c || c.group) throw new Refusal("Only someone from a one-to-one conversation can be added.");
    const handle = c.members[0];
    if (!handle) throw new Refusal("That conversation has nobody in it.");
    const existing = findByHandle(handle);
    if (existing) return existing;
    const who = whoIs(handle);
    if (who.source !== "contacts") throw new Refusal("Add them in Settings › People with a name; Phaethon doesn’t know one for that number.");
    const spaces = readMessagesSettings().access[c.guid] ?? [];
    return newPerson({ name: who.name, ...(handle.includes("@") ? { emails: [handle] } : { phones: [handle] }), spaces: spaces.length ? spaces : ["*"] }, isValidSpaceId(space) ? space : (spaces[0] ?? "default"), "user");
  },

  /** Opens System Settings at Full Disk Access (a fixed address; nothing from the page goes into it). */
  messages_open_privacy: () => {
    if (process.platform !== "darwin") throw new Refusal("Only on a Mac.");
    spawn("/usr/bin/open", ["x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"], { stdio: "ignore", detached: true }).unref();
    return null;
  },

  message_draft_get: ({ space, id }: { space: string; id: string }) => readText(space_(space), id),
  message_draft_update: ({ space, id, text, attachments }: { space: string; id: string; text?: string; attachments?: string[] }) =>
    updateText(space_(space), id, { ...(typeof text === "string" ? { text } : {}), ...(Array.isArray(attachments) ? { attachments: attachments.map(String) } : {}) }),
  /** Files the person picked on the card: saved in the space, then added to the text. */
  message_draft_attach: ({ space, id, files }: { space: string; id: string; files: { name: string; data: string }[] }) => {
    const s = space_(space);
    const d = readText(s, id);
    const added = saveFiles(s, files, { maxBytes: TEXT_LIMITS.maxBytes, tooBig: overLimit(TEXT_LIMITS) });
    try {
      return updateText(s, id, { attachments: [...(d.attachments ?? []).map((a) => a.path), ...added] });
    } catch (e) {
      // Not added after all (too many, too big): the saved copies go again.
      removeAttachments(s, added);
      throw e;
    }
  },
  /** `now` sends at once; otherwise a short undo window. */
  message_draft_send: async ({ space, id, now }: { space: string; id: string; now?: boolean }) => {
    const res = await sendTextDraft(space_(space), id, now ? 0 : MANUAL_DELAY_SECONDS);
    telemetry.capture("usage", "action_completed", { action: "message_sent" });
    return res;
  },
  message_draft_stop: ({ space, id }: { space: string; id: string }) => stopText(space_(space), id),
  message_draft_discard: ({ space, id }: { space: string; id: string }) => discardText(space_(space), id),
});

onStart("recover the messages outbox", () => {
  const r = recoverTexts(spaceIds());
  if (r.reverted || r.armed) log.info("messages outbox recovered", r);
});

onStop("stop pending texts", () => disarmAllTexts());
