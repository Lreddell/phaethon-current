import { describe, expect, it } from "vitest";
import { courseTrend, recordedSeries, sparkPath, trendSummary } from "./trend";

const DAY = 86_400_000;
const date = (t: number) => `day ${Math.round(t / DAY)}`;
const pt = (d: number, percent: number) => ({ at: d * DAY, percent, title: "" });

describe("grade trend", () => {
  it("the recorded history is drawn once it makes a line; before that, the estimate", () => {
    const estimated = [pt(1, 80), pt(5, 85)];
    expect(courseTrend({}, estimated)).toEqual({ points: estimated, source: "estimated" });
    expect(courseTrend({ trend: [{ at: 9 * DAY, percent: 90 }] }, estimated).source).toBe("estimated");
    const recorded = courseTrend({ trend: [{ at: 9 * DAY, percent: 90, letter: "A-" }, { at: 3 * DAY, percent: 84 }] }, estimated);
    expect(recorded).toEqual({ source: "recorded", points: [{ at: 3 * DAY, percent: 84, title: "Grades read" }, { at: 9 * DAY, percent: 90, title: "Read as A-" }] });
  });

  it("readings without a percentage aren't points", () => {
    expect(recordedSeries({ trend: [{ at: DAY, letter: "B" }, { at: 2 * DAY, percent: 81 }, { at: 3 * DAY, points: 40, possible: 50 }] })).toEqual([{ at: 2 * DAY, percent: 81, title: "Grades read" }]);
    expect(recordedSeries({})).toEqual([]);
  });

  it("the line in words", () => {
    expect(trendSummary([], date)).toBe("No grades to chart yet.");
    expect(trendSummary([pt(1, 80)], date)).toBe("80% on day 1.");
    expect(trendSummary([pt(1, 78.24), pt(4, 76), pt(9, 81.44)], date)).toBe("78.2% on day 1 to 81.4% on day 9: up 3.2 points over 3 readings. Lowest 76%, highest 81.4%.");
    expect(trendSummary([pt(1, 90), pt(2, 89)], date)).toBe("90% on day 1 to 89% on day 2: down 1 point over 2 readings. Lowest 89%, highest 90%.");
    expect(trendSummary([pt(1, 90), pt(2, 90)], date)).toBe("90% on day 1 to 90% on day 2: no change over 2 readings.");
  });

  it("the sparkline stays inside its box", () => {
    expect(sparkPath([pt(1, 80)], 48, 14)).toBe("");
    expect(sparkPath([pt(0, 80), pt(5, 90), pt(10, 70)], 48, 14)).toBe("M1 7 L24 1 L47 13");
    // Nothing moved: a flat line through the middle. Readings at the same moment spread evenly.
    expect(sparkPath([pt(0, 80), pt(10, 80)], 48, 14)).toBe("M1 7 L47 7");
    expect(sparkPath([pt(3, 80), pt(3, 90)], 48, 14)).toBe("M1 13 L47 1");
  });
});
