import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, tempHome } from "../../../../tests/harness.ts";
import "../../spaces/commands.ts";
import { promptChanges, promptSections, readSeen, rememberPrompt, seenOf, updateMessage, updatePrefix, type Seen } from "../prompt-updates.ts";
import { writeCliSession } from "../session.ts";
import { errors, FakeLog, fakeBin, request, send, setup } from "./helpers.ts";

const env = tempHome("phaethon-cli-prompt-updates-");
afterAll(() => env.cleanup());
let log: FakeLog;
let school: string;
let home: string;

beforeAll(() => {
  const s = setup(env.home, "updates");
  log = new FakeLog(s.log);
  school = s.school;
  home = path.join(env.appData, "claude-config", "default-codex");
  process.env.PHAETHON_CODEX_BIN = fakeBin(path.join(env.home, "bin"), "codex");
  process.env.PHAETHON_CLAUDE_BIN = fakeBin(path.join(env.home, "bin"), "claude");
  delete process.env.CLAUDE_CONFIG_DIR;
});

/** What an agent that only takes the message is sent in front of it. */
const promptUpdate = (text: string, seen: Seen | null) => {
  const changes = promptChanges(text, seen);
  return changes ? updatePrefix(changes) : null;
};

const PROMPT = "# Getting it right\n\nCheck.\n\n# How your replies are shown\n\n```latex\n# not a heading\n\\documentclass{article}\n```\n\nFigures.\n\n# Teaching mode\n\nNormal.";

describe("the sections of Phaethon's instructions", () => {
  it("are cut at top-level headings, never inside a code fence", () => {
    expect(promptSections(PROMPT).map((s) => s.heading)).toEqual(["# Getting it right", "# How your replies are shown", "# Teaching mode"]);
    expect(promptSections(PROMPT)[1]!.text).toContain("# not a heading");
    expect(promptSections("Before any heading.\n\n# One\n\na\n\n# One\n\nb").map((s) => s.heading)).toEqual(["", "# One", "# One (2)"]);
  });

  it("a session with no record is sent all of them; one that has them is sent nothing; a changed one is sent alone", () => {
    const all = promptUpdate(PROMPT, null)!;
    expect(all).toMatch(/^\(Phaethon: these are your current instructions/);
    for (const h of ["# Getting it right", "# How your replies are shown", "# Teaching mode"]) expect(all).toContain(h);
    expect(all.endsWith("(End of Phaethon's instructions. The user's message follows.)\n\n")).toBe(true);

    expect(promptUpdate(PROMPT, seenOf(PROMPT))).toBeNull();

    const changed = promptUpdate(PROMPT.replace("Figures.", "Figures are interactive."), seenOf(PROMPT))!;
    expect(changed).toMatch(/^\(Phaethon: your instructions for this conversation have changed/);
    expect(changed).toContain("Figures are interactive.");
    expect(changed).not.toContain("# Getting it right");
    expect(changed).not.toContain("# Teaching mode");
    // The same sections as a message from the developer, for an agent that takes one.
    expect(updateMessage(promptChanges(PROMPT, null)!)).toMatch(/^These are your current instructions[\s\S]*# Teaching mode\n\nNormal\.$/);
  });

  it("are remembered per session: a section that leaves and comes back unchanged isn't sent again, a teaching mode that comes back is", () => {
    const dir = fs.mkdtempSync(path.join(env.home, "seen-"));
    const withMemory = `${PROMPT}\n\n# Memory\n\nThe exam is on Friday.`;
    rememberPrompt(dir, "s1", withMemory, null, 1);
    // The next message touches no memory, then one touches the same memory again.
    rememberPrompt(dir, "s1", PROMPT, "s1", 2);
    expect(promptUpdate(withMemory, readSeen(dir, "s1"))).toBeNull();

    const socratic = PROMPT.replace("# Teaching mode\n\nNormal.", "# Tutor mode: Socratic\n\nAsk, don't tell.");
    expect(promptUpdate(socratic, readSeen(dir, "s1"))).toContain("# Tutor mode: Socratic");
    rememberPrompt(dir, "s1", socratic, "s1", 3);
    expect(promptUpdate(socratic, readSeen(dir, "s1"))).toBeNull();
    // Back to no tutor mode: the session is told, though it was given that note when it began.
    const back = promptUpdate(PROMPT, readSeen(dir, "s1"))!;
    expect(back).toContain("# Teaching mode");
    expect(back).not.toContain("# Getting it right");

    // The record moves with the conversation to a new session id, and an unknown session has none.
    rememberPrompt(dir, "s2", PROMPT, "s1", 4);
    expect(readSeen(dir, "s1")).toBeNull();
    expect(promptUpdate(PROMPT, readSeen(dir, "s2"))).toBeNull();
    expect(readSeen(dir, "nobody")).toBeNull();
  });
});

describe("a coding agent's resumed conversation", () => {
  const codex = (prompt: string, thread: string) => request("codex", "school", prompt, { configDir: home, thread });
  const asked = (n: number) => String((log.rpc(n).find((m) => m.method === "turn/start")!.params!.input as { text: string }[])[0]!.text);

  const injected = (n: number) => log.rpc(n).filter((m) => m.method === "thread/inject_items").map((m) => m.params as { threadId: string; items: { type: string; role: string; content: { type: string; text: string }[] }[] });

  it("is given what changed in Phaethon's instructions as a message from the developer, once, and nothing when nothing changed", async () => {
    await call("space_tutor_mode_set", { space: "school", mode: "normal" });
    expect(errors(await send(codex("first", "3000")))).toEqual([]);
    let n = log.runs();
    expect(asked(n)).toBe("first");
    expect(String(log.rpc(n).find((m) => m.method === "thread/start")!.params!.developerInstructions)).toContain("# Teaching mode");

    await send(codex("second", "3000"));
    expect(asked(++n)).toBe("second");
    expect(injected(n)).toEqual([]);

    // The student turns on Socratic mode: Codex would keep the thread's first instructions, so the new section is added to the thread.
    await call("space_tutor_mode_set", { space: "school", mode: "socratic" });
    await send(codex("third", "3000"));
    n++;
    expect(asked(n)).toBe("third");
    const [third] = injected(n);
    expect(third!.items).toHaveLength(1);
    expect(third!.items[0]).toMatchObject({ type: "message", role: "developer" });
    const said = third!.items[0]!.content[0]!.text;
    expect(said).toMatch(/^Your instructions for this conversation have changed/);
    expect(said).toContain("# Tutor mode: Socratic");
    expect(said).not.toContain("# Getting it right");
    // Before the turn, after the thread is back.
    const order = log.rpc(n).map((m) => m.method).filter(Boolean);
    expect(order.indexOf("thread/resume")).toBeLessThan(order.indexOf("thread/inject_items"));
    expect(order.indexOf("thread/inject_items")).toBeLessThan(order.indexOf("turn/start"));

    await send(codex("fourth", "3000"));
    expect(asked(++n)).toBe("fourth");
    expect(injected(n)).toEqual([]);

    await call("space_tutor_mode_set", { space: "school", mode: "normal" });
    await send(codex("fifth", "3000"));
    n++;
    expect(asked(n)).toBe("fifth");
    const back = injected(n)[0]!.items[0]!.content[0]!.text;
    expect(back).toContain("# Teaching mode");
    expect(back).not.toContain("# Tutor mode: Socratic");
  });

  it("from before Phaethon kept this record is given the current instructions in full, once", async () => {
    writeCliSession(school, "3001", "codex", "01a1c78a-7149-7ba2-b0b6-00000000abcd");
    await send(codex("still there?", "3001"));
    let n = log.runs();
    expect(asked(n)).toBe("still there?");
    const all = injected(n)[0]!.items[0]!.content[0]!.text;
    expect(all).toMatch(/^These are your current instructions/);
    for (const h of ["# Getting it right", "# How your replies are shown", "# Phaethon's tools"]) expect(all).toContain(h);
    expect(all).toContain("```interactive");
    await send(codex("and now?", "3001"));
    expect(asked(++n)).toBe("and now?");
    expect(injected(n)).toEqual([]);
  });

  it("on a Codex without the call gets the change in front of the message instead", async () => {
    process.env.FAKE_OLD_CODEX = "1";
    try {
      await call("space_tutor_mode_set", { space: "school", mode: "normal" });
      await send(codex("first", "3004"));
      await call("space_tutor_mode_set", { space: "school", mode: "socratic" });
      const events = await send(codex("second", "3004"));
      expect(errors(events)).toEqual([]);
      const second = asked(log.runs());
      expect(second).toMatch(/^\(Phaethon: your instructions for this conversation have changed/);
      expect(second).toContain("# Tutor mode: Socratic");
      expect(second.endsWith("(End of Phaethon's instructions. The user's message follows.)\n\nsecond")).toBe(true);
    } finally {
      delete process.env.FAKE_OLD_CODEX;
      await call("space_tutor_mode_set", { space: "school", mode: "normal" });
    }
  });

  it("on a Claude Code without the fresh-prompt switch gets the change with the message too; with the switch the prompt itself carries it", async () => {
    const claude = (prompt: string, thread: string) => request("claude", "school", prompt, { thread });
    await call("space_tutor_mode_set", { space: "school", mode: "normal" });
    await send(claude("first", "3002"));
    await call("space_tutor_mode_set", { space: "school", mode: "socratic" });
    await send(claude("second", "3002"));
    let n = log.runs();
    expect(log.flag(n, "--system-prompt-snapshot")).toBe("off");
    expect(log.text(`stdin-${n}`)).toBe("second");
    expect(log.text(`system-${n}`)).toContain("# Tutor mode: Socratic");

    const saved = process.env.PHAETHON_CLAUDE_BIN;
    process.env.PHAETHON_CLAUDE_BIN = fakeBin(path.join(env.home, "bin-old"), "claude");
    process.env.FAKE_OLD_CLAUDE = "1";
    try {
      await call("space_tutor_mode_set", { space: "school", mode: "normal" });
      await send(claude("first", "3003"));
      await call("space_tutor_mode_set", { space: "school", mode: "socratic" });
      await send(claude("second", "3003"));
      n = log.runs();
      expect(log.args(n)).not.toContain("--system-prompt-snapshot");
      const second = log.text(`stdin-${n}`);
      expect(second).toContain("# Tutor mode: Socratic");
      expect(second.endsWith("\n\nsecond")).toBe(true);
    } finally {
      delete process.env.FAKE_OLD_CLAUDE;
      process.env.PHAETHON_CLAUDE_BIN = saved;
      await call("space_tutor_mode_set", { space: "school", mode: "normal" });
    }
  });
});
