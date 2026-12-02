import { create } from "zustand";
import { errorText, invoke } from "@/lib/core";
import { type CliModels, type CliStatus } from "@/features/settings/agents/api";
import { getSettings, listModels, SETTINGS_CHANGED_EVENT, type ModelInfo, type ProviderId, type Settings } from "@/features/settings/providers/api";
import { isAdded, providerModel, readableModel, splitRef, toRef } from "@/features/settings/providers/logic";
import { cleanModelTitle, modelSemantics, type ModelBadge } from "./model-semantics";
import type { Backend, ModelPick } from "./api";

/**
 * What the composer's model picker offers: every provider set up for
 * Phaethon's own agent and every coding agent on this computer, each with its
 * models (loaded when first needed), plain-English semantic guidance, and the
 * reasoning levels a model takes.
 */

export type CatalogModel = {
  /** The pick this row makes (effort filled in by the picker). */
  backend: Backend;
  model: string | null;
  name: string;
  badge?: ModelBadge | null;
  summary?: string | null;
  keywords?: string;
  efforts: string[];
  defaultEffort?: string;
};

export type CatalogGroup = {
  id: string;
  name: string;
  backend: Backend;
  /** True when this provider or coding agent is ready to answer right now (`need === null`). */
  ready: boolean;
  /** What still has to happen before it can answer, or null when ready. */
  need: string | null;
  needAction?: "providers" | "agents";
  status: "idle" | "loading" | "ready" | "error";
  error?: string;
  note?: string;
  models: CatalogModel[];
};

type Catalog = {
  status: "idle" | "loading" | "ready" | "error";
  error?: string;
  settings?: Settings;
  /** Whether automatic model fallback is enabled (defaults to true). */
  autoFallback: boolean;
  groups: CatalogGroup[];
  load(force?: boolean): Promise<void>;
  loadModels(groupId: string): Promise<void>;
};

const OWN_EFFORTS = ["low", "medium", "high"];
const CLI_BACKEND = { claude: "claude-cli", codex: "codex-cli", gemini: "gemini-cli" } as const;

function friendlyCliName(cli: "claude" | "codex" | "gemini", school?: string | null): string {
  if (cli === "claude") return "Claude";
  if (cli === "codex") return school === "iu" ? "ChatGPT Edu" : "ChatGPT";
  return "Google Gemini";
}

function friendlyProviderName(id: ProviderId, fallback: string): string {
  if (id === "reallms") return "IU Campus AI";
  return fallback;
}

const displayModelName = (id: string, name?: string) => cleanModelTitle(name && name !== id ? name : readableModel(id), id);

function ownModels(provider: ProviderId, list: ModelInfo[]): CatalogModel[] {
  return list.map((m, idx) => {
    const raw = displayModelName(m.id, m.name);
    const sem = modelSemantics({ id: m.id, name: raw, provider, rankIndex: list.length > 1 ? idx : undefined, sees: m.sees });
    return {
      backend: "phaethon",
      model: toRef(provider, m.id),
      name: sem.title,
      badge: sem.badge,
      summary: m.description || sem.summary,
      keywords: sem.keywords,
      efforts: provider === "anthropic" ? OWN_EFFORTS : (m.reasoningEfforts ?? []).filter((e) => OWN_EFFORTS.includes(e)),
      defaultEffort: provider === "anthropic" ? "medium" : m.defaultReasoningEffort,
    };
  });
}

function cliModels(cli: "claude" | "codex" | "gemini", catalog: CliModels, school?: string | null): CatalogModel[] {
  const backend = CLI_BACKEND[cli];
  const groupName = friendlyCliName(cli, school);
  const rows: CatalogModel[] = catalog.models.map((m, idx) => {
    const raw = displayModelName(m.id, m.name);
    const sem = modelSemantics({ id: m.id, name: raw, provider: cli, rankIndex: idx });
    return {
      backend,
      model: m.id,
      name: sem.title,
      badge: sem.badge,
      summary: m.description || sem.summary,
      keywords: sem.keywords,
      efforts: m.reasoningEfforts ?? [],
      defaultEffort: m.defaultReasoningEffort,
    };
  });
  const def = catalog.models.find((m) => m.id === catalog.defaultModel);
  const defSem = modelSemantics({ name: `${groupName} default`, isDefault: true });
  return [
    {
      backend,
      model: null,
      name: defSem.title,
      badge: defSem.badge,
      summary: defSem.summary,
      keywords: defSem.keywords,
      efforts: def?.reasoningEfforts ?? [],
      defaultEffort: def?.defaultReasoningEffort,
    },
    ...rows,
  ];
}

// An account refresh invalidates model requests started for the previous account.
let generation = 0;

export const useCatalog = create<Catalog>((set, get) => ({
  status: "idle",
  autoFallback: false,
  groups: [],

  async load(force = false) {
    if (!force && (get().status === "loading" || get().status === "ready")) return;
    const current = ++generation;
    set({ status: "loading", error: undefined });
    try {
      const [settings, clis] = await Promise.all([getSettings(), invoke<CliStatus[]>("agent_clis_status").catch(() => [] as CliStatus[])]);
      if (current !== generation) return;
      const prev = new Map(get().groups.map((g) => [g.id, g]));
      const activeGroupId = settings.backend === "phaethon" ? settings.provider : settings.backend;

      const own: CatalogGroup[] = settings.providers
        .filter((p) => isAdded(p) || p.id === settings.provider || p.id === "anthropic")
        .map((p) => {
          const old = prev.get(p.id);
          const chosen = providerModel(p, settings);
          const need = p.ready
            ? null
            : p.editableBase && !p.baseUrl
              ? "Needs a server address"
              : p.key === "required" && !p.hasKey
                ? "Needs an API key"
                : "Not set up";
          return {
            id: p.id,
            name: friendlyProviderName(p.id, p.name),
            backend: "phaethon" as Backend,
            ready: need === null,
            need,
            needAction: "providers" as const,
            status: old && !force ? old.status : "idle",
            error: old?.error,
            models: old && !force ? old.models : chosen ? ownModels(p.id, [{ id: chosen, name: readableModel(chosen) }]) : [],
          };
        });

      const agents: CatalogGroup[] = clis
        .filter((c): c is CliStatus & { id: "claude" | "codex" | "gemini" } => c.id !== "opencode" && c.supported)
        .map((c) => {
          const id = CLI_BACKEND[c.id];
          const old = prev.get(id);
          const need = !c.installed ? "Not set up" : c.loggedIn === true ? null : "Not signed in";
          return {
            id,
            name: friendlyCliName(c.id, settings.school),
            backend: id,
            ready: need === null,
            need,
            needAction: "agents" as const,
            status: old && !force ? old.status : "idle",
            error: old?.error,
            models: old && !force ? old.models : [],
          };
        });

      const groups = [...own, ...agents].sort((a, b) => {
        if (a.ready !== b.ready) return a.ready ? -1 : 1;
        if (a.id === activeGroupId) return -1;
        if (b.id === activeGroupId) return 1;
        return 0;
      });

      set({ status: "ready", settings, autoFallback: settings.autoFallback ?? false, groups });
    } catch (e) {
      if (current === generation) set({ status: "error", error: errorText(e) });
    }
  },

  async loadModels(groupId) {
    const g = get().groups.find((x) => x.id === groupId);
    if (!g || g.status === "loading" || g.status === "ready") return;
    const current = generation;
    const patch = (p: Partial<CatalogGroup>) => {
      if (current === generation) set((s) => ({ groups: s.groups.map((x) => (x.id === groupId ? { ...x, ...p } : x)) }));
    };
    patch({ status: "loading", error: undefined });
    try {
      if (g.backend === "phaethon") {
        const list = await listModels(g.id as ProviderId);
        const models = ownModels(g.id as ProviderId, list);
        // Keep the provider's chosen model even if the list doesn't name it.
        const keep = g.models.filter((m) => !models.some((x) => x.model === m.model));
        patch({ status: "ready", models: [...keep, ...models] });
      } else {
        const cli = g.backend.slice(0, -4) as "claude" | "codex" | "gemini";
        const catalog = await invoke<CliModels>("agent_cli_models", { cli });
        patch({ status: "ready", models: cliModels(cli, catalog, get().settings?.school), note: catalog.note });
      }
    } catch (e) {
      patch({ status: "error", error: errorText(e) });
    }
  },
}));

if (typeof window !== "undefined") {
  window.addEventListener(SETTINGS_CHANGED_EVENT, () => void useCatalog.getState().load(true));
}

/** The group a pick belongs to (its provider, or its coding agent). */
export function groupIdOf(pick: ModelPick): string {
  if (pick.backend !== "phaethon") return pick.backend;
  return pick.model ? splitRef(pick.model).provider : (useCatalog.getState().settings?.provider ?? "anthropic");
}

/** The catalog row for a pick, if it's loaded. */
export function findModel(groups: CatalogGroup[], pick: ModelPick): CatalogModel | undefined {
  return groups.find((g) => g.id === groupIdOf(pick))?.models.find((m) => m.model === pick.model);
}

/** A pick's model as words: "Claude Opus 5.5", "GPT-OSS 120B", "ChatGPT default". */
export function pickName(groups: CatalogGroup[], pick: ModelPick): string {
  const found = findModel(groups, pick);
  if (found) return found.name;
  if (pick.backend === "phaethon") return pick.model ? cleanModelTitle(readableModel(splitRef(pick.model).model), splitRef(pick.model).model) : "Default model";
  const cli = pick.backend.slice(0, -4) as "claude" | "codex" | "gemini";
  return pick.model ? cleanModelTitle(readableModel(pick.model), pick.model) : `${friendlyCliName(cli, useCatalog.getState().settings?.school)} default`;
}

/** Maps a catalog group id to a Settings › AI & Models deep-link target. */
export function targetForGroup(groupId: string): { brand: string; mode: "subscription" | "api" } {
  switch (groupId) {
    case "claude-cli":
      return { brand: "claude", mode: "subscription" };
    case "anthropic":
      return { brand: "claude", mode: "api" };
    case "codex-cli":
      return { brand: "openai", mode: "subscription" };
    case "openai":
      return { brand: "openai", mode: "api" };
    case "gemini-cli":
      return { brand: "google", mode: "subscription" };
    case "google":
      return { brand: "google", mode: "api" };
    default:
      return { brand: groupId, mode: "api" };
  }
}

export const EFFORT_LABEL: Record<string, string> = {
  none: "None",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
  ultra: "Ultra",
};
