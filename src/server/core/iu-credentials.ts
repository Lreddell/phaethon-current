import { host } from "../host.ts";
import { log } from "../log.ts";
import { commands, Refusal } from "../rpc/registry.ts";
import { telemetry } from "../telemetry/client.ts";
import { keychainDelete, keychainGet, keychainSet } from "./secrets.ts";
import { activeSignInWindow } from "./sign-in-window.ts";
import { vaultName } from "./vault.ts";

/**
 * Saved Indiana University login credentials, stored only in the OS keychain
 * (`<vault>/credentials/iu`). Never written into the vault folder and never
 * returned to the renderer. Only autofilled on allowlisted IU Login hosts,
 * and at most once per sign-in window so a wrong password never loops.
 */

export const IU_LOGIN_HOSTS = ["idp.login.iu.edu", "login.iu.edu", "cas.iu.edu"] as const;
const DUO_HOST_SUFFIXES = ["duosecurity.com", "duofederal.com"] as const;

type StoredIuCredentials = {
  username: string;
  password: string;
  autoFill: boolean;
  updatedAt: number;
};

export type IuCredentialsStatus = {
  saved: boolean;
  username: string | null;
  autoFill: boolean;
  updatedAt: number | null;
};

export function iuCredentialsAccount(): string {
  const vault = vaultName();
  if (!vault || vault.includes("/")) throw new Refusal("Could not find the active vault.");
  return `${vault}/credentials/iu`;
}

export function allowedIuLoginHosts(): string[] {
  const hosts: string[] = [...IU_LOGIN_HOSTS];
  if (process.env.PHAETHON_TEST === "1" && process.env.PHAETHON_IU_LOGIN_HOSTS) {
    for (const raw of process.env.PHAETHON_IU_LOGIN_HOSTS.split(",")) {
      const clean = raw.trim().toLowerCase();
      if (clean && !hosts.includes(clean)) hosts.push(clean);
    }
  }
  return hosts;
}

export function isIuLoginHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase();
  return allowedIuLoginHosts().includes(h);
}

export function isDuoHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase();
  return DUO_HOST_SUFFIXES.some((s) => h === s || h.endsWith(`.${s}`));
}

export function isIuServiceHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase();
  return h === "iu.instructure.com" || h === "reallms.rescloud.iu.edu" || h.endsWith(".iu.edu") || h === "iu.edu" || isIuLoginHost(h);
}

function readStored(): StoredIuCredentials | null {
  const raw = keychainGet(iuCredentialsAccount());
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredIuCredentials>;
    if (typeof parsed.username !== "string" || !parsed.username.trim()) return null;
    if (typeof parsed.password !== "string" || !parsed.password) return null;
    return {
      username: parsed.username.trim(),
      password: parsed.password,
      autoFill: parsed.autoFill !== false,
      updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : Date.now(),
    };
  } catch {
    return null;
  }
}

export function getIuCredentialsStatus(): IuCredentialsStatus {
  const stored = readStored();
  if (!stored) return { saved: false, username: null, autoFill: true, updatedAt: null };
  return { saved: true, username: stored.username, autoFill: stored.autoFill, updatedAt: stored.updatedAt };
}

export function getIuCredentialsSecret(): StoredIuCredentials | null {
  return readStored();
}

export function saveIuCredentials(input: { username: string; password?: string; autoFill?: boolean }): IuCredentialsStatus {
  const username = input.username.trim();
  if (!username || username.length > 200 || /\s/.test(username)) {
    throw new Refusal("Enter your IU username (without spaces).");
  }
  const existing = readStored();
  const password = typeof input.password === "string" && input.password.length > 0 ? input.password : existing?.password ?? "";
  if (!password) {
    throw new Refusal("Enter your IU password.");
  }
  if (password.length > 512) {
    throw new Refusal("That password is too long to save.");
  }
  const next: StoredIuCredentials = {
    username,
    password,
    autoFill: input.autoFill ?? existing?.autoFill ?? true,
    updatedAt: Date.now(),
  };
  keychainSet(iuCredentialsAccount(), JSON.stringify(next), "could not save your IU login to the keychain");
  telemetry.capture("usage", "action_completed", { action: "iu_credentials_saved", school: "iu" });
  return { saved: true, username: next.username, autoFill: next.autoFill, updatedAt: next.updatedAt };
}

export function setIuCredentialsAutoFill(autoFill: boolean): IuCredentialsStatus {
  const existing = readStored();
  if (!existing) throw new Refusal("Save your IU login first.");
  const next: StoredIuCredentials = { ...existing, autoFill, updatedAt: Date.now() };
  keychainSet(iuCredentialsAccount(), JSON.stringify(next), "could not update your IU login setting");
  return { saved: true, username: next.username, autoFill: next.autoFill, updatedAt: next.updatedAt };
}

export function clearIuCredentials(): IuCredentialsStatus {
  keychainDelete(iuCredentialsAccount(), "could not remove your saved IU login from the keychain");
  return { saved: false, username: null, autoFill: true, updatedAt: null };
}

export type AutofillAttemptState = { attempted: boolean };

/**
 * Attempts to fill saved IU credentials into `windowId` when it is currently on
 * an allowlisted IU Login host. Never attempts automatic fill more than once per
 * sign-in window so a stale or wrong password cannot cause repeated submissions.
 */
export async function tryAutofillIuWindow(
  windowId: number,
  currentUrl: string,
  state: AutofillAttemptState,
  options: { force?: boolean; submit?: boolean } = {},
): Promise<{ filled: boolean; submitted: boolean }> {
  if (state.attempted && !options.force) return { filled: false, submitted: false };
  let parsed: URL;
  try {
    parsed = new URL(currentUrl);
  } catch {
    return { filled: false, submitted: false };
  }
  if (!isIuLoginHost(parsed.hostname)) return { filled: false, submitted: false };
  const creds = readStored();
  if (!creds) return { filled: false, submitted: false };
  if (!options.force && !creds.autoFill) return { filled: false, submitted: false };
  try {
    const result = await host().call<{ filled: boolean; submitted: boolean }>({
      op: "windowAutofill",
      window: windowId,
      allowedHosts: allowedIuLoginHosts(),
      username: creds.username,
      password: creds.password,
      submit: options.submit ?? true,
    });
    if (result?.filled) {
      state.attempted = true;
      log.debug("[iu-login] filled saved IU credentials", { host: parsed.hostname, submitted: result.submitted });
    }
    return result ?? { filled: false, submitted: false };
  } catch {
    return { filled: false, submitted: false };
  }
}

commands({
  iu_credentials_get: () => getIuCredentialsStatus(),

  iu_credentials_set: (a: { username?: unknown; password?: unknown; autoFill?: unknown }) => {
    if (typeof a.username !== "string") {
      if (typeof a.autoFill === "boolean") return setIuCredentialsAutoFill(a.autoFill);
      throw new Refusal("Enter your IU username.");
    }
    return saveIuCredentials({
      username: a.username,
      password: typeof a.password === "string" ? a.password : undefined,
      autoFill: typeof a.autoFill === "boolean" ? a.autoFill : undefined,
    });
  },

  iu_credentials_clear: () => clearIuCredentials(),

  iu_credentials_fill_active: async () => {
    const win = activeSignInWindow();
    if (!win || !win.url) throw new Refusal("Open an IU sign-in window first.");
    const creds = readStored();
    if (!creds) throw new Refusal("No saved IU login is stored on this computer.");
    const state: AutofillAttemptState = { attempted: false };
    const result = await tryAutofillIuWindow(win.id, win.url, state, { force: true, submit: true });
    if (!result.filled) {
      throw new Refusal("The sign-in window isn’t on the IU Login form right now.");
    }
    return result;
  },
});
