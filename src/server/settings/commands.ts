import { commands, messageOf, Refusal } from "../rpc/registry.ts";
import { vaultRoot } from "../core/vault.ts";
import { telemetry } from "../telemetry/client.ts";
import { parsePick } from "../threads/pick.ts";
import { isValidAppearance, parseBackend, readSettings, setSetting, validateAppearance, type VaultSettings } from "./settings.ts";

/**
 * The provider half of `settings_get` (`hasAnthropicKey`, `model`, `provider`,
 * `defaultModel`, `providerReady`, `providers`) belongs to the providers
 * module, which installs it here with `setProviderSettingsView`. Until it
 * does, the fields come from settings.json alone, with no keys and no presets.
 */
export type ProviderSettingsView = {
  hasAnthropicKey: boolean;
  model: string;
  provider: string;
  defaultModel: string | null;
  providerReady: boolean;
  providers: unknown[];
};

type ProviderPart = (settings: VaultSettings) => ProviderSettingsView | Promise<ProviderSettingsView>;

let providerPart: ProviderPart = (s) => ({
  hasAnthropicKey: false,
  model: s.model ?? "",
  provider: s.provider ?? "anthropic",
  defaultModel: s.model,
  providerReady: false,
  providers: [],
});

export function setProviderSettingsView(part: ProviderPart): void {
  providerPart = part;
}

commands({
  settings_get: async () => {
    const s = readSettings();
    const providers = await providerPart(s);
    return {
      backend: s.backend,
      autoFallback: s.autoFallback,
      titleModel: parsePick(s.titleModel),
      school: s.school,
      ...providers,
      appearance: s.appearance !== undefined && isValidAppearance(s.appearance) ? s.appearance : {},
      vaultPath: vaultRoot(),
      version: process.env.PHAETHON_VERSION ?? "0.0.0-dev",
    };
  },

  appearance_set: ({ appearance }: { appearance: unknown }) => {
    try {
      validateAppearance(appearance);
    } catch (e) {
      throw new Refusal(messageOf(e));
    }
    try {
      setSetting("appearance", appearance);
    } catch (e) {
      throw new Refusal(`Could not save your appearance settings: ${messageOf(e)}`);
    }
    return null;
  },

  settings_set_backend: ({ backend }: { backend: unknown }) => {
    const chosen = parseBackend(backend);
    if (!chosen) throw new Refusal("That isn’t an assistant Phaethon knows.");
    const current = readSettings();
    try {
      setSetting("backend", chosen);
      if (chosen !== current.backend) {
        telemetry.capture("usage", "action_completed", {
          action: "model_switched",
          provider: chosen === "phaethon" ? (current.provider ?? "anthropic") : chosen,
        });
      }
    } catch (e) {
      throw new Refusal(`Could not save the setting: ${messageOf(e)}`);
    }
    return null;
  },

  settings_set_auto_fallback: ({ enabled }: { enabled: unknown }) => {
    if (typeof enabled !== "boolean") throw new Refusal("Auto-fallback must be enabled or disabled.");
    try {
      setSetting("autoFallback", enabled);
    } catch (e) {
      throw new Refusal(`Could not save the setting: ${messageOf(e)}`);
    }
    return null;
  },

  /** The model that writes conversation titles; null goes back to the smallest of each conversation's provider. */
  settings_set_title_model: ({ pick }: { pick: unknown }) => {
    const chosen = pick === null || pick === undefined ? null : parsePick(pick);
    if (pick !== null && pick !== undefined && !chosen) throw new Refusal("That isn’t a model Phaethon knows how to use.");
    try {
      // Only the model matters here: titles are always written at the lowest effort.
      setSetting("titleModel", chosen ? { backend: chosen.backend, model: chosen.model, effort: null } : undefined);
    } catch (e) {
      throw new Refusal(`Could not save the setting: ${messageOf(e)}`);
    }
    return null;
  },

  settings_set_school: ({ school }: { school: unknown }) => {
    const clean = school === null || school === undefined || school === "" ? null : typeof school === "string" ? school.trim().toLowerCase() : undefined;
    if (clean === undefined || (clean !== null && clean !== "iu")) {
      throw new Refusal("That isn’t a school profile Phaethon recognizes.");
    }
    try {
      setSetting("school", clean);
    } catch (e) {
      throw new Refusal(`Could not save the setting: ${messageOf(e)}`);
    }
    return null;
  },
});
