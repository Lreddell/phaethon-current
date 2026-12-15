import { describe, expect, it } from "vitest";
import { decodeMentions, encodeMentions, hasMentions, namesOnly, plainMentions, splitMentions, stillMentioned } from "./mentions";

const morgan = { name: "Morgan Lee", id: "morgan-lee" };
const sam = { name: "Sam", id: "sam" };
const samLee = { name: "Sam Lee", id: "sam-lee" };

describe("mentions", () => {
  it("encodes only names picked from the menu, at a word's start", () => {
    expect(encodeMentions("ask @Morgan Lee about lab", [morgan])).toBe("ask @[Morgan Lee](person:morgan-lee) about lab");
    expect(encodeMentions("@Morgan Lee, then email@Morgan Lee", [morgan])).toBe("@[Morgan Lee](person:morgan-lee), then email@Morgan Lee");
    // Typed by hand, never picked: plain text.
    expect(encodeMentions("ask @Morgan Lee", [])).toBe("ask @Morgan Lee");
    // A name cut short or run on isn't theirs.
    expect(encodeMentions("@Morgan Leeds", [morgan])).toBe("@Morgan Leeds");
  });

  it("prefers the longer name when one starts another", () => {
    expect(encodeMentions("@Sam Lee and @Sam", [sam, samLee])).toBe("@[Sam Lee](person:sam-lee) and @[Sam](person:sam)");
  });

  it("splits sent text for chips, and decodes it back for editing", () => {
    const sent = "hi @[Morgan Lee](person:morgan-lee)!";
    expect(splitMentions(sent)).toEqual([{ text: "hi " }, { mention: morgan }, { text: "!" }]);
    expect(splitMentions("no one")).toEqual([{ text: "no one" }]);
    expect(decodeMentions(sent)).toEqual({ text: "hi @Morgan Lee!", mentioned: [morgan] });
    expect(encodeMentions(decodeMentions(sent).text, decodeMentions(sent).mentioned)).toBe(sent);
    expect(plainMentions(sent)).toBe("hi @Morgan Lee!");
    expect(namesOnly(sent)).toBe("hi Morgan Lee!");
    expect(hasMentions(sent)).toBe(true);
    expect(hasMentions("@Morgan")).toBe(false);
  });

  it("forgets a person whose name was edited away", () => {
    expect(stillMentioned("ask @Morgan about lab", [morgan, sam])).toEqual([]);
    expect(stillMentioned("ask @Sam", [morgan, sam])).toEqual([sam]);
  });

  it("leaves brackets that only look like a mention alone", () => {
    expect(splitMentions("@[x](person:Not Valid)")).toEqual([{ text: "@[x](person:Not Valid)" }]);
  });
});
