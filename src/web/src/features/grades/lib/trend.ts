/**
 * The course grade over time for the trend chart and the tiles' sparklines.
 * The recorded history (one point each time the grade was read and had
 * changed) is what's drawn once it has two points; before that the line is
 * estimated from due dates, as it always was. Also the chart's text
 * alternative: the same line in a sentence. Pure (trend.test.ts).
 */
import type { SeriesPoint } from "./focus";
import type { CourseGradeView } from "./types";

export type TrendSource = "recorded" | "estimated";
export type CourseTrend = { points: SeriesPoint[]; source: TrendSource };

/** The recorded course grades that have a percentage, oldest first. */
export function recordedSeries(course: Pick<CourseGradeView, "trend">): SeriesPoint[] {
  return (course.trend ?? [])
    .filter((p): p is typeof p & { percent: number } => typeof p.percent === "number" && Number.isFinite(p.percent) && Number.isFinite(p.at))
    .sort((a, b) => a.at - b.at)
    .map((p) => ({ at: p.at, percent: p.percent, title: p.letter ? `Read as ${p.letter}` : "Grades read" }));
}

/** What to draw: the recorded history when it makes a line, else the estimate from due dates. */
export function courseTrend(course: Pick<CourseGradeView, "trend">, estimated: SeriesPoint[]): CourseTrend {
  const recorded = recordedSeries(course);
  return recorded.length >= 2 ? { points: recorded, source: "recorded" } : { points: estimated, source: "estimated" };
}

const one = (n: number) => (Math.round(n * 10) / 10).toFixed(1).replace(/\.0$/, "");

/**
 * The line in words, for people who can't see it: where it started and ended,
 * which way it went and by how much, and its lowest and highest points.
 */
export function trendSummary(points: readonly SeriesPoint[], date: (t: number) => string): string {
  if (!points.length) return "No grades to chart yet.";
  const first = points[0]!;
  const last = points[points.length - 1]!;
  if (points.length === 1) return `${one(first.percent)}% on ${date(first.at)}.`;
  const delta = last.percent - first.percent;
  const moved = Math.abs(delta) < 0.05 ? "no change" : `${delta > 0 ? "up" : "down"} ${one(Math.abs(delta))} ${Math.abs(delta) >= 0.95 && Math.abs(delta) < 1.05 ? "point" : "points"}`;
  const lo = Math.min(...points.map((p) => p.percent));
  const hi = Math.max(...points.map((p) => p.percent));
  const range = hi - lo >= 0.05 ? ` Lowest ${one(lo)}%, highest ${one(hi)}%.` : "";
  return `${one(first.percent)}% on ${date(first.at)} to ${one(last.percent)}% on ${date(last.at)}: ${moved} over ${points.length} readings.${range}`;
}

/** An SVG path through the points in a `w` by `h` box (1 unit of padding), by time; a flat line when nothing moved. */
export function sparkPath(points: readonly SeriesPoint[], w: number, h: number): string {
  if (points.length < 2) return "";
  const t0 = points[0]!.at;
  const t1 = points[points.length - 1]!.at;
  const lo = Math.min(...points.map((p) => p.percent));
  const hi = Math.max(...points.map((p) => p.percent));
  const x = (t: number, i: number) => (t1 === t0 ? (i / (points.length - 1)) * (w - 2) + 1 : ((t - t0) / (t1 - t0)) * (w - 2) + 1);
  const y = (v: number) => (hi === lo ? h / 2 : h - 1 - ((v - lo) / (hi - lo)) * (h - 2));
  const r = (n: number) => Math.round(n * 100) / 100;
  return points.map((p, i) => `${i ? "L" : "M"}${r(x(p.at, i))} ${r(y(p.percent))}`).join(" ");
}
