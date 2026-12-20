import { isTest } from "../env.ts";
import type { Origin } from "../lms/session.ts";
import { LmsError } from "../lms/types.ts";

/**
 * A school's degree audit site: its https origin. The sign-in kept for it only
 * ever goes back to this origin (`Session` checks `owns` on every request).
 */
export class DegreeSite implements Origin {
  private constructor(readonly base: URL) {}

  /** Only an https origin: no path, query, credentials or fragment survive. */
  static create(address: string): DegreeSite {
    const trimmed = address.trim();
    const raw = trimmed.includes("://") ? trimmed : `https://${trimmed}`;
    let u: URL;
    try {
      u = new URL(raw);
    } catch {
      throw LmsError.other("That isn’t a web address.");
    }
    if (u.protocol !== "https:" || !u.hostname || u.username !== "" || u.password !== "") {
      throw LmsError.other("Use the https address you see when you open your degree audit.");
    }
    return new DegreeSite(new URL(`${u.origin}/`));
  }

  /** A site on a local test server (plain http allowed). Tests only. */
  static forTest(base: string): DegreeSite {
    return new DegreeSite(new URL(`${new URL(base).origin}/`));
  }

  /** True when `u` is on this site's origin (scheme, host and port all match). */
  owns(u: URL): boolean {
    return u.origin === this.base.origin && u.origin !== "null";
  }

  /** The origin without its trailing `/`. */
  address(): string {
    return this.base.href.replace(/\/+$/, "");
  }

  join(path: string): URL {
    return new URL(path, this.base);
  }
}

/**
 * The site at an address. Always https, except in the app's own tests, where
 * a fake site on this computer stands in for a school's (the same switch the
 * course sites use: `PHAETHON_TEST=1` with `PHAETHON_LMS_ALLOW_LOOPBACK=1`).
 */
export function degreeSiteAt(address: string): DegreeSite {
  if (isTest() && process.env.PHAETHON_LMS_ALLOW_LOOPBACK === "1") {
    try {
      const u = new URL(address.trim());
      if (u.protocol === "http:" && u.hostname === "127.0.0.1") return DegreeSite.forTest(u.origin);
    } catch {
      // Not a loopback address: the ordinary rules apply.
    }
  }
  return DegreeSite.create(address);
}
