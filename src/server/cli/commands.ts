import fs from "node:fs";
import path from "node:path";
import { homeDir } from "../env.ts";
import { onStart } from "../lifecycle.ts";
import { log } from "../log.ts";
import { cancel, isSpaceBusy, whileIdle } from "../core/runs.ts";
import { isValidSpaceId, spaceDir, spacesRoot } from "../core/vault.ts";
import { commands, Refusal } from "../rpc/registry.ts";
import { Channel } from "../rpc/channel.ts";
import { readSettings } from "../settings/settings.ts";
import { telemetry } from "../telemetry/client.ts";
import { CLI, CLI_IDS, cliName, cliOfBackend, isCliId, loginCommand, type CliId } from "./cli.ts";
import { claudeHome, importConversations, importOnce, offered } from "./import.ts";
import * as instances from "./instances.ts";
import { listModels } from "./models.ts";
import { isConnectorId, providerConnectorAccess, setProviderConnectorAccess } from "./provider-connector-access.ts";
import { loadProviderCatalog } from "./provider-connector-protocol.ts";
import { commonBinDirs, findBinary, findOnPath, isExecutable } from "./process.ts";
import { installCli, installRunKey } from "./install.ts";
import { claudeSignIn, instanceRunKey, runKey, signIn, signInEmail } from "./signin.ts";

/** Bringing in conversations adds new ones only, so it runs beside replies; only one import per space at a time. */
const importKey = (space: string) => `\0import:${space}`;

/**
 * The CLI backends' commands (cli.md §5): status, sign-in and sign-out,
 * connections, model catalogs and bringing in earlier Claude Code
 * conversations. Turns themselves go through the agent worker's
 * `agent_send`, which calls `runCliTurn`.
 */

export type CliStatus = { installed: boolean; path?: string };
export type CliInfo = { id: string; name: string; installed: boolean; loggedIn: boolean | null; loginCommand: string; supported: boolean; ownHome: boolean };

/** Whether a found path is an executable file; never runs it. No `path` key when it isn't. */
export function statusOf(found: string | null): CliStatus {
  return found && isExecutable(found) ? { installed: true, path: found } : { installed: false };
}

export async function clisInfo(): Promise<CliInfo[]> {
  const out = await Promise.all(
    CLI_IDS.map(async (cli): Promise<CliInfo> => {
      const dir = instances.configDirFor(cli);
      const found = instances.binary(cli, dir);
      const bin = found && isExecutable(found) ? found : null;
      let loggedIn: boolean | null = null;
      if (bin && cli === "codex") loggedIn = await instances.codexLoggedIn(bin, dir);
      else if (bin && (cli === "claude" || cli === "gemini")) loggedIn = (await instances.account(cli, dir)).loggedIn;
      return { id: cli, name: cliName(cli), installed: bin !== null, loggedIn, loginCommand: loginCommand(cli, dir), supported: true, ownHome: CLI[cli].ownHome };
    }),
  );
  const home = homeDir();
  const opencode = findOnPath("opencode", [...commonBinDirs(), ...(home ? [path.join(home, ".opencode", "bin")] : [])]);
  out.push({ id: "opencode", name: "OpenCode", installed: opencode !== null, loggedIn: null, loginCommand: "opencode auth login", supported: false, ownHome: false });
  return out;
}

/** How old a usage reading the caller accepts, in milliseconds. */
function usageAge(secs: unknown): number {
  return typeof secs === "number" && Number.isFinite(secs) && secs >= 0 ? secs * 1000 : instances.USAGE_TTL_MS;
}

function cliArg(value: unknown, message: string): CliId {
  if (!isCliId(value)) throw new Refusal(message);
  return value;
}

/** The Claude Code home transcripts are read from: the selected connection's, else the person's. */
function importHome(): string | null {
  return claudeHome(instances.configDirFor("claude"));
}

commands({
  claude_cli_status: () => statusOf(findBinary("claude")),

  agent_clis_status: () => clisInfo(),

  provider_connectors_list: async ({ provider, lifetime }: { provider: unknown; lifetime?: Channel }, { signal }) => {
    if (provider !== "codex" && provider !== "claude") throw new Refusal("Unknown connector provider.");
    try {
      if (!(lifetime instanceof Channel)) return await loadProviderCatalog(provider, signal);
      const cancel = new AbortController();
      lifetime.onClose(() => cancel.abort());
      return await loadProviderCatalog(provider, AbortSignal.any([signal, cancel.signal]));
    } catch (e) {
      throw new Refusal(e instanceof Error ? e.message : "Couldn’t load connectors.");
    }
  },

  provider_connectors_access: ({ space, provider, connection }: { space: string; provider: unknown; connection?: string }) => {
    if (provider !== "codex" && provider !== "claude") throw new Refusal("Unknown connector provider.");
    spaceDir(space);
    const selected = instances.selected(provider).id;
    if (connection && connection !== selected) throw new Refusal("The coding agent connection changed. Refresh connected apps.");
    return providerConnectorAccess(space, provider, selected);
  },

  provider_connectors_set: ({ space, provider, connection, id, enabled }: { space: string; provider: unknown; connection: unknown; id: unknown; enabled: unknown }) => {
    if ((provider !== "codex" && provider !== "claude") || !isConnectorId(id) || typeof enabled !== "boolean") throw new Refusal("Invalid connector selection.");
    if (isSpaceBusy(space)) throw new Refusal("Stop the replies in this space before changing connector access.");
    const selected = instances.selected(provider).id;
    if (connection !== selected) throw new Refusal("The coding agent connection changed. Refresh connected apps.");
    return setProviderConnectorAccess(space, provider, selected, id, enabled);
  },

  agent_cli_sign_in: async ({ cli }: { cli: unknown }) => {
    if (cli !== "codex" && cli !== "gemini") throw new Refusal("Phaethon signs in only to Codex and Antigravity.");
    const home = instances.configDirFor(cli);
    if (!home) throw new Refusal(`Phaethon couldn’t find a folder for ${cliName(cli)}’s own setup.`);
    const started = performance.now();
    try {
      const res = await signIn(cli, home);
      const st = res && typeof res === "object" && "status" in res ? String((res as { status: unknown }).status) : "succeeded";
      telemetry.capture("usage", "integration_event", {
        kind: "cli_sign_in",
        target: cli,
        outcome: st === "signedIn" ? "succeeded" : st === "cancelled" ? "cancelled" : "failed",
        durationMs: Math.min(86_400_000, Math.round(performance.now() - started)),
      });
      return res;
    } catch (e) {
      telemetry.capture("usage", "integration_event", {
        kind: "cli_sign_in",
        target: cli,
        outcome: "failed",
        durationMs: Math.min(86_400_000, Math.round(performance.now() - started)),
      });
      throw e;
    }
  },

  agent_cli_sign_in_cancel: ({ cli }: { cli: unknown }) => (isCliId(cli) ? cancel(runKey(cli)) : false),

  agent_instances_list: () => instances.views(),

  agent_instance_save: ({ instance }: { instance: unknown }) => instances.save(instance),

  agent_instance_select: ({ id }: { id: unknown }) => {
    instances.select(String(id));
    return null;
  },

  /** The CLI's official installer (install.ts); resolves when it finishes or is stopped. */
  agent_cli_install: async ({ cli }: { cli: unknown }) => {
    const id = cliArg(cli, "Unknown coding agent.");
    const started = performance.now();
    try {
      const res = await installCli(id);
      const st = res && typeof res === "object" && "status" in res ? String((res as { status: unknown }).status) : "installed";
      telemetry.capture("usage", "integration_event", {
        kind: "cli_install",
        target: id,
        outcome: st === "installed" ? "succeeded" : st === "cancelled" ? "cancelled" : "failed",
        durationMs: Math.min(86_400_000, Math.round(performance.now() - started)),
      });
      return res;
    } catch (e) {
      telemetry.capture("usage", "integration_event", {
        kind: "cli_install",
        target: id,
        outcome: "failed",
        errorCode: "install_failed",
        durationMs: Math.min(86_400_000, Math.round(performance.now() - started)),
      });
      throw e;
    }
  },

  agent_cli_install_cancel: ({ cli }: { cli: unknown }) => (isCliId(cli) ? cancel(installRunKey(cli)) : false),

  /** `sso` (Claude Code only): through the school's or company's own login page; `email` fills it in. */
  agent_instance_sign_in: async ({ id, sso, email }: { id: unknown; sso?: unknown; email?: unknown }) => {
    const instance = instances.find(String(id));
    const home = instances.requireHome(instance);
    const cli = instances.cliOf(instance.cli);
    const started = performance.now();
    const recordOutcome = (res: unknown, threw = false) => {
      // Another account may answer now: its limits are read again.
      instances.forgetUsage();
      const st = !threw && res && typeof res === "object" && "status" in res ? String((res as { status: unknown }).status) : "failed";
      telemetry.capture("usage", "integration_event", {
        kind: "cli_sign_in",
        target: cli,
        outcome: st === "signedIn" ? "succeeded" : st === "cancelled" ? "cancelled" : "failed",
        durationMs: Math.min(86_400_000, Math.round(performance.now() - started)),
      });
    };
    if (cli === "claude") {
      let address: string | undefined;
      try {
        address = signInEmail(email);
      } catch (e) {
        throw new Refusal((e as Error).message);
      }
      try {
        const res = await claudeSignIn(home, instance.id, { sso: sso === true, email: address });
        recordOutcome(res);
        return res;
      } catch (e) {
        recordOutcome(null, true);
        throw e;
      }
    }
    if (!home) throw new Refusal("Assistant home is unavailable.");
    try {
      const res = await signIn(cli, home);
      recordOutcome(res);
      return res;
    } catch (e) {
      recordOutcome(null, true);
      throw e;
    }
  },

  agent_instance_sign_in_cancel: ({ id }: { id: unknown }) => {
    const instance = instances.list().find((i) => i.id === String(id));
    if (!instance || !isCliId(instance.cli)) return false;
    return instance.cli === "claude" ? cancel(instanceRunKey(instance.id)) : cancel(runKey(instance.cli));
  },

  agent_instance_remove: ({ id }: { id: unknown }) => {
    instances.remove(String(id));
    return null;
  },

  agent_instance_sign_out: async ({ id }: { id: unknown }) => {
    const instance = instances.find(String(id));
    await instances.signOut(instances.cliOf(instance.cli), instances.requireHome(instance));
    instances.forgetUsage();
    return null;
  },

  /** `maxAgeSecs`: how old a reading may be (0 asks the CLI again); five minutes when left out. */
  agent_instance_usage: async ({ id, maxAgeSecs }: { id: unknown; maxAgeSecs?: unknown }) => {
    const instance = instances.find(String(id));
    return instances.cachedUsage(instances.cliOf(instance.cli), instances.requireHome(instance), usageAge(maxAgeSecs));
  },

  /** The plan limits of the account a coding agent answers with (what the composer warns about). */
  agent_usage: async ({ cli, maxAgeSecs }: { cli: unknown; maxAgeSecs?: unknown }) => {
    const id = cliArg(cli, "Phaethon doesn’t know that assistant.");
    return instances.cachedUsage(id, instances.configDirFor(id), usageAge(maxAgeSecs));
  },

  agent_cli_models: ({ cli }: { cli: unknown }) => {
    const id = cliArg(cli, "Phaethon doesn’t know that assistant.");
    return listModels(id, instances.configDirFor(id));
  },

  /** Browse a connection's models without selecting it. */
  agent_instance_models: async ({ id }: { id: unknown }) => {
    const instance = instances.find(String(id));
    return listModels(instances.cliOf(instance.cli), instances.requireHome(instance));
  },

  cli_import_offered: ({ space }: { space: unknown }) => {
    spaceDir(space);
    return offered(space as string, importHome(), cliOfBackend(readSettings().backend) === "claude");
  },

  cli_import_run: async ({ space }: { space: unknown }) => {
    spaceDir(space);
    const home = importHome();
    if (!home) return [];
    return whileIdle(importKey(space as string), () => {
      try {
        const imported = importConversations(space as string, home);
        telemetry.capture("usage", "action_completed", {
          action: "cli_import_ran",
          target: "claude",
          count: Math.min(10_000, imported.length),
        });
        return imported;
      } catch (e) {
        throw new Refusal(`Earlier Claude Code conversations couldn’t be brought in: ${(e as Error).message}`);
      }
    });
  },
});

/** Once per launch, in the background: each space looks once for earlier Claude Code conversations. */
function importAtLaunch(): void {
  const home = importHome();
  if (!home) return;
  let ids: string[];
  try {
    ids = fs.readdirSync(spacesRoot()).filter(isValidSpaceId);
  } catch {
    return;
  }
  for (const id of ids) {
    try {
      spaceDir(id);
    } catch {
      continue;
    }
    whileIdle(importKey(id), () => importOnce(id, home))
      .then((titles) => {
        if (titles?.length) log.info("brought in earlier Claude Code conversations", { space: id, count: titles.length });
      })
      .catch((e) => {
        // A busy space is left to the menu; anything else is only logged.
        log.debug("earlier Claude Code conversations not brought in", { space: id, error: (e as Error).message });
      });
  }
}

onStart("bring in earlier Claude Code conversations", () => {
  setImmediate(importAtLaunch);
});
