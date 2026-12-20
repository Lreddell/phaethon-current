import type { HostCookie, HostEventBody } from "#shared/host.ts";
import { isIuLoginHost, tryAutofillIuWindow, type AutofillAttemptState } from "../core/iu-credentials.ts";
import {
  acquireSignInWindow,
  dataStoreId,
  markSignInWindowShown,
  partitionFor,
  releaseSignInWindow,
  setSignInWindowId,
  setSignInWindowUrl,
} from "../core/sign-in-window.ts";
import { NeedsPersonWatch, WATCH_DEFAULTS, type InteractionReason } from "../core/sign-in-watch.ts";
import { host } from "../host.ts";
import { log } from "../log.ts";
import { Refusal } from "../rpc/registry.ts";
import { loginResult, loginUrl } from "./adapters/index.ts";
import { fill } from "./csrf.ts";
import { CANCELLED, type Cookie, type Credential, type LoginNav, type Site } from "./types.ts";

export { dataStoreId, partitionFor };

/**
 * Signing in to a course site in a window of the desktop app that shows the
 * school's own login page (whatever SSO, Duo or consent pages it puts in the
 * way). The window lives in Electron's main process with its own persistent
 * cookie partition per vault and no access to the app; the core decides when
 * the person is signed in by reading the window's cookies, and those cookies
 * go only to the keychain.
 */

/** How often the window's cookies are checked, besides after each page load. */
export const CHECK_EVERY_MS = 1500;
/** After this long the window is closed and the sign-in given up. */
export const LIMIT_MS = 30 * 60 * 1000;
/** In silent mode, how long to wait on Duo in case "Remember me" auto-passes. */
export const DUO_GRACE_MS = WATCH_DEFAULTS.duoGrace;
/** In silent mode, how long a login form may stay up (a saved login being filled in) before it counts as waiting for the person. */
export const FORM_GRACE_MS = WATCH_DEFAULTS.formGrace;
/** In silent mode, how long a page may sit without moving on before it counts as waiting for the person. */
export const STALL_MS = WATCH_DEFAULTS.stall;
/** In silent mode, after a saved IU login was filled in and sent: how long the page may sit still before it counts as waiting for the person. */
export const SUBMITTED_STALL_MS = WATCH_DEFAULTS.submittedStall;
/** Thrown in silent mode when Duo or manual login is needed. */
export const NEEDS_INTERACTION = "needsInteraction";

export type { InteractionReason };

/** A silent sign-in that needs the person. Its message is `NEEDS_INTERACTION`. */
export class NeedsInteraction extends Refusal {
  constructor(readonly reason: InteractionReason) {
    super(NEEDS_INTERACTION);
  }
}

export type SignInOptions = {
  show?: boolean;
  timeoutMs?: number;
  /** Stops the sign-in and closes its window (`"cancelled"`). */
  signal?: AbortSignal;
  /**
   * Silent mode: asked at the moment the person is needed. True shows the
   * window where it stands, for them to finish in; false (the default) ends
   * the sign-in with `NeedsInteraction`.
   */
  reveal?: (reason: InteractionReason) => boolean;
  /** The hidden window was just shown to the person. */
  onReveal?: (reason: InteractionReason) => void;
  useSavedIuCredentials?: boolean;
  /** Fill saved IU credentials once even if global autoFill is turned off. */
  forceSavedIuCredentials?: boolean;
  /** Tests: override the Duo grace wait in silent mode. */
  duoGraceMs?: number;
};

const timing = {
  every: CHECK_EVERY_MS,
  limit: LIMIT_MS,
  duoGrace: DUO_GRACE_MS,
  formGrace: FORM_GRACE_MS,
  stall: STALL_MS,
  submittedStall: SUBMITTED_STALL_MS,
};

/** Tests: shorter waits. */
export function setLoginTimingForTests(
  every: number,
  limit: number,
  duoGrace?: number,
  formGrace?: number,
  stall?: number,
  submittedStall?: number,
): void {
  timing.every = every;
  timing.limit = limit;
  if (duoGrace !== undefined) timing.duoGrace = duoGrace;
  timing.formGrace = formGrace ?? FORM_GRACE_MS;
  timing.stall = stall ?? STALL_MS;
  timing.submittedStall = submittedStall ?? (stall !== undefined ? stall * 2.5 : SUBMITTED_STALL_MS);
}

/** The cookies a browser would send to `site`: one per name, the most specific domain winning. */
export function siteCookies(site: { base: URL }, all: { name: string; value: string; domain: string | null; secure: boolean }[]): Cookie[] {
  const h = site.base.hostname.toLowerCase();
  const https = site.base.protocol === "https:";
  const picked: { len: number; c: Cookie }[] = [];
  for (const { name, value, domain, secure } of all) {
    if (domain === null || domain === undefined) continue;
    const d = domain.replace(/^\.+/, "").toLowerCase();
    const applies = d !== "" && (h === d || h.endsWith(`.${d}`));
    if (!applies || (secure && !https)) continue;
    const found = picked.find((p) => p.c.name === name);
    if (found) {
      if (d.length > found.len) {
        found.len = d.length;
        found.c.value = value;
      }
    } else picked.push({ len: d.length, c: { name, value } });
  }
  return picked.map((p) => p.c);
}

/** Where the sign-in window may go (enforced by the desktop shell). */
export function allowedNavigation(u: URL): boolean {
  return ["https:", "http:", "about:", "blob:", "data:"].includes(u.protocol);
}

/** Where the window is, for the log: no query or fragment (they can carry tokens). */
function where(u: string): string {
  try {
    const p = new URL(u);
    return `${p.protocol}//${p.host}${p.pathname}`;
  } catch {
    return "(an address)";
  }
}

/**
 * A site to sign in to, as the sign-in window needs it: the page to open and
 * how to tell the person is in. A course site's comes from its adapter; other
 * sites the school signs the person in to (a degree audit) bring their own.
 */
export type Door = {
  base: URL;
  loginUrl: URL;
  /** The credential once the person is signed in (null: not yet). Called after each page load and every 1.5 s. */
  loginResult(nav: LoginNav): Credential | null;
  /**
   * For a site whose pages and cookies don't say enough: asks the site whether
   * this is a signed-in session (null: not yet). Must not throw.
   */
  confirm?(credential: Credential): Promise<Credential | null>;
  /** Fills in what the credential still lacks (a CSRF token). Must not throw. */
  fill?(credential: Credential): Promise<Credential>;
  /** What the person is told when the first page doesn't load. */
  loadFailed?: string;
};

export function signIn(site: Site, title: string, partition: string, options: SignInOptions = {}): Promise<Credential> {
  return signInThrough({ base: site.base, loginUrl: loginUrl(site), loginResult: (nav) => loginResult(site, nav), fill: (c) => fill(site, c) }, title, partition, options);
}

/**
 * Open the sign-in window for `site` and wait until the site's adapter sees the
 * person signed in (the credential, CSRF token filled in where it can be), or
 * the window is closed or times out (`"cancelled"`). One window at a time.
 *
 * Silent mode (`show: false`) keeps the window hidden while the school's sign-in
 * passes by itself: the person is still signed in there, their device is
 * remembered, or the IU login they saved in Settings is filled in and sent.
 * Duo is never approved for them. When a page asks for the person instead, the
 * window is shown for them to finish in (`reveal`), or the sign-in ends with
 * `NeedsInteraction`.
 */
export async function signInThrough(site: Door, title: string, partition: string, options: SignInOptions = {}): Promise<Credential> {
  const show = options.show ?? true;
  // Hidden until it signs in, or until the person is needed and it is shown to them.
  let silent = !show;
  let limitMs = options.timeoutMs ?? timing.limit;
  const signal = options.signal;
  const useSavedIuCredentials = options.useSavedIuCredentials ?? true;
  const forceSavedIuCredentials = options.forceSavedIuCredentials ?? false;
  const duoGraceMs = options.duoGraceMs ?? timing.duoGrace;

  if (signal?.aborted) throw new Refusal(CANCELLED);
  acquireSignInWindow(silent);
  let windowId: number | null = null;
  let unlisten = () => {};
  let timer: NodeJS.Timeout | undefined;
  let wake: (() => void) | null = null;
  const onAbort = () => wake?.();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    let started = Date.now();
    const autofillState: AutofillAttemptState = { attempted: false };
    let at: string | null = null;
    const watch = new NeedsPersonWatch(() => ({ ...timing, duoGrace: duoGraceMs }));
    let closed = false;
    let checking = false;
    /** The person is needed: show them the window, or give up. */
    const needsPerson = async (reason: InteractionReason): Promise<void> => {
      if (!options.reveal?.(reason) || typeof windowId !== "number") throw new NeedsInteraction(reason);
      await host().call({ op: "windowShow", window: windowId });
      silent = false;
      markSignInWindowShown();
      started = Date.now();
      limitMs = timing.limit;
      log.debug("[lms-login] shown to finish signing in", { reason });
      options.onReveal?.(reason);
    };
    const pending: HostEventBody[] = [];
    unlisten = host().on((e) => {
      pending.push(e);
      wake?.();
    });
    windowId = await host().call<number>({
      op: "windowOpen",
      url: site.loginUrl.href,
      title,
      partition,
      width: 960,
      height: 780,
      ...(silent ? { show: false } : {}),
    });
    setSignInWindowId(windowId);
    let tick = true;
    timer = setInterval(() => {
      tick = true;
      wake?.();
    }, timing.every);
    for (;;) {
      while (pending.length) {
        const e = pending.shift()!;
        if (e.kind === "windowClosed" && e.window === windowId) closed = true;
        else if (e.kind === "quitting") closed = true;
        else if (e.kind === "windowLoadFailed" && e.window === windowId) {
          log.debug("[lms-login] page load failed", { code: e.code });
          throw new Refusal(site.loadFailed ?? "The course sign-in page couldn’t load. Try signing in again.");
        }
        else if (e.kind === "windowNavigated" && e.window === windowId) {
          watch.navigated(e.url);
          at = e.url;
          setSignInWindowUrl(windowId, e.url);
          tick = true;
          log.debug("[lms-login] at", { where: where(e.url) });
        }
      }
      if (closed || signal?.aborted) throw new Refusal(CANCELLED);
      if (Date.now() - started > limitMs) {
        if (!silent) throw new Refusal(CANCELLED);
        await needsPerson("timeout");
        continue;
      }
      if (tick && at !== null && !checking) {
        tick = false;
        checking = true;
        try {
          let jar: HostCookie[];
          try {
            jar = await host().call<HostCookie[]>({ op: "windowCookies", window: windowId });
          } catch {
            // The window went away mid-check: the close event says so.
            jar = [];
          }
          if (signal?.aborted) throw new Refusal(CANCELLED);
          let url: URL | null = null;
          try {
            url = new URL(at);
          } catch {
            url = null;
          }
          if (url) {
            const cookies = siteCookies(
              site,
              jar.map((c) => ({ name: c.name, value: c.value, domain: c.domain || null, secure: c.secure })),
            );
            const seen = site.loginResult({ url, cookies });
            const credential = seen && site.confirm ? await site.confirm(seen) : seen;
            if (signal?.aborted) throw new Refusal(CANCELLED);
            if (credential) return site.fill ? await site.fill(credential) : credential;
            if (useSavedIuCredentials && !autofillState.attempted && isIuLoginHost(url.hostname)) {
              await tryAutofillIuWindow(windowId, at, autofillState, forceSavedIuCredentials ? { force: true } : {});
            }
            if (silent) {
              const reason = await watch.check(windowId, url, autofillState.attempted);
              if (reason) await needsPerson(reason);
            }
          }
        } finally {
          checking = false;
        }
        continue;
      }
      tick = false;
      await new Promise<void>((resolve) => {
        wake = resolve;
        if (pending.length || signal?.aborted) resolve();
      });
      wake = null;
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    clearInterval(timer);
    unlisten();
    if (typeof windowId === "number") await host().call({ op: "windowClose", window: windowId }).catch(() => {});
    releaseSignInWindow();
  }
}
