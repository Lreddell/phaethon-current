import { useEffect, useState } from "react";
import { PROVIDER_CONNECTOR_LINKS as links, type ConnectorProvider, type ProviderConnector, type ProviderConnectorAccess, type ProviderConnectorCatalog } from "#shared/provider-connectors.ts";
import { FieldError, cleanMessage } from "@/components/errors";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Channel, invoke } from "@/lib/core";
import { EmptyRow, Loader, Row, SettingsGroup, useLoad, type Loaded } from "../ui";
import { SpaceSelect, type SpaceLite } from "./shared";

const providers = [
  { id: "codex", title: "ChatGPT apps in Codex", description: "Connect apps in ChatGPT, then use the same account in Codex.", href: links.codex, action: "Open ChatGPT apps" },
  { id: "claude", title: "Claude connectors in Claude Code", description: "Connect services in Claude, then use the same subscription account in Claude Code.", href: links.claude, action: "Open Claude connectors" },
] as const;

function ExternalLink({ href, children }: { href: string; children: string }) {
  return (
    <Button size="xs" variant="outline" render={<a href={href} target="_blank" rel="noopener noreferrer" />}>
      {children}
      <Icon icon={icons.external} />
    </Button>
  );
}

type CatalogState = Pick<Loaded<ProviderConnectorCatalog>, "data" | "loading" | "error">;
const loadingCatalog: CatalogState = { data: undefined, loading: true, error: null };
const PAGE_SIZE = 50;

function ConnectorManager({ provider, space }: { provider: ConnectorProvider; space: string }) {
  const [catalog, setCatalog] = useState(loadingCatalog);
  const [revision, setRevision] = useState(0);
  const reload = () => {
    setCatalog(loadingCatalog);
    setRevision((value) => value + 1);
  };
  useEffect(() => {
    let active = true;
    const progress = new Channel<ProviderConnectorCatalog>((data) => setCatalog({ ...loadingCatalog, data }));
    void invoke<ProviderConnectorCatalog>("provider_connectors_list", { provider, progress }).then(
      (data) => { if (active) setCatalog({ data, loading: false, error: null }); },
      (error: unknown) => { if (active) setCatalog((state) => ({ ...state, loading: false, error: cleanMessage(error) })); },
    ).finally(() => progress.close());
    return () => {
      active = false;
      progress.close();
    };
  }, [provider, revision]);
  return <ConnectorList key={space} provider={provider} space={space} catalog={catalog} reload={reload} />;
}

function ConnectorList({ provider, space, catalog, reload }: {
  provider: ConnectorProvider; space: string; catalog: CatalogState; reload: () => void;
}) {
  const access = useLoad(() => invoke<ProviderConnectorAccess>("provider_connectors_access", { space, provider }), [space, provider], "provider-connectors:access");
  const [busy, setBusy] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const update = async (id: string, enabled: boolean) => {
    const previous = access.data;
    if (!previous || busy !== null) return;
    setBusy(id);
    setSaveError(null);
    access.setData(enabled ? [...new Set([...previous, id])] : previous.filter((saved) => saved !== id));
    try {
      access.setData(await invoke<ProviderConnectorAccess>("provider_connectors_set", { space, provider, id, enabled }));
    } catch (e) {
      access.setData(previous);
      setSaveError(cleanMessage(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <div>
      <Row label="Connector access" description="Choose which connectors this space can read when using this agent.">
        <Button size="xs" variant="outline" disabled={busy !== null || catalog.loading || access.loading} pending={catalog.loading || access.loading} onClick={() => { reload(); void access.reload(); }}>
          <Icon icon={icons.sync} />
          Refresh
        </Button>
      </Row>
      <Loader state={access} errorTitle="Couldn’t load this space’s connector access">
        {(ids) => (
          <>
            {catalog.error ? <FieldError className="px-3">{catalog.error}</FieldError> : null}
            {provider === "codex" && catalog.loading ? (
              <div role="status"><EmptyRow>Loading the ChatGPT app directory. This can take about a minute.</EmptyRow></div>
            ) : null}
            <Loader state={{ ...catalog, data: catalog.data ?? (catalog.error ? { connectors: [] } : undefined), reload: async () => reload() }} errorTitle="Couldn’t load this account’s connectors">
              {({ connectors, note }) => {
                const knownIds = new Set(connectors.map((connector) => connector.id));
                const missing: ProviderConnector[] = ids.filter((id) => !knownIds.has(id))
                  .map((id) => ({ id, name: id, available: false }));
                const rows = [...connectors, ...missing];
                if (!rows.length) {
                  return catalog.error || catalog.loading ? null : <EmptyRow>{note ?? "Connect an app on the provider’s site, then refresh."}</EmptyRow>;
                }
                const query = search.trim().toLocaleLowerCase();
                const matches = query ? rows.filter(({ name }) => name.toLocaleLowerCase().includes(query)) : rows;
                const lastPage = Math.max(0, Math.ceil(matches.length / PAGE_SIZE) - 1);
                const currentPage = Math.min(page, lastPage);
                const start = currentPage * PAGE_SIZE;
                const end = Math.min(start + PAGE_SIZE, matches.length);
                return (
                  <>
                    {note ? <EmptyRow>{note}</EmptyRow> : null}
                    {provider === "codex" || rows.length > PAGE_SIZE ? (
                      <div className="px-3 pb-2">
                        <Input type="search" size="sm" aria-label="Search apps" placeholder="Search apps" value={search} onChange={(event) => { setSearch(event.target.value); setPage(0); }} />
                      </div>
                    ) : null}
                    {!matches.length ? <EmptyRow>No apps match your search.</EmptyRow> : null}
                    <div key={currentPage} className="max-h-72 divide-y overflow-y-auto border-t">
                      {matches.slice(start, end).map(({ id, name, available, setupUrl }, index) => {
                        const selected = ids.includes(id);
                        const checkId = `provider-connector-${provider}-${index}`;
                        const description = provider === "codex" && setupUrl ? "Connect in ChatGPT" : "Unavailable in this account";
                        return (
                          <Row key={id} label={name} htmlFor={checkId} description={available ? undefined : description}>
                            {!available && setupUrl ? (
                              <a href={setupUrl} target="_blank" rel="noopener noreferrer" className="rounded-sm text-primary text-xs hover:underline focus-visible:ring-2 focus-visible:ring-ring">
                                Set up<span className="sr-only"> {name}</span>
                              </a>
                            ) : null}
                            <Checkbox id={checkId} checked={selected} disabled={busy !== null || (!selected && (!available || Boolean(catalog.error)))} onCheckedChange={(value) => void update(id, value === true)} />
                          </Row>
                        );
                      })}
                    </div>
                    {lastPage > 0 ? (
                      <div className="flex items-center justify-between gap-2 border-t px-3 py-2">
                        <span className="text-muted-foreground text-xs" aria-live="polite">{start + 1}–{end} of {matches.length.toLocaleString()}</span>
                        <div className="flex gap-2">
                          <Button size="xs" variant="outline" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>Previous</Button>
                          <Button size="xs" variant="outline" disabled={currentPage === lastPage} onClick={() => setPage(currentPage + 1)}>Next</Button>
                        </div>
                      </div>
                    ) : null}
                  </>
                );
              }}
            </Loader>
          </>
        )}
      </Loader>
      {saveError ? <FieldError className="px-3 py-2">{saveError}</FieldError> : null}
    </div>
  );
}

export function ProviderConnectors({ spaces }: { spaces: SpaceLite[] }) {
  const [spaceId, setSpaceId] = useState("");
  const [open, setOpen] = useState<ConnectorProvider | null>(null);
  const space = spaces.find((item) => item.id === spaceId)?.id ?? spaces[0]?.id ?? "";
  return (
    <SettingsGroup label="AI provider connectors" action={space ? <SpaceSelect value={space} onChange={setSpaceId} spaces={spaces} label="Space for provider connectors" className="h-7 w-36 sm:min-h-6" /> : null}>
      {providers.map((provider) => (
        <div key={provider.id}>
          <Row label={provider.title} description={provider.description}>
            <ExternalLink href={provider.href}>{provider.action}</ExternalLink>
            {space ? (
              <Button size="xs" variant="ghost" aria-expanded={open === provider.id} aria-label={`Manage ${provider.title}`} onClick={() => setOpen(open === provider.id ? null : provider.id)}>
                Manage
              </Button>
            ) : null}
          </Row>
          {open === provider.id && space ? <ConnectorManager provider={provider.id} space={space} /> : null}
        </div>
      ))}
      <Row label="Gemini connected apps" description="Gemini’s web apps run on Gemini. Use the setup guide to configure MCP separately for Gemini CLI.">
        <ExternalLink href={links.gemini}>Open Gemini apps</ExternalLink>
        <a href={links.geminiCli} target="_blank" rel="noopener noreferrer" className="rounded-sm text-primary text-xs hover:underline focus-visible:ring-2 focus-visible:ring-ring">Gemini CLI setup</a>
      </Row>
    </SettingsGroup>
  );
}
