import type { MockContext, MockHandlers } from "../mock-core";

/**
 * Fake core for the shell: spaces, conversations, search, settings,
 * appearance, version and updates. State lives in memory for the page's
 * life; reload to start over.
 */

type Space = { id: string; name: string; description: string; hue: number; educationEnabled: boolean; lastUsed: number | null };
type Thread = { id: string; title: string; updated: number; messages: number; text: string[]; pinned?: number; renamed?: string };

const now = Date.now();
const hash = new URLSearchParams(location.hash.slice(1));
/** Where writes were allowed without asking (shared with the chat mock). */
export const writeSpaces = new Map<string, number>();
export const writeThreads = new Map<string, number>();
const min = 60_000;
const hour = 60 * min;
const day = 24 * hour;

const spaces: Space[] = [
  { id: "school", name: "School", description: "Courses, deadlines, study notes", hue: 240, educationEnabled: true, lastUsed: now - 5 * min },
  { id: "work", name: "Work", description: "Lab job and the research group", hue: 50, educationEnabled: false, lastUsed: now - 2 * hour },
  { id: "thesis", name: "Senior thesis", description: "Reading notes and drafts", hue: 320, educationEnabled: false, lastUsed: now - 3 * day },
];

const threads: Record<string, Thread[]> = {
  school: [
    {
      id: "1762800000000",
      title: "Strong induction for the Fibonacci bound",
      updated: now - 4 * min,
      messages: 6,
      text: [
        "Can you walk me through proving F(n) < 2^n with strong induction?",
        "Start with the premises: F(1) = 1 and F(2) = 1, so the bound holds for n = 1 and n = 2. Assume it holds for every k below n…",
      ],
    },
    {
      id: "1762700000000",
      title: "Series convergence: ratio vs root test",
      updated: now - 3 * hour,
      messages: 12,
      text: ["When should I prefer the root test over the ratio test?", "Use the root test when the terms have nth powers, like (n/(2n+1))^n…"],
    },
    {
      id: "1762600000000",
      title: "CS101 homework 6, problem 4",
      updated: now - day - 2 * hour,
      messages: 8,
      text: ["Is this relation transitive? R = {(a,b) | a divides b}", "Yes. If a divides b and b divides c, then c = b·m = a·k·m…"],
    },
    {
      id: "1762300000000",
      title: "Make a plan for Test 1 (through Problem set 6)",
      updated: now - 4 * day,
      messages: 4,
      pinned: now - 2 * day,
      text: ["Help me plan review for CS101 Test 1. It covers through homework 6.", "Here's a five-day plan, one topic per day, with a mixed review the night before…"],
    },
    {
      id: "1761900000000",
      title: "Psychology reading summary, chapter 3",
      updated: now - 9 * day,
      messages: 2,
      text: ["Summarize chapter 3 on sensation and perception.", "Chapter 3 separates sensation (detecting energy) from perception (interpreting it)…"],
    },
  ],
  work: [
    {
      id: "1762790000000",
      title: "Email to Dr. Alvarez about the poster deadline",
      updated: now - 2 * hour,
      messages: 4,
      text: ["Draft a short email asking for one more week on the poster.", "Here's a draft that keeps it brief and offers a new date…"],
    },
    {
      id: "1762500000000",
      title: "Clean up the survey CSV",
      updated: now - 2 * day,
      messages: 10,
      text: ["The survey export has duplicate respondents. How do I dedupe by email?", "Group by the lowercase, trimmed email and keep the latest submission…"],
    },
  ],
  thesis: [],
};

/**
 * `#mock&many`: School holds about 1500 conversations and Work 400, spread
 * over a year and a half (denser lately), with a few pinned, to try the
 * sidebar at scale. Titles are invented from a small vocabulary.
 */
function manyConversations(count: number, seed: number): Thread[] {
  const topics = ["Fourier series", "graph colouring", "the lab report", "binary search trees", "the reading response", "eigenvalues", "the group project", "dynamic programming", "the essay outline", "probability puzzles", "the poster draft", "regular expressions", "the study plan", "limits and continuity", "sorting algorithms", "the survey results"];
  const forms = ["Questions about {t}", "Notes on {t}", "Explain {t} simply", "Practice set: {t}", "Review {t} before Friday", "Fix my approach to {t}", "Summarize {t}", "Ideas for {t}"];
  let r = seed;
  const rand = () => ((r = (r * 1103515245 + 12345) % 2147483648) / 2147483648);
  const out: Thread[] = [];
  for (let i = 0; i < count; i++) {
    const t = topics[Math.floor(rand() * topics.length)]!;
    const title = `${forms[Math.floor(rand() * forms.length)]!.replace("{t}", t)} #${count - i}`;
    const age = Math.round(45 * min * i * (1 + i / 150) + rand() * 30 * min);
    out.push({
      id: String(1_650_000_000_000 + seed * 10_000 + i),
      title,
      updated: now - 6 * min - age,
      messages: 2 + Math.floor(rand() * 20),
      text: [`Can you help with ${t}? (${title})`, `Sure. Here is a short walk through ${t}, step by step…`],
      ...(i % 400 === 7 ? { pinned: now - day + i } : {}),
    });
  }
  return out;
}
if (hash.has("many")) {
  threads.school!.push(...manyConversations(1500, 1));
  threads.work!.push(...manyConversations(400, 2));
}

const settings = {
  backend: "phaethon",
  hasAnthropicKey: false,
  model: null,
  provider: "anthropic",
  defaultModel: null,
  providerReady: false,
  providers: [],
  appearance: {} as unknown,
  vaultPath: "/Users/student/Phaethon/default",
  version: "0.2.0",
};

const MOCK_RELEASE = {
  version: "0.3.2",
  date: "2026-11-19",
  notes:
    "Download the installer for your operating system from the assets below. Phaethon 0.2 and later can also update from inside the app.\n\n- One page for every AI service. Settings › AI & Models lists Claude, ChatGPT, Gemini and every other service at once, each with a clear Set up button.\n- An update screen. When a new version is out, Phaethon says so with what changed, and installs it in one click.\n- Automatic fallback. If a model can’t be reached, your chat carries on with another model you’ve set up.\n- **macOS:** `Phaethon-0.3.2-mac-arm64.dmg` (Apple Silicon)",
};

let update: {
  currentVersion: string;
  source: string | null;
  canInstall: boolean;
  status: Record<string, unknown>;
} = {
  currentVersion: "0.3.1",
  source: "jerynv/phaethon",
  canInstall: hash.get("dev") !== "1",
  // `#mock&update=available`: the quiet check after launch has found a release.
  status: hash.get("update") === "available" ? { state: "available", ...MOCK_RELEASE } : { state: "idle" },
};

function space(id: string): Space {
  const s = spaces.find((x) => x.id === id);
  if (!s) throw "That space isn’t in your Phaethon folder any more.";
  return s;
}

/** A space's conversations; one another mock lists (and this one doesn't know) simply has none. */
function list(id: string): Thread[] {
  threads[id] ??= [];
  return threads[id];
}

function summary(t: Thread) {
  return { id: t.id, title: t.renamed ?? t.title, updated: t.updated, messages: t.messages, ...(running.has(`${t.id}`) ? { running: true } : {}), ...(t.pinned ? { pinned: t.pinned } : {}), ...(t.renamed ? { renamed: true } : {}) };
}

/** Conversations replying now (the chat mock reports them). */
const running = new Set<string>();

/** The chat mock's turn started or ended in a conversation: a new chat appears in the list on its first message. */
export function mockTurn(spaceId: string, id: string, prompt: string, live: boolean) {
  const all = list(spaceId);
  let t = all.find((x) => x.id === id);
  if (!t) {
    const title = prompt.split(/\s+/).filter(Boolean).join(" ").slice(0, 60) || "New conversation";
    t = { id, title, updated: Date.now(), messages: 0, text: [prompt] };
    all.push(t);
  }
  t.updated = Date.now();
  if (live) running.add(id);
  else {
    running.delete(id);
    t.messages += 2;
  }
}

/** What a listed conversation says, for the chat mock's `thread_load` of one it has no script for. */
export function mockThreadText(spaceId: string, id: string): string[] | undefined {
  return threads[spaceId]?.find((t) => t.id === id)?.text;
}

let nextId = Date.now();

function thread(space: string, id: string): Thread {
  const t = list(space).find((x) => x.id === id);
  if (!t) throw "that conversation is no longer there";
  return t;
}

function slug(name: string): string {
  const s = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return s || "space";
}

function fold(s: string) {
  return s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
}

export default {
  core_info: () => ({ version: "0.2.0", platform: "darwin", desktop: false, messages: true }),

  settings_get: () => ({ ...settings }),
  appearance_set: (args: { appearance: unknown }) => {
    if (!args.appearance || typeof args.appearance !== "object") throw "Appearance must be an object.";
    settings.appearance = args.appearance;
  },

  spaces_list: () => [...spaces].sort((a, b) => (b.lastUsed ?? 0) - (a.lastUsed ?? 0)),
  space_create: (args: { name: string; description?: string | null; hue?: number | null; educationEnabled?: boolean | null }) => {
    const name = args.name.trim();
    if (!name) throw "A space needs a name.";
    let id = slug(name);
    for (let n = 2; spaces.some((s) => s.id === id); n++) id = `${slug(name)}-${n}`;
    const s: Space = {
      id,
      name,
      description: (args.description ?? "").trim(),
      hue: args.hue ?? 200,
      educationEnabled: !!args.educationEnabled,
      lastUsed: null,
    };
    spaces.push(s);
    threads[id] = [];
    return s;
  },
  space_update: (args: { id: string; name?: string; description?: string; hue?: number; educationEnabled?: boolean }) => {
    const s = space(args.id);
    if (args.name !== undefined) {
      if (!args.name.trim()) throw "A space needs a name.";
      s.name = args.name.trim();
    }
    if (args.description !== undefined) s.description = args.description.trim();
    if (args.hue !== undefined) s.hue = Math.round(args.hue);
    if (args.educationEnabled !== undefined) s.educationEnabled = args.educationEnabled;
    return { ...s };
  },
  space_touch: (args: { id: string }) => {
    space(args.id).lastUsed = Date.now();
  },
  space_show: (args: { id: string }) => {
    space(args.id);
  },

  /** As the core pages it (src/server/threads/page.ts): without paging arguments, the plain array. */
  threads_list: (args: { space: string; limit?: number; before?: string | null; query?: string }) => {
    const all = [...list(args.space)].sort((a, b) => b.updated - a.updated || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)).map(summary);
    if (args.limit === undefined && args.before === undefined && args.query === undefined) return all;
    const q = fold(args.query ?? "").trim();
    const matching = q ? all.filter((t) => fold(t.title).includes(q)) : all;
    const pinned = matching.filter((t) => t.pinned).sort((a, b) => a.pinned! - b.pinned!);
    let rest = matching.filter((t) => !t.pinned);
    if (args.before) {
      const [u, id] = [Number(args.before.split(":")[0]), args.before.slice(args.before.indexOf(":") + 1)];
      rest = rest.filter((t) => t.updated < u || (t.updated === u && t.id < id));
    }
    const shown = rest.slice(0, args.limit ?? 50);
    const hasMore = rest.length > shown.length;
    const last = shown[shown.length - 1];
    return { items: args.before ? shown : [...pinned, ...shown], total: matching.length, hasMore, nextCursor: hasMore && last ? `${last.updated}:${last.id}` : null };
  },
  thread_summary: (args: { space: string; thread: string }) => {
    const t = list(args.space).find((x) => x.id === args.thread);
    return t ? summary(t) : null;
  },
  threads_count: (args: { space: string }) => ({ total: list(args.space).length, pinned: list(args.space).filter((t) => t.pinned).length }),
  thread_create: (args: { space: string }) => {
    list(args.space);
    return String(++nextId);
  },
  thread_rename: (args: { space: string; thread: string; title: string }) => {
    const t = thread(args.space, args.thread);
    const title = args.title.split(/\s+/).filter(Boolean).join(" ").slice(0, 120);
    t.renamed = title || undefined;
    return { title: t.renamed, pinned: t.pinned };
  },
  thread_title: async (args: { space: string; thread: string; force?: boolean }) => {
    if (!args.force) return null;
    await new Promise((r) => setTimeout(r, 900));
    const t = thread(args.space, args.thread);
    t.renamed = undefined;
    t.title = `${t.title.split(" ").slice(0, 3).join(" ")} (retitled)`;
    return summary(t);
  },
  thread_pin: (args: { space: string; thread: string; pinned: boolean }) => {
    if (hash.has("failpin")) throw "The conversation’s settings file is read-only.";
    const t = thread(args.space, args.thread);
    t.pinned = args.pinned ? Date.now() : undefined;
    return { title: t.renamed, pinned: t.pinned };
  },
  thread_delete: (args: { space: string; thread: string }) => {
    if (running.has(args.thread)) throw "Phaethon is still replying in this conversation. Stop the reply or wait for it to finish, then try again.";
    const all = list(args.space);
    const i = all.findIndex((t) => t.id === args.thread);
    if (i !== -1) all.splice(i, 1);
  },
  write_permissions_list: (args: { space: string }) => ({
    spaces: [...writeSpaces].map(([space, since]) => ({ space, since })),
    conversations: list(args.space)
      .filter((t) => writeThreads.has(t.id))
      .map((t) => ({ thread: t.id, title: t.renamed ?? t.title, since: writeThreads.get(t.id)! })),
  }),
  write_permission_set: (args: { space: string; thread?: string; scope: "conversation" | "space"; allow: boolean }) => {
    if (args.scope === "space") {
      if (args.allow) writeSpaces.set(args.space, Date.now());
      else writeSpaces.delete(args.space);
    } else if (args.thread) {
      if (args.allow) writeThreads.set(args.thread, Date.now());
      else writeThreads.delete(args.thread);
    }
    return { spaces: [...writeSpaces].map(([space, since]) => ({ space, since })), conversations: [] };
  },

  conversations_search: (args: { space: string; query: string; allSpaces: boolean }) => {
    const q = fold(args.query.trim()).slice(0, 200);
    if (!q) return { conversations: [], truncated: false };
    const ids = args.allSpaces ? spaces.map((s) => s.id) : [args.space];
    const conversations = [];
    for (const id of ids) {
      for (const t of list(id)) {
        const snippets = [];
        let matches = 0;
        for (const [i, text] of ["", ...t.text].entries()) {
          if (i === 0) continue;
          const at = fold(text).indexOf(q);
          if (at === -1) continue;
          matches++;
          if (snippets.length < 3 && i > 0) {
            snippets.push({
              message: i - 1,
              role: i % 2 === 1 ? "user" : "assistant",
              before: (at > 48 ? "…" : "") + text.slice(Math.max(0, at - 48), at),
              matched: text.slice(at, at + q.length),
              after: text.slice(at + q.length, at + q.length + 96) + (text.length > at + q.length + 96 ? "…" : ""),
            });
          }
        }
        if (matches) conversations.push({ space: id, threadId: t.id, title: t.title, updated: t.updated, matches, snippets });
      }
    }
    conversations.sort((a, b) => b.updated - a.updated);
    return { conversations: conversations.slice(0, 50), truncated: conversations.length > 50 };
  },

  update_state: () => update,
  update_check: async (_args: unknown, ctx: MockContext) => {
    update = { ...update, status: { state: "checking" } };
    await ctx.sleep(900);
    update = { ...update, status: { state: "available", ...MOCK_RELEASE } };
    return update;
  },
  update_install: async (args: { onEvent: unknown }, ctx: MockContext) => {
    const ch = ctx.channel(args.onEvent);
    const total = 48_000_000;
    for (let received = 0; received <= total; received += 6_000_000) {
      ch.send({ kind: "downloading", received, total });
      await ctx.sleep(250);
    }
    ch.send({ kind: "installing" });
    await ctx.sleep(600);
    ch.send({ kind: "restarting" });
    await new Promise(() => {});
  },
} satisfies MockHandlers;
