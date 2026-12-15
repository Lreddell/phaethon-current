import path from "node:path";
import { createHash } from "node:crypto";
import { readJson, writeJsonAtomic } from "../core/fsx.ts";
import { vaultStateDir } from "../core/vault.ts";
import { Refusal } from "../rpc/registry.ts";
import { canSee, findByHandle, findPeople, handleKey, type Person } from "../people/people.ts";
import { contactName } from "./contacts.ts";
import { listChats, MessagesAccessError, openMessagesDb, type ChatRow } from "./db.ts";

/**
 * Who may read and text whom: `<vault>/.phaethon/messages.json`.
 *
 * Messages are off until the person turns them on, and then no conversation
 * is usable anywhere until they verify it for a space in Settings › Messages:
 * a space sees exactly the conversations, with people and groups, that were
 * checked for it, and nothing else in Messages. Every member of a
 * conversation is shown as who Phaethon knows them to be: a card in People,
 * a contact in Contacts, or an unknown number, so a group is verified knowing
 * who is in it. The same check runs again when a message is read or sent.
 */

export type MessagesSettings = {
  enabled: boolean;
  /** chat guid → spaces that may read it and text it. */
  access: Record<string, string[]>;
  /** The agent may ask to send (always with a countdown). Off: drafts only. */
  allowSend: boolean;
  sendDelaySeconds: number;
};

export const DEFAULT_MESSAGES: Readonly<MessagesSettings> = Object.freeze({ enabled: false, access: {}, allowSend: true, sendDelaySeconds: 60 });

export function messagesFile(): string {
  return path.join(vaultStateDir(), "messages.json");
}

function parse(raw: unknown): MessagesSettings {
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const access: Record<string, string[]> = {};
  if (o.access && typeof o.access === "object" && !Array.isArray(o.access)) {
    for (const [k, v] of Object.entries(o.access as Record<string, unknown>)) {
      if (!Array.isArray(v)) continue;
      const spaces = [...new Set(v.filter((s): s is string => typeof s === "string"))];
      if (spaces.length && k.length <= 200) access[k] = spaces;
    }
  }
  const delay = typeof o.sendDelaySeconds === "number" && o.sendDelaySeconds >= 5 && o.sendDelaySeconds <= 600 ? Math.round(o.sendDelaySeconds) : DEFAULT_MESSAGES.sendDelaySeconds;
  return {
    enabled: o.enabled === true,
    access,
    allowSend: typeof o.allowSend === "boolean" ? o.allowSend : DEFAULT_MESSAGES.allowSend,
    sendDelaySeconds: delay,
  };
}

export function readMessagesSettings(): MessagesSettings {
  try {
    return parse(readJson<unknown>(messagesFile(), {}));
  } catch {
    return { ...DEFAULT_MESSAGES, access: {} };
  }
}

export function updateMessagesSettings(f: (s: MessagesSettings) => void): MessagesSettings {
  const s = readMessagesSettings();
  f(s);
  const clean = parse(s);
  writeJsonAtomic(messagesFile(), clean, { newline: true });
  return clean;
}

/** Whether Messages can be read on this computer at all, and why not. */
export function messagesStatus(): { ok: boolean; reason?: string; fullDiskAccess?: boolean } {
  if (process.platform !== "darwin" && !process.env.PHAETHON_MESSAGES_DB) return { ok: false, reason: "Messages can only be read on a Mac." };
  try {
    openMessagesDb().close();
    return { ok: true };
  } catch (e) {
    if (e instanceof MessagesAccessError) return { ok: false, reason: e.message, ...(e.code === "fullDiskAccess" ? { fullDiskAccess: true } : {}) };
    return { ok: false, reason: (e as Error).message };
  }
}

// ---- Who is who ------------------------------------------------------------------

export type Who = {
  handle: string;
  name: string;
  /** How Phaethon knows them: a card in People, a contact, or not at all. */
  source: "people" | "contacts" | "unknown";
  personId?: string;
};

/** A number as people write it: "+1 (812) 555-0100" for an eleven-digit US number, else as Messages has it. */
export function formatHandle(h: string): string {
  if (h.includes("@")) return h;
  const d = h.replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("1")) return `+1 (${d.slice(1, 4)}) ${d.slice(4, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
  return h;
}

/** Who a handle is: a People card this space can see first, then Contacts, else the number itself. */
export function whoIs(handle: string, space?: string): Who {
  let p: Person | undefined;
  try {
    p = findByHandle(handle, space);
  } catch {
    p = undefined;
  }
  if (p && (!space || canSee(p, space))) return { handle, name: p.name, source: "people", personId: p.id };
  const c = contactName(handle);
  if (c) return { handle, name: c, source: "contacts" };
  return { handle, name: formatHandle(handle), source: "unknown" };
}

export type Conversation = {
  /** Opaque and stable: what the tools take. */
  ref: string;
  guid: string;
  group: boolean;
  name: string;
  /** The group's own name, when it has one. */
  displayName?: string;
  members: Who[];
  service: string;
  last: number;
  unread: number;
  /** Spaces it is verified for. */
  spaces: string[];
};

export const refOf = (guid: string) => `c_${createHash("sha256").update(guid).digest("hex").slice(0, 10)}`;

const firstName = (w: Who) => (w.source === "unknown" ? w.name : (w.name.split(/\s+/)[0] ?? w.name));

/** A name for the conversation: the group's own, the person's, or the first names of a group's members. */
export function nameFor(group: boolean, displayName: string, members: Who[]): string {
  if (displayName) return displayName;
  if (!group) return members[0]?.name ?? "Unknown";
  const names = members.map(firstName);
  if (names.length <= 3) return names.join(", ").replace(/, ([^,]*)$/, " & $1") || "Group";
  return `${names.slice(0, 2).join(", ")} & ${names.length - 2} others`;
}

export function toConversation(c: ChatRow, s: MessagesSettings, space?: string): Conversation {
  const members = c.members.map((h) => whoIs(h, space));
  return {
    ref: refOf(c.guid),
    guid: c.guid,
    group: c.group,
    name: nameFor(c.group, c.displayName, members),
    ...(c.displayName ? { displayName: c.displayName } : {}),
    members,
    service: c.service,
    last: c.last,
    unread: c.unread,
    spaces: s.access[c.guid] ?? [],
  };
}

/** The guids verified for this space (Messages on, conversation checked for it). */
export function verifiedGuids(space: string, s = readMessagesSettings()): string[] {
  if (!s.enabled) return [];
  return Object.entries(s.access)
    .filter(([, spaces]) => spaces.includes(space))
    .map(([guid]) => guid);
}

export function messagesEnabledFor(space: string): boolean {
  try {
    return verifiedGuids(space).length > 0;
  } catch {
    return false;
  }
}

/** This space's verified conversations, newest first. */
export function conversationsFor(space: string): Conversation[] {
  const s = readMessagesSettings();
  const guids = verifiedGuids(space, s);
  if (!guids.length) return [];
  return listChats({ guids, limit: guids.length }).map((c) => toConversation(c, s, space));
}

const NOT_VERIFIED = "isn’t a conversation this space can use. The user can verify it for this space in Settings › Messages.";

/**
 * The verified conversation a request means: its ref, its name, a member's
 * name or number, or a person from People ("my boss") whose one-to-one
 * conversation is verified. Refuses anything else, and says which it could mean
 * when a name fits more than one.
 */
export function resolveConversation(space: string, want: string): Conversation {
  const w = want.trim();
  if (!w) throw new Refusal("say which conversation: its ref, or the person's or group's name");
  const mine = conversationsFor(space);
  if (!mine.length) throw new Refusal("no Messages conversation is verified for this space. The user can verify one in Settings › Messages.");
  const byRef = mine.find((c) => c.ref === w);
  if (byRef) return byRef;
  const low = w.toLowerCase();
  const exact = mine.filter((c) => c.name.toLowerCase() === low);
  if (exact.length === 1) return exact[0]!;
  // A number or address.
  if (/^[+\d][\d\s().-]{5,}$/.test(w) || w.includes("@")) {
    const k = handleKey(w);
    const hit = mine.filter((c) => !c.group && c.members.some((m) => handleKey(m.handle) === k));
    if (hit.length === 1) return hit[0]!;
    throw new Refusal(`${w} ${NOT_VERIFIED}`);
  }
  // A person this space knows ("my boss", "Dana"), through their card's numbers.
  const people = findPeople(space, w);
  for (const p of people) {
    const direct = mine.filter((c) => !c.group && c.members.some((m) => m.personId === p.id));
    if (direct.length === 1) return direct[0]!;
  }
  // A person's name means their own conversation, never a group they're in; a group goes by its own name.
  const partial = mine.filter((c) => (c.group ? (c.displayName ?? "").toLowerCase().includes(low) : c.name.toLowerCase().includes(low) || c.members.some((m) => m.name.toLowerCase().includes(low))));
  if (partial.length === 1) return partial[0]!;
  if (partial.length > 1) throw new Refusal(`“${w}” could be ${partial.slice(0, 6).map((c) => `${c.name} (ref=${c.ref})`).join(", ")}; give the ref.`);
  const inGroups = mine.filter((c) => c.group && c.members.some((m) => m.name.toLowerCase().includes(low)));
  if (inGroups.length)
    throw new Refusal(
      `“${w}” has no one-to-one conversation verified for this space; they are in ${inGroups.slice(0, 4).map((c) => `${c.name} (ref=${c.ref})`).join(", ")}. Text the group only if the user meant the group, by its ref; otherwise the user can verify their own conversation in Settings › Messages.`,
    );
  throw new Refusal(`“${w}” ${NOT_VERIFIED}`);
}

/** A conversation by guid, if it is still verified for this space. */
export function verifiedConversation(space: string, guid: string): Conversation | undefined {
  if (!verifiedGuids(space).includes(guid)) return undefined;
  const s = readMessagesSettings();
  const c = listChats({ guids: [guid], limit: 1 })[0];
  return c ? toConversation(c, s, space) : undefined;
}
