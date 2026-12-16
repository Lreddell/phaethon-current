import { appFiles, spaceDir, vaultRoot } from "../core/vault.ts";
import { prettyJson, readJson, realpath, writeFileAtomic } from "../core/fsx.ts";
import { persistedPath } from "../fullaccess/fullaccess.ts";
import { Refusal } from "../rpc/registry.ts";
import type { ConnectorProvider } from "#shared/provider-connectors.ts";

/**
 * Which ChatGPT and Claude connectors a space's coding agent may use. Kept on
 * this computer only, in app data (`provider-connectors.json`), never in the
 * vault, so syncing can't turn a connector on elsewhere. Keyed like
 * `full-access.json` by the vault's real path, then the space, then
 * `<provider>:<CLI instance>`:
 *
 *   { "/Users/me/Phaethon/default": { "school": { "codex:codex": ["calendar"] } } }
 *
 * The first format, one flat key per grant (`["<vault>","<space>","<provider>","<instance>"]`
 * as a JSON string), is read as this shape and rewritten in it on the next
 * change. A file Phaethon can't read grants nothing and is never overwritten.
 */

type Grants = Record<string, Record<string, Record<string, string[]>>>;

const MAX_PER_PROVIDER = 100;

export const isConnectorId = (id: unknown): id is string =>
  typeof id === "string" && id.length > 0 && id.length <= 160 && id.trim() === id
    && !/[\p{Cc}\p{Cf}]/u.test(id) && !Object.hasOwn(Object.prototype, id);

export const isCodexConnectorId = (id: unknown): id is string =>
  isConnectorId(id) && /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id);

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** The file as nested grants, the first format moved over; null when it can't be read. */
function read(): Grants | null {
  let data: unknown;
  try {
    data = readJson<unknown>(appFiles.providerConnectors(), {});
  } catch {
    return null;
  }
  if (!isObject(data)) return null;
  const grants: Grants = Object.create(null);
  const put = (vault: string, space: string, slot: string, ids: unknown) => {
    if (!Array.isArray(ids)) return;
    ((grants[vault] ??= Object.create(null))[space] ??= Object.create(null))[slot] = ids.filter((id): id is string => typeof id === "string");
  };
  for (const [key, value] of Object.entries(data)) {
    const legacy = legacyKey(key);
    if (legacy) put(legacy.vault, legacy.space, `${legacy.provider}:${legacy.instance}`, value);
    else if (isObject(value)) {
      for (const [space, slots] of Object.entries(value)) {
        if (isObject(slots)) for (const [slot, ids] of Object.entries(slots)) put(key, space, slot, ids);
      }
    }
  }
  return grants;
}

function legacyKey(key: string): { vault: string; space: string; provider: string; instance: string } | undefined {
  if (!key.startsWith("[")) return undefined;
  try {
    const parts = JSON.parse(key) as unknown;
    if (Array.isArray(parts) && parts.length === 4 && parts.every((p) => typeof p === "string")) {
      const [vault, space, provider, instance] = parts as string[];
      return { vault: vault!, space: space!, provider: provider!, instance: instance! };
    }
  } catch {
    // Not a key from the first format.
  }
  return undefined;
}

const vaultKey = () => persistedPath(realpath(vaultRoot()));

export function providerConnectorAccess(space: string, provider: ConnectorProvider, instance: string): string[] {
  const saved = read()?.[vaultKey()]?.[space]?.[`${provider}:${instance}`] ?? [];
  return [...new Set(saved.filter(provider === "codex" ? isCodexConnectorId : isConnectorId))].slice(0, MAX_PER_PROVIDER);
}

export function setProviderConnectorAccess(space: string, provider: ConnectorProvider, instance: string, id: string, enabled: boolean): string[] {
  spaceDir(space);
  if (!(provider === "codex" ? isCodexConnectorId(id) : isConnectorId(id))) throw new Refusal("That isn’t a connector Phaethon knows.");
  const grants = read();
  if (!grants) throw new Refusal("provider-connectors.json has a typing mistake, so Phaethon won’t change it. Fix it in a text editor or delete it, then try again.");
  const ids = new Set(providerConnectorAccess(space, provider, instance));
  if (enabled) ids.add(id);
  else ids.delete(id);
  if (ids.size > MAX_PER_PROVIDER) throw new Refusal(`A space can use at most ${MAX_PER_PROVIDER} connectors from each provider.`);
  const next = [...ids];
  ((grants[vaultKey()] ??= Object.create(null))[space] ??= Object.create(null))[`${provider}:${instance}`] = next;
  writeFileAtomic(appFiles.providerConnectors(), prettyJson(grants) + "\n");
  return next;
}
