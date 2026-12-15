import { afterAll, afterEach, describe, expect, it } from "vitest";
import type { HostCookie, HostEventBody, HostOp, SignInPage } from "#shared/host.ts";
import { tempHome } from "../../../tests/harness.ts";
import { clearIuCredentials, saveIuCredentials } from "../core/iu-credentials.ts";
import { resetMemoryKeychain } from "../core/secrets.ts";
import { isSignInWindowBusy } from "../core/sign-in-window.ts";
import { ensureVault } from "../core/vault.ts";
import { setHost, type Host } from "../host.ts";
import {
  allowedNavigation,
  dataStoreId,
  DUO_GRACE_MS,
  NEEDS_INTERACTION,
  partitionFor,
  setLoginTimingForTests,
  signIn,
  siteCookies,
} from "./login.ts";
import { html, serve, type FakeSite } from "./testing/fake-site.ts";
import { Site } from "./types.ts";

const env = tempHome("phaethon-lms-login-");
ensureVault();
afterAll(() => env.cleanup());

/** A desktop shell standing in for Electron's main process. */
class FakeHost implements Host {
  readonly available = true;
  ops: HostOp[] = [];
  jar: HostCookie[] = [];
  listeners = new Set<(e: HostEventBody) => void>();
  open = new Set<number>();
  next = 1;
  autofillResult: { filled: boolean; submitted: boolean } = { filled: true, submitted: true };
  /** What the window's page asks for, as `windowInspect` reports it. */
  page: SignInPage | null = null;
  call<T>(op: HostOp): Promise<T> {
    this.ops.push(op);
    switch (op.op) {
      case "windowOpen": {
        const id = this.next++;
        this.open.add(id);
        return Promise.resolve(id as T);
      }
      case "windowCookies":
        if (!this.open.has(op.window)) return Promise.reject(new Error("That sign-in window is closed."));
        return Promise.resolve(this.jar.map((c) => ({ ...c })) as T);
      case "windowAutofill":
        if (!this.open.has(op.window)) return Promise.reject(new Error("That sign-in window is closed."));
        return Promise.resolve({ ...this.autofillResult } as T);
      case "windowInspect":
        return Promise.resolve((this.page ? { ...this.page } : null) as T);
      case "windowClose":
        if (this.open.delete(op.window)) this.emit({ kind: "windowClosed", window: op.window });
        return Promise.resolve(null as T);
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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const servers: FakeSite[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
  setLoginTimingForTests(1500, 30 * 60 * 1000, DUO_GRACE_MS);
  clearIuCredentials();
  resetMemoryKeychain();
});

async function windowOpened(h: FakeHost): Promise<number> {
  for (let i = 0; i < 200; i++) {
    const op = h.ops.find((o) => o.op === "windowOpen");
    if (op) return h.next - 1;
    await sleep(5);
  }
  throw new Error("no window opened");
}

describe("sign-in (ported from login.rs)", () => {
  it("only the site's cookies are kept", () => {
    const site = Site.create("canvas", "canvas.example.edu");
    const jar = [
      { name: "canvas_session", value: "s1", domain: "canvas.example.edu", secure: true },
      { name: "_csrf_token", value: "t", domain: ".canvas.example.edu", secure: true },
      { name: "sso", value: "parent", domain: ".example.edu", secure: true },
      { name: "sso", value: "child", domain: "canvas.example.edu", secure: true },
      { name: "tracker", value: "x", domain: ".google.com", secure: false },
      { name: "evil", value: "x", domain: "notcanvas.example.edu", secure: false },
      { name: "lookalike", value: "x", domain: "u.edu", secure: false },
      { name: "hostless", value: "x", domain: null, secure: false },
    ];
    expect(siteCookies(site, jar).map((c) => [c.name, c.value])).toEqual([
      ["canvas_session", "s1"],
      ["_csrf_token", "t"],
      ["sso", "child"],
    ]);
    expect(siteCookies(Site.forTest("canvas", "http://127.0.0.1:9"), [{ name: "s", value: "1", domain: "127.0.0.1", secure: true }])).toEqual([]);
  });

  it("the window goes to web pages only", () => {
    for (const ok of ["https://idp.example.edu/login", "http://old.example.edu/", "about:blank", "about:srcdoc", "blob:https://idp.example.edu/1f2e", "data:text/html,x"]) {
      expect(allowedNavigation(new URL(ok))).toBe(true);
    }
    for (const no of ["file:///etc/passwd", "tauri://localhost/", "ipc://localhost/x", "zoommtg://x", "javascript:alert(1)"]) {
      expect(allowedNavigation(new URL(no))).toBe(false);
    }
  });

  it("each vault has its own sign-in store", () => {
    const a = dataStoreId("default");
    expect(a).toEqual(dataStoreId("default"));
    expect(a).not.toEqual(dataStoreId("other"));
    expect(a[6] >> 4).toBe(4);
    expect(a[8] >> 6).toBe(2);
    expect(partitionFor("default")).toMatch(/^persist:lms-login-[0-9a-f]{32}$/);
  });

  it("signs in once the site's page has a session cookie, filling the CSRF token from the page", async () => {
    const s = await serve(() => html('<html><head><meta name="csrf-token" content="tok%3D"></head></html>'));
    servers.push(s);
    const site = Site.forTest("canvas", s.base);
    const h = new FakeHost();
    setHost(h);
    setLoginTimingForTests(20, 60_000);
    const done = signIn(site, "Sign in to your school", "persist:lms-login-x");
    const id = await windowOpened(h);
    expect(h.ops[0]).toEqual({ op: "windowOpen", url: `${s.base}/login`, title: "Sign in to your school", partition: "persist:lms-login-x", width: 960, height: 780 });
    // Still on the login page: not yet.
    h.jar = [h.cookie("canvas_session", "sess", "127.0.0.1")];
    h.emit({ kind: "windowNavigated", window: id, url: `${s.base}/login/canvas` });
    await sleep(80);
    // Past it, with a session (and a cookie for another site, which is dropped).
    h.jar.push(h.cookie("tracker", "x", ".google.com"));
    h.emit({ kind: "windowNavigated", window: id, url: `${s.base}/?login_success=1` });
    const cred = await done;
    expect(cred).toEqual({ cookies: [{ name: "canvas_session", value: "sess" }], csrf: "tok%3D" });
    expect(h.ops.some((o) => o.op === "windowClose" && o.window === id)).toBe(true);
    expect(s.log.length).toBe(1);
    expect(s.log[0].cookie).toBe("canvas_session=sess");
  });

  it("a CSRF cookie is used as it is, without asking the site", async () => {
    const site = Site.forTest("canvas", "http://127.0.0.1:9");
    const h = new FakeHost();
    setHost(h);
    setLoginTimingForTests(20, 60_000);
    const done = signIn(site, "t", "p");
    const id = await windowOpened(h);
    h.jar = [h.cookie("_normandy_session", "n", "127.0.0.1"), h.cookie("_csrf_token", "abc%2Bdef", "127.0.0.1")];
    h.emit({ kind: "windowNavigated", window: id, url: "http://127.0.0.1:9/" });
    expect(await done).toEqual({ cookies: [{ name: "_normandy_session", value: "n" }, { name: "_csrf_token", value: "abc%2Bdef" }], csrf: "abc+def" });
  });

  it("closing the window cancels, and only one window opens at a time", async () => {
    const site = Site.forTest("canvas", "http://127.0.0.1:9");
    const h = new FakeHost();
    setHost(h);
    setLoginTimingForTests(20, 60_000);
    const first = signIn(site, "t", "p");
    const id = await windowOpened(h);
    await expect(signIn(site, "t", "p")).rejects.toThrow("A sign-in window is already open. Finish signing in there, or close it.");
    await sleep(10);
    expect(h.ops.some((o) => o.op === "windowFocus" && o.window === id)).toBe(true);
    h.open.delete(id);
    h.emit({ kind: "windowClosed", window: id });
    await expect(first).rejects.toThrow("cancelled");
    // Free again afterwards.
    const again = signIn(site, "t", "p");
    const id2 = await (async () => {
      for (let i = 0; i < 200; i++) {
        if (h.ops.filter((o) => o.op === "windowOpen").length === 2) return h.next - 1;
        await sleep(5);
      }
      throw new Error("no second window");
    })();
    h.emit({ kind: "quitting" });
    await expect(again).rejects.toThrow("cancelled");
    expect(h.ops.some((o) => o.op === "windowClose" && o.window === id2)).toBe(true);
  });

  it("gives up after the time limit", async () => {
    const site = Site.forTest("canvas", "http://127.0.0.1:9");
    const h = new FakeHost();
    setHost(h);
    setLoginTimingForTests(10, 60);
    const done = signIn(site, "t", "p");
    const id = await windowOpened(h);
    h.emit({ kind: "windowNavigated", window: id, url: "http://127.0.0.1:9/login" });
    await expect(done).rejects.toThrow("cancelled");
    expect(h.ops.some((o) => o.op === "windowClose" && o.window === id)).toBe(true);
  });

  it("autofills saved IU credentials once on idp.login.iu.edu", async () => {
    saveIuCredentials({ username: "jstudent", password: "secret-password", autoFill: true });
    const site = Site.forTest("canvas", "http://127.0.0.1:9");
    const h = new FakeHost();
    setHost(h);
    setLoginTimingForTests(15, 60_000);
    const done = signIn(site, "Sign in to Indiana University", "p");
    const id = await windowOpened(h);

    // Non-IU host should never trigger autofill.
    h.emit({ kind: "windowNavigated", window: id, url: "https://other.example.edu/login" });
    await sleep(40);
    expect(h.ops.filter((o) => o.op === "windowAutofill")).toHaveLength(0);

    // Navigating to IU Login triggers autofill exactly once even across polls and re-navigations.
    h.emit({ kind: "windowNavigated", window: id, url: "https://idp.login.iu.edu/idp/profile/SAML2/Redirect/SSO" });
    await sleep(60);
    h.emit({ kind: "windowNavigated", window: id, url: "https://idp.login.iu.edu/idp/profile/SAML2/Redirect/SSO?execution=e1s2" });
    await sleep(60);
    const fills = h.ops.filter((o): o is Extract<HostOp, { op: "windowAutofill" }> => o.op === "windowAutofill");
    expect(fills).toHaveLength(1);
    expect(fills[0]).toMatchObject({
      window: id,
      username: "jstudent",
      password: "secret-password",
      submit: true,
    });

    // Finish sign-in cleanly.
    h.jar = [h.cookie("_normandy_session", "iu-sess", "127.0.0.1"), h.cookie("_csrf_token", "tok", "127.0.0.1")];
    h.emit({ kind: "windowNavigated", window: id, url: "http://127.0.0.1:9/" });
    expect(await done).toEqual({
      cookies: [
        { name: "_normandy_session", value: "iu-sess" },
        { name: "_csrf_token", value: "tok" },
      ],
      csrf: "tok",
    });
    expect(isSignInWindowBusy()).toBe(false);
  });

  it("silent mode opens hidden and completes automatically when cookies appear without Duo", async () => {
    saveIuCredentials({ username: "jstudent", password: "secret-password", autoFill: true });
    const site = Site.forTest("canvas", "http://127.0.0.1:9");
    const h = new FakeHost();
    setHost(h);
    setLoginTimingForTests(15, 60_000, 120);

    const done = signIn(site, "Refresh Indiana University", "p", { show: false, timeoutMs: 5_000, useSavedIuCredentials: true });
    const id = await windowOpened(h);
    expect(h.ops[0]).toMatchObject({ op: "windowOpen", show: false });

    h.emit({ kind: "windowNavigated", window: id, url: "https://idp.login.iu.edu/idp/login" });
    await sleep(40);
    expect(h.ops.some((o) => o.op === "windowAutofill")).toBe(true);

    h.jar = [h.cookie("_normandy_session", "fresh", "127.0.0.1"), h.cookie("_csrf_token", "csrf1", "127.0.0.1")];
    h.emit({ kind: "windowNavigated", window: id, url: "http://127.0.0.1:9/" });

    expect(await done).toEqual({
      cookies: [
        { name: "_normandy_session", value: "fresh" },
        { name: "_csrf_token", value: "csrf1" },
      ],
      csrf: "csrf1",
    });
    expect(h.ops.some((o) => o.op === "windowClose" && o.window === id)).toBe(true);
    expect(isSignInWindowBusy()).toBe(false);
  });

  it("silent mode aborts with needsInteraction when stuck on a Duo host", async () => {
    const site = Site.forTest("canvas", "http://127.0.0.1:9");
    const h = new FakeHost();
    setHost(h);
    setLoginTimingForTests(15, 60_000, 60);

    const done = signIn(site, "Refresh Indiana University", "p", { show: false, timeoutMs: 5_000 });
    const id = await windowOpened(h);
    h.emit({ kind: "windowNavigated", window: id, url: "https://api-1234abcd.duosecurity.com/frame/v4/auth/prompt" });

    await expect(done).rejects.toThrow(NEEDS_INTERACTION);
    expect(h.ops.some((o) => o.op === "windowClose" && o.window === id)).toBe(true);
    expect(isSignInWindowBusy()).toBe(false);
  });
  describe("a hidden window shows itself only when the school waits for the person", () => {
    const FORM: SignInPage = { password: true, username: true, duo: false, frames: [] };
    const BLANK: SignInPage = { password: false, username: false, duo: false, frames: [] };
    const IU = "https://idp.login.iu.edu/idp/profile/SAML2/Redirect/SSO?execution=e1s1";
    const shows = (h: FakeHost) => h.ops.filter((o) => o.op === "windowShow").length;

    it("a saved IU login is filled in and sent out of sight, and the school gets longer than a still page to answer", async () => {
      saveIuCredentials({ username: "jstudent", password: "secret-password", autoFill: true });
      const site = Site.forTest("canvas", "http://127.0.0.1:9");
      const h = new FakeHost();
      setHost(h);
      // checks every 15 ms; a login form gets 40 ms, a still page 150 ms, a sent login 900 ms
      setLoginTimingForTests(15, 60_000, 60, 40, 150, 900);
      const reasons: string[] = [];
      const done = signIn(site, "Sign in to Indiana University", "p", { show: false, reveal: () => true, onReveal: (r) => reasons.push(r) });
      const id = await windowOpened(h);
      expect(h.ops[0]).toMatchObject({ op: "windowOpen", show: false });

      h.page = FORM;
      h.emit({ kind: "windowNavigated", window: id, url: IU });
      await sleep(60);
      expect(h.ops.filter((o) => o.op === "windowAutofill")).toHaveLength(1);
      // The school takes its time over the sent login: longer than a still page, and nothing is shown.
      h.page = BLANK;
      await sleep(400);
      expect(shows(h)).toBe(0);

      h.jar = [h.cookie("_normandy_session", "iu-sess", "127.0.0.1"), h.cookie("_csrf_token", "tok", "127.0.0.1")];
      h.emit({ kind: "windowNavigated", window: id, url: "http://127.0.0.1:9/" });
      expect((await done).csrf).toBe("tok");
      expect(shows(h)).toBe(0);
      expect(reasons).toEqual([]);
    });

    it("a saved IU login the school turns down shows the window, for the person to type the password", async () => {
      saveIuCredentials({ username: "jstudent", password: "old-password", autoFill: true });
      const site = Site.forTest("canvas", "http://127.0.0.1:9");
      const h = new FakeHost();
      setHost(h);
      setLoginTimingForTests(15, 60_000, 60, 40, 150, 900);
      const reasons: string[] = [];
      const done = signIn(site, "Sign in to Indiana University", "p", { show: false, reveal: () => true, onReveal: (r) => reasons.push(r) });
      const id = await windowOpened(h);

      h.page = FORM;
      h.emit({ kind: "windowNavigated", window: id, url: IU });
      await sleep(60);
      expect(h.ops.filter((o) => o.op === "windowAutofill")).toHaveLength(1);
      // The login form comes back: the saved password was wrong.
      h.emit({ kind: "windowNavigated", window: id, url: IU.replace("e1s1", "e1s2") });
      await sleep(80);
      expect(shows(h)).toBe(0);
      await expect.poll(() => shows(h), { timeout: 2_000 }).toBe(1);
      expect(reasons).toEqual(["password"]);
      // Filled in once only: the person types it now.
      expect(h.ops.filter((o) => o.op === "windowAutofill")).toHaveLength(1);

      h.jar = [h.cookie("_normandy_session", "iu-sess", "127.0.0.1"), h.cookie("_csrf_token", "tok", "127.0.0.1")];
      h.emit({ kind: "windowNavigated", window: id, url: "http://127.0.0.1:9/" });
      expect((await done).csrf).toBe("tok");
    });

    it("with no saved login, the school's login form is shown to the person straight away", async () => {
      const site = Site.forTest("canvas", "http://127.0.0.1:9");
      const h = new FakeHost();
      setHost(h);
      setLoginTimingForTests(15, 60_000, 60, 40, 600, 900);
      const reasons: string[] = [];
      const done = signIn(site, "Sign in to Indiana University", "p", { show: false, reveal: () => true, onReveal: (r) => reasons.push(r) });
      const id = await windowOpened(h);

      h.page = FORM;
      h.emit({ kind: "windowNavigated", window: id, url: IU });
      await expect.poll(() => shows(h), { timeout: 400 }).toBe(1);
      expect(reasons).toEqual(["password"]);
      expect(h.ops.some((o) => o.op === "windowAutofill")).toBe(false);
      h.emit({ kind: "windowClosed", window: id });
      await expect(done).rejects.toThrow("cancelled");
    });
  });
});
