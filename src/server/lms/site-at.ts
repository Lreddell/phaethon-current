import { isTest } from "../env.ts";
import { Site, type Kind } from "./types.ts";

/**
 * The site at an address. Always `Site.create` (https only), except in the
 * app's own end-to-end tests, where a fake course site on this computer stands
 * in for a school's: `PHAETHON_TEST=1` with `PHAETHON_LMS_ALLOW_LOOPBACK=1`
 * lets a plain-http 127.0.0.1 address through.
 */
export function siteAt(kind: Kind, address: string): Site {
  if (isTest() && process.env.PHAETHON_LMS_ALLOW_LOOPBACK === "1") {
    try {
      const u = new URL(address.trim());
      if (u.protocol === "http:" && u.hostname === "127.0.0.1") return Site.forTest(kind, `${u.origin}/`);
    } catch {
      // Not a loopback address: the ordinary rules apply.
    }
  }
  return Site.create(kind, address);
}
