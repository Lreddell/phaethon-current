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
import { ServiceHeader, ServicePanel, type ServiceStatus } from "../ServiceDisclosure";
import { EmptyRow, Loader, Row, SettingsGroup, useLoad } from "../ui";
import { SpaceSelect, useSpaceList, type SpaceLite } from "./shared";

const providers = [
  { id: "codex", name: "ChatGPT", agent: "Codex", manage: "Manage ChatGPT apps in Codex", action: "Open ChatGPT apps" },
  { id: "claude", name: "Claude", agent: "Claude Code", manage: "Manage Claude connectors in Claude Code", action: "Open Claude connectors" },
] as const;
type Provider = (typeof providers)[number];
type Service = ConnectorProvider | "gemini";
const isCalendarApp = (name: string) => /\b(calendar|outlook|microsoft 365)\b/i.test(name);

function ExternalLink({ href, children, primary, onOpen }: { href: string; children: string; primary?: boolean; onOpen?: () => void }) {
  return (
    <Button size="xs" variant={primary ? "default" : "outline"} render={<a href={href} target="_blank" rel="noopener noreferrer" onClick={onOpen} />}>
      {children}<Icon icon={icons.external} />
    </Button>
  );
}

function ProviderAccess({ provider, space, calendarOnly, onStatus }: {
  provider: Provider; space: SpaceLite | undefined; calendarOnly: boolean; onStatus: (status: ServiceStatus) => void;
}) {
  const openSettings = useNav((state) => state.openSettings);
  const [catalog, setCatalog] = useState<ProviderConnectorCatalog>();
  const connection = catalog?.connection;
  const access = useLoad(() => space
    ? invoke<ProviderConnectorAccess>("provider_connectors_access", { space: space.id, provider: provider.id, ...(connection ? { connection } : {}) })
    : Promise.resolve<ProviderConnectorAccess>([]), [space?.id, provider.id, connection]);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const refreshOnReturn = useRef(false);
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

  useEffect(() => {
    const returned = () => {
      if (!refreshOnReturn.current) return;
      refreshOnReturn.current = false;
      setRefresh((value) => value + 1);
    };
    window.addEventListener("focus", returned);
    return () => window.removeEventListener("focus", returned);
  }, []);

  useEffect(() => {
    let active = true;
    const lifetime = new Channel();
    setLoading(true);
    setError(null);
    void invoke<ProviderConnectorCatalog>("provider_connectors_list", { provider: provider.id, lifetime }).then(
      (data) => {
        if (!active) return;
        setCatalog(data);
        const count = calendarOnly ? data.connectors.filter((app) => isCalendarApp(app.name)).length : data.connectors.length;
        onStatus(
          data.note && !count
            ? { tone: "warning", text: "Update required" }
            : { tone: count ? "ready" : "neutral", text: count ? count + (count === 1 ? " connected app" : " connected apps") : "No apps connected" },
        );
      },
      (reason: unknown) => {
        if (!active) return;
        setError(cleanMessage(reason));
        onStatus({ tone: "warning", text: "Check connection" });
      },
    ).finally(() => {
      if (active) setLoading(false);
      lifetime.close();
    });
    return () => { active = false; lifetime.close(); };
  }, [provider.id, refresh, onStatus, calendarOnly]);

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
    setSaving(true);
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
        if (pendingSaves.current === 0) setSaving(false);
      }
    });
  };

  const all = catalog?.connectors ?? [];
  const apps = calendarOnly ? all.filter(({ name }) => isCalendarApp(name)) : all;
  const refreshApps = () => { setSaveError(null); setRefresh((value) => value + 1); void access.reload(); };
  const scope = calendarOnly ? "a calendar app" : "an app";
  return (
    <>
      <Row label={calendarOnly ? "Connect a calendar" : "Connect apps"} description={"Connect " + scope + " using your " + provider.name + " sign-in."}>
        <ExternalLink href={links[provider.id]} primary={!apps.length} onOpen={() => { refreshOnReturn.current = true; }}>{provider.action}</ExternalLink>
      </Row>
      {space ? <Loader state={access} errorTitle="Couldn’t load app access">
        {(ids) => {
          const visibleApps = error ? [] : apps;
          const namesById = new Map(all.map((app) => [app.id, app.name]));
          const allKnown = new Set(all.map((app) => app.id));
          const missing = error
            ? ids.map((id) => ({ id, name: namesById.get(id) ?? id, available: false }))
            : !calendarOnly && catalog
              ? ids.filter((id) => !allKnown.has(id)).map((id) => ({ id, name: id, available: false }))
              : [];
          const items = [...visibleApps, ...missing].map(({ id, name, available }) => ({
            id, label: name, icon: <ConnectorMark name={name} />, detail: available ? undefined : "Disconnected",
          }));
          const chosen = items.filter((item) => ids.includes(item.id));
          const summary = chosen.length === 1 ? chosen[0].label : chosen.length ? chosen.length + " allowed" : "Choose apps";
          return (
            <>
              <Row label={calendarOnly ? "Calendars for " + space.name : "Apps for " + space.name}
                description={loading ? "Checking " + provider.name + "…" : provider.id === "claude" ? "Allow tools the connector reports as read-only in this Space." : "Choose what " + provider.agent + " can read in this Space."}>
                {items.length ? (
                  <AccessPicker items={items} all={ids} some={[]} onToggle={(id, on) => update(id, on)} search="Search connected apps" empty="No connected apps match."
                    trigger={<Button size="xs" variant="ghost" disabled={loading || (!!error && !ids.length)} aria-label={`${provider.name} ${calendarOnly ? "calendars" : "apps"} for ${space.name}: ${summary}`}>
                      {chosen[0]?.icon}
                      <span className="max-w-32 truncate">{summary}</span>
                      <Icon icon={icons.chevronsUpDown} />
                    </Button>} />
                ) : null}
                <Button size="xs" variant="outline" disabled={saving} pending={loading} onClick={refreshApps}><Icon icon={icons.retry} />Refresh</Button>
              </Row>
              {!loading && !error && !items.length ? <EmptyRow>{catalog?.note ?? "After connecting, refresh to see your apps here."}</EmptyRow> : null}
            </>
          );
        }}
      </Loader> : null}
      {saveError ? <FieldError className="px-3 py-2">{saveError}</FieldError> : null}
      {error ? <Row label="Connection" below={<FieldError>{error}</FieldError>}>
        <Button size="xs" variant="ghost" onClick={() => openSettings("models")}>AI & Models</Button>
      </Row> : null}
    </>
  );
}

function ProviderService({ provider, open, onToggle, space, calendarOnly }: {
  provider: Provider; open: boolean; onToggle: () => void; space: SpaceLite | undefined; calendarOnly: boolean;
}) {
  const panelId = useId();
  const [status, setStatus] = useState<ServiceStatus | null>(null);
  return (
    <div>
      <ServiceHeader icon={<ProviderIcon id={provider.id} />} name={provider.name} label={provider.manage}
        tagline={calendarOnly ? "Read your calendar in " + provider.agent : "Email, calendar, and more in " + provider.agent}
        status={status} setUp={status?.tone === "ready"} open={open} panelId={panelId} onToggle={onToggle} setupLabel="Connect" />
      <ServicePanel id={panelId} open={open}><ProviderAccess provider={provider} space={space} calendarOnly={calendarOnly} onStatus={setStatus} /></ServicePanel>
    </div>
  );
}

function GeminiService({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const panelId = useId();
  return (
    <div>
      <ServiceHeader icon={<ProviderIcon id="gemini" />} name="Google Gemini" tagline="Connect in Gemini" setupLabel="View"
        status={{ tone: "neutral", text: "External setup" }} setUp={false} open={open} panelId={panelId} onToggle={onToggle} />
      <ServicePanel id={panelId} open={open}>
        <Row label="Connected apps" description="Manage apps for Gemini on the web."><ExternalLink href={links.gemini}>Open Gemini apps</ExternalLink></Row>
        <Row label="Antigravity CLI" description="Set up MCP separately for the command line."><ExternalLink href={links.geminiCli}>CLI setup</ExternalLink></Row>
      </ServicePanel>
    </div>
  );
}

export function ConnectedApps() {
  const spaces = useSpaceList();
  return <ProviderConnectors spaces={spaces} />;
}

export function ProviderConnectors({ spaces, calendarOnly = false }: { spaces: SpaceLite[]; calendarOnly?: boolean }) {
  const active = useNav((state) => state.activeSpace);
  const [spaceId, setSpaceId] = useState<string | null>(null);
  const [open, setOpen] = useState<Service | null>(null);
  const space = spaces.find((item) => item.id === (spaceId ?? active)) ?? spaces[0];
  const toggle = (id: Service) => setOpen((current) => current === id ? null : id);
  return (
    <SettingsGroup label={calendarOnly ? "Calendars in chat" : "Connected apps"} action={space ? <SpaceSelect value={space.id} onChange={setSpaceId} spaces={spaces} label="Space for provider connectors" className="h-7 w-32 sm:min-h-6" /> : null}
      note={calendarOnly ? "Read events and look up availability in your conversations." : "Use Gmail, Outlook, and other apps in chats with your ChatGPT or Claude account."}>
      {providers.map((provider) => <ProviderService key={provider.id} provider={provider} open={open === provider.id} onToggle={() => toggle(provider.id)} space={space} calendarOnly={calendarOnly} />)}
      {calendarOnly ? null : <GeminiService open={open === "gemini"} onToggle={() => toggle("gemini")} />}
    </SettingsGroup>
  );
}
