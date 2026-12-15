import { host } from "../host.ts";
import { Refusal } from "../rpc/registry.ts";

/**
 * Shared sign-in window lock and persistent Chromium partition for a vault.
 * Both course-site sign-in (Canvas, etc.) and IU REALLMS sign-in share this
 * partition so IU CAS and Duo "remember me" sessions carry between them, and
 * only one sign-in window opens at a time.
 */

/** The sign-in window's data store for a vault: 16 stable bytes (UUIDv4-shaped), as the Rust app made them. */
export function dataStoreId(vault: string): Uint8Array {
  const key = Buffer.from(`phaethon-lms-login\0${vault}\0vault`, "utf8");
  const fnv = (seed: bigint) => {
    let hsh = seed;
    for (const b of key) hsh = ((hsh ^ BigInt(b)) * 0x100000001b3n) & 0xffffffffffffffffn;
    return hsh;
  };
  const id = new Uint8Array(16);
  const view = new DataView(id.buffer);
  view.setBigUint64(0, fnv(0xcbf29ce484222325n));
  view.setBigUint64(8, fnv(0x6c62272e07bb0142n));
  id[6] = (id[6] & 0x0f) | 0x40;
  id[8] = (id[8] & 0x3f) | 0x80;
  return id;
}

export function partitionFor(vault: string): string {
  return `persist:lms-login-${Buffer.from(dataStoreId(vault)).toString("hex")}`;
}

type ActiveWindow = {
  id: number | "opening";
  url: string | null;
  silent: boolean;
};

let active: ActiveWindow | null = null;

/** Claims the sign-in window slot or throws if one is already open. */
export function acquireSignInWindow(silent = false): void {
  if (active !== null) {
    if (!silent && typeof active.id === "number" && !active.silent) {
      void host().call({ op: "windowFocus", window: active.id }).catch(() => {});
    }
    throw new Refusal("A sign-in window is already open. Finish signing in there, or close it.");
  }
  active = { id: "opening", url: null, silent };
}

export function setSignInWindowId(id: number): void {
  if (active) active.id = id;
}

export function setSignInWindowUrl(id: number, url: string): void {
  if (active && active.id === id) active.url = url;
}

/** A hidden sign-in window was shown to the person: from now it can be focused like any other. */
export function markSignInWindowShown(): void {
  if (active) active.silent = false;
}

export function releaseSignInWindow(): void {
  active = null;
}

export function activeSignInWindow(): { id: number; url: string | null; silent: boolean } | null {
  if (!active || typeof active.id !== "number") return null;
  return { id: active.id, url: active.url, silent: active.silent };
}

export function isSignInWindowBusy(): boolean {
  return active !== null;
}
