import { useEffect, useRef } from "react";
import { create } from "zustand";
import { invoke } from "@/lib/core";
import type { Backend } from "./api";
import { cliOfBackend, type UsageWindow } from "./lib/usage-warning";

/**
 * The plan limits of the coding agent a conversation answers with, for the
 * composer's warnings. Reading them starts the agent's CLI, so a reading is
 * reused: five minutes as conversations open, one minute after a reply
 * (which is when the numbers move). Nothing polls while the app sits idle,
 * and the core keeps its own reading per account (cli/instances.ts ›
 * cachedUsage), so two windows never start two probes.
 */

type Cli = "claude" | "codex" | "gemini";
export type PlanUsage = { available: boolean; windows: UsageWindow[]; reason: string | null };
type Entry = { usage?: PlanUsage; at: number; loading: boolean };

const OPEN_AGE_SECS = 300;
const AFTER_REPLY_AGE_SECS = 60;

type UsageStore = {
  byCli: Partial<Record<Cli, Entry>>;
  /** Reads `cli`'s limits unless a reading newer than `maxAgeSecs` is already here. */
  refresh(cli: Cli, maxAgeSecs?: number): Promise<void>;
};

export const useUsage = create<UsageStore>((set, get) => ({
  byCli: {},
  async refresh(cli, maxAgeSecs = OPEN_AGE_SECS) {
    const cur = get().byCli[cli];
    if (cur?.loading || (cur && Date.now() - cur.at < maxAgeSecs * 1000)) return;
    set((s) => ({ byCli: { ...s.byCli, [cli]: { usage: cur?.usage, at: cur?.at ?? 0, loading: true } } }));
    try {
      const usage = await invoke<PlanUsage>("agent_usage", { cli, maxAgeSecs });
      set((s) => ({ byCli: { ...s.byCli, [cli]: { usage, at: Date.now(), loading: false } } }));
    } catch {
      // No reading is no warning; the next check asks again.
      set((s) => ({ byCli: { ...s.byCli, [cli]: { usage: cur?.usage, at: Date.now(), loading: false } } }));
    }
  },
}));

/**
 * The usage windows of `backend`'s account (empty for Phaethon's own agent, or
 * when the agent reports none). Read when the conversation's assistant is
 * known or changes, when the window gets focus again, and after each reply.
 */
export function usePlanUsage(backend: Backend | undefined, running: boolean): UsageWindow[] {
  const cli = cliOfBackend(backend);
  const refresh = useUsage((s) => s.refresh);
  const usage = useUsage((s) => (cli ? s.byCli[cli]?.usage : undefined));
  useEffect(() => {
    if (!cli) return;
    void refresh(cli);
    const onFocus = () => void refresh(cli);
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [cli, refresh]);
  const was = useRef(running);
  useEffect(() => {
    if (was.current && !running && cli) void refresh(cli, AFTER_REPLY_AGE_SECS);
    was.current = running;
  }, [running, cli, refresh]);
  return usage?.available ? usage.windows : NONE;
}

const NONE: UsageWindow[] = [];

if (import.meta.env.DEV && typeof window !== "undefined") {
  window.__phaethon = { ...(window.__phaethon ?? {}), usage: useUsage };
}
