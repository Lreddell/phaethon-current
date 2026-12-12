import { AsyncLocalStorage } from "node:async_hooks";
import { isSignInWindowBusy, partitionFor } from "../core/sign-in-window.ts";
import { vaultName, vaultRoot } from "../core/vault.ts";
import { host } from "../host.ts";
import { log } from "../log.ts";
import type { Channel } from "../rpc/channel.ts";
import { messageOf } from "../rpc/registry.ts";
import { account, accountFingerprint } from "./adapters/index.ts";
import { sha256Hex } from "./hash.ts";
import { NeedsInteraction, signIn, type InteractionReason } from "./login.ts";
import { connections, finishSignIn, markSignedIn, SIGNED_OUT, siteOfConnection, storedCredential } from "./service.ts";
import { Session, type Renewer } from "./session.ts";
import { loadAccounts } from "./store.ts";
import { CANCELLED, isLmsError, kindName, type Credential } from "./types.ts";

/**
 * Signing back in to a course site without asking the person.
 *
 * A course site's session ends long before the school's own sign-in does. When
 * a request comes back signed out, a hidden sign-in window (the same cookie
 * store as the visible one) opens the site and follows the school's redirects.
 * If the school still knows the person, or remembers their device, the window
 * lands back on the site signed in; the new session is saved exactly as a
 * sign-in by hand is, and the request is sent again.
 *
 * Nothing is done for the person: no password is typed here, no Duo prompt
 * approved. When a page asks for them, a request that came from the person
 * (`interactive`) shows them that same window to finish in; background work
 * gives up quietly and the site is marked signed out, as before.
 *
 * For callers:
 * - `service.session(id)` already returns a session that renews itself, so a
 *   request an adapter makes through it needs nothing more.
 * - `withSessionRenewal(id, run, { interactive })` wraps a whole operation: it
 *   says whether the person is waiting on it, and also covers a sign-out an
 *   adapter notices by itself (a login page where a course page should be).
 * - `renewSession(id)` renews now and says how it went.
 * - `yieldToPerson()` before opening a sign-in window for the person.
 *
 * One renewal runs at a time per connection (callers share it), one sign-in
 * window at a time in all; a failure isn't tried again for a while; a caller's
 * signal stops waiting, and the renewal stops when nobody is left waiting.
 */

export type RenewalOutcome =
  /** Signed back in; the keychain holds the new session. */
  | "renewed"
  /** The school asked for the person, and they weren't asked (background work, or asked not long ago). */
  | "needsInteraction"
  /** The caller's signal fired, or the person closed the window they were shown. */
  | "cancelled"
  /** Signing in went wrong (offline, a page that didn't load, another account signed in). */
  | "failed"
  /** Not tried: no desktop window to use, another sign-in is open, or this site was signed out on purpose. */
  | "unavailable";

export type RenewOptions = {
  /**
   * The person is waiting on this, so a sign-in that needs them is shown to
   * them. Defaults to what the surrounding `withSessionRenewal` said, else false.
   */
  interactive?: boolean;
  /** Stops waiting for the renewal. */
  signal?: AbortSignal;
};

/** What open windows are told, only for renewals the person is waiting on. */
export type RenewalEvent = {
  connection: string;
  /** "Canvas", for "Signing back in to Canvas…". */
  site: string;
  state: "signingIn" | "needsYou" | "signedIn" | "stopped";
};

/** How long the hidden window gets before it counts as needing the person. */
export const SILENT_LIMIT_MS = 22_000;
/** After a renewal that needed the person, how long before one is tried again unasked. */
export const RETRY_AFTER_MS = 10 * 60 * 1000;
/** After a renewal that failed outright (offline), how long before another. */
export const RETRY_FAILED_AFTER_MS = 60 * 1000;
/** A site that keeps signing a fresh session out is left alone after this many renewals in `RETRY_AFTER_MS`. */
export const MAX_RENEWALS_IN_WINDOW = 3;

const timing = { silentLimit: SILENT_LIMIT_MS, retryAfter: RETRY_AFTER_MS, retryFailedAfter: RETRY_FAILED_AFTER_MS };

/** Tests: shorter waits; no arguments puts the real ones back and forgets past renewals. */
export function setRenewalTimingForTests(silentLimit = SILENT_LIMIT_MS, retryAfter = RETRY_AFTER_MS, retryFailedAfter = RETRY_FAILED_AFTER_MS): void {
  timing.silentLimit = silentLimit;
  timing.retryAfter = retryAfter;
  timing.retryFailedAfter = retryFailedAfter;
  past.clear();
}

// ---- Who is waiting ---------------------------------------------------------------

const context = new AsyncLocalStorage<{ interactive: boolean }>();

function isSignedOut(e: unknown): boolean {
  return isLmsError(e, "signedOut") || messageOf(e) === SIGNED_OUT;
}

/**
 * Runs a course-site operation for connection `id`. Requests made inside it
 * renew the session as needed, asking the person only when `interactive`; if
 * the operation itself ends signed out, the session is renewed and the
 * operation run once more.
 */
export function withSessionRenewal<T>(id: string, run: () => Promise<T>, options: RenewOptions = {}): Promise<T> {
  const interactive = options.interactive ?? context.getStore()?.interactive ?? false;
  return context.run({ interactive }, async () => {
    try {
      return await run();
    } catch (e) {
      if (!isSignedOut(e)) throw e;
      if ((await renewSession(id, { ...options, interactive })) !== "renewed") throw e;
      return run();
    }
  });
}

// ---- Events -----------------------------------------------------------------------

const listeners = new Set<Channel<RenewalEvent>>();

export function subscribeRenewals(ch: Channel<RenewalEvent>): void {
  listeners.add(ch);
  ch.onClose(() => listeners.delete(ch));
}

function tell(e: RenewalEvent): void {
  for (const ch of [...listeners]) {
    ch.send(e);
    if (ch.closed) listeners.delete(ch);
  }
}

// ---- Renewing ---------------------------------------------------------------------

type Flight = {
  promise: Promise<RenewalOutcome>;
  abort: AbortController;
  waiters: number;
  /** Someone waiting is the person: a sign-in that needs them is shown. */
  interactive: boolean;
  /** The window was shown to the person. */
  shown: boolean;
  site: string;
};

type Past = {
  /** The session that couldn't be renewed. A newer one (signed in by hand) isn't held back. */
  stale: string;
  at: number;
  outcome: Exclude<RenewalOutcome, "renewed" | "unavailable">;
  /** The person was shown the window (and closed it), so they aren't shown it again unasked. */
  asked: boolean;
};

const flights = new Map<string, Flight>();
const past = new Map<string, { failure?: Past; renewed: number[] }>();
/** Sign-in windows open one at a time: renewals for different sites take turns. */
let turn: Promise<unknown> = Promise.resolve();

const fingerprint = (c: Credential) => sha256Hex(JSON.stringify([c.cookies.map((x) => [x.name, x.value]), c.csrf ?? null]));

/** The renewer `service.session` gives its sessions. */
export function renewerFor(id: string): Renewer {
  return async (stale, signal) => {
    const kept = storedCredential(id);
    // Another session already signed back in.
    if (kept && fingerprint(kept) !== fingerprint(stale)) return kept;
    return (await renewSession(id, { signal })) === "renewed" ? storedCredential(id) : null;
  };
}

/** Whether connection `id` is being signed back in right now. */
export function isRenewing(id: string): boolean {
  try {
    return flights.has(`${vaultRoot()}\0${id}`);
  } catch {
    return false;
  }
}

/**
 * Sign connection `id` back in. Callers at the same time share one renewal.
 * Never throws; never opens a window for a site that was signed out on purpose.
 */
export async function renewSession(id: string, options: RenewOptions = {}): Promise<RenewalOutcome> {
  const signal = options.signal;
  if (signal?.aborted) return "cancelled";
  const interactive = options.interactive ?? context.getStore()?.interactive ?? false;
  let key: string;
  try {
    key = `${vaultRoot()}\0${id}`;
  } catch {
    return "unavailable";
  }
  let flight = flights.get(key);
  if (!flight) {
    const started = start(id, key, interactive);
    if (typeof started === "string") return started;
    flight = started;
  } else if (interactive && !flight.interactive) {
    flight.interactive = true;
    if (!flight.shown) tell({ connection: id, site: flight.site, state: "signingIn" });
  }
  const mine = flight;
  mine.waiters++;
  if (!signal) return mine.promise;
  return new Promise<RenewalOutcome>((resolve) => {
    const onAbort = () => {
      // Nobody left waiting: the hidden window closes.
      if (--mine.waiters <= 0) mine.abort.abort();
      resolve("cancelled");
    };
    signal.addEventListener("abort", onAbort, { once: true });
    void mine.promise.then((outcome) => {
      signal.removeEventListener("abort", onAbort);
      resolve(outcome);
    });
  });
}

/**
 * The person is about to sign in by hand: hidden renewals stop and give the
 * sign-in window up to them. One already shown to them is theirs to finish.
 */
export async function yieldToPerson(): Promise<void> {
  const hidden = [...flights.values()].filter((f) => !f.shown);
  for (const f of hidden) f.abort.abort();
  await Promise.all(hidden.map((f) => f.promise));
}

/** Starts a renewal, or says at once why none runs. */
function start(id: string, key: string, interactive: boolean): Flight | RenewalOutcome {
  if (!host().available) return "unavailable";
  const conn = connections().find((c) => c.id === id);
  // No saved session means the person signed out here (or never signed in): that stands.
  const stale = conn ? storedCredential(id) : null;
  if (!conn || !stale) return "unavailable";
  const now = Date.now();
  const record = past.get(key) ?? { renewed: [] };
  past.set(key, record);
  const failure = record.failure;
  if (failure && failure.stale === fingerprint(stale)) {
    const wait = failure.outcome === "failed" ? timing.retryFailedAfter : timing.retryAfter;
    // The person hasn't been asked yet, and now they are waiting: ask.
    const askNow = interactive && failure.outcome === "needsInteraction" && !failure.asked;
    if (now - failure.at < wait && !askNow) return failure.outcome;
  }
  record.renewed = record.renewed.filter((t) => now - t < timing.retryAfter);
  if (record.renewed.length >= MAX_RENEWALS_IN_WINDOW) {
    log.debug("[lms-renewal] the site keeps signing out; not renewing again for now", { connection: id });
    return "failed";
  }

  const site = kindName(conn.kind);
  const abort = new AbortController();
  const flight: Flight = { promise: Promise.resolve("failed"), abort, waiters: 0, interactive, shown: false, site };
  const run = async (): Promise<RenewalOutcome> => {
    if (abort.signal.aborted) return "cancelled";
    // The person is signing in somewhere themselves: leave the window to them.
    if (isSignInWindowBusy()) return "unavailable";
    if (flight.interactive) tell({ connection: id, site, state: "signingIn" });
    let outcome: Exclude<RenewalOutcome, "unavailable">;
    let reason: InteractionReason | undefined;
    try {
      const target = siteOfConnection(id);
      const credential = await signIn(target, `Sign in again to ${conn.schoolName || site}`, partitionFor(vaultName()), {
        show: false,
        timeoutMs: timing.silentLimit,
        signal: abort.signal,
        // Only what the person already turned on in Settings (a saved IU login); nothing new is filled in.
        useSavedIuCredentials: true,
        reveal: () => flight.interactive,
        onReveal: () => {
          flight.shown = true;
          tell({ connection: id, site, state: "needsYou" });
        },
      });
      if (abort.signal.aborted) outcome = "cancelled";
      else if (!(await sameAccount(id, new Session(target, credential)))) {
        log.warn("[lms-renewal] the school signed in a different account; nothing was saved", { connection: id });
        outcome = "failed";
      } else {
        const saved = await finishSignIn(target, credential, conn.schoolName ?? null);
        outcome = saved.id === id ? "renewed" : "failed";
      }
    } catch (e) {
      if (e instanceof NeedsInteraction) {
        outcome = "needsInteraction";
        reason = e.reason;
      } else if (messageOf(e) === CANCELLED) outcome = "cancelled";
      else outcome = "failed";
      log.debug("[lms-renewal] not signed back in", { connection: id, outcome, reason, error: outcome === "failed" ? messageOf(e) : undefined });
    }
    const byCaller = outcome === "cancelled" && abort.signal.aborted;
    if (outcome === "renewed") {
      record.failure = undefined;
      record.renewed.push(Date.now());
    } else if (!byCaller) {
      record.failure = { stale: fingerprint(stale), at: Date.now(), outcome, asked: flight.shown };
      markSignedIn(id, false);
    }
    if (flight.interactive) tell({ connection: id, site, state: outcome === "renewed" ? "signedIn" : "stopped" });
    return outcome;
  };
  const mine = turn.then(run, run).finally(() => {
    if (flights.get(key) === flight) flights.delete(key);
  });
  turn = mine.catch(() => {});
  flight.promise = mine.catch((): RenewalOutcome => "failed");
  flights.set(key, flight);
  return flight;
}

/**
 * True unless the new session belongs to someone else than the connection's
 * account: the school's sign-in may have been used by another person since.
 */
async function sameAccount(id: string, s: Session): Promise<boolean> {
  const known = loadAccounts(vaultRoot()).connections[id];
  if (known === undefined) return true;
  const who = await account(s);
  return who === null || accountFingerprint(s.site, who) === known;
}
