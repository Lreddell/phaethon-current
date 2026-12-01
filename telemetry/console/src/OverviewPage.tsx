import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  CATEGORY_LABELS,
  TELEMETRY_CATEGORIES,
  eventName,
  formatCount,
  formatDuration,
  formatPct,
  type EventFilters,
  type EventPage,
  type EventSummary,
  type Overview,
  type TelemetryCategory,
} from "./api";
import { EventList } from "./EventList";
import { OverviewSkeleton, TableSkeleton } from "./Loading";

const RECENT_EVENTS = 5;

export function OverviewPage({
  busy,
  overview,
  events,
  selectedId,
  onOpenCategory,
  onFilterEvents,
  onOpenEvent,
  onViewAll,
}: {
  busy: boolean;
  overview: Overview | null;
  events: EventPage | null;
  selectedId: string | undefined;
  onOpenCategory: (category: TelemetryCategory) => void;
  onFilterEvents?: (filters: EventFilters) => void;
  onOpenEvent: (event: EventSummary) => void;
  onViewAll: () => void;
}) {
  const recent = events?.items.slice(0, RECENT_EVENTS) ?? [];
  const eng = overview?.engagement;
  const site = overview?.site;
  const hasRichEngagement = Boolean(eng || (site && (site.pageViews > 0 || site.downloadClicks > 0)));
  const hasFunnel = Boolean(overview?.onboardingFunnel?.length);
  const hasProvidersOrModels = Boolean(overview?.providers?.length || overview?.models?.length);
  const hasErrorsOrIntegrations = Boolean(overview?.errors?.length || overview?.integrations?.length);
  const hasFeatureAdoption = Boolean(overview?.views?.length || overview?.actions?.length);
  const hasSiteData = Boolean(site && (site.pageViews > 0 || site.downloadClicks > 0));
  const hasDistribution = Boolean(overview?.versions?.length || overview?.platforms?.length || overview?.schools?.length);

  return (
    <>
      {!overview && busy ? <OverviewSkeleton /> : null}
      {overview ? (
        <>
          <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
            {TELEMETRY_CATEGORIES.map((category) => (
              <button
                key={category}
                onClick={() => onOpenCategory(category)}
                className="cursor-pointer rounded-card border bg-card p-4 text-left outline-none transition-colors hover:border-border-strong hover:bg-accent/30 focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="text-xs text-muted-foreground">{CATEGORY_LABELS[category]}</span>
                <span className="mt-2 block text-2xl font-medium tabular-nums">
                  {formatCount(overview.totals[category] ?? 0)}
                </span>
              </button>
            ))}
          </div>

          {hasRichEngagement ? <EngagementStrip eng={eng} site={site} /> : null}

          <div className="grid gap-4 xl:grid-cols-[2fr_1fr_1fr]">
            <Activity points={overview.days} dailyActive={overview.dailyActive} />
            <Breakdown
              title="Events"
              rows={overview.events.map((e) => ({ name: e.event, count: e.count }))}
            />
            <Breakdown
              title="Attempt outcomes"
              rows={overview.outcomes.map((e) => ({ name: e.outcome, count: e.count }))}
            />
          </div>

          {hasFunnel ? <OnboardingFunnelPanel rows={overview.onboardingFunnel!} /> : null}

          {hasProvidersOrModels ? (
            <div className="grid gap-4 lg:grid-cols-2">
              <ProviderTable rows={overview.providers ?? []} onFilterProvider={(provider) => onFilterEvents?.({ provider })} />
              <ModelTable rows={overview.models ?? []} />
            </div>
          ) : null}

          {hasErrorsOrIntegrations ? (
            <div className="grid gap-4 lg:grid-cols-2">
              <ErrorsPanel rows={overview.errors ?? []} onFilterError={(errorCode) => onFilterEvents?.({ errorCode })} />
              <IntegrationsPanel rows={overview.integrations ?? []} />
            </div>
          ) : null}

          {hasFeatureAdoption ? (
            <div className="grid gap-4 lg:grid-cols-2">
              <Breakdown title="Views opened" rows={(overview.views ?? []).map((v) => ({ name: v.view, count: v.count }))} />
              <Breakdown title="Product actions" rows={(overview.actions ?? []).map((a) => ({ name: a.action, count: a.count }))} />
            </div>
          ) : null}

          {hasSiteData ? <SiteFunnelPanel site={site!} /> : null}

          {hasDistribution ? (
            <div className="grid gap-4 md:grid-cols-3">
              <DistributionCard
                title="App versions"
                rows={(overview.versions ?? []).map((v) => ({ label: v.appVersion, count: v.count, sub: v.cohorts ? `${formatCount(v.cohorts)} users` : undefined }))}
              />
              <DistributionCard
                title="Platforms"
                rows={(overview.platforms ?? []).map((p) => ({ label: p.platform, count: p.count, sub: p.cohorts ? `${formatCount(p.cohorts)} users` : undefined }))}
              />
              <DistributionCard
                title="School profile"
                rows={(overview.schools ?? []).map((s) => ({ label: eventName(s.school), count: s.count, sub: s.cohorts ? `${formatCount(s.cohorts)} users` : undefined }))}
              />
            </div>
          ) : null}
        </>
      ) : null}
      <section className="min-w-0" aria-busy={busy}>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-medium">Recent events</h2>
          <Button size="sm" variant="ghost" onClick={onViewAll}>
            View all events
            <Icon icon={icons.external} className="size-3.5" />
          </Button>
        </div>
        {!events && busy ? <TableSkeleton /> : null}
        {events ? (
          <EventList
            items={recent}
            selectedId={selectedId}
            onOpen={onOpenEvent}
            showEmpty={!busy && !recent.length}
            filtered={false}
          />
        ) : null}
      </section>
    </>
  );
}

function EngagementStrip({ eng, site }: { eng?: Overview["engagement"]; site?: Overview["site"] }) {
  const totalTurns = eng?.totalTurns ?? 0;
  const failedTurns = eng?.failedTurns ?? 0;
  const completedTurns = eng?.completedTurns;
  const reliabilityTotal = completedTurns !== undefined ? completedTurns + failedTurns : totalTurns;
  const succeededTurns = completedTurns !== undefined ? completedTurns : Math.max(0, totalTurns - failedTurns);
  const siteViews = site?.pageViews ?? 0;
  const siteDownloads = site?.downloadClicks ?? 0;
  const cards = [
    {
      label: "Active users (cohorts)",
      value: formatCount(eng?.activeCohorts ?? 0),
      sub: eng?.iuCohorts ? `${formatCount(eng.iuCohorts)} IU students` : `${formatCount(eng?.activeSessions ?? 0)} sessions`,
    },
    {
      label: "Sessions",
      value: formatCount(eng?.activeSessions ?? 0),
      sub: `${formatCount(totalTurns)} AI turns`,
    },
    {
      label: "Turn reliability",
      value: reliabilityTotal ? formatPct(succeededTurns, reliabilityTotal) : "0%",
      sub: `${formatCount(eng?.fallbackTurns ?? 0)} auto-fallbacks · ${formatCount(failedTurns)} failed`,
    },
    {
      label: "App & RPC errors",
      value: formatCount(eng?.errorEvents ?? 0),
      sub: "Renderer, core & RPC",
    },
    {
      label: "Web visits → Downloads",
      value: `${formatCount(siteViews)} → ${formatCount(siteDownloads)}`,
      sub: site?.iuPageViews
        ? `${formatPct(siteDownloads, siteViews)} total · /iu ${formatPct(site.iuDownloadClicks, site.iuPageViews)}`
        : `${formatPct(siteDownloads, siteViews)} conversion`,
    },
  ];
  return (
    <section aria-label="Engagement summary" className="grid grid-cols-2 gap-3 lg:grid-cols-5">
      {cards.map((card) => (
        <div key={card.label} className="rounded-card border bg-well/50 p-3.5">
          <span className="text-xs text-muted-foreground">{card.label}</span>
          <span className="mt-1.5 block text-lg font-medium tabular-nums">{card.value}</span>
          <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">{card.sub}</span>
        </div>
      ))}
    </section>
  );
}

function Activity({ points, dailyActive }: { points: Overview["days"]; dailyActive?: Overview["dailyActive"] }) {
  const max = Math.max(1, ...points.map((p) => p.count));
  const activeByDay = new Map((dailyActive ?? []).map((d) => [d.day, d]));
  return (
    <section className="rounded-card border bg-card p-4">
      <h2 className="text-sm font-medium">Events over time</h2>
      {points.length ? (
        <>
          <div
            className="mt-5 flex h-36 items-end gap-1"
            role="img"
            aria-label={points.map((p) => `${p.day}: ${p.count} events`).join("; ")}
          >
            {points.map((p) => {
              const dau = activeByDay.get(p.day);
              const tip = dau ? `${p.day}: ${formatCount(p.count)} events · ${formatCount(dau.cohorts)} users` : `${p.day}: ${formatCount(p.count)}`;
              return (
                <div key={p.day} className="flex h-full min-w-0 flex-1 items-end">
                  <div
                    title={tip}
                    className="w-full rounded-t-sm bg-primary/75"
                    // Any non-zero day keeps a visible sliver.
                    style={{ height: `${Math.max(p.count ? 2 : 0, (p.count / max) * 100)}%` }}
                  />
                </div>
              );
            })}
          </div>
          <div className="mt-2 flex justify-between text-xs text-muted-foreground">
            <span>{points[0]?.day}</span>
            <span>{points.at(-1)?.day}</span>
          </div>
        </>
      ) : (
        <p className="py-12 text-sm text-muted-foreground">No events in this period.</p>
      )}
    </section>
  );
}

function OnboardingFunnelPanel({ rows }: { rows: NonNullable<Overview["onboardingFunnel"]> }) {
  const max = Math.max(1, ...rows.map((r) => Math.max(r.viewed, r.completed + r.skipped)));
  return (
    <section className="rounded-card border bg-card p-4">
      <h2 className="mb-3 text-sm font-medium">Onboarding & IU conversion funnel</h2>
      <ul className="grid gap-3 md:grid-cols-2">
        {rows.map((row) => {
          const total = Math.max(row.viewed, row.completed + row.skipped);
          const pct = Math.min(100, (total / max) * 100);
          return (
            <li key={row.step} className="rounded-lg border bg-well/40 px-3 py-2.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-medium">{eventName(row.step)}</span>
                <span className="tabular-nums text-muted-foreground">
                  {formatCount(row.completed)} done · {formatCount(row.skipped)} skipped
                  {row.iuCompleted > 0 ? ` · ${formatCount(row.iuCompleted)} IU` : ""}
                </span>
              </div>
              <div className="mt-2 h-1.5 rounded-full bg-muted">
                <div className="h-full rounded-full bg-primary/75" style={{ width: `${Math.max(total ? 4 : 0, pct)}%` }} />
              </div>
              <p className="mt-1 text-[11px] text-muted-foreground">
                {formatCount(row.viewed)} viewed ({row.viewed > 0 ? formatPct(row.completed, row.viewed) : "0%"} completion)
              </p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function ProviderTable({
  rows,
  onFilterProvider,
}: {
  rows: NonNullable<Overview["providers"]>;
  onFilterProvider: (provider: string) => void;
}) {
  return (
    <section className="min-w-0 rounded-card border bg-card p-4">
      <h2 className="mb-3 text-sm font-medium">AI providers</h2>
      {rows.length ? (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b text-muted-foreground">
              <tr>
                <th className="py-1.5 pr-3 font-normal">Provider</th>
                <th className="py-1.5 px-2 text-right font-normal">Turns</th>
                <th className="py-1.5 px-2 text-right font-normal">Success</th>
                <th className="py-1.5 px-2 text-right font-normal">Avg latency</th>
                <th className="py-1.5 pl-2 text-right font-normal">Fallbacks</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {rows.map((r) => {
                const denom = r.completed !== undefined ? r.completed + r.failed : r.turns;
                const ok = r.completed !== undefined ? r.completed : Math.max(0, r.turns - r.failed);
                return (
                  <tr key={r.provider}>
                    <td className="py-2 pr-3 font-medium">
                      <button className="hover:text-primary hover:underline" onClick={() => onFilterProvider(r.provider)}>
                        {eventName(r.provider)}
                      </button>
                    </td>
                    <td className="py-2 px-2 text-right tabular-nums">{formatCount(r.turns)}</td>
                    <td className="py-2 px-2 text-right tabular-nums">{denom ? formatPct(ok, denom) : "0%"}</td>
                    <td className="py-2 px-2 text-right tabular-nums text-muted-foreground">{formatDuration(r.avgDurationMs)}</td>
                    <td className="py-2 pl-2 text-right tabular-nums text-muted-foreground">{formatCount(r.fallbacks)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">No provider turns in this period.</p>
      )}
    </section>
  );
}

function ModelTable({ rows }: { rows: NonNullable<Overview["models"]> }) {
  return (
    <section className="min-w-0 rounded-card border bg-card p-4">
      <h2 className="mb-3 text-sm font-medium">Top models</h2>
      {rows.length ? (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b text-muted-foreground">
              <tr>
                <th className="py-1.5 pr-3 font-normal">Model</th>
                <th className="py-1.5 px-2 font-normal">Provider</th>
                <th className="py-1.5 px-2 text-right font-normal">Turns</th>
                <th className="py-1.5 pl-2 text-right font-normal">Avg latency</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {rows.map((r) => (
                <tr key={`${r.provider}:${r.model}`}>
                  <td className="max-w-48 truncate py-2 pr-3 font-mono text-[11px]" title={r.model}>{r.model}</td>
                  <td className="py-2 px-2 text-muted-foreground">{eventName(r.provider)}</td>
                  <td className="py-2 px-2 text-right tabular-nums">{formatCount(r.turns)}</td>
                  <td className="py-2 pl-2 text-right tabular-nums text-muted-foreground">{formatDuration(r.avgDurationMs)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">No model-level data in this period.</p>
      )}
    </section>
  );
}

function ErrorsPanel({
  rows,
  onFilterError,
}: {
  rows: NonNullable<Overview["errors"]>;
  onFilterError: (errorCode: string) => void;
}) {
  return (
    <section className="min-w-0 rounded-card border bg-card p-4">
      <h2 className="mb-3 text-sm font-medium">Errors & diagnostics</h2>
      {rows.length ? (
        <ul className="divide-y text-xs">
          {rows.map((r) => (
            <li key={`${r.errorCode}:${r.source}`} className="flex items-center justify-between gap-3 py-2">
              <div className="min-w-0">
                <button
                  className="font-mono font-medium text-destructive-foreground hover:underline"
                  onClick={() => onFilterError(r.errorCode)}
                >
                  {r.errorCode}
                </button>
                <span className="ml-2 text-muted-foreground">via {eventName(r.source)}</span>
              </div>
              <span className="shrink-0 tabular-nums text-muted-foreground">{formatCount(r.count)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">No errors logged in this period.</p>
      )}
    </section>
  );
}

function IntegrationsPanel({ rows }: { rows: NonNullable<Overview["integrations"]> }) {
  return (
    <section className="min-w-0 rounded-card border bg-card p-4">
      <h2 className="mb-3 text-sm font-medium">Integrations & Canvas auto-sync</h2>
      {rows.length ? (
        <ul className="divide-y text-xs">
          {rows.map((r) => (
            <li key={`${r.kind}:${r.target}:${r.outcome}`} className="flex items-center justify-between gap-3 py-2">
              <div className="min-w-0">
                <span className="font-medium">{eventName(r.kind)}</span>
                <span className="mx-1.5 text-muted-foreground">· {r.target} ·</span>
                <span
                  className={
                    r.outcome === "needs_duo" || r.outcome === "needs_signin"
                      ? "text-warning-foreground font-medium"
                      : r.outcome === "failed"
                        ? "text-destructive-foreground font-medium"
                        : "text-success-foreground"
                  }
                >
                  {eventName(r.outcome)}
                </span>
              </div>
              <span className="shrink-0 tabular-nums text-muted-foreground">
                {formatCount(r.count)}
                {r.avgDurationMs > 0 ? ` · ${formatDuration(r.avgDurationMs)}` : ""}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">No integration events in this period.</p>
      )}
    </section>
  );
}

function SiteFunnelPanel({ site }: { site: NonNullable<Overview["site"]> }) {
  return (
    <section className="rounded-card border bg-card p-4">
      <h2 className="mb-3 text-sm font-medium">Marketing website & /iu funnel</h2>
      <div className="grid gap-4 lg:grid-cols-3">
        <div>
          <h3 className="mb-2 text-xs font-medium text-muted-foreground">Traffic by route</h3>
          <ul className="divide-y text-xs">
            {site.byPath.map((row) => (
              <li key={row.path} className="flex items-center justify-between gap-2 py-1.5">
                <span className="font-mono font-medium">{row.path}</span>
                <span className="tabular-nums text-muted-foreground">
                  {formatCount(row.views)} views · {formatCount(row.clicks)} clicks ({formatPct(row.clicks, row.views)})
                </span>
              </li>
            ))}
          </ul>
        </div>
        <div>
          <h3 className="mb-2 text-xs font-medium text-muted-foreground">Installer clicks</h3>
          {site.byTarget.length ? (
            <ul className="divide-y text-xs">
              {site.byTarget.map((row) => (
                <li key={`${row.target}:${row.platform}`} className="flex items-center justify-between gap-2 py-1.5">
                  <span className="truncate font-mono">{row.target}</span>
                  <span className="shrink-0 tabular-nums text-muted-foreground">{formatCount(row.count)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">No installer clicks yet.</p>
          )}
        </div>
        <div>
          <h3 className="mb-2 text-xs font-medium text-muted-foreground">Top referrers</h3>
          {site.referrers.length ? (
            <ul className="divide-y text-xs">
              {site.referrers.map((row) => (
                <li key={row.host} className="flex items-center justify-between gap-2 py-1.5">
                  <span className="truncate">{row.host}</span>
                  <span className="shrink-0 tabular-nums text-muted-foreground">{formatCount(row.count)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">Direct traffic only.</p>
          )}
        </div>
      </div>
    </section>
  );
}

function DistributionCard({
  title,
  rows,
}: {
  title: string;
  rows: { label: string; count: number; sub?: string }[];
}) {
  return (
    <section className="rounded-card border bg-card p-4">
      <h2 className="mb-3 text-sm font-medium">{title}</h2>
      {rows.length ? (
        <ul className="divide-y text-xs">
          {rows.map((r) => (
            <li key={r.label} className="flex items-center justify-between gap-2 py-1.5">
              <span className="truncate font-medium">{r.label}</span>
              <span className="shrink-0 tabular-nums text-muted-foreground">
                {formatCount(r.count)}
                {r.sub ? ` (${r.sub})` : ""}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-muted-foreground">No data in this period.</p>
      )}
    </section>
  );
}

function Breakdown({ title, rows }: { title: string; rows: { name: string; count: number }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.count));
  return (
    <section className="rounded-card border bg-card p-4">
      <h2 className="mb-4 text-sm font-medium">{title}</h2>
      {rows.length ? (
        <ul className="flex flex-col gap-3">
          {rows.map((r) => (
            <li key={r.name}>
              <div className="mb-1 flex justify-between gap-3 text-xs">
                <span>{eventName(r.name)}</span>
                <span className="tabular-nums text-muted-foreground">{formatCount(r.count)}</span>
              </div>
              <div className="h-1 rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-primary/65"
                  style={{ width: `${(r.count / max) * 100}%` }}
                />
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">No events in this period.</p>
      )}
    </section>
  );
}
