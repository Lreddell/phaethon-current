import type { Cookie, Cookies, CookiesSetDetails, WebContents } from "electron";
import type { SignInPage } from "../shared/host.ts";

/**
 * Two things the sign-in window does for signing back in without the person:
 * saying what its page is asking for, and keeping the school's sign-in cookies
 * between runs of the app.
 */

/**
 * Runs in the sign-in page. Looks only at which boxes are shown: never reads
 * what is typed in them, and changes nothing.
 */
const INSPECT = `(() => {
  const shown = (el) => {
    if (!el || el.disabled) return false;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const any = (selector) => [...document.querySelectorAll(selector)].some(shown);
  return {
    password: any('input[type="password"]'),
    username: any('input[type="email"], input[autocomplete="username"], input[name="username"], input[name="j_username"], input[name="loginfmt"], input[name="identifier"], input#username'),
    duo: !!document.querySelector('#duo_iframe, #duo_form, iframe[src*="duosecurity.com"], iframe[src*="duofederal.com"], form[action*="duosecurity.com"]'),
  };
})()`;

const NOTHING: SignInPage = { password: false, username: false, duo: false, frames: [] };

/** What the window's page shows. A page that can't be read says nothing is asked. */
export async function inspectSignInPage(contents: WebContents): Promise<SignInPage> {
  if (contents.isDestroyed()) return NOTHING;
  const frames: string[] = [];
  try {
    for (const frame of contents.mainFrame.framesInSubtree) {
      if (frame === contents.mainFrame) continue;
      try {
        const host = new URL(frame.url).hostname.toLowerCase();
        if (host && !frames.includes(host)) frames.push(host);
      } catch {
        // about:blank and the like
      }
    }
  } catch {
    // The page is navigating; its frames are gone.
  }
  let seen: unknown;
  try {
    seen = await contents.executeJavaScript(INSPECT);
  } catch {
    seen = null;
  }
  const o = seen && typeof seen === "object" ? (seen as Record<string, unknown>) : {};
  return { password: o.password === true, username: o.username === true, duo: o.duo === true, frames };
}

/** How long a cookie the site meant for one browser session is kept on disk. */
export const KEEP_SESSION_COOKIES_S = 14 * 24 * 60 * 60;

/** The cookie as `cookies.set` takes it, expiring at `expires` (seconds). Null when it has no usable host. */
export function keptCookie(c: Cookie, expires: number): CookiesSetDetails | null {
  const host = (c.domain ?? "").replace(/^\.+/, "");
  if (!host) return null;
  const details: CookiesSetDetails = {
    url: `${c.secure ? "https" : "http"}://${host.includes(":") ? `[${host}]` : host}${c.path ?? "/"}`,
    name: c.name,
    value: c.value,
    path: c.path ?? "/",
    secure: c.secure ?? false,
    httpOnly: c.httpOnly ?? false,
    expirationDate: expires,
  };
  // A cookie for one host only has no Domain attribute; giving one would widen it to subdomains.
  if (c.hostOnly === false && c.domain) details.domain = c.domain;
  if (c.sameSite) details.sameSite = c.sameSite;
  return details;
}

/**
 * Chromium forgets cookies without an expiry when the app quits, which is how
 * a school's "you're signed in" cookie is usually set. A browser that reopens
 * its tabs keeps them; this does the same for the sign-in window, for at most
 * two weeks, so signing back in to a course site doesn't need the password
 * again after Phaethon restarts. They stay in this computer's sign-in store
 * for the vault, beside the cookies that already had an expiry, and the school
 * still ends the session on its side whenever it wants to.
 */
export async function keepSessionCookies(cookies: Pick<Cookies, "get" | "set" | "flushStore">, now = Date.now()): Promise<number> {
  const expires = Math.floor(now / 1000) + KEEP_SESSION_COOKIES_S;
  let kept = 0;
  for (const c of await cookies.get({})) {
    if (c.session !== true) continue;
    const details = keptCookie(c, expires);
    if (!details) continue;
    try {
      await cookies.set(details);
      kept++;
    } catch {
      // A cookie Chromium won't take back (an odd prefix or host) stays a session cookie.
    }
  }
  await cookies.flushStore().catch(() => {});
  return kept;
}
