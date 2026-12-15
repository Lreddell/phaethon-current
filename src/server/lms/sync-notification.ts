import { notifyLater } from "../background/background.ts";

// Keep course names and the school off the lock screen. The shared notifier
// enforces quiet hours, user preferences and foreground suppression.
export function canvasSynced(completed: number, expected: number) {
  if (!expected || completed !== expected) return;
  notifyLater({
    kind: "canvas",
    title: "Canvas sync complete",
    body: expected === 1 ? "1 course updated." : String(expected) + " courses updated.",
    target: { kind: "settings", section: "courses" },
    whenAway: true,
  });
}
