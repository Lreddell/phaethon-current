import path from "node:path";
import { appFiles, spaceDir, vaultRoot } from "../core/vault.ts";
import { readJson, realpath, writeJsonAtomic } from "../core/fsx.ts";
import { persistedPath } from "../fullaccess/fullaccess.ts";
import { Refusal } from "../rpc/registry.ts";
import type { ConnectorProvider } from "#shared/provider-connectors.ts";

const FILE = () => path.join(appFiles.dir(), "provider-connectors.json");
export const isConnectorId = (id: unknown): id is string =>
  typeof id === "string" && id.length > 0 && id.length <= 160 && id.trim() === id
    && !/[\p{Cc}\p{Cf}]/u.test(id) && !Object.hasOwn(Object.prototype, id);

export const isCodexConnectorId = (id: unknown): id is string =>
  isConnectorId(id) && /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id);

function read() {
  try {
    const data = readJson<unknown>(FILE(), {});
    if (data && typeof data === "object" && !Array.isArray(data)) return data as Record<string, unknown>;
  } catch {
    // Missing or invalid local preferences grant no connector access.
  }
  return {};
}

function key(space: string, provider: ConnectorProvider, instance: string) {
  return JSON.stringify([persistedPath(realpath(vaultRoot())), space, provider, instance]);
}

export function providerConnectorAccess(space: string, provider: ConnectorProvider, instance: string): string[] {
  const saved = read()[key(space, provider, instance)];
  return Array.isArray(saved)
    ? [...new Set(saved.filter(provider === "codex" ? isCodexConnectorId : isConnectorId))].slice(0, 100)
    : [];
}

export function setProviderConnectorAccess(space: string, provider: ConnectorProvider, instance: string, id: string, enabled: boolean): string[] {
  spaceDir(space);
  if (!(provider === "codex" ? isCodexConnectorId(id) : isConnectorId(id))) throw new Refusal("Invalid connector ID.");
  const ids = new Set(providerConnectorAccess(space, provider, instance));
  if (enabled) ids.add(id);
  else ids.delete(id);
  if (ids.size > 100) throw new Refusal("A space can use at most 100 connectors from each provider.");
  const next = [...ids];
  writeJsonAtomic(FILE(), { ...read(), [key(space, provider, instance)]: next });
  return next;
}
