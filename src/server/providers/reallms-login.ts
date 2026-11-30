import type { HostCookie, HostEventBody } from "#shared/host.ts";
import { isIuLoginHost, tryAutofillIuWindow, type AutofillAttemptState } from "../core/iu-credentials.ts";
import { keychainSet, providerAccount } from "../core/secrets.ts";
import {
  acquireSignInWindow,
  partitionFor,
  releaseSignInWindow,
  setSignInWindowId,
  setSignInWindowUrl,
} from "../core/sign-in-window.ts";
import { vaultName } from "../core/vault.ts";
import { host } from "../host.ts";
import { log } from "../log.ts";
import { Refusal } from "../rpc/registry.ts";
import { readSettings } from "../settings/settings.ts";
import * as openai from "./openai.ts";
import { baseUrl, jwtExpiry, keyProblem, preset } from "./presets.ts";

/**
 * Signing in to IU REALLMS (Open WebUI) in a desktop sign-in window that
 * shares the vault's persistent Chromium partition with course-site sign-in,
 * so IU CAS and Duo sessions carry over. The core reads the JWT from the
 * window's localStorage or cookies, validates it against `/auths/`, and saves
 * it directly to the OS keychain without ever sending it to the renderer.
 */

export const CHECK_EVERY_MS = 1500;
export const LIMIT_MS = 30 * 60 * 1000;

const timing = { every: CHECK_EVERY_MS, limit: LIMIT_MS };

/** Tests: shorter waits. */
export function setReallmsLoginTimingForTests(every: number, limit: number): void {
  timing.every = every;
  timing.limit = limit;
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

export type ReallmsSignInOptions = {
  useSavedCredentials?: boolean;
  silent?: boolean;
  timeoutMs?: number;
};

export type ReallmsSignInResult = {
  keyExpiresAt: number | null;
};

export async function signInReallms(options?: ReallmsSignInOptions): Promise<ReallmsSignInResult> {
  const reallmsPreset = preset("reallms")!;
  const base = baseUrl(readSettings(), reallmsPreset);
  const signInOrigin = new URL(base).origin;
  const signInUrl = `${signInOrigin}/`;

  acquireSignInWindow(options?.silent);
  let windowId: number | null = null;
  let unlisten = () => {};
  let timer: NodeJS.Timeout | undefined;
  let limitTimer: NodeJS.Timeout | undefined;
  try {
    const limitMs = options?.timeoutMs ?? timing.limit;
    const started = Date.now();
    let at: string | null = null;
    let closed = false;
    let checking = false;
    let wake: (() => void) | null = null;
    const pending: HostEventBody[] = [];
    const autofillState: AutofillAttemptState = { attempted: false };
    const rejected = new Set<string>();

    unlisten = host().on((e) => {
      pending.push(e);
      wake?.();
    });

    windowId = await host().call<number>({
      op: "windowOpen",
      url: signInUrl,
      title: "Sign in to IU REALLMS",
      partition: partitionFor(vaultName()),
      width: 960,
      height: 780,
      show: options?.silent ? false : true,
    });
    setSignInWindowId(windowId);

    let tick = true;
    timer = setInterval(() => {
      tick = true;
      wake?.();
    }, timing.every);
    limitTimer = setTimeout(() => {
      wake?.();
    }, limitMs + 1);

    for (;;) {
      while (pending.length) {
        const e = pending.shift()!;
        if (e.kind === "windowClosed" && e.window === windowId) closed = true;
        else if (e.kind === "quitting") closed = true;
        else if (e.kind === "windowLoadFailed" && e.window === windowId) {
          log.debug("[reallms-login] page load failed", { code: e.code });
          throw new Refusal("The IU REALLMS sign-in page couldn’t load. Try signing in again.");
        } else if (e.kind === "windowNavigated" && e.window === windowId) {
          at = e.url;
          tick = true;
          setSignInWindowUrl(windowId, e.url);
          log.debug("[reallms-login] at", { where: where(e.url) });
        }
      }

      if (closed) throw new Refusal("cancelled");
      if (Date.now() - started >= limitMs) throw new Refusal("cancelled");

      if (tick && at !== null && !checking) {
        tick = false;
        checking = true;
        try {
          const currentUrl = at;
          let parsed: URL | null = null;
          try {
            parsed = new URL(currentUrl);
          } catch {
            parsed = null;
          }
          if (parsed) {
            if (options?.useSavedCredentials !== false && isIuLoginHost(parsed.hostname)) {
              await tryAutofillIuWindow(windowId, currentUrl, autofillState);
            }
            if (parsed.origin === signInOrigin) {
              let lsToken: string | null = null;
              try {
                lsToken = await host().call<string | null>({
                  op: "windowLocalStorage",
                  window: windowId,
                  origin: signInOrigin,
                  key: "token",
                });
              } catch {
                lsToken = null;
              }
              let jar: HostCookie[] = [];
              try {
                jar = await host().call<HostCookie[]>({
                  op: "windowCookies",
                  window: windowId,
                  url: signInOrigin,
                });
              } catch {
                jar = [];
              }
              const candidates: string[] = [];
              if (typeof lsToken === "string" && lsToken.trim()) {
                candidates.push(lsToken.trim());
              }
              for (const cookie of jar) {
                if (cookie.name !== "token") continue;
                const value = cookie.value.trim();
                if (value && !candidates.includes(value)) candidates.push(value);
              }
              for (const candidate of candidates) {
                if (keyProblem(reallmsPreset, base, candidate) !== undefined) continue;
                if (rejected.has(candidate)) continue;
                const check = await openai.checkKey(reallmsPreset, base, candidate);
                if (check.ok) {
                  keychainSet(providerAccount("reallms"), candidate);
                  return { keyExpiresAt: jwtExpiry(candidate) ?? null };
                }
                if (check.problem === "rejected" || check.problem === "format") {
                  rejected.add(candidate);
                }
              }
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
        if (pending.length) resolve();
      });
      wake = null;
    }
  } finally {
    clearInterval(timer);
    clearTimeout(limitTimer);
    unlisten();
    if (typeof windowId === "number") {
      await host().call({ op: "windowClose", window: windowId }).catch(() => {});
    }
    releaseSignInWindow();
  }
}
