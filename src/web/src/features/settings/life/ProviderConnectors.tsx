import { useEffect, useId, useRef, useState } from "react";
import { useNav } from "@/app/store";
import { PROVIDER_CONNECTOR_LINKS as links, type ConnectorProvider, type ProviderConnectorAccess, type ProviderConnectorCatalog } from "#shared/provider-connectors.ts";
import { ConnectorMark } from "@/components/connector-mark";
import { FieldError, cleanMessage } from "@/components/errors";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { ProviderIcon } from "@/components/provider-icon";
import { Button } from "@/components/ui/button";
import { AccessPicker } from "@/features/courses/components/AccessPicker";
import { Channel, invoke } from "@/lib/core";
import { invalidate } from "@/lib/query";
import { ServiceHeader, ServicePanel, type ServiceStatus } from "../ServiceDisclosure";
import { EmptyRow, Loader, Row, SettingsGroup, useLoad, type Loaded } from "../ui";
import { SpaceSelect, type SpaceLite } from "./shared";

const providers = [
  { id: "codex", name: "ChatGPT", agent: "Codex", manage: "Manage ChatGPT apps in Codex", action: "Open ChatGPT apps" },
  { id: "claude", name: "Claude", agent: "Claude Code", manage: "Manage Claude connectors in Claude Code", action: "Open Claude connectors" },
] as const;
type Provider = (typeof providers)[number];
type Service = ConnectorProvider | "gemini";
const isCalendarApp = (name: string) => /\b(calendar|outlook|microsoft 365)\b/i.test(name);

/** A provider's connected apps, read through its coding agent; shared by Mail and Calendar, so a row knows its state while it's shut. */
function useCatalog(provider: ConnectorProvider): Loaded<ProviderConnectorCatalog> {
  return useLoad(() => {
    const lifetime = new Channel();
    return invoke<ProviderConnectorCatalog>("provider_connectors_list", { provider, lifetime }).finally(() => lifetime.close());
  }, [provider], "connectors:catalog");
}

function ExternalLink({ href, children, primary, onOpen }: { href: string; children: string; primary?: boolean; onOpen?: () => void }) {
  return (
    <Button size="xs" variant={primary ? "default" : "outline"} render={<a href={href} target="_blank" rel="noopener noreferrer" onClick={onOpen} />}>
      {children}<Icon icon={icons.external} />
    </Button>
  );
}

function ProviderAccess({ provider, catalog, space, calendarOnly, onOpenLink }: {
  provider: Provider; catalog: Loaded<ProviderConnectorCatalog>; space: SpaceLite | undefined; calendarOnly: boolean; onOpenLink: () => void;
}) {
  const openSettings = useNav((state) => state.openSettings);
  const connection = catalog.data?.connection;
  const loading = catalog.loading && !catalog.data;
  const error = catalog.data ? null : catalog.error;
  const access = useLoad(() => space
    ? invoke<ProviderConnectorAccess>("provider_connectors_access", { space: space.id, provider: provider.id, ...(connection ? { connection } : {}) })
    : Promise.resolve<ProviderConnectorAccess>([]), [space?.id, provider.id, connection], "connectors:access");
  const [saveError, setSaveError] = useState<string | null>(null);
  const saveQueue = useRef(Promise.resolve());
  const pendingSaves = useRef(0);
  const optimistic = useRef<ProviderConnectorAccess | undefined>(undefined);
  const accessRef = useRef(access);
  accessRef.current = access;
  const scopeKey = `${space?.id ?? ""}:${provider.id}:${connection ?? ""}`;
  const scopeRef = useRef(scopeKey);
  scopeRef.current = scopeKey;

  useEffect(() => {
    optimistic.current = undefined;
  }, [scopeKey]);

  const update = (id: string, enabled: boolean) => {
    const current = optimistic.current ?? accessRef.current.data;
    if (!current || !space || loading || (enabled && !!error)) return;
    const spaceId = space.id;
    const targetConnection = connection ?? provider.id;
    const capturedScope = scopeKey;
    const nextOptimistic = enabled ? [...new Set([...current, id])] : current.filter((saved) => saved !== id);
    optimistic.current = nextOptimistic;
    accessRef.current.setData(nextOptimistic);
    setSaveError(null);
    pendingSaves.current += 1;
    saveQueue.current = saveQueue.current.then(async () => {
      try {
        const saved = await invoke<ProviderConnectorAccess>("provider_connectors_set", {
          space: spaceId, provider: provider.id, connection: targetConnection, id, enabled,
        });
        if (scopeRef.current === capturedScope && pendingSaves.current === 1) {
          optimistic.current = undefined;
          accessRef.current.setData(saved);
        }
      } catch (reason) {
        if (scopeRef.current === capturedScope) {
          optimistic.current = undefined;
          setSaveError(cleanMessage(reason));
          await accessRef.current.reload();
        }
      } finally {
        pendingSaves.current -= 1;
      }
    });
  };

  const all = catalog.data?.connectors ?? [];
  const apps = calendarOnly ? all.filter(({ name }) => isCalendarApp(name)) : all;
  return (
    <>
      <Row label={calendarOnly ? "Connect a calendar" : "Connect apps"}>
        <ExternalLink href={links[provider.id]} primary={!apps.length} onOpen={onOpenLink}>{provider.action}</ExternalLink>
      </Row>
      {space ? <Loader state={access} errorTitle="Couldn’t load app access">
        {(ids) => {
          const visibleApps = error ? [] : apps;
          const namesById = new Map(all.map((app) => [app.id, app.name]));
          const allKnown = new Set(all.map((app) => app.id));
          const missing = error
            ? ids.map((id) => ({ id, name: namesById.get(id) ?? id, available: false }))
            : !calendarOnly && catalog.data
              ? ids.filter((id) => !allKnown.has(id)).map((id) => ({ id, name: id, available: false }))
              : [];
          const items = [...visibleApps, ...missing].map(({ id, name, available }) => ({
            id, label: name, icon: <ConnectorMark name={name} />, detail: available ? undefined : "Disconnected",
          }));
          const chosen = items.filter((item) => ids.includes(item.id));
          const summary = chosen.length === 1 ? chosen[0].label : chosen.length ? chosen.length + " allowed" : "Choose apps";
          return (
            <>
              <Row label={(calendarOnly ? "Calendars for " : "Apps for ") + space.name}
                description={loading ? "Checking " + provider.name + "…" : provider.id === "claude" ? "Only their read-only tools." : undefined}>
                {items.length ? (
                  <AccessPicker items={items} all={ids} some={[]} onToggle={(id, on) => update(id, on)} search="Search connected apps" empty="No connected apps match."
                    trigger={<Button size="xs" variant="ghost" disabled={loading || (!!error && !ids.length)} aria-label={`${provider.name} ${calendarOnly ? "calendars" : "apps"} for ${space.name}: ${summary}`}>
                      {chosen[0]?.icon}
                      <span className="max-w-32 truncate">{summary}</span>
                      <Icon icon={icons.chevronsUpDown} />
                    </Button>} />
                ) : null}
              </Row>
              {!loading && !error && !items.length ? <EmptyRow>{catalog.data?.note ?? "After connecting, refresh to see your apps here."}</EmptyRow> : null}
            </>
          );
        }}
      </Loader> : null}
      {saveError ? <FieldError className="px-3 py-2">{saveError}</FieldError> : null}
      {error ? <Row label="Connection" below={<FieldError>{error}</FieldError>}>
        <Button size="xs" variant="ghost" onClick={() => openSettings("models")}>Open AI & Models</Button>
      </Row> : null}
    </>
  );
}

function catalogStatus(provider: Provider, catalog: Loaded<ProviderConnectorCatalog>, calendarOnly: boolean): ServiceStatus {
  const data = catalog.data;
  if (!data) return catalog.error ? { tone: "warning", text: "Set up " + provider.agent } : { tone: "busy", text: "Checking…" };
  const count = calendarOnly ? data.connectors.filter((app) => isCalendarApp(app.name)).length : data.connectors.length;
  if (data.note && !count) return { tone: "warning", text: "Update " + provider.agent };
  return { tone: count ? "ready" : "neutral", text: count ? count + (count === 1 ? " connected app" : " connected apps") : "No apps connected" };
}

function ProviderService({ provider, catalog, open, onToggle, space, calendarOnly, onOpenLink }: {
  provider: Provider; catalog: Loaded<ProviderConnectorCatalog>; open: boolean; onToggle: () => void; space: SpaceLite | undefined; calendarOnly: boolean; onOpenLink: () => void;
}) {
  const panelId = useId();
  const status = catalogStatus(provider, catalog, calendarOnly);
  return (
    <div>
      <ServiceHeader icon={<ProviderIcon id={provider.id} />} name={provider.name} label={provider.manage}
        status={status} setUp={status.tone === "ready" || status.tone === "busy"} open={open} panelId={panelId} onToggle={onToggle} />
      <ServicePanel id={panelId} open={open}><ProviderAccess provider={provider} catalog={catalog} space={space} calendarOnly={calendarOnly} onOpenLink={onOpenLink} /></ServicePanel>
    </div>
  );
}

function GeminiService({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const panelId = useId();
  return (
    <div>
      <ServiceHeader icon={<ProviderIcon id="gemini" />} name="Google Gemini"
        status={{ tone: "neutral", text: "Set up in Gemini" }} setUp={false} open={open} panelId={panelId} onToggle={onToggle} />
      <ServicePanel id={panelId} open={open}>
        <Row label="Gemini apps"><ExternalLink href={links.gemini}>Open Gemini apps</ExternalLink></Row>
        <Row label="Antigravity" description="It has its own app setup."><ExternalLink href={links.geminiCli}>Open guide</ExternalLink></Row>
      </ServicePanel>
    </div>
  );
}

/** ChatGPT and Claude apps a space may use in chat; Calendar shows only their calendar apps. */
export function ProviderConnectors({ spaces, calendarOnly = false }: { spaces: SpaceLite[]; calendarOnly?: boolean }) {
  const active = useNav((state) => state.activeSpace);
  const [spaceId, setSpaceId] = useState<string | null>(null);
  const [open, setOpen] = useState<Service | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const catalogs = { codex: useCatalog("codex"), claude: useCatalog("claude") };
  const space = spaces.find((item) => item.id === (spaceId ?? active)) ?? spaces[0];
  const toggle = (id: Service) => setOpen((current) => current === id ? null : id);
  const refresh = async () => {
    setRefreshing(true);
    try {
      invalidate("connectors:access");
      await Promise.all([catalogs.codex.reload(), catalogs.claude.reload()]);
    } finally {
      setRefreshing(false);
    }
  };
  // Apps are connected on the provider's site; read them again when the person comes back from it.
  const refreshOnReturn = useRef(false);
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  useEffect(() => {
    const returned = () => {
      if (!refreshOnReturn.current) return;
      refreshOnReturn.current = false;
      void refreshRef.current();
    };
    window.addEventListener("focus", returned);
    return () => window.removeEventListener("focus", returned);
  }, []);
  return (
    <SettingsGroup label={calendarOnly ? "Calendars in chat" : "Connected apps"}
      action={<>
        <Button size="xs" variant="ghost" pending={refreshing} onClick={() => void refresh()}><Icon icon={icons.sync} />Refresh</Button>
        {space ? <SpaceSelect value={space.id} onChange={setSpaceId} spaces={spaces} label="Space for connected apps" className="h-7 w-32 sm:min-h-6" /> : null}
      </>}>
      {providers.map((provider) => <ProviderService key={provider.id} provider={provider} catalog={catalogs[provider.id]} open={open === provider.id}
        onToggle={() => toggle(provider.id)} space={space} calendarOnly={calendarOnly} onOpenLink={() => { refreshOnReturn.current = true; }} />)}
      {calendarOnly ? null : <GeminiService open={open === "gemini"} onToggle={() => toggle("gemini")} />}
    </SettingsGroup>
  );
}
