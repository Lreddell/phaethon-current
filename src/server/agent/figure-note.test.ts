import { describe, expect, test } from "vitest";
import { FIGURE_NOTE, figureNote, figureNoteFor, withFigureNote } from "./figure-note.ts";

const TIKZ_REPLY = "Here it is.\n\n```tikz\n\\begin{tikzpicture}\\end{tikzpicture}\n```";

describe("the note sent with a message that asks for a picture", () => {
  test.each(["visualize this in 3d", "Visualise the projection", "plot sin x from 0 to 2π", "graph the function", "can you draw that", "sketch it for me", "show it in 3-D", "animate the rotation", "make it interactive", "give me a picture of the plane"])("%s asks for one", (text) => {
    expect(figureNote(text)).toBe(FIGURE_NOTE);
  });

  test.each(["ok whats next", "sketch a proof of the spectral theorem", "what conclusion can we draw the proof from", "explain graph theory", "what is the big picture here", "what does the exam look like", "show me my grades", "what are the drawbacks"])("%s does not", (text) => {
    expect(figureNote(text)).toBeNull();
  });

  test.each(["draw it in tikz", "plot this for a pdf handout", "visualize it as a mermaid flowchart", "make a LaTeX worksheet with the graph"])("%s names the kind of picture, so nothing is added", (text) => {
    expect(figureNote(text)).toBeNull();
  });

  test("a complaint about a TikZ picture asks for it again, but only right after one", () => {
    expect(figureNote("that is pretty badly rendered", TIKZ_REPLY)).toBe(FIGURE_NOTE);
    expect(figureNote("the labels overlap, redo it", TIKZ_REPLY)).toBe(FIGURE_NOTE);
    expect(figureNote("that is pretty badly rendered", "Plain words.")).toBeNull();
    expect(figureNote("ok i understand it now", TIKZ_REPLY)).toBeNull();
  });

  test("it is read off the message a turn is about to answer and the reply before it", () => {
    const user = (text: string) => ({ role: "user" as const, content: [{ type: "text", text }] });
    const reply = (text: string) => ({ role: "assistant" as const, content: [{ type: "text", text }] });
    expect(figureNoteFor([user("hi"), reply("hello"), user("visualize this in 3d")], "school")).toBe(FIGURE_NOTE);
    expect(figureNoteFor([user("visualize this"), reply(TIKZ_REPLY), user("ok whats next")], "school")).toBeNull();
    expect(figureNoteFor([user("visualize this"), reply(TIKZ_REPLY), user("that looks bad")], "school")).toBe(FIGURE_NOTE);
    // An answer to a question card is not a message the user wrote, whatever they wrote before it.
    expect(figureNoteFor([user("plot it"), { role: "assistant", content: [{ type: "tool_use", id: "t", name: "check", input: {} }] }, { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: "B" }] }], "school")).toBeNull();
    expect(figureNoteFor([user("plot it"), reply("done")], "school")).toBeNull();
    expect(figureNoteFor([], "school")).toBeNull();
  });

  test("it rides on the message's text without touching what is saved", () => {
    const wire = [
      { role: "user", content: [{ type: "text", text: "earlier" }] },
      { role: "assistant", content: [{ type: "text", text: "reply" }] },
      { role: "user", content: [{ type: "image", source: {} }, { type: "text", text: "plot it" }] },
      { role: "assistant", content: [{ type: "tool_use", id: "t", name: "read", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: "x" }] },
    ];
    const before = JSON.stringify(wire);
    const out = withFigureNote(wire, FIGURE_NOTE);
    expect(JSON.stringify(wire)).toBe(before);
    expect(out[2]!.content[1]).toEqual({ type: "text", text: `plot it\n\n${FIGURE_NOTE}` });
    expect(out[0]).toBe(wire[0]);
    expect(out[4]).toBe(wire[4]);
    expect(withFigureNote(wire, null)).toBe(wire);
  });
});
