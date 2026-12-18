import { useMemo, useState } from "react";
import { useActiveSpace } from "@/app/store";
import { cleanMessage, SurfaceError } from "@/components/errors";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { SkeletonCard } from "@/components/skeletons";
import { SpaceAvatar } from "@/components/space-avatar";
import { toast } from "@/components/toast";
import { Truncate } from "@/components/truncate";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@/components/ui/tooltip";
import { AccessPicker, type PickerItem } from "@/features/courses/components/AccessPicker";
import { isCancelled, whenText } from "@/features/courses/lib/sites";
import { sortSpaces } from "@/features/courses/lib/space-access";
import { useCourses } from "@/features/courses/store";
import { ConfirmDialog, useLoad } from "@/features/settings/ui";
import { useDelayed } from "@/hooks/use-delayed";
import type { DegreeView } from "#shared/degree.ts";
import { degreeAccessSet, degreeCancel, degreeDisconnect, degreeRefresh, degreeStatus } from "./api";
import { DegreeConnectDialog } from "./components/DegreeConnectDialog";
import { DegreeDialog } from "./components/DegreeDialog";
import { hostOf } from "./lib/words";

/** Space chips on the row before "+N". */
const CHIPS = 3;

/**
 * Settings › Courses › Degree audit: the vault's Stellic connection, its saved
 * copy, and the spaces whose agents may read it. `suggested` is the address
 * to offer when the school is already known.
 */
export function DegreeGroup({ suggested }: { suggested?: string }) {
  const state = useLoad<DegreeView>(degreeStatus, [], "degree:status");
  const known = useCourses((s) => s.spaces);
  const here = useActiveSpace();
  const [connect, setConnect] = useState(false);
  const [again, setAgain] = useState<string | null>(null);
  const [viewing, setViewing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [reading, setReading] = useState(false);
  /** The sign-in window is in front of the person during a read. */
  const [shown, setShown] = useState(false);
  const waiting = useDelayed(state.loading && state.data === undefined);
  const view = state.data;
  const c = view?.connection ?? null;
  const spaces = useMemo(() => sortSpaces(known.map((s) => ({ id: s.id, name: s.name, hue: s.hue ?? 200, educationEnabled: s.educationEnabled }))), [known]);

  async function refresh() {
    setReading(true);
    setShown(false);
    try {
      state.setData(await degreeRefresh(() => setShown(true)));
      toast.success("Degree audit updated");
    } catch (e) {
      if (!isCancelled(e)) toast.error("Couldn’t read your degree audit", cleanMessage(e));
      void state.reload();
    } finally {
      setReading(false);
      setShown(false);
    }
  }

  async function disconnect() {
    try {
      await degreeDisconnect();
      toast.success("Degree audit disconnected");
    } catch (e) {
      toast.error("Couldn’t disconnect your degree audit", cleanMessage(e));
    }
    void state.reload();
  }

  async function setAccess(space: string, allow: boolean) {
    const before = view;
    if (before) state.setData({ ...before, spaces: allow ? [...before.spaces, space] : before.spaces.filter((s) => s !== space) });
    try {
      state.setData(await degreeAccessSet(space, allow));
    } catch (e) {
      if (before) state.setData(before);
      toast.error("Couldn’t change who reads your degree audit", cleanMessage(e));
    }
  }

  const name = c ? c.schoolName || hostOf(c.address) : "";
  const seen = spaces.filter((s) => view?.spaces.includes(s.id));
  const chips = seen.slice(0, seen.length > CHIPS ? CHIPS - 1 : CHIPS);
  const more = seen.slice(chips.length);
  const items: PickerItem[] = spaces.map((s) => ({ id: s.id, label: s.name, hue: s.hue }));

  return (
    <>
      {state.error && !view ? (
        <SurfaceError title="Couldn’t load your degree audit" message={state.error} onRetry={() => void state.reload()} />
      ) : !view ? (
        waiting ? <SkeletonCard rows={1} /> : <div className="h-15" />
      ) : !c ? (
        <div className="flex min-h-11 items-center gap-3 rounded-card border bg-card px-4 py-3">
          <span className="flex size-6 shrink-0 items-center justify-center text-muted-foreground">
            <Icon icon={icons.goal} className="size-4" />
          </span>
          <span className="min-w-0 flex-1 text-muted-foreground text-sm">No degree audit connected.</span>
          <Button size="xs" variant="outline" onClick={() => setConnect(true)}>
            Connect Stellic
          </Button>
        </div>
      ) : (
        <div className="divide-y rounded-card border bg-card" data-testid="degree-audit">
          <div className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5">
            <span className="flex size-6 shrink-0 items-center justify-center text-muted-foreground">
              <Icon icon={icons.goal} className="size-4" />
            </span>
            <div className="min-w-0 flex-1 basis-64">
              <div className="flex min-w-0 items-center gap-2">
                <Truncate className="min-w-0 font-medium text-sm">{name}</Truncate>
                <Badge variant={c.signedIn ? "success" : "warning"} size="lg" className="shrink-0">
                  {c.signedIn ? "Signed in" : "Signed out"}
                </Badge>
              </div>
              <p className="truncate text-muted-foreground text-xs tabular-nums" role={reading ? "status" : undefined}>
                {reading
                  ? shown
                    ? "Finish signing in in the window that opened."
                    : "Reading your audit…"
                  : ["Stellic", hostOf(c.address), c.readAt ? `Read ${whenText(c.readAt)}` : ""].filter(Boolean).join(" · ")}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {reading ? (
                <Button size="xs" variant="outline" onClick={() => void degreeCancel().catch(() => {})}>
                  <Icon icon={icons.stop} className="size-3.5" />
                  Stop
                </Button>
              ) : (
                <>
                  {view.degree ? (
                    <Button size="xs" variant="outline" onClick={() => setViewing(true)}>
                      View
                    </Button>
                  ) : null}
                  {c.signedIn ? (
                    <Button size="xs" variant="outline" onClick={() => void refresh()}>
                      <Icon icon={icons.sync} className="size-3.5" />
                      Refresh
                    </Button>
                  ) : (
                    <Button size="xs" variant="outline" onClick={() => setAgain(c.address)}>
                      Sign in
                    </Button>
                  )}
                  <Button size="xs" variant="ghost" onClick={() => setConfirming(true)}>
                    Disconnect
                  </Button>
                </>
              )}
            </div>
          </div>
          <div className="flex min-h-11 items-center gap-3 py-1.5 ps-4 pe-2">
            <span className="min-w-0 flex-1 text-sm">Spaces that can read it</span>
            <AccessPicker
              items={items}
              all={view.spaces}
              some={[]}
              search="Search spaces"
              empty="No space matches."
              onToggle={(id, on) => void setAccess(id, on)}
              trigger={
                <Button variant="ghost" size="xs" shape="rect" aria-label="Spaces that can read your degree audit" className="h-8 min-w-0 max-w-full shrink justify-end gap-1 px-1.5 sm:h-7">
                  {seen.length === 0 ? (
                    <span className="flex items-center gap-1 font-normal text-muted-foreground">
                      <Icon icon={icons.add} />
                      Add a space
                    </span>
                  ) : (
                    <span className="flex min-w-0 items-center gap-1">
                      {chips.map((s) => (
                        <Badge key={s.id} variant="outline" className="max-w-32 gap-1.5 font-normal">
                          <SpaceAvatar hue={s.hue} />
                          <span className="min-w-0 truncate">{s.name}</span>
                        </Badge>
                      ))}
                      {more.length ? (
                        <Tooltip>
                          <TooltipTrigger render={<Badge variant="secondary" className="font-normal tabular-nums" />}>+{more.length}</TooltipTrigger>
                          <TooltipPopup className="max-w-60">{more.map((s) => s.name).join(", ")}</TooltipPopup>
                        </Tooltip>
                      ) : null}
                    </span>
                  )}
                  <Icon icon={icons.chevronsUpDown} className="text-muted-foreground" />
                </Button>
              }
            />
          </div>
        </div>
      )}

      <DegreeConnectDialog
        open={connect || !!again}
        again={again}
        suggested={suggested}
        space={here?.id}
        onOpenChange={(o) => (o ? undefined : (setConnect(false), setAgain(null)))}
        onConnected={(v) => state.setData(v)}
      />
      <DegreeDialog degree={view?.degree ?? null} from={name} open={viewing && !!view?.degree} onOpenChange={setViewing} />
      <ConfirmDialog open={confirming} onOpenChange={setConfirming} title={`Disconnect ${name}?`} confirm="Disconnect" destructive onConfirm={() => void disconnect()}>
        <p>The saved copy of your audit is removed from this vault. Nothing changes on Stellic.</p>
      </ConfirmDialog>
    </>
  );
}
