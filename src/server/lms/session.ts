import net from "node:net";
import { log } from "../log.ts";
import { HttpError, lookupAll, request, type HttpResponse } from "./http.ts";
import { Cancelled, isLmsError, LmsError, type Credential, type Site } from "./types.ts";

/**
 * A signed-in site: the only way adapters talk to the network. The credential
 * only ever goes to the site's own origin; redirects are followed by hand and
 * the cookie is dropped on any hop off the origin. Links out of a course are
 * fetched without it, and only to public addresses.
 *
 * A session can be given a way to sign back in (`withRenewal`). Then a request
 * the site answers as signed out is sent once more with the new sign-in, so an
 * import or a lookup carries on instead of stopping. See `renewal.ts`.
 */

/**
 * Signs back in after the site refused `stale`: resolves with the new
 * credential, or null when that needs the person. Must not throw.
 */
export type Renewer = (stale: Credential, signal?: AbortSignal) => Promise<Credential | null>;

/** A session signs back in at most this many times, so a site that keeps refusing can't loop it. */
export const MAX_RENEWALS = 2;

/** What a session and its `withSignal` copies have in common. */
type Shared = { credential: Credential; renew?: Renewer; renewals: number; renewing?: Promise<boolean> };

/** Largest single download (a file from the site or a linked textbook). */
// Course archives can exceed 300 MiB. Downloads stream to disk; document
// extraction keeps its own, smaller limits on bytes read into memory.
export const MAX_DOWNLOAD = 512 * 1024 * 1024;

/** Largest answer to a POST that is read into memory (a whole degree audit is under a megabyte). */
const MAX_ANSWER = 64 * 1024 * 1024;

const testing = { loopback: false };

/**
 * Tests only: a plain-http loopback server stands in for an https storage host
 * and for the public internet. Never set outside tests.
 */
export function allowLoopbackForTests(on: boolean): void {
  testing.loopback = on;
}

function isLoopbackHost(u: URL): boolean {
  return u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "[::1]";
}

/** What a session needs of a site: where it is, and which addresses are its own. */
export interface Origin {
  readonly base: URL;
  owns(u: URL): boolean;
}

/** How one POST goes out: `headers` are built from the sign-in in use, so a request sent again after signing back in carries the new one. */
export type PostInit = {
  body: string;
  contentType: string;
  headers?: (credential: Credential) => Record<string, string>;
  /** The site answers 403 where another would say signed out (a token that went with the old session). */
  forbiddenIsSignedOut?: boolean;
};

export class Session<S extends Origin = Site> {
  private shared: Shared;

  constructor(
    readonly site: S,
    credential: Credential,
    /** Aborts every request this session makes (an import's cancel). */
    readonly signal?: AbortSignal,
  ) {
    this.shared = { credential, renewals: 0 };
  }

  /** The sign-in in use now: the one given, or the latest one renewed. */
  getCredential(): Credential {
    return this.shared.credential;
  }

  /** A copy of this session whose requests also stop on `signal`. It shares the sign-in, renewed or not. */
  withSignal(signal: AbortSignal | undefined): Session<S> {
    const copy = new Session<S>(this.site, this.shared.credential, signal);
    copy.shared = this.shared;
    return copy;
  }

  /** This session, signing back in with `renew` when the site says it is signed out. */
  withRenewal(renew: Renewer): Session<S> {
    this.shared.renew = renew;
    return this;
  }

  /**
   * Runs a request; if the site answers that `used` is signed out, signs back
   * in (once for all the requests waiting on it) and runs the request again,
   * once. Without a renewer, or when signing back in needs the person, the
   * signed-out error stands.
   */
  private async renewing<T>(run: () => Promise<T>): Promise<T> {
    const used = this.shared.credential;
    try {
      return await run();
    } catch (e) {
      if (!isLmsError(e, "signedOut") || !(await this.renewed(used))) throw e;
      return run();
    }
  }

  private async renewed(used: Credential): Promise<boolean> {
    const shared = this.shared;
    // Another request already signed back in while this one was on its way.
    if (shared.credential !== used) return true;
    if (shared.renewing) return this.waitFor(shared.renewing);
    const renew = shared.renew;
    if (!renew || shared.renewals >= MAX_RENEWALS || this.signal?.aborted) return false;
    shared.renewals++;
    const renewing = (async () => {
      let next: Credential | null;
      try {
        next = await renew(used, this.signal);
      } catch {
        next = null;
      }
      if (next === null || next === used) return false;
      shared.credential = next;
      return true;
    })().finally(() => {
      if (shared.renewing === renewing) shared.renewing = undefined;
    });
    shared.renewing = renewing;
    return this.waitFor(renewing);
  }

  /** `p`, or `Cancelled` as soon as this session's signal fires. */
  private waitFor(p: Promise<boolean>): Promise<boolean> {
    const signal = this.signal;
    if (!signal) return p;
    if (signal.aborted) return Promise.reject(new Cancelled());
    return new Promise<boolean>((resolve, reject) => {
      const onAbort = () => reject(new Cancelled());
      signal.addEventListener("abort", onAbort, { once: true });
      p.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
    });
  }

  private cookieHeader(): string {
    return this.shared.credential.cookies.map((c) => `${c.name}=${c.value}`).join("; ");
  }

  private async send(url: URL, init: Parameters<typeof request>[1]): Promise<HttpResponse> {
    try {
      return await request(url, { ...init, signal: this.signal });
    } catch (e) {
      if (e instanceof Cancelled) throw e;
      if (e instanceof HttpError) throw LmsError.network(e.message);
      throw LmsError.network((e as Error).message);
    }
  }

  /**
   * POST a JSON body to a path on the site with the session (Moodle's read-only
   * AJAX service). Never follows redirects: any 3xx or 401 means signed out.
   */
  async postJson<T = unknown>(pathAndQuery: string, body: unknown, csrfHeader?: string): Promise<T> {
    const headers = (c: Credential): Record<string, string> => (csrfHeader && c.csrf ? { [csrfHeader.toLowerCase()]: c.csrf } : {});
    return parseJson<T>(await this.post(pathAndQuery, { body: JSON.stringify(body), contentType: "application/json", headers }));
  }

  /**
   * POST a body to a path on the site with the session and give back the
   * answer's text, for a site whose own pages read through POSTs. Never
   * follows redirects: any 3xx or 401 means signed out.
   */
  post(pathAndQuery: string, init: PostInit): Promise<string> {
    return this.renewing(() => this.postOnce(pathAndQuery, init));
  }

  private async postOnce(pathAndQuery: string, init: PostInit): Promise<string> {
    const url = this.joinPath(pathAndQuery);
    if (!this.site.owns(url)) throw LmsError.other("Refused to send your sign-in to another site.");
    const headers: Record<string, string> = { ...(init.headers?.(this.shared.credential) ?? {}), cookie: this.cookieHeader(), "content-type": init.contentType };
    const res = await this.send(url, { method: "POST", headers, body: init.body });
    const s = res.status;
    if (s < 200 || s > 299) {
      res.discard();
      log.debug("[lms] post refused", { path: url.pathname, status: s });
      if ((s >= 300 && s <= 399) || s === 401 || (s === 403 && init.forbiddenIsSignedOut)) throw LmsError.signedOut();
      throw statusError(s);
    }
    return res.text(MAX_ANSWER);
  }

  /**
   * GET `url` with the credential. Refuses any address off the site's origin;
   * follows up to 5 redirects, dropping the credential the moment one leaves
   * the origin. 401 → SignedOut, 403 → Forbidden, 404 → NotFound.
   */
  get(url: URL): Promise<HttpResponse> {
    return this.renewing(() => this.getWith(url, null, null));
  }

  /** A conditional GET; a 304 comes back as is when a validator was sent to the course site. */
  getConditional(url: URL, etag: string | null, modified: string | null): Promise<HttpResponse> {
    return this.renewing(() => this.getWith(url, etag, modified));
  }

  private async getWith(url: URL, etag: string | null, modified: string | null): Promise<HttpResponse> {
    if (!this.site.owns(url)) throw LmsError.other(`Refused to send your sign-in to ${url.hostname || "another site"}`);
    let at = url;
    for (let hop = 0; hop < 6; hop++) {
      const headers: Record<string, string> = {};
      const ownSite = this.site.owns(at);
      if (ownSite) {
        headers.cookie = this.cookieHeader();
        if (etag !== null) headers["if-none-match"] = etag;
        if (modified !== null) headers["if-modified-since"] = modified;
      }
      const lookup = ownSite ? undefined : await publicLookup(at);
      const res = await this.send(at, { headers, lookup });
      const s = res.status;
      if (s === 304 && ownSite && (etag !== null || modified !== null)) return res;
      if (s >= 300 && s <= 399) {
        res.discard();
        const loc = res.header("location");
        let next: URL | null = null;
        if (loc !== undefined) {
          try {
            next = new URL(loc, at);
          } catch {
            next = null;
          }
        }
        if (!next) throw LmsError.other("The site sent a redirect without an address.");
        const loopback = testing.loopback && isLoopbackHost(next);
        if (next.username || next.password || (!this.site.owns(next) && next.protocol !== "https:" && !loopback)) {
          throw LmsError.other("The site redirected to an insecure address.");
        }
        at = next;
        continue;
      }
      if (s >= 200 && s <= 299) return res;
      if (s === 403) {
        const remaining = res.header("x-rate-limit-remaining");
        let body = "";
        try {
          body = (await res.bytes(4096)).toString("utf8");
        } catch {
          body = "";
        }
        const e = LmsError.forbidden();
        e.rateLimited = /rate limit exceeded/i.test(body) || (remaining !== undefined && Number(remaining.trim()) <= 0);
        throw e;
      }
      res.discard();
      if (s === 401) throw LmsError.signedOut();
      throw statusError(s);
    }
    throw LmsError.other("Too many redirects.");
  }

  /** `base.join(path)`; a path that can't be joined is an Other error. */
  joinPath(pathAndQuery: string): URL {
    try {
      return new URL(pathAndQuery, this.site.base);
    } catch (e) {
      throw LmsError.other((e as Error).message);
    }
  }

  /** GET a path on the site and parse JSON. A sign-in page (text/html) instead of JSON means signed out. */
  getJson<T = unknown>(pathAndQuery: string): Promise<T> {
    return this.renewing(async () => {
      const res = await this.get(this.joinPath(pathAndQuery));
      if ((res.header("content-type") ?? "").startsWith("text/html")) {
        res.discard();
        throw LmsError.signedOut();
      }
      return parseJson<T>(await res.text());
    });
  }

  /** A link out of the course, fetched without the credential. See `fetchExternal`. */
  fetchExternal(url: URL): Promise<HttpResponse> {
    return fetchExternal(url, this.signal);
  }
}

function statusError(s: number): LmsError {
  if (s === 403) return LmsError.forbidden();
  if (s === 404) return LmsError.notFound();
  return LmsError.other(`Your course site answered with an error (${s}).`);
}

export function parseJson<T>(text: string): T {
  try {
    return JSON.parse(text) as T;
  } catch (e) {
    throw LmsError.other(`Your course site sent something unexpected: ${(e as Error).message}`);
  }
}

// Pins the connection to the host's checked public address.
async function publicLookup(url: URL): Promise<net.LookupFunction | undefined> {
  if (testing.loopback && isLoopbackHost(url)) return undefined;
  const pinned = await publicAddress(url);
  if (!pinned) throw LmsError.other("Not downloaded: the link points at this computer or its local network.");
  return ((_host: string, options: { all?: boolean }, cb: (...args: unknown[]) => void) => {
    if (options?.all) cb(null, [pinned]);
    else cb(null, pinned.address, pinned.family);
  }) as unknown as net.LookupFunction;
}

/**
 * GET a link out of the course (a publisher's PDF, an open textbook) without
 * any credential. https and http only, and only to the public internet: every
 * hop's host is resolved, every address checked, and the connection made to a
 * checked address (so a second DNS answer can't point it somewhere local).
 */
export async function fetchExternal(url: URL, signal?: AbortSignal): Promise<HttpResponse> {
  let at = url;
  for (let hop = 0; hop < 6; hop++) {
    if ((at.protocol !== "https:" && at.protocol !== "http:") || at.username || at.password) throw LmsError.other("Not a web link.");
    const lookup = await publicLookup(at);
    let res: HttpResponse;
    try {
      res = await request(at, { signal, lookup });
    } catch (e) {
      if (e instanceof Cancelled) throw e;
      throw LmsError.network((e as Error).message);
    }
    const s = res.status;
    if (s >= 300 && s <= 399) {
      res.discard();
      const loc = res.header("location");
      let next: URL | null = null;
      if (loc !== undefined) {
        try {
          next = new URL(loc, at);
        } catch {
          next = null;
        }
      }
      if (!next) throw LmsError.other("The link redirected without an address.");
      at = next;
      continue;
    }
    if (s < 200 || s > 299) {
      res.discard();
      throw LmsError.other(`The link answered with an error (${s}).`);
    }
    return res;
  }
  throw LmsError.other("The link redirected too many times.");
}

/** The first address `url`'s host resolves to, when every one of them is public; else null. */
async function publicAddress(url: URL): Promise<{ address: string; family: number } | null> {
  const host = url.hostname.replace(/^\[/, "").replace(/\]$/, "");
  if (!host) return null;
  if (net.isIP(host)) return isPublic(host) ? { address: host, family: net.isIP(host) } : null;
  try {
    const addrs = await lookupAll(host);
    if (addrs.length === 0 || !addrs.every((a) => isPublic(a.address))) return null;
    return { address: addrs[0].address, family: addrs[0].family };
  } catch {
    return null;
  }
}

/**
 * Not loopback, private, link-local, shared (CGNAT), unspecified, multicast,
 * broadcast or documentation space, for IPv4, IPv6 and IPv4 inside IPv6.
 */
export function isPublic(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const o = ip.split(".").map(Number);
    const [a, b, c] = o;
    return !(
      a === 127 ||
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      a === 0 ||
      a >= 224 ||
      (a === 192 && b === 0 && c === 2) ||
      (a === 198 && b === 51 && c === 100) ||
      (a === 203 && b === 0 && c === 113) ||
      (a === 100 && b >= 64 && b < 128)
    );
  }
  if (net.isIPv6(ip)) {
    const seg = ipv6Segments(ip);
    if (!seg) return false;
    // IPv4-mapped (::ffff:a.b.c.d)
    if (seg.slice(0, 5).every((s) => s === 0) && seg[5] === 0xffff) {
      return isPublic(`${seg[6] >> 8}.${seg[6] & 255}.${seg[7] >> 8}.${seg[7] & 255}`);
    }
    const loopback = seg.slice(0, 7).every((s) => s === 0) && seg[7] === 1;
    const unspecified = seg.every((s) => s === 0);
    const first = seg[0];
    return !(loopback || unspecified || (first & 0xff00) === 0xff00 || (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80);
  }
  return false;
}

function ipv6Segments(ip: string): number[] | null {
  let s = ip.split("%")[0];
  // A trailing dotted IPv4 part becomes two segments.
  const v4 = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (v4) {
    const o = v4[1].split(".").map(Number);
    s = s.slice(0, -v4[1].length) + `${((o[0] << 8) | o[1]).toString(16)}:${((o[2] << 8) | o[3]).toString(16)}`;
  }
  const [head, tail] = s.split("::");
  const h = head ? head.split(":") : [];
  const t = tail !== undefined ? (tail ? tail.split(":") : []) : [];
  const fill = tail !== undefined ? 8 - h.length - t.length : 0;
  if (fill < 0) return null;
  const all = [...h, ...Array(fill).fill("0"), ...t].map((x) => parseInt(x, 16));
  return all.length === 8 && all.every((n) => Number.isInteger(n) && n >= 0 && n <= 0xffff) ? all : null;
}
