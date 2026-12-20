import type { Degree, DegreeEvent, DegreeView } from "#shared/degree.ts";
import { DEGREE_SIGNED_OUT } from "#shared/degree.ts";
import { degreeVaultAccount, keychainDelete, keychainGet, keychainSet } from "../core/secrets.ts";
import { spaceDir, vaultName, vaultRoot } from "../core/vault.ts";
import { log } from "../log.ts";
import { sha256Hex } from "../lms/hash.ts";
import { NeedsInteraction, partitionFor, signInThrough } from "../lms/login.ts";
import { SILENT_LIMIT_MS, yieldToPerson } from "../lms/renewal.ts";
import { Session } from "../lms/session.ts";
import { CANCELLED, isCancelled, isLmsError, type Credential } from "../lms/types.ts";
import { messageOf, Refusal } from "../rpc/registry.ts";
import { parseDegree, schoolName, shapeOf } from "./parse.ts";
import { degreeSiteAt, type DegreeSite } from "./site.ts";
import { door, home, probe, read, usernameOf } from "./stellic.ts";
import { clear, load, removePages, save, writePages, type Connection, type State } from "./store.ts";

/**
 * The degree audit's operations: connecting (the person signs in through
 * their school in the sign-in window), reading it again, who may see it, and
 * disconnecting. One audit per vault. The sign-in is read from the keychain
 * only here and never leaves the core.
 *
 * A Stellic session lasts about an hour, far less than the school's own
 * sign-in. So a read that finds it ended signs back in the way the course
 * sites do: a hidden sign-in window follows the school's redirects, and comes
 * back signed in when the school still knows the person. Nothing is typed or
 * approved for them; when a page asks for them, a read they are waiting on
 * shows them that window, and one in the background keeps the saved copy.
 */

const SERVICE = "stellic";
const NOT_CONNECTED = "Your degree audit isn’t connected.";

const timing = { silentLimit: SILENT_LIMIT_MS };
/** Tests: a shorter wait for the hidden sign-in window. */
export function setDegreeTimingForTests(silentLimit = SILENT_LIMIT_MS): void {
  timing.silentLimit = silentLimit;
}

function spaceOk(space: string): boolean {
  try {
    spaceDir(space);
    return true;
  } catch {
    return false;
  }
}

/** What went wrong, in words about a degree audit (the session's own are about course sites). */
function refusal(e: unknown): Refusal {
  if (isLmsError(e, "signedOut")) return new Refusal(DEGREE_SIGNED_OUT);
  if (isCancelled(e)) return new Refusal(CANCELLED);
  if (e instanceof Refusal) return e;
  return new Refusal(messageOf(e).replace(/\b([Yy])our course site\b/g, "$1our degree audit"));
}

/**
 * The sign-in kept for `site`, and for no other: degree.json travels with the
 * vault and can be edited, so the address in it never decides where a kept
 * session is sent. The keychain remembers which site it was for.
 */
function storedCredential(site: DegreeSite): Credential | null {
  const raw = keychainGet(degreeVaultAccount(SERVICE));
  if (raw === null) return null;
  try {
    const v = JSON.parse(raw) as { site?: unknown; cookies?: unknown; csrf?: unknown };
    if (v.site !== site.address()) return null;
    if (!Array.isArray(v.cookies) || (v.csrf !== null && typeof v.csrf !== "string")) return null;
    const cookies = v.cookies.map((c) => {
      const o = c as { name?: unknown; value?: unknown };
      if (typeof o.name !== "string" || typeof o.value !== "string") throw new Error("bad cookie");
      return { name: o.name, value: o.value };
    });
    return { cookies, csrf: v.csrf };
  } catch {
    return null;
  }
}

function keep(site: DegreeSite, credential: Credential): void {
  keychainSet(degreeVaultAccount(SERVICE), JSON.stringify({ site: site.address(), cookies: credential.cookies.map((c) => ({ name: c.name, value: c.value })), csrf: credential.csrf ?? null }));
}

/** A hash that tells one account on one site from another; never the username itself. */
function fingerprint(site: DegreeSite, username: string): string {
  return sha256Hex(`phaethon-degree-account\n${SERVICE}\n${site.address()}\n${username.trim()}`).slice(0, 32);
}

function viewOf(state: State): DegreeView {
  const c = state.connection;
  return {
    connection: c ? { address: c.address, ...(c.schoolName ? { schoolName: c.schoolName } : {}), signedIn: c.signedIn, ...(c.readAt !== undefined ? { readAt: c.readAt } : {}) } : null,
    degree: state.degree ?? null,
    spaces: state.spaces.filter(spaceOk),
  };
}

/** The connection, the saved audit and who may see it. Reads only the vault, never the keychain or the site. */
export function view(): DegreeView {
  return viewOf(load(vaultRoot()));
}

type Read = { degree: Degree; account: string | null; school: string | undefined };

async function readWith(site: DegreeSite, credential: Credential, signal?: AbortSignal): Promise<Read> {
  const payloads = await read(new Session(site, credential, signal));
  const degree = parseDegree(payloads, Date.now());
  if (!degree.programs.length) {
    // Nothing of anyone's record: only which fields came and what kind each is.
    log.warn("[degree] the audit read as empty", { audit: shapeOf(payloads.audit), profile: shapeOf(payloads.profile, 2) });
  }
  // Which fields came and what kind each is, to compare with what the reader expects.
  log.debug("[degree] read", {
    init: shapeOf(payloads.init, 2),
    profile: shapeOf(payloads.profile, 3),
    audit: shapeOf(payloads.audit, 8),
    transcript: shapeOf(payloads.transcript, 6),
    summary: shapeOf(payloads.summary, 4),
    notes: payloads.notes.length,
    programs: degree.programs.length,
    terms: degree.terms.length,
  });
  const username = usernameOf(payloads.init);
  return { degree, account: username === null ? null : fingerprint(site, username), school: schoolName(payloads.init) };
}

type SignInAsk = { interactive: boolean; signal?: AbortSignal; onEvent?: (e: DegreeEvent) => void; useSavedCredentials?: boolean; silentLimit?: number };

/** The school's sign-in, out of sight while it passes by itself and shown only when it waits for the person. */
function signInTo(site: DegreeSite, title: string, ask: SignInAsk): Promise<Credential> {
  return signInThrough(door(site), title, partitionFor(vaultName()), {
    show: false,
    signal: ask.signal,
    ...(ask.silentLimit !== undefined ? { timeoutMs: ask.silentLimit } : {}),
    ...(ask.useSavedCredentials === false ? { useSavedIuCredentials: false } : ask.useSavedCredentials === true ? { useSavedIuCredentials: true, forceSavedIuCredentials: true } : {}),
    reveal: () => ask.interactive,
    onReveal: () => ask.onEvent?.({ state: "needsYou" }),
  });
}

function saveRead(site: DegreeSite, got: Read, change: (state: State, before: Connection | undefined) => void = () => {}): DegreeView {
  const root = vaultRoot();
  const state = load(root);
  const before = state.connection;
  const connection: Connection = {
    kind: "stellic",
    address: site.address(),
    ...(got.school ?? before?.schoolName ? { schoolName: got.school ?? before?.schoolName } : {}),
    signedIn: true,
    ...(got.account ? { account: got.account } : {}),
    readAt: got.degree.readAt,
  };
  state.connection = connection;
  state.degree = got.degree;
  change(state, before);
  save(root, state);
  try {
    writePages(root, got.degree, site.base.host);
  } catch (e) {
    log.warn("[degree] the pages in degree/ couldn’t be written", e);
  }
  return viewOf(state);
}

function markSignedOut(): void {
  try {
    const root = vaultRoot();
    const state = load(root);
    if (state.connection?.signedIn) {
      state.connection.signedIn = false;
      save(root, state);
    }
  } catch {
    // A hint only.
  }
}

/** The sign-in the person started, while it runs: `cancelConnect` stops it. */
let connecting: { abort: AbortController; done: Promise<unknown> } | null = null;

export async function cancelConnect(): Promise<void> {
  const before = connecting;
  if (!before) return;
  before.abort.abort();
  await before.done.catch(() => {});
}

/** Read the audit again for the person, who is waiting: `cancelConnect` stops it, the same as a sign-in. */
export function refreshForPerson(onEvent?: (e: DegreeEvent) => void): Promise<DegreeView> {
  const abort = new AbortController();
  const run = refresh({ interactive: true, signal: abort.signal, ...(onEvent ? { onEvent } : {}) });
  const mine = { abort, done: run };
  connecting = mine;
  return run.finally(() => {
    if (connecting === mine) connecting = null;
  });
}

/**
 * Connect the vault to the degree audit at `address`: check it is Stellic, let
 * the person sign in, read their audit, and keep all three. `space`, when
 * given, is the space they connected from, and may see the audit from then on.
 */
export async function connect(address: string, options: { space?: string; onEvent?: (e: DegreeEvent) => void; useSavedCredentials?: boolean } = {}): Promise<DegreeView> {
  let site: DegreeSite;
  try {
    site = degreeSiteAt(address);
  } catch (e) {
    throw refusal(e);
  }
  if (options.space !== undefined && !spaceOk(options.space)) throw new Refusal(`There’s no space called “${options.space}”.`);
  await probe(site).catch((e) => {
    throw refusal(e);
  });
  site = await home(site, degreeSiteAt);
  // A hidden renewal mustn't hold the sign-in window against the person.
  await yieldToPerson();
  await cancelConnect();
  const abort = new AbortController();
  const run = (async () => {
    const credential = await signInTo(site, `Sign in to ${site.base.hostname}`, { interactive: true, signal: abort.signal, onEvent: options.onEvent, useSavedCredentials: options.useSavedCredentials });
    let got: Read;
    try {
      got = await readWith(site, credential, abort.signal);
    } catch (e) {
      if (isCancelled(e)) throw new Refusal(CANCELLED);
      throw new Refusal(`Signed in, but your degree audit couldn’t be read, so nothing was saved. ${isLmsError(e, "signedOut") ? "Stellic didn’t keep the sign-in. Try again." : refusal(e).message}`);
    }
    keep(site, credential);
    return saveRead(site, got, (state, before) => {
      // Another account's audit isn't handed to the spaces that saw the last one.
      const same = before !== undefined && before.address === site.address() && before.account !== undefined && before.account === got.account;
      if (!same) state.spaces = [];
      if (options.space !== undefined && !state.spaces.includes(options.space)) state.spaces.push(options.space);
    });
  })();
  connecting = { abort, done: run };
  try {
    return await run;
  } catch (e) {
    throw refusal(e);
  } finally {
    if (connecting?.abort === abort) connecting = null;
  }
}

let refreshing: { run: Promise<DegreeView>; interactive: boolean } | null = null;

/**
 * Read the audit again. `interactive`: the person is waiting, so a sign-in
 * that needs them is shown to them; otherwise it ends as signed out and the
 * saved copy stands. Callers at the same time share one read.
 */
export function refresh(ask: { interactive: boolean; signal?: AbortSignal; onEvent?: (e: DegreeEvent) => void }): Promise<DegreeView> {
  const earlier = refreshing;
  if (earlier) {
    if (!ask.interactive || earlier.interactive) return earlier.run;
    // The person is waiting, and the read under way can't show them a sign-in: when it fails, theirs runs.
    return earlier.run.catch(() => refresh(ask));
  }
  const mine = { run: Promise.resolve().then(() => refreshOnce(ask)), interactive: ask.interactive };
  refreshing = mine;
  const clear = () => {
    if (refreshing === mine) refreshing = null;
  };
  // Cleared before anyone waiting on it hears, so a second try starts a read of its own.
  mine.run = mine.run.then(
    (v) => (clear(), v),
    (e) => {
      clear();
      throw e;
    },
  );
  return mine.run;
}

async function refreshOnce(ask: { interactive: boolean; signal?: AbortSignal; onEvent?: (e: DegreeEvent) => void }): Promise<DegreeView> {
  const before = load(vaultRoot()).connection;
  if (!before) throw new Refusal(NOT_CONNECTED);
  let site: DegreeSite;
  try {
    site = degreeSiteAt(before.address);
  } catch (e) {
    throw refusal(e);
  }
  const sameAccount = (got: Read) => before.account === undefined || got.account === null || got.account === before.account;
  let credential = storedCredential(site);
  try {
    if (credential) {
      try {
        const got = await readWith(site, credential, ask.signal);
        if (!sameAccount(got)) throw new Refusal("Stellic answered for a different account than the one you connected, so nothing was saved. Disconnect and connect again.");
        return saveRead(site, got);
      } catch (e) {
        if (!isLmsError(e, "signedOut")) throw e;
      }
    }
    // The session ended (or there is none): the school may still know the person.
    if (ask.interactive) await yieldToPerson();
    try {
      credential = await signInTo(site, `Sign in again to ${before.schoolName || site.base.hostname}`, { ...ask, ...(ask.interactive ? {} : { silentLimit: timing.silentLimit }) });
    } catch (e) {
      if (e instanceof NeedsInteraction) {
        markSignedOut();
        throw new Refusal(DEGREE_SIGNED_OUT);
      }
      throw e;
    }
    const got = await readWith(site, credential, ask.signal);
    if (!sameAccount(got)) throw new Refusal("Your school signed in a different account than the one you connected, so nothing was saved. Disconnect and connect again.");
    keep(site, credential);
    return saveRead(site, got);
  } catch (e) {
    const r = refusal(e);
    if (r.message === DEGREE_SIGNED_OUT) markSignedOut();
    throw r;
  }
}

/** Forget the sign-in, the audit, who may see it, and the two pages in `degree/`. */
export async function disconnect(): Promise<void> {
  await cancelConnect();
  const root = vaultRoot();
  keychainDelete(degreeVaultAccount(SERVICE), "could not remove the sign-in from the keychain");
  clear(root);
  removePages(root);
}

/** Let `space`'s agents read the audit, or stop them. */
export function setAccess(space: string, allow: boolean): DegreeView {
  if (!spaceOk(space)) throw new Refusal(`There’s no space called “${space}”.`);
  const root = vaultRoot();
  const state = load(root);
  const has = state.spaces.includes(space);
  if (allow !== has) {
    state.spaces = allow ? [...state.spaces, space] : state.spaces.filter((s) => s !== space);
    save(root, state);
  }
  return viewOf(state);
}

export type Seen = { degree: Degree; host: string; signedIn: boolean };

/**
 * The audit as `space` may see it: null unless the person let this space see
 * it. Everything an agent reads of the audit comes through here, so who may
 * see it is decided here and nowhere else. Never throws.
 */
export function degreeFor(space: string): Seen | null {
  try {
    const state = load(vaultRoot());
    if (!state.connection || !state.degree || !state.spaces.includes(space) || !spaceOk(space)) return null;
    let host = state.connection.address;
    try {
      host = new URL(state.connection.address).host;
    } catch {
      // Shown as it is.
    }
    return { degree: state.degree, host, signedIn: state.connection.signedIn };
  } catch {
    return null;
  }
}
