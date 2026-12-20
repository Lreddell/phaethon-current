import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, tempHome } from "../../../../tests/harness.ts";
import type { AgentEvent } from "../../../shared/agent.ts";
import { MOVED_ON } from "../../agent/lesson.ts";
import "../../agent/tutor.ts";
import "../../threads/commands.ts";
import { load, openQuestionCall, records, type Block, type Record_ } from "../../core/thread.ts";
import { readLearner } from "../../study/learner.ts";
import { TOOLS_ENV } from "../claude.ts";
import { QUESTION_SHOWN, phaethonTool, presentTool, toolHost } from "../phaethon-tools.ts";
import { FIGURE_NOTE } from "../../agent/figure-note.ts";
import { MOVED_ON_NOTE } from "../turn.ts";
import { FakeLog, fakeBin, request, send, setup, THREAD } from "./helpers.ts";

const env = tempHome("phaethon-cli-lesson-");
afterAll(() => env.cleanup());
let log: FakeLog;

beforeAll(async () => {
  const s = setup(env.home, "lesson");
  log = new FakeLog(s.log);
  process.env.PHAETHON_CLAUDE_BIN = fakeBin(path.join(env.home, "bin"), "claude");
  delete process.env.CLAUDE_CONFIG_DIR;
  await call("space_tutor_mode_set", { space: "school", mode: "socratic" });
});

const CHECK = { role: "check", topic: "Eigenvalues", question: "Which is an eigenvalue of [[2,0],[0,3]]?", options: [{ value: "a", label: "2" }, { value: "b", label: "5" }], explanation: "A diagonal matrix has its diagonal as eigenvalues.", correctAnswer: "a" };

function host(space: string, lessons = true) {
  const made: Record_[] = [];
  const asked: { call: Block; event: AgentEvent }[] = [];
  const h = toolHost({
    space,
    thread: "2000",
    signal: new AbortController().signal,
    onRecord: (r) => made.push(r),
    ...(lessons ? { messages: () => [], onQuestion: (c: Block, event: AgentEvent) => asked.push({ call: c, event }) } : {}),
  });
  return { h, made, asked, names: h.defs.map((d) => d.name) };
}

describe("the lesson and study tools a coding agent gets", () => {
  it("are offered where Phaethon's own agent has them: lesson tools in a tutor mode, study tools where the space studies", () => {
    const tutor = host("school").names;
    for (const n of ["plan_lesson", "check", "explain_back", "study_plan", "note_learning", "study_attempt"]) expect(tutor).toContain(n);
    // No tutor mode: no lesson tools.
    const plain = host("work").names;
    for (const n of ["plan_lesson", "check", "explain_back"]) expect(plain).not.toContain(n);
    // Nowhere to show a question (a background run): no lesson tools either.
    expect(host("school", false).names).not.toContain("check");
  });

  it("are known under each harness's naming and show as cards, not tool steps", () => {
    expect(phaethonTool("mcp__phaethon__check")).toBe("check");
    expect(phaethonTool("mcp__phaethon__study_attempt")).toBe("study_attempt");
    for (const n of ["plan_lesson", "check", "explain_back", "study_plan", "note_learning"]) expect(presentTool(n, {})).toEqual({ hidden: true });
    expect(presentTool("study_attempt", { path: "study/attempts/a.json" })).toMatchObject({ hidden: false, category: "read" });
  });

  it("a question is shown once, ends the reply, and a bad one comes back with how to fix it", async () => {
    const { h, made, asked } = host("school");
    const bad = await h.call("check", { ...CHECK, correctAnswer: "2" });
    expect(bad).toMatchObject({ isError: true });
    expect(bad.text).toContain("isn't one of the option values");
    expect(h.asked()).toBe(false);

    const ok = await h.call("check", CHECK);
    expect(ok).toEqual({ text: QUESTION_SHOWN, isError: false });
    expect(h.asked()).toBe(true);
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ kind: "check", question: CHECK.question, topic: "Eigenvalues", role: "check" });
    expect(asked).toHaveLength(1);
    expect(asked[0]!.call).toMatchObject({ type: "tool_use", name: "check", id: (made[0] as { id: string }).id });
    // The card never carries the key.
    expect(JSON.stringify(asked[0]!.event)).not.toContain("explanation");
    expect(asked[0]!.event).toMatchObject({ kind: "check", question: { question: CHECK.question, options: [{ value: "a", label: "2" }, { value: "b", label: "5" }] } });

    // One question a reply, and nothing else runs after it.
    expect(await h.call("explain_back", { question: "Why?", modelAnswer: "Because." })).toMatchObject({ isError: true });
    expect(await h.call("recall", { query: "anything" })).toMatchObject({ isError: true });
    expect(asked).toHaveLength(1);
  });

  it("a study plan made through the host is a record in the conversation", async () => {
    const { h, made } = host("school");
    const r = await h.call("study_plan", { title: "Linear algebra final", items: [{ id: "a", label: "Eigenvalues", status: "doing" }, { id: "b", label: "Diagonalization", status: "todo" }] });
    expect(r.isError).toBe(false);
    expect(made[0]).toMatchObject({ kind: "studyPlan", title: "Linear algebra final", items: [{ id: "a", status: "doing" }, { id: "b", status: "todo" }] });
  });
});

describe("a question asked by Claude Code", () => {
  it("has every Phaethon tool in front of the model, not behind a search", async () => {
    expect(TOOLS_ENV.ENABLE_TOOL_SEARCH).toBe("false");
    const events = await send(request("claude", "school", "askcheck"));
    const n = log.runs();
    expect(log.env(n).ENABLE_TOOL_SEARCH).toBe("false");
    expect(log.text(`system-${n}`)).toContain("# Phaethon's tools");
    expect(log.text(`asked-${n}`)).toBe(QUESTION_SHOWN);

    // The card is on screen, and the reply stops at the question: what the agent wrote after it is left out.
    expect(events.find((e) => e.kind === "check")).toMatchObject({ question: { question: "What is (1,2)·(3,4)?" } });
    const said = events.filter((e): e is Extract<AgentEvent, { kind: "text" }> => e.kind === "text").map((e) => e.delta).join("");
    expect(said).toBe("Quick check.");
    // No tool step for the question itself.
    expect(events.some((e) => e.kind === "toolStart")).toBe(false);

    const msgs = load("school", THREAD);
    const open = openQuestionCall(msgs);
    expect(open?.block).toMatchObject({ name: "check" });
    expect(msgs.at(-1)!.content.find((b) => b.type === "text")?.text).toBe("Quick check.");
    const ui = await call<{ role: string; pending?: { kind: string } }[]>("thread_load", { space: "school", thread: THREAD });
    expect(ui.at(-1)?.pending).toMatchObject({ kind: "check" });
  });

  it("the student's answer is graded, recorded, and sent to the agent as its next turn", async () => {
    const open = openQuestionCall(load("school", THREAD))!;
    const events = await send(request("claude", "school", "", { answer: { call: open.block, answer: { answers: ["a"], confidence: 80 } } }));
    const n = log.runs();
    expect(events.find((e) => e.kind === "record" && e.record.kind === "check")).toMatchObject({ record: { answered: true, correct: true } });
    // It resumes the session that asked, and is told the question, the key and the graded answer.
    expect(log.flag(n, "--resume")).toBe(`00000000-0000-0000-0000-${String(n - 1).padStart(12, "0")}`);
    const told = log.text(`stdin-${n}`);
    expect(told).toContain("What is (1,2)·(3,4)?");
    expect(told).toContain('"correct":true');

    const msgs = load("school", THREAD);
    expect(openQuestionCall(msgs)).toBeUndefined();
    expect(records(msgs).find((r) => r.kind === "check")).toMatchObject({ answered: true, correct: true });
    // user, assistant (asked), tool result, assistant (reply): no extra user message for the answer.
    expect(msgs.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant"]);
    expect(msgs[2]!.content[0]).toMatchObject({ type: "tool_result", tool_use_id: open.block.id });
    // Kept without being asked to: the answer counts for the topic.
    expect(readLearner("school").topics["dot product"]).toMatchObject({ label: "Dot product", right: 1, wrong: 0 });
  });

  it("a new message instead of an answer closes the question, and the agent is told", async () => {
    await send(request("claude", "school", "askcheck again"));
    const open = openQuestionCall(load("school", THREAD))!;
    expect(open).toBeDefined();
    await send(request("claude", "school", "never mind, what is a basis?"));
    const n = log.runs();
    expect(log.text(`stdin-${n}`).startsWith(MOVED_ON_NOTE)).toBe(true);
    const msgs = load("school", THREAD);
    expect(openQuestionCall(msgs)).toBeUndefined();
    expect(msgs.flatMap((m) => m.content).find((b) => b.type === "tool_result" && b.tool_use_id === open.block.id)).toMatchObject({ content: MOVED_ON });
    expect(fs.existsSync(path.join(log.dir, `asked-${n}`))).toBe(false);
  });
  it("a message that asks for a picture reaches the agent with a note to draw it live, and is saved as the user wrote it", async () => {
    await send(request("claude", "school", "visualize this in 3d"));
    const n = log.runs();
    expect(log.text(`stdin-${n}`)).toBe(`visualize this in 3d\n\n${FIGURE_NOTE}`);
    const mine = load("school", THREAD).filter((m) => m.role === "user").at(-1)!;
    expect(JSON.stringify(mine.content)).not.toContain("Phaethon:");
    // A message that asks for none goes as it is.
    await send(request("claude", "school", "ok whats next"));
    expect(log.text(`stdin-${log.runs()}`)).toBe("ok whats next");
  });

  it("the agent hears how the figure in its last reply ran, with the line that failed", async () => {
    await send(request("claude", "school", "fenceplease"));
    const drawn = load("school", THREAD).filter((m) => m.role === "assistant").at(-1)!;
    const source = /```interactive\n([\s\S]*?)\n```/.exec(drawn.content.map((b) => String(b.text ?? "")).join(""))![1]!;
    // The chat ran it and one call failed.
    await call("figure_report", { space: "school", source, problems: ['scene.vector(v, { from, color, label }): v must be three numbers, got "up". Write it as an array like [1, 2, 0]. (line 4)'], fatal: false });
    await send(request("claude", "school", "why is one missing?"));
    const told = log.text(`stdin-${log.runs()}`);
    expect(told.startsWith("why is one missing?\n\n(Phaethon ran the interactive figure in your last reply.")).toBe(true);
    expect(told).toContain("“Two arrows” ran, but part of it failed.");
    expect(told).toContain('(line 4: `s.vector("up");`)');
    // Saved as the user wrote it, and said once: the reply that followed has no figure.
    expect(JSON.stringify(load("school", THREAD).filter((m) => m.role === "user").at(-1)!.content)).not.toContain("Phaethon ran");
    await send(request("claude", "school", "ok"));
    expect(log.text(`stdin-${log.runs()}`)).toBe("ok");
  });
});
