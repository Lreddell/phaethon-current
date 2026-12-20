import { afterEach, describe, expect, it } from "vitest";
import { Session } from "../lms/session.ts";
import { allowLoopbackForTests } from "../lms/session.ts";
import { serve, type FakeSite, type Reply } from "../lms/testing/fake-site.ts";
import { isLmsError } from "../lms/types.ts";
import { DegreeSite, degreeSiteAt } from "./site.ts";
import { call, door, loginResult, parseAnswer, probe, read } from "./stellic.ts";
import { serveStellic } from "./testing/fake-stellic.ts";

allowLoopbackForTests(true);

const servers: FakeSite[] = [];
async function site(route: (target: string) => Reply): Promise<{ fake: FakeSite; at: DegreeSite }> {
  const fake = await serve((t) => route(t));
  servers.push(fake);
  return { fake, at: DegreeSite.forTest(fake.base) };
}
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
});

const CREDENTIAL = { cookies: [{ name: "sessionid", value: "s1" }, { name: "csrftoken", value: "t1" }], csrf: "t1" };
const kind = async (p: Promise<unknown>) => p.then(() => "ok", (e) => (isLmsError(e) ? e.kind : `other: ${String(e)}`));

describe("a degree audit's address", () => {
  it("is an https origin and nothing more", () => {
    expect(DegreeSite.create("stellic.iu.edu/app/home?x=1#y").address()).toBe("https://stellic.iu.edu");
    expect(DegreeSite.create(" https://columbia.stellic.com/ ").address()).toBe("https://columbia.stellic.com");
    for (const bad of ["http://stellic.iu.edu", "https://user:pw@stellic.iu.edu", "ftp://stellic.iu.edu", "not a url"]) expect(() => DegreeSite.create(bad)).toThrow();
    // Plain http on this computer is for the app's own tests, and only with both switches.
    expect(() => degreeSiteAt("http://127.0.0.1:9")).toThrow();
    const site = DegreeSite.create("stellic.iu.edu");
    expect(site.owns(new URL("https://stellic.iu.edu/planner/getinitdata/"))).toBe(true);
    for (const elsewhere of ["https://stellic.iu.edu.evil.test/", "http://stellic.iu.edu/", "https://stellic.iu.edu:8443/", "https://idp.login.iu.edu/"]) expect(site.owns(new URL(elsewhere))).toBe(false);
  });
});

describe("telling Stellic from another site", () => {
  it("knows it by the school API's refusal, or by its logo", async () => {
    const byHealth = await site((t) => (t === "/partnerapi/v1/health/" ? { status: 403, ctype: "application/json", body: '{"detail":"Contact your Stellic representative."}' } : { status: 404, ctype: "text/html", body: "" }));
    await expect(probe(byHealth.at)).resolves.toBeUndefined();
    const byLogo = await site((t) => (t === "/static/images/stellic_logo_navbar.png" ? { status: 200, ctype: "image/png", body: "png" } : { status: 404, ctype: "text/html", body: "" }));
    await expect(probe(byLogo.at)).resolves.toBeUndefined();
    // Signed out and with nothing of the person's.
    for (const r of [...byHealth.fake.log, ...byLogo.fake.log]) {
      expect(r.method).toBe("GET");
      expect(r.cookie).toBeUndefined();
    }
  });

  it("says what is wrong with an address that isn't one", async () => {
    const canvas = await site(() => ({ status: 200, ctype: "text/html", body: "<title>Canvas</title>" }));
    await expect(probe(canvas.at)).rejects.toThrow(/doesn’t look like a Stellic site/);
    const down = await site(() => ({ status: 503, ctype: "text/html", body: "down" }));
    await expect(probe(down.at)).rejects.toThrow(/is having trouble right now/);
    const gone = await site(() => ({ status: 200, ctype: "text/html", body: "" }));
    await gone.fake.close();
    await expect(probe(gone.at)).rejects.toThrow(/Couldn’t reach 127\.0\.0\.1/);
  });
});

describe("the moment the sign-in window is signed in", () => {
  const base = new URL("https://stellic.iu.edu/");
  const cookies = [{ name: "sessionid", value: "s" }, { name: "csrftoken", value: "t" }];
  const at = (url: string, c = cookies) => loginResult(base, { url: new URL(url), cookies: c } as never);

  it("may be any page of the site itself that holds cookies of its, whatever they are called", () => {
    expect(at("https://stellic.iu.edu/app/home")).toEqual({ cookies, csrf: "t" });
    expect(at("https://stellic.iu.edu/")).not.toBeNull();
    expect(at("https://stellic.iu.edu/app/home", [{ name: "_shibsession_1", value: "s" }])).toEqual({ cookies: [{ name: "_shibsession_1", value: "s" }], csrf: null });
    expect(at("https://idp.login.iu.edu/idp/profile/SAML2/Redirect/SSO")).toBeNull();
    expect(at("https://stellic.iu.edu.evil.test/app/home")).toBeNull();
    expect(at("https://stellic.iu.edu/app/home", [])).toBeNull();
  });

  it("is when the site answers that session, asked once per change and then only every few seconds", async () => {
    const stellic = await serveStellic();
    try {
      const at = DegreeSite.forTest(stellic.site.base);
      const stranger = { cookies: [{ name: "sessionid", value: "nobody" }, { name: "csrftoken", value: "x" }], csrf: "x" };
      const d = door(at);
      expect(await d.confirm!(stranger)).toBeNull();
      expect(await d.confirm!(stranger)).toBeNull();
      expect(stellic.site.log.filter((r) => r.method === "POST")).toHaveLength(1);
      // Cookies of other names are a change: the site is asked again.
      expect(await d.confirm!({ cookies: [...stranger.cookies, { name: "extra", value: "1" }], csrf: "x" })).toBeNull();
      expect(stellic.site.log.filter((r) => r.method === "POST")).toHaveLength(2);
      expect(stellic.calls).toEqual([]);
    } finally {
      await stellic.close();
    }
  });
});

describe("Stellic's answers", () => {
  it("are JSON after the guard line", () => {
    expect(parseAnswer(`)]}',\n{"success": true, "a": 1}`)).toEqual({ success: true, a: 1 });
    expect(parseAnswer(`{"a": 1}`)).toEqual({ a: 1 });
  });

  it("tell a session that ended from a refusal from something else", async () => {
    expect(await kind(Promise.resolve().then(() => parseAnswer("<!doctype html><title>Sign in</title>")))).toBe("signedOut");
    expect(await kind(Promise.resolve().then(() => parseAnswer(`)]}',\n{"success": false, "message": {"code": 403, "text": "Permission Denied."}}`)))).toBe("forbidden");
    expect(await kind(Promise.resolve().then(() => parseAnswer(`)]}',\n{"success": false, "message": "Plan not found"}`)))).toBe("other");
    expect(await kind(Promise.resolve().then(() => parseAnswer(`)]}',\n[1, 2]`)))).toBe("other");
  });

  it("are asked for the way the page asks, and only of the site", async () => {
    const s = await site(() => ({ status: 200, ctype: "application/json", body: `)]}',\n{"success": true}` }));
    await call(new Session(s.at, CREDENTIAL), "planner/getstudentprofile", { form: { student_username: "a b&c" } });
    await call(new Session(s.at, CREDENTIAL), "planner/getauditinfo", { json: { mainaudit: true } });
    const [form, json] = s.fake.log;
    expect(form).toMatchObject({ method: "POST", target: "/planner/getstudentprofile/", cookie: "sessionid=s1; csrftoken=t1", body: "student_username=a+b%26c" });
    expect(form!.headers).toMatchObject({ "x-csrftoken": "t1", "x-requested-with": "XMLHttpRequest", "content-type": "application/x-www-form-urlencoded", origin: s.fake.base, referer: `${s.fake.base}/app/home` });
    expect(json!.body).toBe('{"mainaudit":true}');
    expect(form!.headers.authorization).toBeUndefined();
  });

  it("read as signed out when the site sends the school's sign-in or turns the token away", async () => {
    const redirected = await site(() => ({ status: 302, ctype: "text/html", headers: { location: "https://idp.example.edu/login" }, body: "" }));
    expect(await kind(read(new Session(redirected.at, CREDENTIAL)))).toBe("signedOut");
    // The redirect isn't followed: the session never leaves for the school's page.
    expect(redirected.fake.log.length).toBe(1);
    const csrf = await site(() => ({ status: 403, ctype: "text/html", body: "<h1>403 Forbidden</h1>" }));
    expect(await kind(read(new Session(csrf.at, CREDENTIAL)))).toBe("signedOut");
    const page = await site(() => ({ status: 200, ctype: "text/html", body: "<html>Sign in</html>" }));
    expect(await kind(read(new Session(page.at, CREDENTIAL)))).toBe("signedOut");
  });
});
