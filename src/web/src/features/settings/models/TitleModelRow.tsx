import { useEffect, useMemo } from "react";
import { Select, SelectGroup, SelectGroupLabel, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { ModelPick } from "@/features/chat/api";
import { pickName, useCatalog } from "@/features/chat/catalog";
import { Row } from "../ui";

/**
 * Which model writes conversation titles. "Smallest available" is the
 * default: the smallest model of whichever provider answers the conversation.
 * Any model of a provider that is set up can be chosen instead.
 */

const AUTO = "auto";
const SEP = "\u0000";
const encode = (p: ModelPick) => `${p.backend}${SEP}${p.model ?? ""}`;

export function TitleModelRow({ value, pending, onChange }: { value: ModelPick | null; pending: boolean; onChange: (pick: ModelPick | null) => void }) {
  const groups = useCatalog((s) => s.groups);
  const load = useCatalog((s) => s.load);
  const loadModels = useCatalog((s) => s.loadModels);
  useEffect(() => void load(), [load]);
  // A model list is read when the menu opens, as the composer's picker does.
  const open = () => {
    for (const g of useCatalog.getState().groups) if (g.ready) void loadModels(g.id);
  };
  const ready = useMemo(() => groups.filter((g) => g.ready).map((g) => ({ ...g, models: g.models.filter((m) => m.model !== null) })), [groups]);
  const current = value ? encode(value) : AUTO;
  const picked = (v: string | null) => {
    if (v === null || v === current) return;
    if (v === AUTO) return onChange(null);
    for (const g of ready) {
      const m = g.models.find((x) => encode({ backend: x.backend, model: x.model, effort: null }) === v);
      if (m) return onChange({ backend: m.backend, model: m.model, effort: null });
    }
  };
  return (
    <Row label="Model">
      <Select value={current} onValueChange={picked} onOpenChange={(o) => o && open()} disabled={pending}>
        <SelectTrigger size="sm" aria-label="Model for conversation titles" className="w-56" data-testid="title-model">
          <SelectValue>{() => (value ? pickName(groups, value) : "Smallest available")}</SelectValue>
        </SelectTrigger>
        <SelectPopup>
          <SelectItem value={AUTO}>Smallest available</SelectItem>
          {ready.map((g) =>
            g.models.length ? (
              <SelectGroup key={g.id}>
                <SelectGroupLabel>{g.name}</SelectGroupLabel>
                {g.models.map((m) => (
                  <SelectItem key={`${g.id}:${m.model}`} value={encode({ backend: m.backend, model: m.model, effort: null })}>
                    {m.name}
                  </SelectItem>
                ))}
              </SelectGroup>
            ) : null,
          )}
        </SelectPopup>
      </Select>
    </Row>
  );
}
