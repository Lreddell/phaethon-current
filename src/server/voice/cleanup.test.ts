import { describe, expect, it } from "vitest";
import { cleanTranscript, looksEnglish } from "./cleanup.ts";

const en = (text: string) => cleanTranscript(text, { english: true });

describe("transcript cleanup", () => {
  it("drops standalone fillers and keeps the sentence readable", () => {
    expect(en("Um, so today we start.")).toBe("So today we start.");
    expect(en("I was, um, thinking about it.")).toBe("I was thinking about it.");
    expect(en("We're going to... ...uh, talk about mitochondria.")).toBe("We're going to talk about mitochondria.");
    expect(en("And uh the results were fine.")).toBe("And the results were fine.");
    expect(en("That is the end, um.")).toBe("That is the end.");
    expect(en("That is the end, erm")).toBe("That is the end");
    expect(en("Hmm. Okay, next slide.")).toBe("Okay, next slide.");
    expect(en("Uhh, umm, the answer is four.")).toBe("The answer is four.");
  });

  it("drops stutters, false starts and immediate repeats", () => {
    expect(en("I I think so.")).toBe("I think so.");
    expect(en("Look at the the electron transport chain.")).toBe("Look at the electron transport chain.");
    expect(en("The the cat sat.")).toBe("The cat sat.");
    expect(en("the, um, the cell wall")).toBe("the cell wall");
    expect(en("I think I think we should go.")).toBe("I think we should go.");
    expect(en("We need to we need to finish.")).toBe("We need to finish.");
    expect(en("th- the membrane")).toBe("the membrane");
    expect(en("I- I agree.")).toBe("I agree.");
    expect(en("the the the end")).toBe("the end");
  });

  it("keeps doubles people say on purpose and repeats across sentences", () => {
    expect(en("I know that that is true.")).toBe("I know that that is true.");
    expect(en("She had had enough.")).toBe("She had had enough.");
    expect(en("No no, wait.")).toBe("No no, wait.");
    expect(en("Call five five five one two.")).toBe("Call five five five one two.");
    expect(en("Room 4 4 is free.")).toBe("Room 4 4 is free.");
    expect(en("Stop. Stop.")).toBe("Stop. Stop.");
  });

  it("drops Whisper's non-speech annotations in every language", () => {
    expect(cleanTranscript("[BLANK_AUDIO]", { english: false })).toBe("");
    expect(cleanTranscript(" (music) Bonjour à tous. [ Silence ]", { english: false })).toBe("Bonjour à tous.");
    expect(cleanTranscript("Hello (upbeat music) everyone *laughs*", { english: true })).toBe("Hello everyone");
    expect(cleanTranscript("♪ la la la ♪", { english: false })).toBe("");
    // A parenthetical that is speech stays.
    expect(en("The enzyme (ATP synthase) spins.")).toBe("The enzyme (ATP synthase) spins.");
  });

  it("drops the stock phrases Whisper invents on silence", () => {
    expect(cleanTranscript(" Thank you.", { english: false })).toBe("");
    expect(cleanTranscript("you", { english: false })).toBe("");
    expect(cleanTranscript("Thanks for watching!", { english: true })).toBe("");
    expect(en("Thank you, everyone, for coming.")).toBe("Thank you, everyone, for coming.");
  });

  it("leaves other languages' words alone", () => {
    expect(cleanTranscript("Ich gehe um acht, er kommt die die Regeln macht.", { english: false })).toBe("Ich gehe um acht, er kommt die die Regeln macht.");
    expect(cleanTranscript("Nous nous levons.", { english: false })).toBe("Nous nous levons.");
  });

  it("recognises English text for automatic language detection", () => {
    expect(looksEnglish("So today we're going to talk about the Krebs cycle.")).toBe(true);
    expect(looksEnglish("Uh, send it.")).toBe(true);
    expect(looksEnglish("Ich gehe um acht, was ist das?")).toBe(false);
    expect(looksEnglish("Nous allons parler du cycle de Krebs.")).toBe(false);
    expect(looksEnglish("今日はクレブス回路について話します。")).toBe(false);
    expect(looksEnglish("")).toBe(false);
  });
});
