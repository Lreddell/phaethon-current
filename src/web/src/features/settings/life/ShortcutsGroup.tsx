import { useState } from "react";
import { useNav } from "@/app/store";
import { cleanMessage } from "@/components/errors";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { AppMark } from "@/components/mail-mark";
import { SkeletonRows } from "@/components/skeletons";
import { toast } from "@/components/toast";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { getShortcuts, setAllowedShortcuts } from "@/features/life/api";
import { EmptyRow, Loader, SettingsGroup, useLoad } from "../ui";
import { SpaceSelect, type SpaceLite } from "./shared";

export function ShortcutsGroup({ spaces }: { spaces: SpaceLite[] }) {
  const active = useNav((s) => s.activeSpace);
  const state = useLoad(() => getShortcuts(), [], "workflows:shortcuts");
  const [space, setSpace] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState<string | null>(null);
  const chosen = space ?? (spaces.some((s) => s.id === active) ? active : spaces[0]?.id) ?? null;
  const allowedMap = (state.data?.allowed && !Array.isArray(state.data.allowed) ? state.data.allowed : {}) as Record<string, string[]>;
  const allowed = chosen ? (allowedMap[chosen] ?? []) : [];
  const toggle = async (name: string, on: boolean) => {
    if (!chosen || !state.data) return;
    const before = state.data;
    const next = on ? [...allowed, name] : allowed.filter((n) => n !== name);
    state.setData({ ...before, allowed: { ...allowedMap, [chosen]: next } });
    setSaving(name);
    try {
      const r = await setAllowedShortcuts(chosen, next);
      state.setData({ ...before, allowed: r.allowed });
    } catch (e) {
      state.setData(before);
      toast.error("Couldn’t change that shortcut", cleanMessage(e));
    } finally {
      setSaving(null);
    }
  };
  return (
    <SettingsGroup
      label={
        <span className="inline-flex items-center gap-1.5">
          <AppMark app="shortcuts" className="size-4" />
          Shortcuts agents may run
        </span>
      }
      action={spaces.length ? <SpaceSelect value={chosen} onChange={(id) => { setSpace(id); setQuery(""); }} spaces={spaces} label="Space" className="h-7 w-36 sm:min-h-6" /> : null}>
      <Loader state={state} errorTitle="Couldn’t list your shortcuts" skeleton={<SkeletonRows count={3} className="px-3 py-2" />}>
        {(d) => {
          if (d.error && !d.names.length) return <EmptyRow>{d.error}</EmptyRow>;
          if (!d.names.length) return <EmptyRow>No shortcuts in the Shortcuts app.</EmptyRow>;
          if (!chosen) return <EmptyRow>Make a space first.</EmptyRow>;
          const q = query.trim().toLowerCase();
          // Ticked ones first, so what a space may run is visible without scrolling.
          const names = d.names.filter((n) => !q || n.toLowerCase().includes(q)).sort((a, b) => Number(allowed.includes(b)) - Number(allowed.includes(a)) || a.localeCompare(b));
          return (
            <>
              {d.names.length > 8 ? (
                <div className="relative px-3 py-2">
                  <Icon icon={icons.search} className="-translate-y-1/2 pointer-events-none absolute top-1/2 left-5.5 z-10 size-3.5 text-muted-foreground" />
                  <Input size="sm" value={query} placeholder="Search shortcuts" aria-label="Search shortcuts" className="*:data-[slot=input]:ps-8" onChange={(e) => setQuery(e.target.value)} />
                </div>
              ) : null}
              <div className="max-h-80 divide-y overflow-y-auto">
                {names.map((n) => {
                  const id = `shortcut-${n}`;
                  return (
                    <label key={n} htmlFor={id} className="flex min-h-9 cursor-pointer items-center gap-3 px-3 py-1.5 hover:bg-accent">
                      <Checkbox id={id} checked={allowed.includes(n)} disabled={saving !== null} onCheckedChange={(v) => void toggle(n, v === true)} />
                      <span className="min-w-0 flex-1 truncate text-sm">{n}</span>
                      {saving === n ? <Spinner size="sm" tone="muted" /> : null}
                    </label>
                  );
                })}
                {names.length === 0 ? <EmptyRow>No shortcut matches “{query.trim()}”.</EmptyRow> : null}
              </div>
            </>
          );
        }}
      </Loader>
    </SettingsGroup>
  );
}
