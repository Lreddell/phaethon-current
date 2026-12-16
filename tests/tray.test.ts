import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ Menu: {}, nativeImage: {}, nativeTheme: {}, Tray: class {} }));
const { menuTemplate } = await import("../src/desktop/tray.ts");

const h = { open: vi.fn(), action: vi.fn(), quit: vi.fn() };
const base = { keepRunning: true, openAtLogin: false, running: 0, queued: 0, sending: [], automations: { on: 0 }, recent: [], unseen: 0 };
const labels = (items: { label?: string; type?: string }[]) => items.map((i) => i.label ?? `--${i.type}`);

describe("the menu-bar menu", () => {
  it("quiet: open, settings, quit", () => {
    expect(labels(menuTemplate(base, h))).toEqual(["Open Phaethon", "--separator", "Settings…", "Quit Phaethon"]);
  });

  it("shows replies, sends counting down with Stop, the next automation with Pause, and recent notifications that open their place", () => {
    const now = new Date(2026, 10, 16, 9, 0).getTime();
    const items = menuTemplate(
      {
        ...base,
        running: 2,
        queued: 1,
        sending: [{ space: "work", id: "d_1", to: "dana@corp.com", subject: "Out sick", sendAt: now + 40_000 }],
        automations: { on: 2, next: { title: "Morning inbox check", at: now + 30 * 60_000 } },
        recent: [{ id: "n1", kind: "reminder", title: "In 10 min: Team sync", body: "", at: now, target: { kind: "thread", space: "work", thread: "9" } }],
        unseen: 1,
      },
      h,
      now,
    );
    expect(labels(items)).toEqual([
      "Open Phaethon",
      "--separator",
      "Writing 2 replies…",
      "1 message queued",
      "Sending “Out sick” to dana@corp.com in 40 s",
      "Stop sending",
      "Next: Morning inbox check in 30 min",
      "Pause automations",
      "--separator",
      "Recent",
      "In 10 min: Team sync",
      "--separator",
      "Settings…",
      "Quit Phaethon",
    ]);
    (items.find((i) => i.label === "Stop sending")!.click as () => void)();
    expect(h.action).toHaveBeenCalledWith({ kind: "stopSend", space: "work", id: "d_1" });
    (items.find((i) => i.label === "In 10 min: Team sync")!.click as () => void)();
    expect(h.open).toHaveBeenCalledWith({ kind: "thread", space: "work", thread: "9" });
  });

  it("paused automations offer Resume", () => {
    const now = Date.now();
    const items = menuTemplate({ ...base, automations: { on: 1, pausedUntil: now + 3_600_000 } }, h, now);
    expect(labels(items)).toContain("Resume automations");
  });
});

describe("the Windows tray glyph", async () => {
  const { drawMark, trayLook } = await import("../src/desktop/windows-status.ts");

  it("is white on a dark taskbar, black on a light one, and plain in high contrast", () => {
    expect(trayLook({ darkTaskbar: true, dark: false, highContrast: false })).toEqual({ ink: [255, 255, 255], marks: true });
    expect(trayLook({ darkTaskbar: false, dark: true, highContrast: false })).toEqual({ ink: [0, 0, 0], marks: true });
    // High contrast follows the contrast theme's own background.
    expect(trayLook({ darkTaskbar: false, dark: true, highContrast: true })).toEqual({ ink: [255, 255, 255], marks: false });
    expect(trayLook({ darkTaskbar: true, dark: false, highContrast: true })).toEqual({ ink: [0, 0, 0], marks: false });
  });

  it("marks each status with its own shape, cut out from the glyph", () => {
    const draw = (status: "sending" | "running" | "unread") => {
      const size = 16;
      const bitmap = Buffer.alloc(size * size * 4, 255);
      drawMark(bitmap, size, size, 4, status, { fill: [0, 0, 0], gap: 1 });
      // One character per pixel: # the mark, . cleared, space the glyph left alone.
      return Array.from({ length: size }, (_, y) => Array.from({ length: size }, (_, x) => {
        const [b, g, r, a] = bitmap.subarray((y * size + x) * 4, (y * size + x) * 4 + 4);
        return a === 0 ? "." : r === 0 && g === 0 && b === 0 ? "#" : " ";
      }).join("")).join("\n");
    };
    const shapes = [draw("sending"), draw("running"), draw("unread")];
    expect(new Set(shapes).size).toBe(3);
    for (const shape of shapes) {
      expect(shape).toContain("#");
      expect(shape).toContain(".");
      expect(shape.split("\n")[0]).toBe(" ".repeat(16));
    }
    // A ring has a hole; a dot doesn't.
    expect(shapes[1]!.split("\n")[11]!.slice(10, 13)).toBe("...");
    expect(shapes[2]!.split("\n")[11]!.slice(10, 13)).toBe("###");
  });
});
