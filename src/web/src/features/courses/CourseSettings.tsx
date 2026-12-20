import { useCallback, useEffect, useId, useState } from "react";
import { cleanMessage, SurfaceError } from "@/components/errors";
import { Icon } from "@/components/icon";
import { LiveFigures } from "@/components/live-figures";
import { SiteMark } from "@/components/site-mark";
import { icons } from "@/components/icons";
import { SkeletonCard } from "@/components/skeletons";
import { toast } from "@/components/toast";
import { Truncate } from "@/components/truncate";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { useDelayed } from "@/hooks/use-delayed";
import { getIuCredentials, type IuCredentialsStatus } from "@/lib/iu-credentials";
import { isIuProfile } from "@/lib/school";
import { DegreeGroup } from "@/features/degree/DegreeGroup";
import { getSettings, type Settings } from "@/features/settings/providers/api";
import { RowDetail } from "@/features/settings/ui";
import { endText, type Run } from "#shared/course-import.ts";
import {
  lmsAutoSyncNow,
  lmsSyncSettingsGet,
  lmsSyncSettingsSet,
  type LmsSyncIntervalHours,
  type LmsSyncSettings,
} from "./api";
import { ConnectDialog } from "./components/ConnectDialog";
import { DisconnectDialog } from "./components/DisconnectDialog";
import { CourseProgress } from "./components/ImportRun";
import { IuLoginCard } from "./components/IuLoginCard";
import { SpaceAccess } from "./components/SpaceAccess";
import { connectionName, hostOf, kindLabel, plural, whenText } from "./lib/sites";
import type { LmsConnection } from "./lib/types";
import { useCourses } from "./store";

const SYNC_INTERVAL_OPTIONS: { value: LmsSyncIntervalHours; label: string }[] = [
  { value: 1, label: "Every hour" },
  { value: 3, label: "Every 3 hours" },
  { value: 6, label: "Every 6 hours" },
  { value: 12, label: "Every 12 hours" },
  { value: 24, label: "Once a day" },
];

function intervalLabel(hours: number): string {
  return SYNC_INTERVAL_OPTIONS.find((o) => o.value === hours)?.label ?? `Every ${hours} hours`;
}

function Group({ label, action, children }: { label: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <div className="flex h-6 items-center justify-between gap-2 px-1">
        <h3 className="text-subtle-foreground text-xs">{label}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

/** Settings › Courses: course-site connections and which space sees which course. Owned by the courses surface. */
export function CourseSettings() {
  const load = useCourses((s) => s.load);
  const connections = useCourses((s) => s.connections);
  const access = useCourses((s) => s.access);
  const syncRun = useCourses((s) => s.syncRun);
  const [connect, setConnect] = useState(false);
  const [again, setAgain] = useState<LmsConnection | null>(null);
  const [disconnecting, setDisconnecting] = useState<LmsConnection | null>(null);
  const [syncSettings, setSyncSettings] = useState<LmsSyncSettings | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [syncSaving, setSyncSaving] = useState(false);
  const [syncingNow, setSyncingNow] = useState(false);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [iuCreds, setIuCreds] = useState<IuCredentialsStatus | null>(null);
  const autoSyncId = useId();
  const showConnSkeleton = useDelayed(connections.loading && !connections.data);

  const loadSyncSettings = useCallback(async () => {
    setSyncError(null);
    try {
      setSyncSettings(await lmsSyncSettingsGet());
    } catch (e) {
      setSyncError(cleanMessage(e));
    }
  }, []);

  useEffect(() => {
    void load();
    void loadSyncSettings();
    void getSettings().then(setSettings, () => {});
    void getIuCredentials().then(setIuCreds, () => {});
  }, [load, loadSyncSettings]);

  async function updateSyncSettings(patch: Partial<LmsSyncSettings>) {
    const prev = syncSettings;
    if (prev) setSyncSettings({ ...prev, ...patch });
    setSyncSaving(true);
    try {
      const next = await lmsSyncSettingsSet(patch);
      setSyncSettings(next);
    } catch (e) {
      if (prev) setSyncSettings(prev);
      toast.error("Couldn’t save Canvas auto-sync setting", cleanMessage(e));
    } finally {
      setSyncSaving(false);
    }
  }

  async function handleSyncNow() {
    setSyncingNow(true);
    try {
      const { summary, started } = await lmsAutoSyncNow();
      // A pass that ran shows in the row below; one that couldn't start says why.
      if (!started) toast.info(summary);
    } catch (e) {
      toast.error("Couldn’t sync Canvas courses", cleanMessage(e));
    } finally {
      setSyncingNow(false);
    }
  }

  const list = connections.data ?? [];
  const showIu = isIuProfile({ settings, connections: list, iuCreds });
  const signInForSync = list.find((c) => c.id === syncRun?.signInConnection);
  const syncBusy = syncingNow || syncRun?.status === "running";

  return (
    <div className="flex flex-col gap-6">
      <Group
        label="Course sites"
        action={
          list.length ? (
            <Button size="xs" variant="ghost" onClick={() => setConnect(true)}>
              <Icon icon={icons.add} />
              Connect site
            </Button>
          ) : null
        }
      >
        {connections.error && !connections.data ? (
          <SurfaceError title="Couldn’t load your course sites" message={connections.error} onRetry={() => void useCourses.getState().loadConnections()} />
        ) : !connections.data ? (
          showConnSkeleton ? <SkeletonCard rows={1} /> : <div className="h-15" />
        ) : list.length === 0 ? (
          <div className="flex min-h-11 items-center gap-3 rounded-card border bg-card px-4 py-3">
            <span className="flex size-6 shrink-0 items-center justify-center text-muted-foreground"><Icon icon={icons.courses} className="size-4" /></span>
            <span className="min-w-0 flex-1 text-muted-foreground text-sm">No course sites connected.</span>
            <Button size="xs" variant="outline" onClick={() => setConnect(true)}>
              Connect site
            </Button>
          </div>
        ) : (
          <div className="divide-y rounded-card border bg-card">
            {list.map((c) => (
              <div key={c.id} className="flex min-h-12 items-center gap-3 px-4 py-2.5">
                <SiteMark connection={c} className="size-6" />
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 items-center gap-2">
                    <Truncate className="min-w-0 font-medium text-sm">{connectionName(c)}</Truncate>
                    <Badge variant={c.signedIn ? "success" : "warning"} size="lg" className="shrink-0">
                      {c.signedIn ? "Signed in" : "Signed out"}
                    </Badge>
                  </div>
                  <p className="truncate text-muted-foreground text-xs tabular-nums">
                    {[kindLabel(c.kind), hostOf(c.address), c.lastSync ? `Last import ${whenText(c.lastSync)}` : "Not imported yet"].join(" · ")}
                  </p>
                </div>
                {c.signedIn ? (
                  <Button size="xs" variant="outline" onClick={() => setDisconnecting(c)}>
                    Disconnect
                  </Button>
                ) : (
                  <Button size="xs" variant="outline" onClick={() => setAgain(c)}>
                    Sign in
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
      </Group>

      <Group label="Canvas auto-sync">
        {syncError && !syncSettings ? (
          <SurfaceError title="Couldn’t load Canvas auto-sync settings" message={syncError} onRetry={() => void loadSyncSettings()} />
        ) : (
          <div className="divide-y overflow-hidden rounded-card border bg-card">
            <div className="flex min-h-12 items-center justify-between gap-4 px-4 py-2.5">
              <div className="min-w-0 flex-1 space-y-0.5">
                <label htmlFor={autoSyncId} className="cursor-pointer text-foreground text-sm">
                  Sync Canvas automatically
                </label>
                <p className="text-muted-foreground text-xs">
                  {showIu
                    ? "Refreshes imported Canvas courses in the background when Duo isn’t needed."
                    : "Refreshes imported Canvas courses in the background when sign-in isn’t needed."}
                </p>
              </div>
              <Switch
                id={autoSyncId}
                checked={syncSettings?.autoSyncCanvas ?? false}
                disabled={!syncSettings || syncSaving}
                aria-busy={syncSaving || undefined}
                onCheckedChange={(v) => void updateSyncSettings({ autoSyncCanvas: v })}
              />
            </div>
            {syncSettings?.autoSyncCanvas ? (
              <div className="flex min-h-11 flex-wrap items-center justify-between gap-3 px-4 py-2">
                <span className="text-foreground text-sm">Sync frequency</span>
                <div className="flex items-center gap-2">
                  <Select
                    value={String(syncSettings.intervalHours)}
                    onValueChange={(v) => v != null && void updateSyncSettings({ intervalHours: Number(v) as LmsSyncIntervalHours })}
                    disabled={syncSaving}
                  >
                    <SelectTrigger size="sm" aria-label="Canvas sync frequency" className="w-36">
                      <SelectValue>{(v: string | null) => (v ? intervalLabel(Number(v)) : "")}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {SYNC_INTERVAL_OPTIONS.map((opt) => (
                        <SelectItem key={opt.value} value={String(opt.value)}>
                          {opt.label}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                  <Button size="xs" variant="outline" disabled={syncBusy} onClick={() => void handleSyncNow()}>
                    {syncBusy ? <Spinner size="sm" /> : <Icon icon={icons.sync} className="size-3.5" />}
                    {syncBusy ? "Syncing…" : "Sync now"}
                  </Button>
                </div>
              </div>
            ) : null}
            {syncRun ? <SyncRunRow run={syncRun} onSignInAgain={signInForSync ? () => setAgain(signInForSync) : undefined} /> : null}
          </div>
        )}
      </Group>

      <Group label="Degree audit">
        <DegreeGroup suggested={showIu ? "stellic.iu.edu" : undefined} />
      </Group>

      {showIu ? (
        <Group label="IU login">
          <IuLoginCard />
        </Group>
      ) : null}

      <Group label="Which space sees which course">
        <SpaceAccess />
        {access.data?.problems.length ? (
          <div className="space-y-0.5 px-1">
            {access.data.problems.map((p, i) => (
              <p key={i} className="text-warning-foreground text-xs [overflow-wrap:anywhere]">
                {p}
              </p>
            ))}
          </div>
        ) : null}
        {access.data?.courses.length ? <p className="px-1 text-muted-foreground text-xs">Pick single parts from the Courses page of a space.</p> : null}
      </Group>

      <ConnectDialog
        open={connect || !!again}
        again={again}
        onOpenChange={(o) => (o ? undefined : (setConnect(false), setAgain(null)))}
        onConnected={(connection) => {
          if (syncRun && connection.id === syncRun.signInConnection) useCourses.getState().dismissRun(syncRun);
        }}
      />
      <DisconnectDialog connection={disconnecting} onOpenChange={(o) => !o && setDisconnecting(null)} />
    </div>
  );
}

/**
 * The Canvas sync under way or just ended, as one row of the auto-sync list:
 * a bar on its top edge while it runs, what it's doing or how it ended, and
 * the courses that failed under it. The Courses page shows every course.
 */
function SyncRunRow({ run, onSignInAgain }: { run: Run; onSignInAgain?: () => void }) {
  const cancel = useCourses((s) => s.cancelImport);
  const dismiss = useCourses((s) => s.dismissRun);
  const running = run.status === "running";
  const total = run.courses.length;
  const finished = run.courses.filter((c) => c.result || c.failed).length;
  const label = !running ? endText(run) : run.cancelling ? "Stopping the update…" : `Updating ${Math.min(finished + 1, total)} of ${plural(total, "course")}`;
  // The signed-out site's courses all failed for that one reason, which Sign in again answers.
  const failed = run.courses.filter((c) => c.failed && c.failed !== "Stopped" && !(run.signInConnection && c.id.startsWith(`${run.signInConnection}/`)));
  return (
    <div className="relative" data-testid="sync-run">
      {running ? <CourseProgress run={run} className="absolute inset-x-0 top-0" /> : null}
      <div className="flex min-h-11 items-center gap-3 px-4 py-2">
        <div className="min-w-0 flex-1">
          <p role="status" className="truncate text-foreground text-sm">
            <LiveFigures text={label} />
          </p>
          {run.cancelError ? <p className="text-destructive-foreground text-xs [overflow-wrap:anywhere]">Couldn’t stop the update: {run.cancelError}</p> : null}
        </div>
        {running ? (
          <Button size="xs" variant="outline" pending={run.cancelling} onClick={() => void cancel(run)}>
            <Icon icon={icons.stop} className="size-3.5" />
            Stop
          </Button>
        ) : (
          <>
            {onSignInAgain ? (
              <Button size="xs" variant="outline" onClick={onSignInAgain}>
                Sign in again
              </Button>
            ) : null}
            <Button size="icon-xs" variant="ghost-muted" aria-label="Dismiss" onClick={() => dismiss(run)}>
              <Icon icon={icons.close} />
            </Button>
          </>
        )}
      </div>
      {failed.length ? (
        <RowDetail>
          {failed.map((c) => (
            <div key={c.id} className="px-4 py-2">
              <Truncate className="text-sm">{c.name}</Truncate>
              <p className="text-muted-foreground text-xs [overflow-wrap:anywhere]">{c.failed}</p>
            </div>
          ))}
        </RowDetail>
      ) : null}
    </div>
  );
}
