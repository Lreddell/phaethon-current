import type { Cookie, CookiesSetDetails } from "electron";
import { describe, expect, it } from "vitest";
import { KEEP_SESSION_COOKIES_S, keepSessionCookies, keptCookie } from "../src/desktop/sign-in-session.ts";

const cookie = (c: Partial<Cookie> & { name: string }): Cookie => ({ value: "v", sameSite: "unspecified", ...c }) as Cookie;

describe("the sign-in window's cookies between runs of the app", () => {
  it("keeps a session cookie as it was set, only with an expiry", () => {
    expect(keptCookie(cookie({ name: "shib_idp_session", domain: "idp.login.iu.edu", hostOnly: true, path: "/idp", secure: true, httpOnly: true, session: true, sameSite: "no_restriction" }), 1000)).toEqual({
      url: "https://idp.login.iu.edu/idp",
      name: "shib_idp_session",
      value: "v",
      path: "/idp",
      secure: true,
      httpOnly: true,
      expirationDate: 1000,
      sameSite: "no_restriction",
    });
    // A cookie for a whole domain keeps its Domain; one for a single host never gains one.
    expect(keptCookie(cookie({ name: "sso", domain: ".iu.edu", hostOnly: false, session: true }), 5)).toMatchObject({ url: "http://iu.edu/", domain: ".iu.edu" });
    expect(keptCookie(cookie({ name: "__Host-x", domain: "canvas.iu.edu", hostOnly: true, secure: true, session: true }), 5)).not.toHaveProperty("domain");
    expect(keptCookie(cookie({ name: "odd", session: true }), 5)).toBeNull();
  });

  it("gives only session cookies two weeks, leaves dated ones alone, and writes the store", async () => {
    const set: CookiesSetDetails[] = [];
    let flushed = 0;
    const jar = [
      cookie({ name: "idp_session", domain: "idp.example.edu", hostOnly: true, secure: true, session: true }),
      cookie({ name: "duo_remember", domain: "api.duosecurity.com", hostOnly: true, secure: true, session: false, expirationDate: 99 }),
      cookie({ name: "refused", domain: "x.example.edu", hostOnly: true, session: true }),
    ];
    const kept = await keepSessionCookies(
      {
        get: async () => jar,
        set: async (d) => {
          if (d.name === "refused") throw new Error("no");
          set.push(d);
        },
        flushStore: async () => {
          flushed++;
        },
      },
      1_000_000,
    );
    expect(kept).toBe(1);
    expect(set).toEqual([expect.objectContaining({ name: "idp_session", expirationDate: 1000 + KEEP_SESSION_COOKIES_S })]);
    expect(flushed).toBe(1);
  });
});
