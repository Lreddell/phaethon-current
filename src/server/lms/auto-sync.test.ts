import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import type { HostCookie, HostEventBody, HostOp } from "#shared/host.ts";
import { call, channel, tempHome } from "../../../tests/harness.ts";
import { _resetBackground, subscribe, type AppEvent } from "../background/background.ts";
import { clearIuCredentials, saveIuCredentials } from "../core/iu-credentials.ts";
import { keychainSet, lmsVaultAccount, resetMemoryKeychain } from "../core/secrets.ts";
import { ensureVault, vaultRoot } from "../core/vault.ts";
import { setHost, type Host } from "../host.ts";
import { registerBuiltinJobs } from "../jobs/builtin.ts";
import { _resetJobs, runJob, viewJobs } from "../jobs/scheduler.ts";
import { setSetting } from "../settings/settings.ts";
import { setForbiddenRetryDelaysForTests } from "./adapters/canvas.ts";
import {
  CANVAS_SYNC_JOB_ID,
  canvasSyncCron,
  readLmsSyncSettings,
  runCanvasAutoSync,
  setAutoSyncSiteResolverForTests,
  writeLmsSyncSettings,
} from "./auto-sync.ts";
import "./commands.ts";
import { DUO_GRACE_MS, setLoginTimingForTests } from "./login.ts";
import { connections, setSiteResolverForTests, type ImportEvent } from "./service.ts";
import { allowLoopbackForTests } from "./session.ts";
import { save, type Conn } from "./store.ts";
import { json, serve, status, type FakeSite, type Reply, type Seen } from "./testing/fake-site.ts";
import { Site } from "./types.ts";

const home = tempHome("phaethon-lms-auto-sync-");
ensureVault();
setSiteResolverForTests((c) => Site.forTest(c.kind, c.address));
setAutoSyncSiteResolverForTests((address) => Site.forTest("canvas", address));
setForbiddenRetryDelaysForTests([]);
allowLoopbackForTests(true);

class FakeHost implements Host {
  readonly available = true;
  ops: HostOp[] = [];
  jar: HostCookie[] = [];
  listeners = new Set<(e: HostEventBody) => void>();
  open = new Set<number>();
  next = 1;
  onWindowOpen?: (id: number, op: Extract<HostOp, { op: "windowOpen" }>) => void;

  call<T>(op: HostOp): Promise<T> {
    this.ops.push(op);
    switch (op.op) {
      case "windowOpen": {
        const id = this.next++;
        this.open.add(id);
        queueMicrotask(() => this.onWindowOpen?.(id, op));
        return Promise.resolve(id as T);
      }
      case "windowCookies":
        if (!this.open.has(op.window)) return Promise.reject(new Error("That sign-in window is closed."));
        return Promise.resolve(this.jar.map((c) => ({ ...c })) as T);
      case "windowAutofill":
        return Promise.resolve({ filled: true, submitted: true } as T);
      case "windowClose":
        if (this.open.delete(op.window)) this.emit({ kind: "windowClosed", window: op.window });
        return Promise.resolve(null as T);
      case "notify":
        return Promise.resolve({ shown: true } as T);
      default:
        return Promise.resolve(null as T);
    }
  }
  on(listener: (e: HostEventBody) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  emit(e: HostEventBody): void {
    for (const l of [...this.listeners]) l(e);
  }
  cookie(name: string, value: string, domain: string, secure = false): HostCookie {
    return { name, value, domain, path: "/", secure, httpOnly: true };
  }
}

const servers: FakeSite[] = [];

async function fakeCanvas(validSessionValue: string, beforeCourse?: () => Promise<void>): Promise<FakeSite> {
  const s = await serve(async (target: string, req: Seen): Promise<Reply> => {
    const cookie = req.cookie ?? "";
    if (!cookie.includes(`_normandy_session=${validSessionValue}`)) {
      return status(401);
    }
    const [p] = target.split("?");
    switch (p) {
      case "/api/v1/users/self":
        return json('{"id":42,"name":"Test Student"}');
      case "/api/v1/courses/101":
        await beforeCourse?.();
        return json('{"id":101,"syllabus_body":"<p>Updated syllabus</p>"}');
      case "/api/v1/courses/101/modules":
      case "/api/v1/courses/101/pages":
      case "/api/v1/courses/101/assignments":
      case "/api/v1/courses/101/discussion_topics":
      case "/api/v1/courses/101/files":
        return json("[]");
      default:
        return status(404);
    }
  });
  servers.push(s);
  return s;
}

function seedCanvasVault(base: string, sessionValue: string): void {
  const root = vaultRoot();
  fs.mkdirSync(path.join(root, "courses/Algorithms"), { recursive: true });
  const conn: Conn = {
    id: "canvas-iu",
    kind: "canvas",
    address: base,
    schoolName: "Indiana University",
    signedIn: true,
    courses: {
      "101": { name: "Algorithms", folder: "Algorithms", files: {}, links: {}, due: [] },
    },
  };
  save(root, { connections: [conn] });
  keychainSet(lmsVaultAccount("canvas-iu"), JSON.stringify({ cookies: [{ name: "_normandy_session", value: sessionValue }], csrf: null }));
}

function reset(): void {
  const root = vaultRoot();
  for (const p of [".phaethon", "courses"]) fs.rmSync(path.join(root, p), { recursive: true, force: true });
  ensureVault();
  resetMemoryKeychain();
  clearIuCredentials();
  _resetJobs();
  _resetBackground();
}

beforeEach(reset);

afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
  setLoginTimingForTests(1500, 30 * 60 * 1000, DUO_GRACE_MS);
});

afterAll(() => {
  setSiteResolverForTests(null);
  setAutoSyncSiteResolverForTests(null);
  home.cleanup();
});

describe("LMS sync settings", () => {
  it("defaults safely, validates writes, persists to settings.json, and generates cron strings", async () => {
    expect(readLmsSyncSettings()).toEqual({ autoSyncCanvas: false, intervalHours: 6 });
    expect(canvasSyncCron(1)).toBe("0 * * * *");
    expect(canvasSyncCron(3)).toBe("0 */3 * * *");
    expect(canvasSyncCron(6)).toBe("0 */6 * * *");
    expect(canvasSyncCron(12)).toBe("0 */12 * * *");
    expect(canvasSyncCron(24)).toBe("0 7 * * *");

    expect(writeLmsSyncSettings({ autoSyncCanvas: true, intervalHours: 3 })).toEqual({ autoSyncCanvas: true, intervalHours: 3 });
    expect(readLmsSyncSettings()).toEqual({ autoSyncCanvas: true, intervalHours: 3 });
    expect(canvasSyncCron()).toBe("0 */3 * * *");

    expect(() => writeLmsSyncSettings({ intervalHours: 5 })).toThrow(/Sync interval must be one of/);
    expect(() => writeLmsSyncSettings({ autoSyncCanvas: "yes" })).toThrow(/Auto-sync setting must be true or false/);

    // Corrupted hand-edited settings fall back cleanly per field.
    setSetting("lms", { autoSyncCanvas: "nope", intervalHours: 99 });
    expect(readLmsSyncSettings()).toEqual({ autoSyncCanvas: false, intervalHours: 6 });

    // RPC command keeps built-in canvas-sync job enabled state in sync.
    registerBuiltinJobs();
    expect(viewJobs().find((j) => j.id === CANVAS_SYNC_JOB_ID)?.enabled).toBe(false);
    await call("lms_sync_settings_set", { autoSyncCanvas: true, intervalHours: 12 });
    expect(viewJobs().find((j) => j.id === CANVAS_SYNC_JOB_ID)?.enabled).toBe(true);
    expect(viewJobs().find((j) => j.id === CANVAS_SYNC_JOB_ID)?.cron).toBe("0 */12 * * *");
    await call("lms_sync_settings_set", { autoSyncCanvas: false });
    expect(viewJobs().find((j) => j.id === CANVAS_SYNC_JOB_ID)?.enabled).toBe(false);
  });
});

describe("Canvas auto-sync", () => {
  it("returns early when there are no imported Canvas courses", async () => {
    setHost(new FakeHost());
    expect(await runCanvasAutoSync({ notify: false })).toBe("No imported Canvas courses to sync.");
    expect(await call("lms_auto_sync_now")).toEqual({ summary: "No imported Canvas courses to sync.", started: false });
  });

  it("refreshes cleanly when the existing session is valid", async () => {
    const s = await fakeCanvas("good-session");
    seedCanvasVault(s.base, "good-session");
    const h = new FakeHost();
    setHost(h);

    const summary = await runCanvasAutoSync({ notify: false });
    expect(summary).toBe("Updated 1 course across 1 Canvas site.");
    expect(h.ops.filter((o) => o.op === "windowOpen")).toHaveLength(0);
    const conn = connections().find((c) => c.id === "canvas-iu")!;
    expect(conn.signedIn).toBe(true);
    expect(conn.lastSync).toBeTypeOf("number");
  });

  it("streams scheduled progress, replays it to a newly opened window, and accepts Stop", async () => {
    const s = await fakeCanvas("good-session", () => new Promise<void>(() => {}));
    seedCanvasVault(s.base, "good-session");
    registerBuiltinJobs();
    setHost(new FakeHost());
    const events = channel<AppEvent>();
    subscribe(events);

    const sync = runJob(CANVAS_SYNC_JOB_ID, { force: true });
    const otherWindow = channel<AppEvent>();
    const first = events.messages[0];
    try {
      expect(first).toMatchObject({ kind: "canvasSync", run: { status: "running", update: true, courses: [{ id: "canvas-iu/101", name: "Algorithms" }] } });
      if (first?.kind !== "canvasSync") throw new Error("No Canvas progress was published.");
      await expect.poll(() => events.messages.at(-1)).toMatchObject({
        kind: "canvasSync",
        run: { status: "running", courses: [{ step: "reading", done: 0 }] },
      });
      subscribe(otherWindow);
      expect(otherWindow.messages[0]).toEqual(events.messages.at(-1));
      expect(await call("lms_auto_sync_cancel", { key: first.run.key })).toBe(true);
      await expect(sync).resolves.toBe("Update stopped");
      expect(otherWindow.messages.at(-1)).toMatchObject({ kind: "canvasSync", run: { status: "cancelled", courses: [{ failed: "Stopped" }] } });
    } finally {
      if (first?.kind === "canvasSync") await call("lms_auto_sync_cancel", { key: first.run.key });
      await sync;
      events.close();
      otherWindow.close();
    }
  });

  it.each(["update", "sync", "cancel update"] as const)(
    "handles an overlapping manual update and Canvas sync (%s)",
    async (action) => {
      let markStarted!: () => void;
      const started = new Promise<void>((resolve) => { markStarted = resolve; });
      let releaseCourse!: () => void;
      const holdCourse = new Promise<void>((resolve) => { releaseCourse = resolve; });
      const s = await fakeCanvas("good-session", () => {
        markStarted();
        return holdCourse;
      });
      seedCanvasVault(s.base, "good-session");
      registerBuiltinJobs();
      setHost(new FakeHost());

      const onEvent = channel<ImportEvent>();
      const update = () => call("lms_import", { connection: "canvas-iu", courseIds: ["101"], spaces: [], onEvent, update: true });
      const foregroundFirst = action === "sync";
      const first = foregroundFirst ? update() : runJob(CANVAS_SYNC_JOB_ID, { force: true });
      try {
        await started;
        const second = foregroundFirst ? call("lms_auto_sync_now") : update();
        if (action === "cancel update") {
          expect(await call("lms_import_cancel", { connection: "canvas-iu" })).toBe(true);
          await second;
          expect(onEvent.messages).toEqual([{ type: "cancelled" }, { type: "done" }]);
        }
        releaseCourse();
        const [firstResult, secondResult] = await Promise.all([first, second]);
        const summary = "Updated 1 course across 1 Canvas site.";
        if (foregroundFirst) expect(secondResult).toEqual({ summary, started: true });
        else expect(firstResult).toBe(summary);
        if (action !== "cancel update") {
          expect(onEvent.messages).toContainEqual(expect.objectContaining({ type: "course", course: "101" }));
          expect(onEvent.messages.some((event) => event.type === "error")).toBe(false);
        }
        expect(s.log.filter((request) => request.target.split("?")[0] === "/api/v1/courses/101")).toHaveLength(action === "cancel update" ? 1 : 2);
      } finally {
        releaseCourse();
        await first;
      }
    },
  );

  it("recovers from signedOut via silent re-auth when Duo is not needed and retries refresh", async () => {
    const s = await fakeCanvas("fresh-session");
    seedCanvasVault(s.base, "expired-session");
    saveIuCredentials({ username: "jstudent", password: "secret", autoFill: true });

    const h = new FakeHost();
    setHost(h);
    setLoginTimingForTests(15, 5_000, 100);
    h.onWindowOpen = (id, op) => {
      expect(op.show).toBe(false);
      setTimeout(() => {
        h.emit({ kind: "windowNavigated", window: id, url: "https://idp.login.iu.edu/idp/login" });
        setTimeout(() => {
          h.jar = [h.cookie("_normandy_session", "fresh-session", "127.0.0.1"), h.cookie("_csrf_token", "tok1", "127.0.0.1")];
          h.emit({ kind: "windowNavigated", window: id, url: `${s.base}/` });
        }, 30);
      }, 15);
    };

    const summary = await runCanvasAutoSync({ notify: false });
    expect(summary).toBe("Updated 1 course across 1 Canvas site.");
    expect(h.ops.some((o) => o.op === "windowOpen" && o.show === false)).toBe(true);
    expect(h.ops.some((o) => o.op === "windowAutofill")).toBe(true);
    const conn = connections().find((c) => c.id === "canvas-iu")!;
    expect(conn.signedIn).toBe(true);
    expect(conn.lastSync).toBeTypeOf("number");
  });

  it("handles Duo during silent re-auth gracefully without throwing and leaves connection signed out", async () => {
    const s = await fakeCanvas("fresh-session");
    seedCanvasVault(s.base, "expired-session");

    const h = new FakeHost();
    setHost(h);
    setLoginTimingForTests(15, 5_000, 50);
    h.onWindowOpen = (id, op) => {
      expect(op.show).toBe(false);
      setTimeout(() => {
        h.emit({ kind: "windowNavigated", window: id, url: "https://api-deadbeef.duosecurity.com/frame/v4/auth/prompt" });
      }, 10);
    };

    const summary = await runCanvasAutoSync({ notify: true });
    expect(summary).toBe("Canvas needs Duo sign-in.");
    const conn = connections().find((c) => c.id === "canvas-iu")!;
    expect(conn.signedIn).toBe(false);
    expect(h.ops.some((o) => o.op === "windowClose")).toBe(true);
    expect(h.ops.some((o) => o.op === "notify" && o.notification.title === "Canvas needs sign-in")).toBe(true);
    expect(h.ops.some((o) => o.op === "notify" && o.notification.title === "Canvas sync complete")).toBe(false);
  });

  it("notifies away users with course count only after a complete background sync", async () => {
    const s = await fakeCanvas("valid-session");
    seedCanvasVault(s.base, "valid-session");

    const h = new FakeHost();
    setHost(h);

    const summary = await runCanvasAutoSync({ notify: true });
    expect(summary).toBe("Updated 1 course across 1 Canvas site.");
    const done = h.ops.find((o): o is Extract<HostOp, { op: "notify" }> => o.op === "notify" && o.notification.title === "Canvas sync complete");
    expect(done?.notification).toMatchObject({
      kind: "canvas",
      title: "Canvas sync complete",
      body: "1 course updated.",
      target: { kind: "settings", section: "courses" },
      whenAway: true,
    });
    expect(done?.notification.body).not.toContain("Algorithms");
    expect(done?.notification.body).not.toContain("Indiana");
  });
});
