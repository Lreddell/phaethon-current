import { useEffect, useRef, useState } from "react";
import type { AccessibleControl, AccessibleWindow, WindowAction, WindowInspection } from "#shared/window-automation";
import { cleanMessage } from "@/components/errors";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { toast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { RowHighlightGroup } from "@/components/ui/row-highlight";
import { SearchField } from "@/components/ui/search-field";
import { invoke } from "@/lib/core";
import { cn } from "@/lib/utils";
import { SmallSelect } from "./life/shared";
import { ConfirmDialog, EmptyRow, Row, SettingsGroup } from "./ui";

/** Each action's verb, on its button and on the confirm that applies it. */
const ACTIONS: Record<WindowAction, string> = { invoke: "Activate", "set-value": "Set text", "scroll-up": "Scroll up", "scroll-down": "Scroll down" };
const QUESTIONS: Record<WindowAction, string> = {
  invoke: "Activate this control?",
  "set-value": "Change this control’s text?",
  "scroll-up": "Scroll up in this control?",
  "scroll-down": "Scroll down in this control?",
};
type Confirmation = { id: string; title: string; name: string; role: string; action: WindowAction; value?: string };

/** One control in the list: its name, then its role in meta; a control with no actions can't be picked. */
function ControlRow({ control, selected, onSelect }: { control: AccessibleControl; selected: boolean; onSelect: () => void }) {
  const pickable = control.actions.length > 0;
  return (
    <button
      type="button"
      aria-pressed={pickable ? selected : undefined}
      disabled={!pickable}
      // The group's one highlight draws the selected fill and glides it between rows.
      data-glide=""
      data-active={selected || undefined}
      onClick={onSelect}
      className={cn(
        "flex min-h-8 w-full min-w-0 items-center gap-3 rounded-md px-2 text-left text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
        pickable ? !selected && "hover:bg-accent" : "text-muted-foreground",
      )}
    >
      <span className="min-w-0 flex-1 truncate">{control.name || control.role}</span>
      {control.name ? <span className="shrink-0 type-meta">{control.role}</span> : null}
    </button>
  );
}

/** Settings › Desktop integrations › Control another app: pick a window, find a control, review an action before it runs. */
export function WindowAutomation({ available }: { available: boolean }) {
  const [windows, setWindows] = useState<AccessibleWindow[] | null>(null);
  const [wanted, setWanted] = useState("");
  const [inspection, setInspection] = useState<WindowInspection | null>(null);
  const [filter, setFilter] = useState("");
  const [controlId, setControlId] = useState("");
  const [text, setText] = useState("");
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const applying = useRef(false);
  const control = inspection?.controls.find((item) => item.id === controlId);
  const query = filter.trim().toLowerCase();
  const matches = inspection?.controls.filter((item) => `${item.name} ${item.role}`.toLowerCase().includes(query)) ?? [];

  // Leaving the section ends access to the window.
  useEffect(
    () => () => {
      void invoke("window_automation_close").catch(() => {});
    },
    [],
  );

  const run = async (which: string, failure: string, work: () => Promise<void>) => {
    setBusy(which);
    try {
      await work();
    } catch (e) {
      toast.error(failure, cleanMessage(e));
    } finally {
      setBusy(null);
    }
  };
  const list = () =>
    run("list", "Couldn’t list open windows", async () => {
      setWanted("");
      setWindows(await invoke<AccessibleWindow[]>("window_automation_list"));
    });
  const inspect = (refresh: boolean) =>
    run("inspect", "Couldn’t read that window", async () => {
      setControlId("");
      setText("");
      setInspection(await invoke<WindowInspection>(refresh ? "window_automation_refresh" : "window_automation_inspect", refresh ? {} : { id: wanted }));
    });
  const end = () =>
    run("end", "Couldn’t end access", async () => {
      await invoke("window_automation_close");
      setInspection(null);
      setFilter("");
      setControlId("");
      setText("");
    });
  const review = (item: AccessibleControl, action: WindowAction) =>
    run(action, "Couldn’t review that action", async () => {
      setConfirmation(await invoke<Confirmation>("window_automation_review", { id: item.id, action, ...(action === "set-value" ? { value: text } : {}) }));
    });
  const apply = () => {
    if (!confirmation) return;
    applying.current = true;
    const { id, action } = confirmation;
    setControlId("");
    setText("");
    void run("apply", `Couldn’t ${ACTIONS[action].toLowerCase()}`, async () => {
      try {
        await invoke("window_automation_apply", { id });
        toast.success("Action applied");
      } finally {
        // The action may have changed the window, so its controls are read again before the next one.
        setInspection((value) => (value ? { ...value, controls: [] } : value));
      }
    });
  };
  // ConfirmDialog closes before it confirms, so a cancel waits a tick to see whether the close was the confirm.
  const close = () => {
    const shown = confirmation;
    setConfirmation(null);
    queueMicrotask(() => {
      if (shown && !applying.current) void invoke("window_automation_cancel", { id: shown.id }).catch(() => {});
      applying.current = false;
    });
  };

  return (
    <>
      <SettingsGroup label="Control another app" note={available ? undefined : "Needs the Phaethon desktop app."}>
        <Row label="Find a control in an open app">
          <Button size="xs" variant="outline" disabled={!available || busy !== null} pending={busy === "list"} onClick={() => void list()}>
            List open windows
          </Button>
        </Row>
        {windows ? (
          <Row label="Window">
            {windows.length ? (
              <>
                <SmallSelect
                  value={wanted}
                  label="Window"
                  placeholder="Choose a window"
                  disabled={busy !== null}
                  className="w-64"
                  options={windows.map((item) => ({ label: `${item.title} · ${item.app}`, value: item.id }))}
                  onChange={setWanted}
                />
                <Button size="xs" variant="outline" disabled={!wanted || busy !== null} pending={busy === "inspect" && !inspection} onClick={() => void inspect(false)}>
                  Show controls
                </Button>
              </>
            ) : (
              <span className="text-muted-foreground text-xs">No windows can be controlled.</span>
            )}
          </Row>
        ) : null}
      </SettingsGroup>
      {inspection ? (
        <SettingsGroup
          label={inspection.title}
          action={
            <>
              <Button size="xs" variant="ghost" disabled={busy !== null} pending={busy === "inspect"} onClick={() => void inspect(true)}>
                <Icon icon={icons.retry} />
                Refresh
              </Button>
              <Button size="xs" variant="ghost-muted" disabled={busy !== null} onClick={() => void end()}>
                End access
              </Button>
            </>
          }
          note={inspection.truncated && inspection.controls.length ? `Showing the first ${inspection.controls.length} controls.` : undefined}
        >
          <div className="px-3 py-2">
            <SearchField
              aria-label="Search controls"
              placeholder="Search controls"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              onClear={() => setFilter("")}
            />
          </div>
          {matches.length ? (
            <RowHighlightGroup aria-label="Controls" role="group" className="flex max-h-64 flex-col gap-px overflow-auto p-1">
              {matches.map((item) => (
                <ControlRow
                  key={item.id}
                  control={item}
                  selected={controlId === item.id}
                  onSelect={() => {
                    setControlId(item.id);
                    setText("");
                  }}
                />
              ))}
            </RowHighlightGroup>
          ) : (
            <EmptyRow>{inspection.controls.length ? "No controls match." : "Refresh to see this window’s controls."}</EmptyRow>
          )}
          {control ? (
            <Row label={control.name || control.role}>
              {control.actions.includes("set-value") ? (
                <Input size="sm" aria-label="New text" className="w-64" value={text} maxLength={500} onChange={(e) => setText(e.target.value)} />
              ) : null}
              {control.actions.map((action) => (
                <Button key={action} size="xs" variant="outline" disabled={busy !== null} pending={busy === action} onClick={() => void review(control, action)}>
                  {ACTIONS[action]}
                </Button>
              ))}
            </Row>
          ) : null}
        </SettingsGroup>
      ) : null}
      <ConfirmDialog
        open={confirmation !== null}
        onOpenChange={(open) => {
          if (!open) close();
        }}
        title={confirmation ? QUESTIONS[confirmation.action] : "Review this action"}
        confirm={confirmation ? ACTIONS[confirmation.action] : "Apply"}
        onConfirm={apply}
      >
        {confirmation ? (
          <dl className="divide-y rounded-lg border bg-well text-sm">
            <div className="flex gap-3 px-3 py-2">
              <dt className="w-20 shrink-0 text-muted-foreground">Window</dt>
              <dd className="min-w-0 break-words text-foreground">{confirmation.title}</dd>
            </div>
            <div className="flex gap-3 px-3 py-2">
              <dt className="w-20 shrink-0 text-muted-foreground">Control</dt>
              <dd className="min-w-0 break-words text-foreground">{confirmation.name || confirmation.role}</dd>
            </div>
            {confirmation.action === "set-value" ? (
              <div className="flex gap-3 px-3 py-2">
                <dt className="w-20 shrink-0 text-muted-foreground">New text</dt>
                <dd className={cn("min-w-0 break-words", confirmation.value ? "font-mono text-foreground text-xs leading-5" : "text-muted-foreground")}>
                  {confirmation.value || "Empty"}
                </dd>
              </div>
            ) : null}
          </dl>
        ) : null}
      </ConfirmDialog>
    </>
  );
}
