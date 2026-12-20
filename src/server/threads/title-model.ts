import { configDirFor } from "../cli/instances.ts";
import { listModels as listCliModels } from "../cli/models.ts";
import * as anthropic from "../providers/anthropic.ts";
import { readKey } from "../providers/build.ts";
import * as openai from "../providers/openai.ts";
import { baseUrl, isLoopback, keyFor, modelForSpace as refForSpace, parseRef, savedRef, type Preset } from "../providers/presets.ts";
import { readSettings } from "../settings/settings.ts";
import { cliOfBackend } from "../cli/cli.ts";
import { parsePick, type ModelPick } from "./pick.ts";

/**
 * Which model writes a conversation's title. A title is a few words, so it is
 * never written by the model the conversation thinks with: by default it goes
 * to the smallest model of the same provider or coding agent (Haiku for
 * Claude, a mini or nano for OpenAI, Flash for Gemini), found in the list the
 * provider itself gives, and Settings › AI & Models can name another
 * (`titleModel` in settings.json). Only when a provider lists no smaller model
 * (one local model, a custom server) does the conversation's own model write
 * it, at its lowest effort.
 */

type Listed = { id: string; name?: string; reasoningEfforts?: string[] };

/**
 * How small a model is by its name: 0 for the smallest tier (nano, lite), 1
 * for the small tier (haiku, mini, flash), null for everything else. Names are
 * all a model list gives; no price comes with it.
 */
export function smallTier(id: string, name = ""): 0 | 1 | null {
  const s = `${id} ${name}`.toLowerCase();
  // Not chat models, or not small ones despite the word (GLM 5 "Flash" is that family's largest).
  if (/embed|rerank|whisper|tts|audio|image|vision-only|guard|moderation|transcribe|realtime/.test(s)) return null;
  if (/glm[\s._-]*[5-9]/.test(s)) return null;
  if (/(?<![a-z])(nano|lite|tiny)(?![a-z])/.test(s)) return 0;
  if (/(?<![a-z])(haiku|mini|flash|small|instant|spark)(?![a-z])/.test(s)) return 1;
  return null;
}

/** "5.5" from claude-haiku-5-5, gpt-5.5-mini or gemini-3.5-flash; 0 when the name carries no version. */
function version(id: string): number {
  const m = /(\d{1,2})(?:[.-](\d{1,2}))?(?!\d)/.exec(id);
  return m ? Number(m[1]) + (m[2] ? Number(m[2]) / 100 : 0) : 0;
}

/** The smallest model of a list: the smallest tier there is, its newest version, a released one before a preview. */
export function smallest<T extends Listed>(models: T[]): T | undefined {
  let best: { m: T; tier: number; v: number; preview: boolean; at: number } | undefined;
  models.forEach((m, at) => {
    const tier = smallTier(m.id, m.name);
    if (tier === null) return;
    const c = { m, tier, v: version(m.id), preview: /preview|exp|beta|latest/.test(m.id.toLowerCase()), at };
    if (
      !best ||
      c.tier < best.tier ||
      (c.tier === best.tier && (c.preview !== best.preview ? !c.preview : c.v !== best.v ? c.v > best.v : c.at < best.at))
    ) {
      best = c;
    }
  });
  return best?.m;
}

const ORDER = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"];
const lowest = (efforts: string[] | undefined): string | null => (efforts?.length ? ([...efforts].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b))[0] ?? null) : null);

// A provider's model list changes rarely and can take a CLI start or a network call to read.
const TTL = 60 * 60_000;
const lists = new Map<string, { at: number; models: Listed[] }>();

async function cached(key: string, read: () => Promise<Listed[]>): Promise<Listed[]> {
  const hit = lists.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.models;
  const models = await read();
  lists.set(key, { at: Date.now(), models });
  return models;
}

/** Tests: forget the lists read so far. */
export function resetTitleModels(): void {
  lists.clear();
}

async function providerModels(p: Preset): Promise<Listed[]> {
  const settings = readSettings();
  const base = baseUrl(settings, p);
  let key: string | undefined;
  try {
    key = p.id === "anthropic" ? (readKey("anthropic") ?? undefined) : keyFor(p, base, readKey);
  } catch {
    key = undefined;
  }
  return p.id === "anthropic" ? anthropic.modelsOrFallback(base, key) : openai.listModels(p, base, key);
}

export type TitleLists = {
  provider?: (p: Preset) => Promise<Listed[]>;
  cli?: (cli: "claude" | "codex" | "gemini") => Promise<Listed[]>;
};

/**
 * The pick that writes titles for a conversation answered by `pick`: the one
 * chosen in settings, else the smallest model of the same provider or coding
 * agent. Never throws: when a list can't be read, the conversation's own
 * model at its lowest effort is the answer.
 */
export async function titlePick(space: string, pick: ModelPick, read: TitleLists = {}): Promise<ModelPick> {
  const chosen = parsePick(readSettings().titleModel);
  // Phaethon's own one-shot calls think hard unless told otherwise.
  if (chosen) return { ...chosen, effort: chosen.effort ?? (chosen.backend === "phaethon" ? "low" : null) };
  const cli = cliOfBackend(pick.backend);
  if (cli === "claude") return { backend: pick.backend, model: "haiku", effort: null };
  if (cli) {
    const own: ModelPick = { ...pick, effort: null };
    try {
      const models = await cached(cli, () => (read.cli ? read.cli(cli) : listCliModels(cli, configDirFor(cli)).then((c) => c.models)));
      const small = smallest(models);
      if (small) return { backend: pick.backend, model: small.id, effort: lowest(small.reasoningEfforts) };
      own.effort = lowest(models.find((m) => m.id === pick.model)?.reasoningEfforts);
    } catch {
      // the conversation's own model, below
    }
    return own;
  }
  const own: ModelPick = { ...pick, effort: "low" };
  try {
    const ref = pick.model ? parseRef(pick.model) : refForSpace(space);
    if (!ref) return own;
    const p = ref.provider;
    // A model on this computer costs nothing to ask, and loading a second one beside it does.
    if (isLoopback(baseUrl(readSettings(), p))) return own;
    let models = await cached(`provider:${p.id}`, () => (read.provider ?? providerModels)(p));
    // A router lists every vendor's models as vendor/model: stay with the vendor the conversation uses.
    const vendor = ref.model.includes("/") ? `${ref.model.split("/")[0]}/` : null;
    if (vendor) models = models.filter((m) => m.id.startsWith(vendor));
    const small = smallest(models);
    if (!small) return own;
    return { backend: "phaethon", model: savedRef({ provider: p, model: small.id }), effort: "low" };
  } catch {
    return own;
  }
}
