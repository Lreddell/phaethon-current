import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, tempHome } from "../../../tests/harness.ts";
import { ensureVault, spaceDir } from "../core/vault.ts";
import { stamped, userMessage, type Message } from "../core/thread.ts";
import { listThreadsIn, readMetaIn, saveIn, toUi } from "./store.ts";
import { ensureTitle, tidyTitle, titleExcerpt, TITLE_SYSTEM } from "./title.ts";
import "./commands.ts";

const env = tempHome();
beforeAll(() => ensureVault());
afterAll(() => env.cleanup());

const dir = () => spaceDir("school");
const reply = (text: string): Message => stamped({ role: "assistant", content: [{ type: "text", text }] });
const titleOf = (id: string) => listThreadsIn(dir()).find((t) => t.id === id);

describe("tidyTitle", () => {
  it("takes the first line and drops what a model wraps a title in", () => {
    expect(tidyTitle('Title: "Eigenvectors of a shear matrix."\n\nLet me know!')).toBe("Eigenvectors of a shear matrix");
    expect(tidyTitle("**Week 6   deadlines**")).toBe("Week 6 deadlines");
    expect(tidyTitle("# Planning the lab report:")).toBe("Planning the lab report");
  });

  it("refuses an answer that isn't a title", () => {
    expect(tidyTitle("")).toBeNull();
    expect(tidyTitle("\n \n")).toBeNull();
    expect(tidyTitle("Sure! Here is a detailed answer to the question you asked about linear maps and bases")).toBeNull();
  });

  it("keeps a long title to the sidebar's length", () => {
    const t = tidyTitle("Supercalifragilisticexpialidocious pneumonoultramicroscopicsilicovolcanoconiosis notes");
    expect([...t!].length).toBeLessThanOrEqual(60);
    expect(t!.endsWith("…")).toBe(true);
  });
});

describe("titleExcerpt", () => {
  it("shows how the conversation opened and, once it has moved on, where it is", () => {
    const msgs = [userMessage("what is an eigenvector"), reply("A vector a map only scales."), userMessage("and for a rotation?"), reply("None, over the reals."), userMessage("now help me plan my lab report")];
    const text = titleExcerpt(toUi(msgs))!;
    expect(text).toContain("User: what is an eigenvector");
    expect(text).toContain("Assistant: A vector a map only scales.");
    expect(text).toContain("User, most recently: now help me plan my lab report");
    expect(text.trimEnd().endsWith("Title:")).toBe(true);
  });

  it("has nothing to show for an empty conversation", () => {
    expect(titleExcerpt([])).toBeNull();
  });
});

describe("a conversation's written title", () => {
  it("is written after the first reply, shown in the list, and left alone after that", async () => {
    saveIn(dir(), "1000", [userMessage("can you explain how eigenvectors relate to diagonalizing a matrix, i have a test")]);
    let asked = 0;
    const ask = async (system: string, user: string) => {
      asked++;
      expect(system).toBe(TITLE_SYSTEM);
      expect(user).toContain("eigenvectors");
      return "Eigenvectors and diagonalization";
    };
    // Nothing to name it after until there is a reply.
    expect(await ensureTitle("school", "1000", { ask })).toBeNull();
    expect(asked).toBe(0);

    saveIn(dir(), "1000", [userMessage("can you explain how eigenvectors relate to diagonalizing a matrix, i have a test"), reply("Yes. Start from Av = λv.")]);
    const named = await ensureTitle("school", "1000", { ask });
    expect(named).toMatchObject({ id: "1000", title: "Eigenvectors and diagonalization" });
    expect(named!.renamed).toBeUndefined();
    expect(titleOf("1000")!.title).toBe("Eigenvectors and diagonalization");
    expect(readMetaIn(dir(), "1000")).toMatchObject({ auto: "Eigenvectors and diagonalization", autoAt: 2 });

    expect(await ensureTitle("school", "1000", { ask })).toBeNull();
    expect(asked).toBe(1);
  });

  it("is written once more when the conversation has grown well past where it was named", async () => {
    const msgs: Message[] = [];
    for (let i = 0; i < 4; i++) msgs.push(userMessage(`question ${i}`), reply(`answer ${i}`));
    saveIn(dir(), "1000", msgs);
    const named = await ensureTitle("school", "1000", { ask: async () => "Linear algebra test review" });
    expect(named!.title).toBe("Linear algebra test review");
    expect(await ensureTitle("school", "1000", { ask: async () => "Never asked" })).toBeNull();
  });

  it("never replaces a title the person wrote, until they ask for a new one", async () => {
    saveIn(dir(), "2000", [userMessage("help me with my essay"), reply("Send me the prompt.")]);
    await call("thread_rename", { space: "school", thread: "2000", title: "My essay" });
    expect(await ensureTitle("school", "2000", { ask: async () => "Essay outline" })).toBeNull();
    expect(titleOf("2000")).toMatchObject({ title: "My essay", renamed: true });

    const again = await ensureTitle("school", "2000", { force: true, ask: async () => "Essay outline" });
    expect(again).toMatchObject({ title: "Essay outline" });
    expect(again!.renamed).toBeUndefined();

    // A hand-written title over a written one; clearing it goes back to the written one, not the first message.
    await call("thread_rename", { space: "school", thread: "2000", title: "Mine again" });
    expect(titleOf("2000")!.title).toBe("Mine again");
    await call("thread_rename", { space: "school", thread: "2000", title: "" });
    expect(titleOf("2000")!.title).toBe("Essay outline");
  });

  it("keeps the first-message title when the model doesn't give one, and says so when asked for by hand", async () => {
    saveIn(dir(), "3000", [userMessage("what is due this week?"), reply("Two things.")]);
    expect(await ensureTitle("school", "3000", { ask: async () => "" })).toBeNull();
    expect(titleOf("3000")!.title).toBe("what is due this week?");
    await expect(ensureTitle("school", "3000", { force: true, ask: async () => "" })).rejects.toThrow(/didn’t come back with a title/);
    await expect(call("thread_title", { space: "school", thread: "3000", force: true })).rejects.toThrow();
    // The automatic request never fails out loud.
    expect(await call("thread_title", { space: "school", thread: "3000" })).toBeNull();
  });

  it("waits before asking again when the first title is unusable", async () => {
    const messages = [userMessage("what is a limit?"), reply("A value a function approaches.")];
    saveIn(dir(), "3500", messages);
    let calls = 0;
    const ask = async () => (++calls === 1 ? " " : "Limits and continuity");
    expect(await ensureTitle("school", "3500", { ask })).toBeNull();
    saveIn(dir(), "3500", [...messages, userMessage("and continuity?"), reply("Start with the limit.")]);
    expect(await ensureTitle("school", "3500", { ask })).toBeNull();
    expect(calls).toBe(1);
    expect(await ensureTitle("school", "3500", { force: true, ask })).toMatchObject({ title: "Limits and continuity" });
    expect(calls).toBe(2);
  });

  it("a title model that fails isn't started again after every reply, and the menu says where to change it", async () => {
    saveIn(dir(), "4000", [userMessage("what is a basis?"), reply("A spanning set that is independent.")]);
    let asked = 0;
    const failing = async () => {
      asked++;
      throw new Error("That model isn’t on this plan.");
    };
    await expect(ensureTitle("school", "4000", { ask: failing })).rejects.toThrow();
    // The next reply doesn't try again…
    saveIn(dir(), "4000", [userMessage("what is a basis?"), reply("A spanning set that is independent."), userMessage("and a dimension?"), reply("The size of a basis.")]);
    expect(await ensureTitle("school", "4000", { ask: failing })).toBeNull();
    expect(asked).toBe(1);
    // …but asking by hand always does.
    await expect(ensureTitle("school", "4000", { force: true, ask: failing })).rejects.toThrow(/isn’t on this plan/);
    expect(asked).toBe(2);
    expect(await ensureTitle("school", "4000", { force: true, ask: async () => "Bases and dimension" })).toMatchObject({ title: "Bases and dimension" });
  });
});
