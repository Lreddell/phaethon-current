import { describe, expect, it } from "vitest";
import { gpaText, gradeText, num, unitsText } from "./words";

describe("degree words", () => {
  it("prints credits without a trailing zero and a GPA to two places", () => {
    expect(num(3)).toBe("3");
    expect(num(1.5)).toBe("1.5");
    expect(gpaText(3.4)).toBe("3.40");
  });

  it("says how far the credits are, and nothing when the site gave none", () => {
    expect(unitsText({ earned: 78, inProgress: 15, total: 120 }, "credits")).toBe("78 of 120 credits earned, 15 in progress");
    expect(unitsText({ earned: 46, inProgress: 13, registered: 17, planned: 0, remaining: 44, total: 120 }, "credits")).toBe("46 of 120 credits earned, 13 in progress, 17 registered");
    expect(unitsText({ earned: 9, planned: 3 }, "units")).toBe("9 units earned, 3 planned");
    expect(unitsText({ registered: 4 }, "credits")).toBe("4 registered");
    expect(unitsText({ earned: 0 }, "credits")).toBeUndefined();
    expect(unitsText(undefined, "credits")).toBeUndefined();
  });

  it("puts a course's standing where its grade would be", () => {
    expect(gradeText({ code: "MATH-M 301", status: "taken", grade: "A-" })).toBe("A-");
    expect(gradeText({ code: "MATH-M 303", status: "inProgress" })).toBe("In progress");
    expect(gradeText({ code: "MATH-M 403", status: "registered" })).toBe("Registered");
    expect(gradeText({ code: "CSCI-C 200", status: "taken", grade: "W", note: "no credit" })).toBe("W, no credit");
  });
});
