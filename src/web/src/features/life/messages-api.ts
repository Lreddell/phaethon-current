/**
 * Typed calls for Messages (`src/server/messages/`): Settings › Messages, and
 * the text card in chat.
 */
import { invoke } from "@/lib/core";
import { invalidate } from "@/lib/query";

function write<T>(p: Promise<T>): Promise<T> {
  return p.then((v) => {
    invalidate("messages:settings");
    return v;
  });
}

export type Who = { handle: string; name: string; source: "people" | "contacts" | "unknown"; personId?: string };

export type Conversation = {
  ref: string;
  guid: string;
  group: boolean;
  name: string;
  displayName?: string;
  members: Who[];
  service: string;
  last: number;
  unread: number;
  spaces: string[];
};

export type MessagesSettings = { enabled: boolean; access: Record<string, string[]>; allowSend: boolean; sendDelaySeconds: number };

export type MessagesView = {
  settings: MessagesSettings;
  status: { ok: boolean; reason?: string; fullDiskAccess?: boolean };
  conversations: Conversation[];
  delays: number[];
  error?: string;
  mac: boolean;
};

export const messagesSettings = () => invoke<MessagesView>("messages_settings_get");
export const setMessagesSettings = (patch: Partial<Pick<MessagesSettings, "enabled" | "allowSend" | "sendDelaySeconds">>) => write(invoke<MessagesSettings>("messages_settings_set", { patch }));
export const setConversationSpaces = (chat: string, spaces: string[]) => write(invoke<MessagesSettings>("messages_access_set", { chat, spaces }));
export const addPersonFromChat = (chat: string) =>
  invoke<{ id: string; name: string }>("messages_add_person", { chat }).then((p) => {
    invalidate("messages:settings");
    invalidate("people:list");
    return p;
  });
export const openFullDiskAccess = () => invoke<null>("messages_open_privacy");

export type TextStatus = "draft" | "scheduled" | "sending" | "sent" | "discarded" | "failed";

export type TextDraft = {
  id: string;
  space: string;
  thread?: string;
  chat: string;
  ref: string;
  chatName: string;
  group: boolean;
  members: Who[];
  service: string;
  text: string;
  intent: "draft" | "send";
  status: TextStatus;
  sendAt?: number;
  sentAt?: number;
  created: number;
  updated: number;
  note?: string;
  error?: string;
};

export const getText = (space: string, id: string) => invoke<TextDraft>("message_draft_get", { space, id });
export const updateText = (space: string, id: string, text?: string) => invoke<TextDraft>("message_draft_update", { space, id, ...(text === undefined ? {} : { text }) });
export const sendText = (space: string, id: string, now = false) => invoke<TextDraft>("message_draft_send", { space, id, now });
export const stopText = (space: string, id: string) => invoke<TextDraft>("message_draft_stop", { space, id });
export const discardText = (space: string, id: string) => invoke<TextDraft>("message_draft_discard", { space, id });

/** A number as people write it ("+1 (812) 555-0100"); an address as it is. */
export function formatHandle(h: string): string {
  if (h.includes("@")) return h;
  const d = h.replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("1")) return `+1 (${d.slice(1, 4)}) ${d.slice(4, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
  return h;
}
