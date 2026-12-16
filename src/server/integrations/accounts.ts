import { createHash } from "node:crypto";
import path from "node:path";
import { vaultRoot } from "../core/vault.ts";

/**
 * Where connected accounts live. Each kind (`graph`, `graph-calendar`,
 * `google-mail`, `google-calendar`, `standards-mail`) keeps, per vault, a file
 * in the app-data folder, `<kind>-<vault key>.json`, holding
 * `{ "version": 1, "accounts": [...] }` with no secrets, and each account's
 * token or app password in the keychain (`INTEGRATION_SERVICE` in
 * `core/secrets.ts`) as `<vault key>/<kind>/<account key>`. The vault key is
 * the SHA-256 of the vault's path (lower-cased on Windows), so both names are
 * kept as they are for existing users.
 */
export function vaultKey(): string {
  const root = path.resolve(vaultRoot());
  return createHash("sha256").update(process.platform === "win32" ? root.toLowerCase() : root).digest("hex");
}

/** The keychain account for one connected account. */
export function secretAccount(vault: string, kind: string, key: string): string {
  return `${vault}/${kind}/${key}`;
}

/** Runs tasks for the same key one after another, so a refresh never races a sign-in or disconnect. */
export function serialize(): <T>(key: string, task: () => Promise<T>) => Promise<T> {
  const pending = new Map<string, Promise<unknown>>();
  return async (key, task) => {
    const next = (pending.get(key) ?? Promise.resolve()).catch(() => {}).then(task);
    pending.set(key, next);
    try { return await next; }
    finally { if (pending.get(key) === next) pending.delete(key); }
  };
}
