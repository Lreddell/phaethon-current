import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { call, channel, tempHome } from "../../../tests/harness.ts";
import { resetMemoryKeychain } from "../core/secrets.ts";
import { isSignInWindowBusy } from "../core/sign-in-window.ts";
import { ensureVault, vaultRoot } from "../core/vault.ts";
import { setHost } from "../host.ts";
import fs from "node:fs";
import path from "node:path";
import "./commands.ts";
import { setForbiddenRetryDelaysForTests } from "./adapters/canvas.ts";
import { DUO_GRACE_MS, setLoginTimingForTests, signIn } from "./login.ts";
import { isRenewing, MAX_RENEWALS_IN_WINDOW, renewSession, setRenewalTimingForTests, withSessionRenewal, yieldToPerson, type RenewalEvent } from "./renewal.ts";
import { connections, courses, disconnect, finishSignIn, importCourses, session, setSiteResolverForTests, SIGNED_OUT, storedCredential, type ImportEvent } from "./service.ts";
import { allowLoopbackForTests } from "./session.ts";
import { FakeBrowser } from "./testing/fake-browser.ts";
import { serveSso, type FakeSso } from "./testing/fake-sso.ts";
import { LmsError, Site } from "./types.ts";

const home = tempHome("phaethon-lms-renewal-");
ensureVault();
setSiteResolverForTests((c) => Site.forTest(c.kind, c.address));
setForbiddenRetryDelaysForTests([]);
allowLoopbackForTests(true);
// `lms_connect` takes a plain-http 127.0.0.1 address only in tests that say so.
const envBefore = { test: process.env.PHAETHON_TEST, loopback: process.env.PHAETHON_LMS_ALLOW_LOOPBACK };
process.env.PHAETHON_TEST = "1";
process.env.PHAETHON_LMS_ALLOW_LOOPBACK = "1";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const PASSWORD = { username: "jstudent", password: "correct horse" };

let sso: FakeSso;
let browser: FakeBrowser;
let id: string;

/** The first sign-in, by hand: the person types their password in the visible window. */
async function connect(): Promise<string> {
  const site = Site.forTest("canvas", sso.canvas.base);
  const done = signIn(site, "Sign in to your school", "p", { useSavedIuCredentials: false });
  const win = await browser.visible(/type="password"/);
  await browser.submit(win, PASSWORD);
  if (sso.duo) await browser.submit(await browser.visible(/duo_iframe/), { remember: "1" });
  return (await finishSignIn(site, await done, "Test School")).id;
}

const conn = () => connections().find((c) => c.id === id)!;
const posts = (to: string) => sso.idp.log.filter((r) => r.method === "POST" && r.target.startsWith(to)).length;

beforeEach(async () => {
  for (const p of [".phaethon", "courses"]) fs.rmSync(path.join(vaultRoot(), p), { recursive: true, force: true });
  ensureVault();
  resetMemoryKeychain();
  sso = await serveSso();
  browser = new FakeBrowser();
  setHost(browser);
  // check every 15 ms; Duo waits 80 ms, a login form 60 ms, a still page 400 ms; the hidden window gets 1.5 s
  setLoginTimingForTests(15, 60_000, 80, 60, 400);
  setRenewalTimingForTests(1_500);
  id = await connect();
});

afterEach(async () => {
  for (const w of [...browser.windows.keys()]) browser.close(w);
  await sleep(20);
  await sso.close();
  setLoginTimingForTests(1500, 30 * 60 * 1000, DUO_GRACE_MS);
  setRenewalTimingForTests();
});

afterAll(() => {
  for (const [k, v] of [["PHAETHON_TEST", envBefore.test], ["PHAETHON_LMS_ALLOW_LOOPBACK", envBefore.loopback]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  setSiteResolverForTests(null);
  home.cleanup();
});

describe("signing back in to a course site without the person", () => {
  it("says a sign-in is under way, so a caller that has to stop waiting can join it and let it finish", async () => {
    sso.expireCanvas();
    const stop = new AbortController();
    const first = renewSession(id, { signal: stop.signal });
    expect(isRenewing(id)).toBe(true);
    // What a live check does at its timeout: join first, then let go of its own wait.
    const background = renewSession(id);
    stop.abort();
    expect(await first).toBe("cancelled");
    expect(await background).toBe("renewed");
    expect(isRenewing(id)).toBe(false);
  });

  it("renews an ended session in a hidden window while the school still knows them, and sends the request again", async () => {
    const before = storedCredential(id)!;
    sso.expireCanvas();

    const list = await courses(id);

    expect(list.map((c) => c.name)).toEqual(["Algorithms"]);
    expect(browser.opened).toBe(2);
    expect(browser.ops.filter((o) => o.op === "windowOpen")[1]).toMatchObject({ show: false, partition: expect.stringMatching(/^persist:lms-login-/) });
    expect(browser.ops.some((o) => o.op === "windowShow")).toBe(false);
    expect(browser.windows.size).toBe(0);
    // The password was typed once, by the person, at the first sign-in; nothing was filled in since.
    expect(sso.passwords).toBe(1);
    expect(browser.ops.some((o) => o.op === "windowAutofill")).toBe(false);
    expect(sso.signIns).toBe(2);
    const after = storedCredential(id)!;
    expect(after.cookies.find((c) => c.name === "_normandy_session")!.value).not.toBe(before.cookies.find((c) => c.name === "_normandy_session")!.value);
    expect(after.csrf).toBeTruthy();
    expect(conn().signedIn).toBe(true);
    expect(isSignInWindowBusy()).toBe(false);
  });

  it("an import carries on through a session that ends partway", async () => {
    sso.expireCanvas();
    const events: ImportEvent[] = [];
    await importCourses(id, ["101"], [], (e) => events.push(e));
    expect(events.filter((e) => e.type === "error")).toEqual([]);
    expect(events.some((e) => e.type === "course" && e.course === "101")).toBe(true);
    expect(sso.signIns).toBe(2);
  });

  it("callers at the same time share one renewal", async () => {
    sso.expireCanvas();
    const results = await Promise.all([courses(id), courses(id), courses(id), renewSession(id), session(id).getJson("api/v1/users/self")]);
    expect(results[3]).toBe("renewed");
    expect((results[4] as { id: number }).id).toBe(42);
    expect(browser.opened).toBe(2);
    expect(sso.signIns).toBe(2);
  });

  it("gives up quietly when the school asks for the password, and doesn't try again for a while", async () => {
    sso.expireCanvas();
    sso.expireIdp();

    await expect(courses(id)).rejects.toThrow(SIGNED_OUT);

    expect(browser.opened).toBe(2);
    expect(browser.ops.some((o) => o.op === "windowShow")).toBe(false);
    expect(browser.windows.size).toBe(0);
    expect(sso.passwords).toBe(1);
    expect(conn().signedIn).toBe(false);
    // Asked again straight away: no second hidden window.
    await expect(courses(id)).rejects.toThrow(SIGNED_OUT);
    expect(await renewSession(id)).toBe("needsInteraction");
    expect(browser.opened).toBe(2);
  });

  it("shows the person the window when they are waiting and the school asks for the password", async () => {
    sso.expireCanvas();
    sso.expireIdp();
    const events = channel<RenewalEvent>();
    await call("lms_renewal_events", { onEvent: events });

    const asked = call<{ name: string }[]>("lms_courses", { connection: id });
    const win = await browser.visible(/type="password"/);
    expect(events.messages.map((e) => e.state)).toEqual(["signingIn", "needsYou"]);
    expect(events.messages[0]).toMatchObject({ connection: id, site: "Canvas" });
    // Shown, not filled in: only the person sends the form.
    expect(sso.passwords).toBe(1);
    await browser.submit(win, PASSWORD);

    expect((await asked).map((c) => c.name)).toEqual(["Algorithms"]);
    expect(events.messages.map((e) => e.state)).toEqual(["signingIn", "needsYou", "signedIn"]);
    expect(browser.opened).toBe(2);
    expect(browser.windows.size).toBe(0);
    expect(conn().signedIn).toBe(true);
  });

  it("after a background try that needed the person, a request they wait on still asks them", async () => {
    sso.expireCanvas();
    sso.expireIdp();
    expect(await renewSession(id)).toBe("needsInteraction");

    const asked = renewSession(id, { interactive: true });
    await browser.submit(await browser.visible(/type="password"/), PASSWORD);
    expect(await asked).toBe("renewed");
  });

  it("a window the person closes isn't shown again unasked", async () => {
    sso.expireCanvas();
    sso.expireIdp();
    const asked = renewSession(id, { interactive: true });
    browser.close(await browser.visible(/type="password"/));
    expect(await asked).toBe("cancelled");
    expect(conn().signedIn).toBe(false);

    expect(await renewSession(id, { interactive: true })).toBe("cancelled");
    expect(browser.opened).toBe(2);
  });

  it("never approves Duo: a prompt ends a background renewal, and a remembered device passes by itself", async () => {
    await sso.close();
    sso = await serveSso();
    sso.duo = true;
    browser = new FakeBrowser();
    setHost(browser);
    id = await connect();
    expect(posts("/duo/approve")).toBe(1);

    // The device is remembered: no prompt, no window.
    sso.expireCanvas();
    expect(await renewSession(id)).toBe("renewed");
    expect(browser.ops.some((o) => o.op === "windowShow")).toBe(false);

    // The school forgets the device but still knows the person: Duo asks again.
    sso.expireCanvas();
    const idpSession = browser.jar.find((c) => c.name === "idp_session")!;
    browser.jar = browser.jar.filter((c) => c.name !== "duo_remember");
    expect(await renewSession(id)).toBe("needsInteraction");
    expect(posts("/duo/approve")).toBe(1);
    expect(browser.jar).toContainEqual(idpSession);
    expect(browser.windows.size).toBe(0);

    // The person, waiting, is shown the prompt and approves it themselves.
    const asked = renewSession(id, { interactive: true });
    await browser.submit(await browser.visible(/duo_iframe/), { remember: "1" });
    expect(await asked).toBe("renewed");
    expect(posts("/duo/approve")).toBe(2);
  });

  it("a page that sits still (consent) needs the person", async () => {
    sso.expireCanvas();
    sso.consent = true;
    expect(await renewSession(id)).toBe("needsInteraction");
    expect(browser.windows.size).toBe(0);

    const asked = renewSession(id, { interactive: true });
    await browser.follow(await browser.visible(/Before you continue/), "continue");
    expect(await asked).toBe("renewed");
  });

  it("a school that never answers ends at the time limit", async () => {
    sso.expireCanvas();
    sso.hang = true;
    setRenewalTimingForTests(300);
    const started = Date.now();
    expect(await renewSession(id)).toBe("needsInteraction");
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(browser.windows.size).toBe(0);
    expect(isSignInWindowBusy()).toBe(false);
  });

  it("stops when the caller cancels, closes the window, and holds nothing against the next try", async () => {
    sso.expireCanvas();
    sso.hang = true;
    const stop = new AbortController();
    const waiting = renewSession(id, { signal: stop.signal });
    await sleep(60);
    expect(browser.windows.size).toBe(1);
    stop.abort();
    expect(await waiting).toBe("cancelled");
    await sleep(40);
    expect(browser.windows.size).toBe(0);
    expect(isSignInWindowBusy()).toBe(false);
    expect(conn().signedIn).toBe(true);

    sso.hang = false;
    expect(await renewSession(id)).toBe("renewed");
  });

  it("one caller cancelling leaves the renewal to the others; a request's own signal stops its wait", async () => {
    sso.expireCanvas();
    const stop = new AbortController();
    const a = renewSession(id, { signal: stop.signal });
    const b = renewSession(id);
    stop.abort();
    expect(await a).toBe("cancelled");
    expect(await b).toBe("renewed");

    sso.expireCanvas();
    sso.hang = true;
    const cancel = new AbortController();
    const request = session(id).withSignal(cancel.signal).getJson("api/v1/users/self");
    await sleep(60);
    cancel.abort();
    await expect(request).rejects.toThrow();
    await sleep(40);
    expect(browser.windows.size).toBe(0);
  });

  it("never loops on a site that signs every new session out", async () => {
    sso.alwaysSignedOut = true;
    for (let n = 0; n < 4; n++) await expect(courses(id)).rejects.toThrow(SIGNED_OUT);
    await expect(withSessionRenewal(id, () => courses(id))).rejects.toThrow(SIGNED_OUT);
    expect(await renewSession(id)).toBe("failed");
    expect(browser.opened - 1).toBe(MAX_RENEWALS_IN_WINDOW);
  });

  it("leaves a site the person signed out of alone", async () => {
    disconnect(id);
    sso.expireCanvas();
    await expect(courses(id)).rejects.toThrow(SIGNED_OUT);
    await expect(call("lms_courses", { connection: id })).rejects.toThrow(/signed ?out/i);
    expect(await renewSession(id, { interactive: true })).toBe("unavailable");
    expect(browser.opened).toBe(1);
  });

  it("doesn't keep a session the school gave to another account", async () => {
    const before = storedCredential(id);
    sso.expireCanvas();
    sso.userId = 99;
    expect(await renewSession(id)).toBe("failed");
    expect(storedCredential(id)).toEqual(before);
    expect(conn().signedIn).toBe(false);
  });

  it("leaves the window alone while the person is signing in somewhere themselves", async () => {
    sso.expireCanvas();
    sso.expireIdp();
    const other = signIn(Site.forTest("canvas", sso.canvas.base), "Sign in to your school", "p", { useSavedIuCredentials: false });
    await sleep(30);
    expect(await renewSession(id)).toBe("unavailable");
    expect(browser.opened).toBe(2);
    for (const w of [...browser.windows.keys()]) browser.close(w);
    await expect(other).rejects.toThrow("cancelled");
  });

  it("a hidden renewal gives the window up when the person signs in by hand", async () => {
    sso.expireCanvas();
    sso.hang = true;
    const hidden = renewSession(id);
    await sleep(60);
    expect(isSignInWindowBusy()).toBe(true);
    await yieldToPerson();
    expect(await hidden).toBe("cancelled");
    expect(isSignInWindowBusy()).toBe(false);
    // Nothing is held against the connection: the next try runs.
    sso.hang = false;
    expect(await renewSession(id)).toBe("renewed");
  });

  it("connecting from the app signs in out of sight, and shows the window only when the school asks for the password", async () => {
    // The school still knows the browser: signed in without a window coming up.
    sso.expireCanvas();
    const quiet = channel<{ state: string; reason: string }>();
    const again = await call<{ id: string; signedIn: boolean }>("lms_connect", { kind: "canvas", address: sso.canvas.base, onEvent: quiet });
    expect(again).toMatchObject({ id, signedIn: true });
    expect(browser.ops.filter((o) => o.op === "windowOpen").at(-1)).toMatchObject({ show: false });
    expect(browser.ops.some((o) => o.op === "windowShow")).toBe(false);
    expect(quiet.messages).toEqual([]);

    // Signed out at the school too: the window comes up for the password, and the app hears so.
    sso.expireCanvas();
    sso.expireIdp();
    const told = channel<{ state: string; reason: string }>();
    const asked = call<{ id: string }>("lms_connect", { kind: "canvas", address: sso.canvas.base, onEvent: told });
    await browser.submit(await browser.visible(/type="password"/), PASSWORD);
    expect((await asked).id).toBe(id);
    expect(told.messages).toEqual([{ state: "needsYou", reason: "password" }]);
    expect(browser.ops.filter((o) => o.op === "windowShow")).toHaveLength(1);
    expect(isSignInWindowBusy()).toBe(false);
  });

  it("cancelling a sign-in from the app closes its window, shown or not", async () => {
    sso.expireCanvas();
    sso.hang = true;
    const hidden = call("lms_connect", { kind: "canvas", address: sso.canvas.base });
    await sleep(60);
    expect(isSignInWindowBusy()).toBe(true);
    await call("lms_connect_cancel", {});
    await expect(hidden).rejects.toThrow("cancelled");
    expect(browser.windows.size).toBe(0);
    expect(isSignInWindowBusy()).toBe(false);
    expect(browser.ops.some((o) => o.op === "windowShow")).toBe(false);
  });

  it("withSessionRenewal also covers a sign-out an adapter notices by itself", async () => {
    sso.expireCanvas();
    let runs = 0;
    const out = await withSessionRenewal(id, async () => {
      if (runs++ === 0) throw LmsError.signedOut();
      return (await courses(id)).length;
    });
    expect(out).toBe(1);
    expect(runs).toBe(2);
    expect(sso.signIns).toBe(2);
  });
});
