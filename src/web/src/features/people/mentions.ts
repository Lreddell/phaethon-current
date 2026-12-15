/**
 * People mentioned in a message. The composer shows a mention as `@Name` and
 * keeps which person each name means; what is sent carries
 * `@[Name](person:id)`, so the agent is told exactly who (server
 * memory/prompt.ts) and a sent message shows the name as a chip. Pure.
 */

export type Mentioned = { name: string; id: string };
export type Segment = { text: string } | { mention: Mentioned };

/** The same form the core reads (server/people/people.ts › MENTION). */
const MENTION = /@\[([^\]\n]{1,120})\]\(person:([a-z0-9][a-z0-9-]{0,63})\)/g;

/** A message's text in pieces: plain runs and mentions, in order. */
export function splitMentions(text: string): Segment[] {
  const out: Segment[] = [];
  let at = 0;
  for (const m of text.matchAll(MENTION)) {
    if (m.index > at) out.push({ text: text.slice(at, m.index) });
    out.push({ mention: { name: m[1]!, id: m[2]! } });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}

/** Whether any person is mentioned. */
export const hasMentions = (text: string): boolean => new RegExp(MENTION.source).test(text);

/** The text as a person reads it, each mention as `@Name`. */
export const plainMentions = (text: string): string => text.replace(MENTION, "@$1");

/** Each mention as the bare name, as a conversation's title shows it (server core/thread.ts › shortTitle). */
export const namesOnly = (text: string): string => text.replace(MENTION, "$1");

/** Sent text back in the composer: each mention as `@Name`, and who each name meant. */
export function decodeMentions(text: string): { text: string; mentioned: Mentioned[] } {
  const mentioned: Mentioned[] = [];
  for (const s of splitMentions(text)) if ("mention" in s && !mentioned.some((m) => m.id === s.mention.id)) mentioned.push(s.mention);
  return { text: plainMentions(text), mentioned };
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The composer's text as sent: each `@Name` it still holds for a person picked
 * from the menu becomes `@[Name](person:id)`. A name edited away, or typed by
 * hand without picking, stays plain text. Longer names first, so "@Sam Lee"
 * isn't taken as "@Sam".
 */
export function encodeMentions(text: string, mentioned: readonly Mentioned[]): string {
  if (!mentioned.length || !text.includes("@")) return text;
  const byName = new Map<string, string>();
  for (const m of mentioned) if (!byName.has(m.name)) byName.set(m.name, m.id);
  const names = [...byName.keys()].sort((a, b) => b.length - a.length);
  const re = new RegExp(`(^|[^\\p{L}\\p{N}_@\\]])@(${names.map(escape).join("|")})(?![\\p{L}\\p{N}_])`, "gu");
  return text.replace(re, (_all, before: string, name: string) => `${before}@[${name}](person:${byName.get(name)})`);
}

/** The people still named in the text, of those picked. */
export const stillMentioned = (text: string, mentioned: readonly Mentioned[]): Mentioned[] => mentioned.filter((m) => encodeMentions(text, [m]) !== text);

/** Puts a person into the message box on screen as a mention (their panel's "Mention in chat"). */
export const MENTION_EVENT = "phaethon:composer-mention";
export type MentionDetail = { space: string } & Mentioned;
