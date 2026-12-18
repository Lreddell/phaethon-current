import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "../core/fsx.ts";

/**
 * A coding agent keeps the instructions its session began with. Codex hands a
 * resumed thread the developer instructions of its first start whatever the
 * resume passes (checked with codex-cli 0.178: a thread started with one
 * marker and resumed with another still answers with the first), and Claude
 * Code does the same with its system prompt unless told not to (claude.ts
 * `FRESH_PROMPT`). Phaethon writes its instructions for each turn, so without
 * this a conversation never learns what changed after it began: a tutor mode
 * switched on, what the student has shown since, a memory the message
 * touches, or after an update how replies are drawn and which tools exist.
 *
 * So Phaethon keeps, per session, a fingerprint of each section the session
 * has been given, and before the next message delivers the sections that are
 * new or different: to Codex as a message from the developer added to the
 * thread, to an agent that only takes the message in front of it. A session
 * from before this record existed is given all of them once. Antigravity is
 * treated the same without having been checked: if it does take the prompt
 * afresh, a changed section reaches it twice, once. The user's message is
 * saved and shown as they wrote it.
 */

/** heading → fingerprint of the section under it */
export type Seen = Record<string, string>;
type Book = Record<string, { at: number; seen: Seen }>;

/** How many sessions a space remembers; the oldest go first. A dropped session is sent everything once more. */
const KEPT = 300;

/** The tutor mode's section, or the note that there is none (cli/prompt.ts). */
const MODE = /^# (Tutor mode|Teaching mode)\b/;

const file = (spaceDir: string) => path.join(spaceDir, ".phaethon", "cli-prompts.json");
const print = (text: string) => crypto.createHash("sha256").update(text).digest("hex").slice(0, 16);

/** The prompt cut at its top-level headings (`# …` outside a code fence). Text before the first heading is the section "". */
export function promptSections(text: string): { heading: string; text: string }[] {
  const out: { heading: string; lines: string[] }[] = [{ heading: "", lines: [] }];
  let fence: string | null = null;
  for (const line of text.split("\n")) {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (mark) {
      if (fence === null) fence = mark[0]!;
      else if (mark[0] === fence) fence = null;
    }
    if (fence === null && !mark && /^# \S/.test(line)) out.push({ heading: line.trim(), lines: [] });
    out.at(-1)!.lines.push(line);
  }
  const seen = new Map<string, number>();
  return out
    .map((s) => ({ heading: s.heading, text: s.lines.join("\n").trim() }))
    .filter((s) => s.text)
    .map((s) => {
      // Two sections with one heading stay two.
      const n = (seen.get(s.heading) ?? 0) + 1;
      seen.set(s.heading, n);
      return n === 1 ? s : { heading: `${s.heading} (${n})`, text: s.text };
    });
}

export function seenOf(text: string): Seen {
  return Object.fromEntries(promptSections(text).map((s) => [s.heading, print(s.text)]));
}

/** The sections a resumed session hasn't been given as they now read. `all`: the session had no record, so these are all of them. */
export type PromptChanges = { all: boolean; text: string };

/** What a resumed session is missing, or null when it has every section. `seen` is null for a session with no record. */
export function promptChanges(text: string, seen: Seen | null): PromptChanges | null {
  const sections = promptSections(text);
  const changed = seen === null ? sections : sections.filter((s) => seen[s.heading] !== print(s.text));
  if (!changed.length) return null;
  return { all: seen === null, text: changed.map((s) => s.text).join("\n\n") };
}

const ALL = "these are your current instructions for this conversation. They replace the ones it began with; follow them from now on.";
const SOME = "your instructions for this conversation have changed since it began. Each section below replaces the earlier one with the same heading; the rest stand.";
const END = "(End of Phaethon's instructions. The user's message follows.)";

/** For an agent that only takes the message: the changes in front of it. */
export function updatePrefix(c: PromptChanges): string {
  return `(Phaethon: ${c.all ? ALL : SOME})\n\n${c.text}\n\n${END}\n\n`;
}

/**
 * For an agent whose conversation can be given a message from the developer (Codex, `thread/inject_items`):
 * the changes as that message. Codex follows it, and does not follow the same words in the user's turn where
 * they contradict what it began with (checked with codex-cli 0.178).
 */
export function updateMessage(c: PromptChanges): string {
  const said = c.all ? ALL : SOME;
  return `${said[0]!.toUpperCase()}${said.slice(1)}\n\n${c.text}`;
}

function readBook(spaceDir: string): Book {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file(spaceDir), "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Book) : {};
  } catch {
    return {};
  }
}

/** What `session` has been given, or null when nothing is recorded for it. */
export function readSeen(spaceDir: string, session: string): Seen | null {
  const entry = readBook(spaceDir)[session];
  return entry && typeof entry === "object" && entry.seen && typeof entry.seen === "object" ? entry.seen : null;
}

/**
 * Records that `session` now has `text`. A section the prompt no longer carries keeps its fingerprint
 * (from `before`, the session this turn resumed): the session still holds it, so when it comes back
 * unchanged it isn't sent again.
 */
export function rememberPrompt(spaceDir: string, session: string, text: string, before: string | null, now = Date.now()): void {
  try {
    const book = readBook(spaceDir);
    const earlier = { ...(before ? (book[before]?.seen ?? {}) : {}) };
    const current = seenOf(text);
    // One teaching mode holds at a time: the one in force now is all the session is taken to have, so
    // switching back to an earlier mode sends it again.
    if (Object.keys(current).some((h) => MODE.test(h))) for (const h of Object.keys(earlier)) if (MODE.test(h)) delete earlier[h];
    if (before && before !== session) delete book[before];
    book[session] = { at: now, seen: { ...earlier, ...current } };
    const ids = Object.keys(book);
    if (ids.length > KEPT) for (const id of ids.sort((a, b) => (book[a]!.at ?? 0) - (book[b]!.at ?? 0)).slice(0, ids.length - KEPT)) delete book[id];
    writeFileAtomic(file(spaceDir), `${JSON.stringify(book, null, 1)}\n`);
  } catch {
    // Not recorded: the session is sent these sections again next time.
  }
}
