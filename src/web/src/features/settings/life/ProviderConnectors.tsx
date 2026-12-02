import { useEffect, useId, useState } from "react";
import { useNav } from "@/app/store";
import gmail from "@/assets/mail/gmail.svg";
import outlook from "@/assets/mail/outlook.svg";
import { PROVIDER_CONNECTOR_LINKS as links, type ConnectorProvider, type ProviderConnectorAccess, type ProviderConnectorCatalog } from "#shared/provider-connectors.ts";
import { FieldError, cleanMessage } from "@/components/errors";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { ProviderIcon } from "@/components/provider-icon";
import { LmsMark } from "@/components/site-mark";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Channel, invoke } from "@/lib/core";
import { EmptyRow, Loader, Row, RowDetail, SettingsGroup, useLoad } from "../ui";
import { SpaceSelect, type SpaceLite } from "./shared";

const providers = [
  { id: "codex", name: "ChatGPT", agent: "Codex", manage: "Manage ChatGPT apps in Codex", action: "Open ChatGPT apps" },
  { id: "claude", name: "Claude", agent: "Claude Code", manage: "Manage Claude connectors in Claude Code", action: "Open Claude connectors" },
] as const;
type Provider = (typeof providers)[number];
const logos = new Map([["gmail", gmail], ["outlook", outlook], ["microsoft 365", outlook]]);
const visibleLimit = 8;

function Brand({ src }: { src: string }) {
  return <img src={src} alt="" draggable={false} className="size-6 shrink-0 object-contain" />;
}

function ConnectorIcon({ name }: { name: string }) {
  const label = name.toLowerCase();
  if (label === "canvas") return <LmsMark kind="canvas" className="size-6" />;
  if (label === "chatgpt space") return <ProviderIcon id="openai" className="size-6" />;
  const logo = logos.get(label);
  return logo ? <Brand src={logo} /> : <Icon icon={icons.server} className="size-6 shrink-0 p-1 text-muted-foreground" />;
}

function ExternalLink({ href, children }: { href: string; children: string }) {
  return (
    <Button size="xs" variant="outline" render={<a href={href} target="_blank" rel="noopener noreferrer" />}>
      {children}<Icon icon={icons.external} />
    </Button>
  );
}

function ConnectorList({ provider, space }: { provider: Provider; space: string }) {
  const [catalog, setCatalog] = useState<ProviderConnectorCatalog>();
  const connection = catalog?.connection;
  const access = useLoad(() => invoke<ProviderConnectorAccess>("provider_connectors_access", { space, provider: provider.id, connection }), [space, provider.id, connection]);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [showAll, setShowAll] = useState(false);
  const listId = useId();
  useEffect(() => {
    let active = true;
    const lifetime = new Channel();
    setLoading(true);
    setError(null);
    void invoke<ProviderConnectorCatalog>("provider_connectors_list", { provider: provider.id, lifetime }).then(
      (data) => { if (active) setCatalog(data); },
      (reason: unknown) => { if (active) setError(cleanMessage(reason)); },
    ).finally(() => {
      if (active) setLoading(false);
      lifetime.close();
    });
    return () => { active = false; lifetime.close(); };
  }, [provider.id, refresh]);

  const update = async (id: string, enabled: boolean) => {
    const previous = access.data;
    if (!previous || !connection || saving !== null || loading) return;
    setSaving(id);
    setSaveError(null);
    access.setData(enabled ? [...new Set([...previous, id])] : previous.filter((saved) => saved !== id));
    try {
      access.setData(await invoke<ProviderConnectorAccess>("provider_connectors_set", { space, provider: provider.id, connection, id, enabled }));
    } catch (reason) {
      access.setData(previous);
      setSaveError(cleanMessage(reason));
    } finally {
      setSaving(null);
    }
  };
  return (
    <RowDetail>
      <Row label="Apps for this Space" description={`Choose which apps ${provider.agent} can read from here.`}>
        <Button size="xs" variant="ghost" disabled={saving !== null || access.loading} pending={loading} onClick={() => { setRefresh((value) => value + 1); void access.reload(); }}>
          <Icon icon={icons.sync} />Refresh
        </Button>
        <ExternalLink href={links[provider.id]}>{provider.action}</ExternalLink>
      </Row>
      <Loader state={access} errorTitle="Couldn’t load app access">
        {(ids) => {
          const connectors = catalog?.connectors ?? [];
          const available = new Set(connectors.map((app) => app.id));
          const enabled = new Set(ids);
          const missing = catalog && !loading && !error ? ids.filter((id) => !available.has(id)).map((id) => ({ id, name: id, available: false })) : [];
          const apps = [...connectors, ...missing];
          const query = search.trim().toLocaleLowerCase();
          const matches = apps.filter(({ name }) => !query || name.toLocaleLowerCase().includes(query));
          const rows = showAll || query ? matches : matches.slice(0, visibleLimit);
          return (
            <>
              {loading && !catalog ? <div role="status"><EmptyRow>Checking connected apps…</EmptyRow></div> : null}
              {error || saveError ? <FieldError className="px-3 py-2">{error ?? saveError}</FieldError> : null}
              {!loading && !error && !apps.length ? <EmptyRow>{catalog?.note ?? `Connect an app in ${provider.name}, then refresh here.`}</EmptyRow> : null}
              {apps.length > visibleLimit || search ? (
                <div className="flex flex-wrap items-center gap-2 px-3 py-2">
                  <Input type="search" size="sm" className="min-w-40 flex-1" aria-label="Search connected apps" placeholder="Search connected apps" value={search} onChange={(event) => setSearch(event.target.value)} />
                  <span className="text-muted-foreground text-xs">{ids.filter((id) => available.has(id)).length} enabled</span>
                </div>
              ) : null}
              {query && !rows.length ? <EmptyRow>No connected apps match your search.</EmptyRow> : null}
              <div className="divide-y">
                {rows.map(({ id, name, available }, index) => {
                  const checked = enabled.has(id);
                  const checkboxId = `${listId}-${index}`;
                  return (
                    <Row key={id} htmlFor={checkboxId} label={<span className="flex min-w-0 items-center gap-2.5">
                      <ConnectorIcon name={name} />
                      <span className="truncate" title={name}>{name}</span>
                    </span>} description={available ? undefined : "Disconnected from the provider"}>
                      <Checkbox id={checkboxId} checked={checked} disabled={saving !== null || loading || (!checked && (!available || Boolean(error)))} onCheckedChange={(value) => void update(id, value === true)} />
                    </Row>
                  );
                })}
              </div>
              {!query && matches.length > visibleLimit ? (
                <div className="flex justify-center px-3 py-1.5">
                  <Button size="xs" variant="ghost" onClick={() => setShowAll(!showAll)}>{showAll ? "Show fewer apps" : `Show all ${matches.length} apps`}</Button>
                </div>
              ) : null}
            </>
          );
        }}
      </Loader>
    </RowDetail>
  );
}

export function ProviderConnectors({ spaces }: { spaces: SpaceLite[] }) {
  const active = useNav((state) => state.activeSpace);
  const [spaceId, setSpaceId] = useState<string | null>(null);
  const [open, setOpen] = useState<ConnectorProvider | null>(null);
  const space = spaces.find((item) => item.id === (spaceId ?? active))?.id ?? spaces[0]?.id ?? "";
  return (
    <SettingsGroup label="Connected apps" action={space ? <SpaceSelect value={space} onChange={setSpaceId} spaces={spaces} label="Space for provider connectors" className="h-7 w-32 sm:min-h-6" /> : null}
      note="Connect apps on the provider’s site, then choose where each coding agent can use them.">
      {providers.map((provider) => (
        <div key={provider.id}>
          <Row label={<span className="flex items-center gap-2.5"><ProviderIcon id={provider.id} className="size-6" /><span>{provider.name} <span className="ms-1 text-muted-foreground text-xs">· {provider.agent}</span></span></span>}>
            {space ? <>
              {open !== provider.id ? <ExternalLink href={links[provider.id]}>{provider.action}</ExternalLink> : null}
              <Button size="xs" variant="ghost" aria-expanded={open === provider.id} aria-label={provider.manage} onClick={() => setOpen(open === provider.id ? null : provider.id)}>
                {open === provider.id ? "Done" : "Manage"}
              </Button>
            </> : <ExternalLink href={links[provider.id]}>{provider.action}</ExternalLink>}
          </Row>
          {open === provider.id && space ? <ConnectorList provider={provider} space={space} /> : null}
        </div>
      ))}
      <Row label={<span className="flex items-center gap-2.5"><ProviderIcon id="gemini" className="size-6" /><span>Gemini</span></span>}
        description={<span className="ms-8.5">Set up MCP separately for Gemini CLI.</span>}>
        <ExternalLink href={links.gemini}>Open Gemini apps</ExternalLink>
        <a href={links.geminiCli} target="_blank" rel="noopener noreferrer" className="rounded-sm text-primary text-xs hover:underline focus-visible:ring-2 focus-visible:ring-ring">CLI setup</a>
      </Row>
    </SettingsGroup>
  );
}
