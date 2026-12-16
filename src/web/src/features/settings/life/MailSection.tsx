import { useId, useState } from "react";
import { FieldError, cleanMessage } from "@/components/errors";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { AppMark, MailMark, providerLabel } from "@/components/mail-mark";
import { SkeletonRows } from "@/components/skeletons";
import { toast } from "@/components/toast";
import { Truncate } from "@/components/truncate";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import {
  cancelGraph,
  cancelGmail,
  connectGmail,
  connectGraph,
  connectStandardsMail,
  disableStandardsSmtp,
  disconnectGmail,
  disconnectGraph,
  disconnectStandardsMail,
  gmailStatus,
  graphStatus,
  mailSettings,
  refreshAccounts,
  setAccountSpaces,
  setConnector,
  setMailSettings,
  standardsMailStatus,
  type MailAppView,
  type MailSettings,
  type MailView,
} from "@/features/life/api";
import { cn } from "@/lib/utils";
import { ServiceHeader, ServicePanel } from "../ServiceDisclosure";
import { ConfirmDialog, EmptyRow, Field, Loader, Row, RowDetail, SettingsGroup, SwitchRow, useLoad, type Loaded } from "../ui";
import { SmallSelect, SpacesPicker, useSpaceList, type SpaceLite } from "./shared";
import { ShortcutsGroup } from "./ShortcutsGroup";

/**
 * Settings › Mail & connectors: the mail apps Phaethon may talk to, which
 * space may use which account, how sending works, and what mail teaches about people.
 */


const delayLabel = (s: number) => (s < 60 ? `${s} s` : `${s / 60} min`);

function GraphConnection({ onChanged }: { onChanged: () => Promise<void> }) {
  const local = useLoad(graphStatus, [], "mail:graph");
  const [clientId, setClientId] = useState("");
  const [pending, setPending] = useState<"signin" | "disconnect" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [disconnect, setDisconnect] = useState<{ key: string; name: string } | null>(null);
  const change = async (kind: "signin" | "disconnect", task: () => Promise<unknown>) => {
    setPending(kind);
    setError(null);
    try {
      await task();
      await Promise.all([local.reload(), onChanged()]);
    } catch (e) {
      setError(cleanMessage(e));
    } finally {
      setPending(null);
    }
  };
  return (
    <div>
      {local.data?.accounts.map((a) => (
        <Row key={a.key} label={a.name} description={`${a.email} · ${a.scopes.includes("Mail.Send") ? "Read and send" : "Read only"}${a.scopes.includes("Mail.ReadWrite") ? " · Save drafts" : ""}`}>
          <div className="flex flex-wrap justify-end gap-1">
            <Button size="xs" variant="outline" disabled={!!pending} onClick={() => void change("signin", () => connectGraph({ key: a.key, scope: "Mail.Read" }))}>Reconnect</Button>
            {!a.scopes.includes("Mail.Send") && <Button size="xs" variant="outline" disabled={!!pending} onClick={() => void change("signin", () => connectGraph({ key: a.key, scope: "Mail.Send" }))}>Enable sending</Button>}
            {!a.scopes.includes("Mail.ReadWrite") && <Button size="xs" variant="outline" disabled={!!pending} onClick={() => void change("signin", () => connectGraph({ key: a.key, scope: "Mail.ReadWrite" }))}>Enable mailbox drafts</Button>}
            <Button size="xs" variant="ghost" disabled={!!pending} onClick={() => setDisconnect({ key: a.key, name: a.name || a.email })}>Disconnect</Button>
          </div>
        </Row>
      ))}
      {local.data?.desktop ? (
        <Field label="Microsoft Entra application ID" hint="Use your organization’s desktop app registration with http://localhost/oauth/callback as a redirect URI.">
          <div className="flex gap-2">
            <Input aria-label="Microsoft application ID" size="sm" value={clientId} disabled={!!pending} onChange={(e) => setClientId(e.target.value)} />
            <Button size="xs" variant="outline" disabled={!!pending || !clientId.trim()} onClick={() => void change("signin", () => connectGraph({ clientId }))}>Sign in</Button>
          </div>
        </Field>
      ) : local.data ? <EmptyRow>Use the desktop app to sign in with Microsoft.</EmptyRow> : null}
      {pending === "signin" ? <Row label="Finish signing in in your browser"><Button size="xs" variant="outline" onClick={() => void cancelGraph()}>Cancel</Button></Row> : null}
      {error || local.error ? <FieldError className="px-3 py-2">{error ?? cleanMessage(local.error)}</FieldError> : null}
      <ConfirmDialog open={disconnect !== null} onOpenChange={(open) => { if (!open) setDisconnect(null); }}
        title={`Disconnect ${disconnect?.name ?? "Microsoft account"}?`} confirm="Disconnect" destructive
        onConfirm={() => { const target = disconnect; setDisconnect(null); if (target) void change("disconnect", () => disconnectGraph(target.key)); }}>
        <p>This deletes the local token cache and removes Space assignments for this account.</p>
      </ConfirmDialog>
    </div>
  );
}

const sendScope = "https://www.googleapis.com/auth/gmail.send";
const draftsScope = "https://www.googleapis.com/auth/gmail.compose";

function GmailConnection({ onChanged }: { onChanged: () => Promise<void> }) {
  const local = useLoad(gmailStatus, [], "mail:gmail");
  const [pending, setPending] = useState<"sign-in" | "disconnect" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [disconnect, setDisconnect] = useState<{ key: string; email: string } | null>(null);
  const change = async (kind: NonNullable<typeof pending>, action: () => Promise<unknown>) => {
    setPending(kind);
    setError(null);
    try { await action(); await Promise.all([local.reload(), onChanged()]); }
    catch (reason) { setError(cleanMessage(reason)); }
    finally { setPending(null); }
  };
  const connect = (input: Parameters<typeof connectGmail>[0]) => change("sign-in", () => connectGmail(input));
  return <div>
    {local.data?.accounts.map(({ key, email, scopes }) => <Row key={key} label={email} description={`${scopes.includes(sendScope) ? "Read and send" : "Read only"}${scopes.includes(draftsScope) ? " · Save drafts" : ""}`}>
      <div className="flex flex-wrap justify-end gap-1">
        <Button size="xs" variant="outline" disabled={!!pending} onClick={() => void connect({ key })}>Reconnect</Button>
        {!scopes.includes(sendScope) ? <Button size="xs" variant="outline" disabled={!!pending} onClick={() => void connect({ key, scope: sendScope })}>Enable sending</Button> : null}
        {!scopes.includes(draftsScope) ? <Button size="xs" variant="outline" disabled={!!pending} onClick={() => void connect({ key, scope: draftsScope })}>Enable mailbox drafts</Button> : null}
        <Button size="xs" variant="ghost" disabled={!!pending} onClick={() => void connect({ key, replaceClient: true })}>Replace client JSON</Button>
        <Button size="xs" variant="ghost" disabled={!!pending} onClick={() => setDisconnect({ key, email })}>Disconnect</Button>
      </div>
    </Row>)}
    {local.data?.desktop ? <Row label="Connect a Gmail account" description="Use a Desktop app OAuth client file from a Google Cloud project with the Gmail API enabled.">
      <Button size="xs" variant="outline" disabled={!!pending} onClick={() => void connect({})}>Choose client file</Button>
    </Row> : local.data ? <EmptyRow>Use the desktop app to sign in to Gmail.</EmptyRow> : null}
    {pending === "sign-in" ? <Row label="Finish signing in in your browser"><Button size="xs" variant="outline" onClick={() => void cancelGmail()}>Cancel</Button></Row> : null}
    {error || local.error ? <FieldError className="px-3 py-2">{error ?? cleanMessage(local.error)}</FieldError> : null}
    <ConfirmDialog open={disconnect !== null} onOpenChange={(open) => { if (!open) setDisconnect(null); }}
      title={`Disconnect ${disconnect?.email ?? "Gmail account"}?`} confirm="Disconnect" destructive
      onConfirm={() => { const target = disconnect; setDisconnect(null); if (target) void change("disconnect", () => disconnectGmail(target.key)); }}>
      <p>This removes the local Gmail connection and Space assignments for this account.</p>
    </ConfirmDialog>
  </div>;
}

function StandardsConnection({ onChanged }: { onChanged: () => Promise<void> }) {
  const local = useLoad(standardsMailStatus, [], "mail:standards");
  const [email, setEmail] = useState("");
  const [imap, setImap] = useState("");
  const [smtp, setSmtp] = useState<{ key: string; server: string; port: 465 | 587 } | null>(null);
  const [pending, setPending] = useState<"connect" | "update" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [disconnect, setDisconnect] = useState<{ key: string; email: string } | null>(null);
  const change = async (kind: "connect" | "update", task: () => Promise<unknown>) => {
    setPending(kind);
    setError(null);
    try {
      await task();
      await Promise.all([local.reload(), onChanged()]);
    } catch (e) { setError(cleanMessage(e)); }
    finally { setPending(null); }
  };
  return <div>
    {local.data?.accounts.map((account) => <div key={account.key}>
      <Row label={account.email} description={`IMAP ${account.imapHost} · ${account.smtpHost ? `SMTP ${account.smtpHost}:${account.smtpPort}` : "Read only"}`}>
        <div className="flex flex-wrap justify-end gap-1">
          <Button size="xs" variant="outline" disabled={!!pending || !local.data?.desktop}
            onClick={() => void change("connect", () => connectStandardsMail({ key: account.key }))}>Reconnect IMAP</Button>
          <Button size="xs" variant="outline" disabled={!!pending || !local.data?.desktop}
            onClick={() => setSmtp({ key: account.key, server: account.smtpHost ?? "", port: account.smtpPort ?? 465 })}>
            {account.smtpHost ? "Reconnect SMTP" : "Enable sending"}
          </Button>
          {account.smtpHost ? <Button size="xs" variant="ghost" disabled={!!pending}
            onClick={() => void change("update", () => disableStandardsSmtp(account.key))}>Disable sending</Button> : null}
          <Button size="xs" variant="ghost" disabled={!!pending} onClick={() => setDisconnect({ key: account.key, email: account.email })}>Disconnect</Button>
        </div>
      </Row>
      {smtp?.key === account.key ? <Row label="SMTP server" description="Use the submission hostname and encrypted port given by your provider.">
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Input aria-label="SMTP hostname" placeholder="smtp.example.com" size="compact" value={smtp.server}
            disabled={!!pending} onChange={(e) => setSmtp({ ...smtp, server: e.target.value })} />
          <SmallSelect label="SMTP port" value={String(smtp.port)} disabled={!!pending}
            options={[{ value: "465", label: "465 · TLS" }, { value: "587", label: "587 · STARTTLS" }]}
            onChange={(value) => setSmtp({ ...smtp, port: value === "587" ? 587 : 465 })} />
          <Button size="xs" variant="outline" disabled={!!pending || !smtp.server.trim()} onClick={() => void change("connect", async () => {
            await connectStandardsMail({ ...smtp, smtp: true });
            setSmtp(null);
          })}>Verify SMTP</Button>
          <Button size="xs" variant="ghost" disabled={!!pending} onClick={() => setSmtp(null)}>Cancel</Button>
        </div>
      </Row> : null}
    </div>)}
    {local.data?.desktop ? <Row label="Connect an IMAP account" description="Use a provider-issued app password in the desktop prompt. IMAP uses TLS on port 993.">
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Input aria-label="Mail account email" type="email" placeholder="you@example.com" size="compact" value={email}
          disabled={!!pending} onChange={(e) => setEmail(e.target.value)} />
        <Input aria-label="IMAP hostname" placeholder="imap.example.com" size="compact" value={imap}
          disabled={!!pending} onChange={(e) => setImap(e.target.value)} />
        <Button size="xs" variant="outline" disabled={!!pending || !email.trim() || !imap.trim()} onClick={() => void change("connect", async () => {
          await connectStandardsMail({ email, server: imap });
          setEmail("");
          setImap("");
        })}>Connect IMAP</Button>
      </div>
    </Row> : null}
    {pending === "connect" ? <Row label="Complete or cancel the app password prompt"><Spinner className="size-4" /></Row> : null}
    {error || local.error ? <FieldError className="px-3 py-2">{error ?? cleanMessage(local.error)}</FieldError> : null}
    <ConfirmDialog open={disconnect !== null} onOpenChange={(open) => { if (!open) setDisconnect(null); }}
      title={`Disconnect ${disconnect?.email ?? "mail account"}?`} confirm="Disconnect" destructive
      onConfirm={() => {
        const target = disconnect;
        setDisconnect(null);
        if (target) void change("update", async () => {
          await disconnectStandardsMail(target.key);
          if (smtp?.key === target.key) setSmtp(null);
        });
      }}>
      <p>This removes the saved IMAP and SMTP credentials and Space assignments for this account.</p>
    </ConfirmDialog>
  </div>;
}

const directMail = {
  graph: { name: "Outlook or Microsoft 365", detail: "Requires a Microsoft Entra app registration.", Component: GraphConnection },
  "google-mail": { name: "Gmail", detail: "Requires a Google Cloud OAuth client file.", Component: GmailConnection },
  "imap-smtp": { name: "Other mail provider", detail: "Requires mail server settings and an app password.", Component: StandardsConnection },
};
type DirectApp = keyof typeof directMail;
function isDirectApp(app: MailAppView["app"]): app is DirectApp {
  return app === "graph" || app === "google-mail" || app === "imap-smtp";
}

function MailApps({ state }: { state: Loaded<MailView> }) {
  const [advanced, setAdvanced] = useState(false);
  const [current, setCurrent] = useState<DirectApp | null>(null);
  const advancedId = useId();
  const apps = state.data?.apps ?? [];
  const note = apps.some((app) => !isDirectApp(app.app) && app.ok) && !apps.some((app) => app.enabled)
    ? "Turn on a mail app to see its accounts."
    : "Use a mail account for approved drafts and People.";
  return (
    <SettingsGroup label="Mail apps" note={note}
      action={<Button size="xs" variant="ghost" aria-label="Refresh mail apps" onClick={() => void state.reload()}><Icon icon={icons.sync} />Refresh</Button>}>
      <Loader state={state} errorTitle="Couldn’t read the mail settings" skeleton={<SkeletonRows count={2} className="px-3 py-2" />}>
        {(view) => {
          const devices = view.apps.filter((app) => !isDirectApp(app.app) && (app.enabled || app.state !== "not-installed"));
          const direct = view.apps.filter((app): app is MailAppView & { app: DirectApp } => isDirectApp(app.app));
          return (
            <>
              {devices.map((app) => <ConnectorRow key={app.app} app={app} onChanged={state.reload} />)}
              {!devices.length ? <EmptyRow>No compatible mail app was found on this device.</EmptyRow> : null}
              {direct.length ? (
                <div>
                  <Row label="Advanced account setup">
                    <Button size="xs" variant="ghost" aria-expanded={advanced} aria-controls={advancedId} onClick={() => setAdvanced(!advanced)}>
                      {advanced ? "Hide" : "Show"} <Icon icon={advanced ? icons.chevronUp : icons.chevronDown} />
                    </Button>
                  </Row>
                  {advanced ? <RowDetail id={advancedId}>
                    {direct.map((app) => {
                      const { name, detail, Component } = directMail[app.app];
                      const id = `${advancedId}-${app.app}`;
                      return <div key={app.app}>
                        <ServiceHeader icon={<AppMark app={app.app} className="size-4" />} name={name} tagline={detail} label={`Manage ${name}`}
                          status={app.enabled ? { tone: "ready", text: "Connected" } : { tone: "neutral", text: "Not connected" }}
                          setUp={app.enabled} open={current === app.app} panelId={id} onToggle={() => setCurrent(current === app.app ? null : app.app)} />
                        <ServicePanel id={id} open={current === app.app}><Component onChanged={state.reload} /></ServicePanel>
                      </div>;
                    })}
                  </RowDetail> : null}
                </div>
              ) : null}
            </>
          );
        }}
      </Loader>
    </SettingsGroup>
  );
}

function ConnectorRow({ app, onChanged }: { app: MailAppView; onChanged: () => Promise<void> }) {
  const [pending, setPending] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const flip = async (on: boolean) => {
    setPending(on);
    setError(null);
    try {
      const r = await setConnector(app.app, on);
      await onChanged();
      if (on) toast.success(`${app.label} connected`, r.accounts.filter((a) => a.app === app.app).length ? undefined : "It has no accounts yet.");
    } catch (e) {
      const msg = cleanMessage(e);
      setError(msg);
      toast.error(on ? `Couldn’t connect ${app.label}` : `Couldn’t turn off ${app.label}`, msg);
    } finally {
      setPending(null);
    }
  };
  const id = `connector-${app.app}`;
  const checked = pending ?? app.enabled;
  return (
    <Row
      htmlFor={id}
      className={cn(!app.ok && !app.enabled && "opacity-60")}
      label={
        <span className="flex min-w-0 items-center gap-3">
          <AppMark app={app.app} className="size-6" />
          <span className="min-w-0 truncate">{app.app === "outlook-win" ? "Outlook (classic)" : app.label}</span>
        </span>
      }
      description={pending === true ? <span className="ms-9 block">Finding accounts…</span> : !app.ok && app.reason ? <span className="ms-9 block">{app.reason}</span> : undefined}
      below={error ? <FieldError className="ms-9">{error}</FieldError> : undefined}
    >
      {pending !== null ? <Spinner size="sm" tone="muted" /> : null}
      <Switch id={id} checked={checked} disabled={pending !== null || (!app.ok && !app.enabled)} aria-busy={pending !== null || undefined} onCheckedChange={(v) => void flip(v)} />
    </Row>
  );
}

function AccountsGroup({ view, accounts, state, spaces }: { view: MailView; accounts: MailSettings["known"]; state: Loaded<MailView>; spaces: SpaceLite[] }) {
  const [refreshing, setRefreshing] = useState(false);
  const refresh = async () => {
    setRefreshing(true);
    try {
      const r = await refreshAccounts();
      await state.reload();
      if (r.errors.length) toast.error("Some accounts couldn’t be read", r.errors.map((e) => e.message).join(" "));
    } catch (e) {
      toast.error("Couldn’t refresh the accounts", cleanMessage(e));
    } finally {
      setRefreshing(false);
    }
  };
  const assign = async (key: string, next: string[]) => {
    const before = state.data;
    if (!before) return;
    state.setData({
      ...before,
      settings: {
        ...before.settings,
        access: { ...before.settings.access, [key]: next },
      },
    });
    try {
      const settings = await setAccountSpaces(key, next);
      state.setData({ ...before, settings });
    } catch (e) {
      state.setData(before);
      toast.error("Couldn’t change who uses that account", cleanMessage(e));
    }
  };
  return (
    <SettingsGroup
      label="Accounts"
      action={
        <Button size="xs" variant="ghost" onClick={() => void refresh()} pending={refreshing}>
          <Icon icon={icons.sync} />
          Refresh
        </Button>
      }
    >
      {accounts.length === 0 ? (
        <EmptyRow>Open your mail app and sign in, then refresh.</EmptyRow>
      ) : (
        accounts.map((a) => {
          const reach = view.settings.access[a.key] ?? [];
          return (
            <div key={a.key} className="flex min-h-12 items-center gap-3 py-1.5 ps-3 pe-2">
              <MailMark provider={a.provider} decorative={false} />
              <div className="flex min-w-0 flex-1 flex-col">
                <Truncate className="text-sm">{a.name}</Truncate>
                <Truncate className="text-muted-foreground text-xs">{a.emails.join(", ") || providerLabel(a.provider)}</Truncate>
                {reach.length ? null : <span className="text-subtle-foreground text-xs">No space can use this account</span>}
              </div>
              <SpacesPicker value={reach} spaces={spaces} label={`Spaces that may use ${a.name}`} onChange={(next) => void assign(a.key, next)} />
            </div>
          );
        })
      )}
    </SettingsGroup>
  );
}

function useMailSetting(state: Loaded<MailView>) {
  const [pending, setPending] = useState<string | null>(null);
  const save = async (key: keyof MailSettings, patch: Parameters<typeof setMailSettings>[0]) => {
    const before = state.data;
    if (!before) return;
    state.setData({ ...before, settings: { ...before.settings, ...patch } });
    setPending(key);
    try {
      const settings = await setMailSettings(patch);
      state.setData({ ...before, settings });
    } catch (e) {
      state.setData(before);
      toast.error("Couldn’t change that", cleanMessage(e));
    } finally {
      setPending(null);
    }
  };
  return { pending, save };
}

export function MailSection() {
  const spaces = useSpaceList();
  const state = useLoad(mailSettings, [], "mail:settings");
  const { pending, save } = useMailSetting(state);
  const enabled = new Set(state.data?.apps.filter((app) => app.enabled).map((app) => app.app));
  const accounts = state.data?.settings.known.filter((account) => enabled.has(account.app)) ?? [];
  return (
    <>
      <MailApps state={state} />

      {state.data && enabled.size > 0 ? <AccountsGroup view={state.data} accounts={accounts} state={state} spaces={spaces} /> : null}

      {state.data && accounts.length > 0 ? (
        <>
          <SettingsGroup label="Sending">
            <SwitchRow
              label="Allow sending after approval"
              description="Press Send on a draft to start the countdown."
              checked={state.data.settings.allowSend}
              pending={pending === "allowSend"}
              onCheckedChange={(v) => void save("allowSend", { allowSend: v })}
            />
            <Row label="Countdown before sending" className={cn(!state.data.settings.allowSend && "opacity-60")}>
              <SmallSelect
                value={String(state.data.settings.sendDelaySeconds)}
                label="Countdown before sending"
                className="w-28"
                disabled={!state.data.settings.allowSend || pending === "sendDelaySeconds"}
                options={(state.data.delays.includes(state.data.settings.sendDelaySeconds)
                  ? state.data.delays
                  : [...state.data.delays, state.data.settings.sendDelaySeconds].sort((a, b) => a - b)
                ).map((d) => ({
                  value: String(d),
                  label: delayLabel(d),
                }))}
                onChange={(v) => void save("sendDelaySeconds", { sendDelaySeconds: Number(v) })}
              />
            </Row>
          </SettingsGroup>

          <SettingsGroup label="People from mail">
            <SwitchRow
              label="Keep people’s email history"
              description="Reads senders, recipients and subjects, never message bodies."
              checked={state.data.settings.indexForPeople}
              pending={pending === "indexForPeople"}
              onCheckedChange={(v) => void save("indexForPeople", { indexForPeople: v })}
            />
            <SwitchRow
              label="Add people you write back and forth with"
              checked={state.data.settings.addPeopleFromMail}
              disabled={!state.data.settings.indexForPeople}
              pending={pending === "addPeopleFromMail"}
              onCheckedChange={(v) => void save("addPeopleFromMail", { addPeopleFromMail: v })}
            />
          </SettingsGroup>
        </>
      ) : null}
      {state.data?.shortcuts ? <ShortcutsGroup spaces={spaces} /> : null}

    </>
  );
}
