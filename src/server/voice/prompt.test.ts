import { describe, expect, it } from "vitest";
import { contextSentences, echoesPrompt, PROMPT_CHARS, speechPrompt } from "./prompt.ts";

describe("speech prompt", () => {
  it("names the space, course or folder and title in punctuated sentences", () => {
    expect(contextSentences({ space: "Biology 101", folder: "Cellular Respiration", course: true, title: "Krebs cycle" }, false))
      .toBe("A recording made in Biology 101, for the course Cellular Respiration. Title: Krebs cycle.");
    expect(contextSentences({ space: "Work" }, true)).toBe("A message written in Work.");
    expect(contextSentences({ title: "What is entropy?" }, false)).toBe("Title: What is entropy?");
    expect(contextSentences({}, true)).toBe("");
    expect(contextSentences({ space: "Kunstgeschichte", folder: "Barock", title: "Rubens" }, false, false)).toBe("Kunstgeschichte. Barock. Rubens.");
  });

  it("strips markup and control characters from names and shortens long ones at a word", () => {
    expect(contextSentences({ space: "[Lab]\n<Notes> \"2026\"" }, true)).toBe("A message written in Lab Notes 2026.");
    const long = contextSentences({ space: "word ".repeat(40) }, true);
    expect(long.length).toBeLessThan(110);
    expect(long).toMatch(/word\.$/);
  });

  it("adds the end of the earlier text, starting at a word, within the cap", () => {
    const head = "A recording made in Biology 101.";
    expect(speechPrompt(head, "")).toBe(head);
    expect(speechPrompt("", "")).toBeUndefined();
    expect(speechPrompt(head, "So the Krebs cycle makes NADH.")).toBe(`${head} So the Krebs cycle makes NADH.`);
    const previous = Array.from({ length: 80 }, (_, i) => `Sentence number ${i} is here.`).join(" ");
    const prompt = speechPrompt(head, previous)!;
    expect(prompt.length).toBeLessThanOrEqual(PROMPT_CHARS);
    expect(prompt.startsWith(`${head} Sentence number`)).toBe(true);
    expect(prompt.endsWith("Sentence number 79 is here.")).toBe(true);
    const words = speechPrompt("", "alpha ".repeat(200))!;
    expect(words.length).toBeLessThanOrEqual(PROMPT_CHARS);
    expect(words.startsWith("alpha")).toBe(true);
  });

  it("recognises Whisper reading its prompt back", () => {
    const prompt = "A recording made in Biology 101. Title: Krebs cycle.";
    expect(echoesPrompt("Title: Krebs cycle.", prompt)).toBe(true);
    expect(echoesPrompt("Krebs cycle", prompt)).toBe(false);
    expect(echoesPrompt("The Krebs cycle runs in mitochondria.", prompt)).toBe(false);
    expect(echoesPrompt("Title: Krebs cycle.", undefined)).toBe(false);
  });
});
