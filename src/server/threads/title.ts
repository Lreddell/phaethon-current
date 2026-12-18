import { spaceDir } from "../core/vault.ts";
import { isTest } from "../env.ts";
import { fakeScriptPath } from "../providers/fake.ts";
import { commands, messageOf, Refusal, type CallContext } from "../rpc/registry.ts";
import { modelForSpace } from "../study/model.ts";
import { threadArg, type Named } from "./args.ts";
import { effectivePick, type ModelPick } from "./pick.ts";
import { titlePick } from "./title-model.ts";
import type { UiMessage } from "../../shared/agent.ts";
import { cleanTitle, loadIn, readMetaIn, threadSummaryIn, toUi, updateMetaIn, type ThreadSummary } from "./store.ts";

/**
 * A conversation's title, written by its own model. Until one is written a
 * conversation is named after the start of its first message, which is rarely
 * what it turned out to be about. After the first reply (and once more when
 * the conversation has grown well past where it was named) the window asks for
 * a title (`thread_title`); the answer is kept in the conversation's `.meta`
 * as `auto`, beside the title the person may give it by hand, which always
 * wins. "Regenerate title" in a conversation's menu asks again (`force`) and
 * drops a hand-written title, since the person asked for a new one.
 */

export const TITLE_SYSTEM =
  "You name conversations for a sidebar. Reply with only a title for the conversation below: 2 to 6 words that name its actual subject (the topic, course, file or task), in the language the user wrote in, in sentence case, with no quotation marks, no ending punctuation and no emoji. Don't start with \"Help with\", \"Question about\" or \"Conversation about\". Never answer or continue the conversation itself.";

const FIRST_CAP = 1500;
const REPLY_CAP = 1000;
const LATER_CAP = 600;
/** A conversation named at its first reply is named again once it has this many messages. */
const RENAME_AT = 8;
const MAX_WORDS = 10;
const MAX_CHARS = 60;

const clip = (text: string, cap: number) => {
  const flat = text.replace(/\s+/g, " ").trim();
  const chars = [...flat];
  return chars.length <= cap ? flat : `${chars.slice(0, cap).join("")}…`;
};

/** What the model is shown: how the conversation opened, and where it is now when it has moved on. */
export function titleExcerpt(ui: UiMessage[]): string | null {
  const said = (m: UiMessage) => m.text.trim() || (m.attachments.length ? `[attached: ${m.attachments.map((a) => a.name).join(", ")}]` : "");
  const first = ui.findIndex((m) => m.role === "user" && said(m));
  if (first < 0) return null;
  const lines = [`User: ${clip(said(ui[first]!), FIRST_CAP)}`];
  const reply = ui.slice(first + 1).find((m) => m.role === "assistant" && m.text.trim());
  if (reply) lines.push(`Assistant: ${clip(reply.text, REPLY_CAP)}`);
  const users = ui.filter((m) => m.role === "user" && said(m));
  const latest = users[users.length - 1];
  if (latest && latest !== ui[first] && users.length > 2) lines.push("[…]", `User, most recently: ${clip(said(latest), LATER_CAP)}`);
  return `<conversation>\n${lines.join("\n\n")}\n</conversation>\n\nTitle:`;
}

/** The model's answer as a title, or null when it isn't one (empty, a paragraph, a refusal to name it). */
export function tidyTitle(reply: string): string | null {
  const line = reply
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean);
  if (!line) return null;
  let t = line
    .replace(/^#+\s*/, "")
    .replace(/^(?:title|conversation title)\s*[:：]\s*/i, "")
    .replace(/[*_`]/g, "")
    .trim();
  // Quotes around the whole of it, then what a sentence would end with.
  t = t.replace(/^["'“”‘’«»]+|["'“”‘’«»]+$/g, "").replace(/[.!?:;,。]+$/u, "").trim();
  t = cleanTitle(t);
  if (!t || t.split(" ").length > MAX_WORDS) return null;
  const chars = [...t];
  return chars.length <= MAX_CHARS ? t : `${chars.slice(0, MAX_CHARS - 1).join("").trimEnd()}…`;
}

export type Ask = (system: string, user: string) => Promise<string>;

/**
 * Asks the model that writes titles (title-model.ts): the one chosen in
 * settings, else the smallest of the conversation's own provider. There is no
 * falling back to the conversation's model when that one fails: a title isn't
 * worth it, and the menu's "Regenerate title" says what went wrong instead.
 */
function askWith(space: string, pick: ModelPick, signal?: AbortSignal): Ask {
  // A scripted provider's steps are the conversation's, so a title mustn't use one up; and a test run never
  // reaches a real model or the person's own CLI. Both answer with PHAETHON_FAKE_TITLE, or not at all.
  if (fakeScriptPath() || isTest()) {
    const canned = process.env.PHAETHON_FAKE_TITLE;
    return async () => {
      if (!canned) throw new Error("no title in a scripted run");
      return canned;
    };
  }
  return async (system, user) => modelForSpace(space, signal, await titlePick(space, pick)).complete(system, user);
}

const inFlight = new Map<string, Promise<ThreadSummary | null>>();
/** Where each conversation stood when its title model last failed, and how many messages later it is tried again. */
const failedAt = new Map<string, number>();
const RETRY_AFTER = 6;

export type TitleOptions = { force?: boolean; ask?: Ask; signal?: AbortSignal };

/**
 * Writes conversation `thread`'s title when it is due one (none yet, or it has
 * outgrown the one it was given at its start), or anyway with `force`. Returns
 * the conversation's summary when a title was written, null when nothing was
 * done. Throws only with `force`: an automatic title that fails is no one's
 * problem.
 */
export async function ensureTitle(space: string, thread: string, opts: TitleOptions = {}): Promise<ThreadSummary | null> {
  const dir = spaceDir(space);
  const key = `${dir}\n${thread}`;
  const running = inFlight.get(key);
  if (running && !opts.force) return running;
  const work = (async () => {
    const ui = toUi(loadIn(dir, thread));
    const meta = readMetaIn(dir, thread);
    if (!opts.force) {
      if (meta.title) return null;
      if (!ui.some((m) => m.role === "assistant" && m.text.trim())) return null;
      if (meta.auto && !(ui.length >= RENAME_AT && (meta.autoAt ?? 0) < RENAME_AT)) return null;
      // A title model that failed isn't started again after every reply.
      const failed = failedAt.get(key);
      if (failed !== undefined && ui.length < failed + RETRY_AFTER) return null;
    }
    const excerpt = titleExcerpt(ui);
    if (!excerpt) {
      if (opts.force) throw new Refusal("There is nothing in this conversation to name yet.");
      return null;
    }
    const ask = opts.ask ?? askWith(space, effectivePick(space, thread).pick, opts.signal);
    let reply: string;
    try {
      reply = await ask(TITLE_SYSTEM, excerpt);
    } catch (e) {
      failedAt.set(key, ui.length);
      throw e;
    }
    const title = tidyTitle(reply);
    if (!title) {
      // A blank or rejected first title should back off just like a failed request.
      failedAt.set(key, ui.length);
      if (opts.force) throw new Refusal("The model didn’t come back with a title. Try again, or rename the conversation yourself.");
      // Marked as tried at this length, so a model that won't name it isn't asked after every reply.
      if (meta.auto) updateMetaIn(dir, thread, { autoAt: Math.max(ui.length, RENAME_AT) });
      return null;
    }
    failedAt.delete(key);
    updateMetaIn(dir, thread, { auto: title, autoAt: Math.max(1, ui.length), ...(opts.force ? { title: null } : {}) });
    return threadSummaryIn(dir, thread);
  })();
  inFlight.set(key, work);
  try {
    return await work;
  } finally {
    if (inFlight.get(key) === work) inFlight.delete(key);
  }
}

commands({
  /**
   * Names conversation `thread` with its model when it is due a title, or anyway with `force` ("Regenerate title").
   * Answers the conversation's summary when the title changed, else null.
   */
  thread_title: async (args: Named & { force?: unknown }, ctx: CallContext) => {
    const thread = threadArg(args);
    const force = args.force === true;
    try {
      return await ensureTitle(String(args.space), thread, { force, signal: ctx?.signal });
    } catch (e) {
      if (!force) return null;
      if (e instanceof Refusal) throw e;
      throw new Refusal(`${typeof e === "string" ? e : messageOf(e)} The model that writes titles is in Settings › AI & Models.`);
    }
  },
});
