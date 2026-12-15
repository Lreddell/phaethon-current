import { describe, expect, it } from "vitest";
import type { ToolCategory } from "#shared/agent.ts";
import { activitySummary, groupSteps, kindOf, nextAnnouncement, stepLabel, stepsText, type Spoken } from "./activity.ts";
import type { ToolRecord } from "./timeline.ts";

let n = 0;
const tool = (category: ToolCategory, label: string, extra: Partial<ToolRecord> = {}): ToolRecord => ({ kind: "tool", id: `t${n++}`, category, label, status: "success", ...extra });
const read = (target: string, extra: Partial<ToolRecord> = {}) => tool("read", "Reading file", { target, ...extra });

describe("kindOf", () => {
  it("names what a step is about from its label, then its category", () => {
    expect(kindOf(tool("read", "Reading file"))).toBe("read");
    expect(kindOf(tool("search", "Searching"))).toBe("search");
    expect(kindOf(tool("search", "Searching web"))).toBe("web");
    expect(kindOf(tool("read", "Reading page"))).toBe("web");
    expect(kindOf(tool("other", "Using WebFetch"))).toBe("web");
    expect(kindOf(tool("search", "Searching mail"))).toBe("mail");
    expect(kindOf(tool("other", "Reading an email"))).toBe("mail");
    expect(kindOf(tool("search", "Recalling"))).toBe("memory");
    expect(kindOf(tool("other", "Looking someone up"))).toBe("people");
    expect(kindOf(tool("other", "Running a shortcut"))).toBe("shortcut");
    expect(kindOf(tool("other", "Using canvas_announcements"))).toBe("classes");
    expect(kindOf(tool("other", "Using list_calendar_events"))).toBe("calendar");
    expect(kindOf(tool("command", "Running command", { target: "curl https://example.com/page" }))).toBe("command");
  });

  it("leaves a tool it has never heard of as a step of its own", () => {
    expect(kindOf(tool("other", "Using frobnicate"))).toBe("other");
    expect(kindOf(tool("other", "Using tool"))).toBe("other");
  });
});

describe("groupSteps", () => {
  it("gathers consecutive calls of one kind and keeps their order", () => {
    const tools = [read("a.md"), read("b.md"), read("c.md"), tool("search", "Searching web"), tool("search", "Searching web"), read("d.md")];
    const groups = groupSteps(tools);
    expect(groups.map((g) => [g.kind, g.tools.length])).toEqual([
      ["read", 3],
      ["web", 2],
      ["read", 1],
    ]);
    expect(groups[0]!.tools.map((t) => t.target)).toEqual(["a.md", "b.md", "c.md"]);
  });

  it("keeps a group's key while it grows", () => {
    const first = read("a.md");
    const before = groupSteps([first])[0]!.key;
    expect(groupSteps([first, read("b.md")])[0]!.key).toBe(before);
  });

  it("marks a group that is running or has failures", () => {
    const [g] = groupSteps([read("a.md", { status: "failed" }), read("b.md", { status: "running" })]);
    expect(g).toMatchObject({ running: true, failed: 1 });
  });

  it("keeps different unknown tools apart and the same one together", () => {
    const groups = groupSteps([tool("other", "Using frobnicate"), tool("other", "Using frobnicate"), tool("other", "Using twiddle")]);
    expect(groups.map((g) => g.tools.length)).toEqual([2, 1]);
  });
});

describe("stepLabel", () => {
  const label = (tools: ToolRecord[], tense: "now" | "done", space?: string) => stepLabel(groupSteps(tools)[0]!, tense, space);

  it("names the one file being read and counts several", () => {
    expect(label([read("courses/math/week-6_notes.md")], "now", "School")).toBe("Reading week 6 notes");
    expect(label([read("a.md"), read("b.md"), read("c.md"), read("d.md"), read("e.md"), read("f.md")], "now", "School")).toBe("Reading 6 files in School");
    expect(label([read("a.md"), read("b.md")], "done", "School")).toBe("Read 2 files in School");
    expect(label([read("a.md")], "done")).toBe("Read 1 file");
  });

  it("says web lookups, mail and course sites in plain words", () => {
    expect(label([tool("search", "Searching web")], "now")).toBe("Looking things up on the web");
    expect(label([tool("search", "Searching mail")], "done")).toBe("Checked your mail");
    expect(label([tool("other", "Using canvas_announcements")], "now")).toBe("Checking your Canvas announcements");
    expect(label([tool("other", "Using course_grades")], "done")).toBe("Checked your grades");
    expect(label([tool("other", "Using list_courses")], "now")).toBe("Checking your classes");
    expect(label([tool("search", "Searching"), tool("search", "Searching")], "done", "School")).toBe("Searched your School files twice");
    expect(label([tool("list", "Listing files", { target: "notes/" })], "now", "School")).toBe("Looking through notes");
  });

  it("never shows a command line or a path where plain words are wanted", () => {
    expect(label([tool("command", "Running command", { target: "rm -rf build" })], "now")).toBe("Running a command");
    expect(label([tool("command", "Running command"), tool("command", "Running command")], "done")).toBe("Ran 2 commands");
    expect(label([tool("write", "Changing file", { target: "notes/plan.md" })], "now")).toBe("Writing plan");
    expect(label([tool("write", "Changing file"), tool("write", "Changing file")], "done")).toBe("Changed 2 files");
  });

  it("gives an unknown tool a readable name, and a nameless one a generic step", () => {
    expect(label([tool("other", "Using mcp__notion__search_pages_v2")], "now")).toBe("Using search pages v2");
    expect(label([tool("other", "Using frobnicateWidget")], "done")).toBe("Used frobnicate widget");
    expect(label([tool("other", "Using frobnicate"), tool("other", "Using frobnicate"), tool("other", "Using frobnicate")], "done")).toBe("Used frobnicate 3 times");
    expect(label([tool("other", "Using tool")], "now")).toBe("Working on it");
    expect(label([tool("other", "Using tool"), tool("other", "Using tool")], "done")).toBe("2 other steps");
    expect(label([tool("other", "Planning the lesson")], "now")).toBe("Planning the lesson");
  });
});

describe("activitySummary", () => {
  it("counts steps of one kind together and reads as one sentence", () => {
    const tools = [read("a.md"), read("b.md"), tool("search", "Searching web"), read("c.md"), tool("search", "Searching mail")];
    expect(activitySummary(tools, "School")).toBe("Read 3 files in School, looked things up on the web, checked your mail");
  });

  it("names three kinds and counts the rest", () => {
    const tools = [read("a.md"), tool("search", "Searching"), tool("search", "Searching web"), tool("search", "Searching mail"), tool("command", "Running command")];
    expect(activitySummary(tools)).toBe("Read 1 file, searched your files, looked things up on the web, and 2 more");
  });

  it("has words for no steps at all", () => {
    expect(activitySummary([])).toBe("Worked");
    expect(stepsText(1)).toBe("1 step");
    expect(stepsText(12)).toBe("12 steps");
  });
});

describe("nextAnnouncement", () => {
  const state = (over: Partial<Parameters<typeof nextAnnouncement>[1]> = {}) => ({ active: true, waiting: false, current: "Reading 2 files in School", steps: 2, summary: "Read 2 files in School", ...over });

  it("says the first step at once", () => {
    expect(nextAnnouncement(null, state({ steps: 1, current: "Reading plan" }), 1000)).toEqual({ text: "Reading plan.", at: 1000, done: false });
  });

  it("stays quiet between updates, however many tools run", () => {
    let spoken: Spoken | null = nextAnnouncement(null, state({ steps: 1 }), 0);
    let said = 1;
    for (let i = 1; i <= 40; i++) {
      const next = nextAnnouncement(spoken, state({ steps: i + 1, current: `Reading ${i + 1} files in School` }), i * 500);
      if (next) {
        said++;
        spoken = next;
      }
    }
    // 20 seconds of work, 40 tools: the first step and one update.
    expect(said).toBe(2);
    expect(spoken?.text).toBe("Reading 25 files in School. 25 steps so far.");
  });

  it("doesn't repeat itself when nothing changed", () => {
    const first = nextAnnouncement(null, state(), 0)!;
    const second = nextAnnouncement(first, state(), 13_000)!;
    expect(second.text).toBe("Reading 2 files in School. 2 steps so far.");
    expect(nextAnnouncement(second, state(), 30_000)).toBeNull();
  });

  it("is quiet while the work waits on the person", () => {
    const first = nextAnnouncement(null, state(), 0)!;
    expect(nextAnnouncement(first, state({ waiting: true, steps: 5 }), 60_000)).toBeNull();
  });

  it("says the summary once when the work ends, and nothing for work that was already done", () => {
    const first = nextAnnouncement(null, state(), 0)!;
    const done = nextAnnouncement(first, state({ active: false }), 500)!;
    expect(done).toEqual({ text: "Finished. Read 2 files in School.", at: 500, done: true });
    expect(nextAnnouncement(done, state({ active: false }), 900)).toBeNull();
    expect(nextAnnouncement(null, state({ active: false }), 0)).toBeNull();
  });
});
