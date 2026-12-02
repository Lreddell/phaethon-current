import { useState } from "react";
import { PROVIDER_CONNECTOR_LINKS as links, type ConnectorProvider, type ProviderConnector, type ProviderConnectorAccess, type ProviderConnectorCatalog } from "#shared/provider-connectors.ts";
import { FieldError, cleanMessage } from "@/components/errors";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { invoke } from "@/lib/core";
import { EmptyRow, Loader, Row, SettingsGroup, useLoad } from "../ui";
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

function ConnectorList({ provider, space }: { provider: ConnectorProvider; space: string }) {
  const access = useLoad(() => invoke<ProviderConnectorAccess>("provider_connectors_access", { space, provider }), [space, provider], "provider-connectors:access");
  const catalog = useLoad(() => invoke<ProviderConnectorCatalog>("provider_connectors_list", { provider }), [provider], "provider-connectors:catalog");
  const [busy, setBusy] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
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
        <Button size="xs" variant="outline" disabled={busy !== null} pending={catalog.loading || access.loading} onClick={() => void Promise.all([catalog.reload(), access.reload()])}>
          <Icon icon={icons.sync} />
          Refresh
        </Button>
      </Row>
      <Loader state={access} errorTitle="Couldn’t load this space’s connector access">
        {(ids) => (
          <>
            {catalog.error ? <FieldError className="px-3">{catalog.error}</FieldError> : null}
            <Loader state={catalog.error ? { ...catalog, data: catalog.data ?? { connectors: [] } } : catalog} errorTitle="Couldn’t load this account’s connectors">
              {({ connectors, note }) => {
                const missing: ProviderConnector[] = ids.filter((id) => !connectors.some((connector) => connector.id === id))
                  .map((id) => ({ id, name: id, available: false }));
                const rows = [...connectors, ...missing];
                if (!rows.length) {
                  return catalog.error ? null : <EmptyRow>{note ?? "Connect an app on the provider’s site, then refresh."}</EmptyRow>;
                }
                return (
                  <>
                    {note ? <EmptyRow>{note}</EmptyRow> : null}
                    <div className="max-h-72 divide-y overflow-y-auto border-t">
                      {rows.map(({ id, name, available, setupUrl }, index) => {
                        const selected = ids.includes(id);
                        const checkId = `provider-connector-${provider}-${index}`;
                        return (
                          <Row key={id} label={name} htmlFor={checkId} description={available ? undefined : "Unavailable in this account"}>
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
          {open === provider.id && space ? <ConnectorList key={space} provider={provider.id} space={space} /> : null}
        </div>
      ))}
      <Row label="Gemini connected apps" description="Gemini’s web apps run on Gemini. Use the setup guide to configure MCP separately for Gemini CLI.">
        <ExternalLink href={links.gemini}>Open Gemini apps</ExternalLink>
        <a href={links.geminiCli} target="_blank" rel="noopener noreferrer" className="rounded-sm text-primary text-xs hover:underline focus-visible:ring-2 focus-visible:ring-ring">Gemini CLI setup</a>
      </Row>
    </SettingsGroup>
  );
}
