import { useEffect, useId, useState } from "react";
import { useNav } from "@/app/store";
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
import { AccountMenu, GuideLink, MAIL_CALENDAR_GUIDE, ServiceHeader, ServicePanel, SignInWait } from "../ServiceDisclosure";
import { ConfirmDialog, EmptyRow, Field, Loader, Row, SettingsGroup, SwitchRow, useLoad, type Loaded } from "../ui";
import { SmallSelect, SpacesPicker, useSpaceList, type SpaceLite } from "./shared";
import { ProviderConnectors } from "./ProviderConnectors";

/**
 * Settings › Mail & connectors: the mail apps Phaethon may talk to, which
 * space may use which account, how sending works, and what mail teaches about people.
 */


const delayLabel = (s: number) => (s < 60 ? `${s} s` : `${s / 60} min`);
const access = (send: boolean, drafts: boolean) => `${send ? "Read and send" : "Read only"}${drafts ? " · Saves drafts" : ""}`;

function GraphConnection({ onChanged }: { onChanged: () => Promise<void> }) {
  const local = useLoad(graphStatus, [], "mail:graph");
  const clientField = useId();
  const [clientId, setClientId] = useState("");
  // Which account a sign-in is for ("" for a new one), or which one is being disconnected.
  const [pending, setPending] = useState<{ kind: "signin" | "disconnect"; key: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [disconnect, setDisconnect] = useState<{ key: string; name: string } | null>(null);
  const change = async (kind: "signin" | "disconnect", key: string, task: () => Promise<unknown>) => {
    setPending({ kind, key });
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
  const signIn = (key: string, scope: "Mail.Read" | "Mail.Send" | "Mail.ReadWrite" = "Mail.Read") => change("signin", key, () => connectGraph({ key, scope }));
  return (
    <div>
      {local.data?.accounts.map((a) => {
        const send = a.scopes.includes("Mail.Send");
        const drafts = a.scopes.includes("Mail.ReadWrite");
        return (
          <Row key={a.key} label={a.name} description={`${a.email} · ${access(send, drafts)}`}>
            {pending?.kind === "signin" && pending.key === a.key ? <SignInWait onCancel={() => void cancelGraph()} /> : <>
              {!send ? <Button size="xs" variant="outline" disabled={!!pending} onClick={() => void signIn(a.key, "Mail.Send")}>Allow sending</Button> : null}
              <AccountMenu name={a.name || a.email} disabled={!!pending} busy={pending?.kind === "disconnect" && pending.key === a.key}
                items={[
                  { label: "Sign in again", icon: icons.signIn, onClick: () => void signIn(a.key) },
                  !drafts && { label: "Allow mailbox drafts", icon: icons.mail, onClick: () => void signIn(a.key, "Mail.ReadWrite") },
                ]}
                onDisconnect={() => setDisconnect({ key: a.key, name: a.name || a.email })} />
            </>}
          </Row>
        );
      })}
      {local.data?.desktop ? (
        <Field label="App ID from your organization" htmlFor={clientField}>
          <div className="flex items-center gap-2">
            <Input id={clientField} size="sm" value={clientId} disabled={!!pending} onChange={(e) => setClientId(e.target.value)} />
            {pending?.kind === "signin" && pending.key === "" ? <SignInWait onCancel={() => void cancelGraph()} /> : (
              <Button size="xs" variant="outline" disabled={!!pending || !clientId.trim()} onClick={() => void change("signin", "", () => connectGraph({ clientId }))}>Sign in</Button>
            )}
          </div>
        </Field>
      ) : local.data ? <EmptyRow>Use the desktop app to sign in with Microsoft.</EmptyRow> : null}
      {error || local.error ? <FieldError className="px-3 py-2">{error ?? cleanMessage(local.error)}</FieldError> : null}
      <ConfirmDialog open={disconnect !== null} onOpenChange={(open) => { if (!open) setDisconnect(null); }}
        title={`Disconnect ${disconnect?.name ?? "Microsoft account"}?`} confirm="Disconnect" destructive
        onConfirm={() => { const target = disconnect; setDisconnect(null); if (target) void change("disconnect", target.key, () => disconnectGraph(target.key)); }}>
        <p>Phaethon forgets this sign-in, and no space can use the account.</p>
      </ConfirmDialog>
    </div>
  );
}

const sendScope = "https://www.googleapis.com/auth/gmail.send";
const draftsScope = "https://www.googleapis.com/auth/gmail.compose";

function GmailConnection({ onChanged }: { onChanged: () => Promise<void> }) {
  const local = useLoad(gmailStatus, [], "mail:gmail");
  // Which account a sign-in is for ("" for a new one), or which one is being disconnected.
  const [pending, setPending] = useState<{ kind: "signin" | "disconnect"; key: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [disconnect, setDisconnect] = useState<{ key: string; email: string } | null>(null);
  const change = async (kind: "signin" | "disconnect", key: string, action: () => Promise<unknown>) => {
    setPending({ kind, key });
    setError(null);
    try { await action(); await Promise.all([local.reload(), onChanged()]); }
    catch (reason) { setError(cleanMessage(reason)); }
    finally { setPending(null); }
  };
  const connect = (input: Parameters<typeof connectGmail>[0]) => change("signin", input.key ?? "", () => connectGmail(input));
  return <div>
    {local.data?.accounts.map(({ key, email, scopes }) => <Row key={key} label={email} description={access(scopes.includes(sendScope), scopes.includes(draftsScope))}>
      {pending?.kind === "signin" && pending.key === key ? <SignInWait onCancel={() => void cancelGmail()} /> : <>
        {!scopes.includes(sendScope) ? <Button size="xs" variant="outline" disabled={!!pending} onClick={() => void connect({ key, scope: sendScope })}>Allow sending</Button> : null}
        <AccountMenu name={email} disabled={!!pending} busy={pending?.kind === "disconnect" && pending.key === key}
          items={[
            { label: "Sign in again", icon: icons.signIn, onClick: () => void connect({ key }) },
            !scopes.includes(draftsScope) && { label: "Allow mailbox drafts", icon: icons.mail, onClick: () => void connect({ key, scope: draftsScope }) },
            { label: "Replace sign-in file", icon: icons.file, onClick: () => void connect({ key, replaceClient: true }) },
          ]}
          onDisconnect={() => setDisconnect({ key, email })} />
      </>}
    </Row>)}
    {local.data?.desktop ? <Row label="Add a Gmail account">
      {pending?.kind === "signin" && pending.key === "" ? <SignInWait onCancel={() => void cancelGmail()} /> : (
        <Button size="xs" variant="outline" disabled={!!pending} onClick={() => void connect({})}>Choose sign-in file</Button>
      )}
    </Row> : local.data ? <EmptyRow>Use the desktop app to sign in to Gmail.</EmptyRow> : null}
    {error || local.error ? <FieldError className="px-3 py-2">{error ?? cleanMessage(local.error)}</FieldError> : null}
    <ConfirmDialog open={disconnect !== null} onOpenChange={(open) => { if (!open) setDisconnect(null); }}
      title={`Disconnect ${disconnect?.email ?? "Gmail account"}?`} confirm="Disconnect" destructive
      onConfirm={() => { const target = disconnect; setDisconnect(null); if (target) void change("disconnect", target.key, () => disconnectGmail(target.key)); }}>
      <p>Phaethon forgets this sign-in, and no space can use the account.</p>
    </ConfirmDialog>
  </div>;
}

function StandardsConnection({ onChanged }: { onChanged: () => Promise<void> }) {
  const local = useLoad(standardsMailStatus, [], "mail:standards");
  const ids = useId();
  const [email, setEmail] = useState("");
  const [imap, setImap] = useState("");
  const [smtp, setSmtp] = useState<{ key: string; server: string; port: 465 | 587 } | null>(null);
  // Which account a change is for ("" for a new one); "connect" waits on the app password prompt.
  const [pending, setPending] = useState<{ kind: "connect" | "update"; key: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [disconnect, setDisconnect] = useState<{ key: string; email: string } | null>(null);
  const desktop = local.data?.desktop === true;
  const change = async (kind: "connect" | "update", key: string, task: () => Promise<unknown>) => {
    setPending({ kind, key });
    setError(null);
    try {
      await task();
      await Promise.all([local.reload(), onChanged()]);
    } catch (e) { setError(cleanMessage(e)); }
    finally { setPending(null); }
  };
  const waiting = (key: string) => pending?.kind === "connect" && pending.key === key;
  return <div>
    {local.data?.accounts.map((account) => <div key={account.key}>
      <Row label={account.email} description={`${account.imapHost} · ${access(!!account.smtpHost, false)}`}>
        {waiting(account.key) ? <SignInWait>Enter the app password…</SignInWait> : <>
          {!account.smtpHost && desktop && smtp?.key !== account.key ? (
            <Button size="xs" variant="outline" disabled={!!pending} onClick={() => setSmtp({ key: account.key, server: "", port: 465 })}>Allow sending</Button>
          ) : null}
          <AccountMenu name={account.email} disabled={!!pending} busy={pending?.kind === "update" && pending.key === account.key}
            items={[
              desktop && { label: "Sign in again", icon: icons.signIn, onClick: () => void change("connect", account.key, () => connectStandardsMail({ key: account.key })) },
              desktop && !!account.smtpHost && { label: "Change outgoing server", icon: icons.edit, onClick: () => setSmtp({ key: account.key, server: account.smtpHost ?? "", port: account.smtpPort ?? 465 }) },
              !!account.smtpHost && { label: "Stop sending", icon: icons.blocked, onClick: () => void change("update", account.key, () => disableStandardsSmtp(account.key)) },
            ]}
            onDisconnect={() => setDisconnect({ key: account.key, email: account.email })} />
        </>}
      </Row>
      {smtp?.key === account.key ? <>
        <Field label="Outgoing server" htmlFor={`${ids}-smtp`}>
          <Input id={`${ids}-smtp`} size="sm" placeholder="smtp.example.com" value={smtp.server}
            disabled={!!pending} onChange={(e) => setSmtp({ ...smtp, server: e.target.value })} />
        </Field>
        <Row label="Port">
          <SmallSelect label="Outgoing server port" className="w-24" value={String(smtp.port)} disabled={!!pending}
            options={[{ value: "465", label: "465" }, { value: "587", label: "587" }]}
            onChange={(value) => setSmtp({ ...smtp, port: value === "587" ? 587 : 465 })} />
          {waiting(`${account.key}:smtp`) ? <SignInWait>Enter the app password…</SignInWait> : <>
            <Button size="xs" variant="outline" disabled={!!pending || !smtp.server.trim()} onClick={() => void change("connect", `${account.key}:smtp`, async () => {
              await connectStandardsMail({ ...smtp, smtp: true });
              setSmtp(null);
            })}>{account.smtpHost ? "Save" : "Allow sending"}</Button>
            <Button size="xs" variant="ghost" disabled={!!pending} onClick={() => setSmtp(null)}>Cancel</Button>
          </>}
        </Row>
      </> : null}
    </div>)}
    {/* One form at a time: adding an account waits while an outgoing server is being set. */}
    {desktop && !smtp ? <>
      <Field label="Email address" htmlFor={`${ids}-email`}>
        <Input id={`${ids}-email`} type="email" placeholder="you@example.com" size="sm" value={email}
          disabled={!!pending} onChange={(e) => setEmail(e.target.value)} />
      </Field>
      <Field label="Incoming server" htmlFor={`${ids}-imap`}>
        <div className="flex items-center gap-2">
          <Input id={`${ids}-imap`} placeholder="imap.example.com" size="sm" value={imap}
            disabled={!!pending} onChange={(e) => setImap(e.target.value)} />
          {waiting("") ? <SignInWait>Enter the app password…</SignInWait> : (
            <Button size="xs" variant="outline" disabled={!!pending || !email.trim() || !imap.trim()} onClick={() => void change("connect", "", async () => {
              await connectStandardsMail({ email, server: imap });
              setEmail("");
              setImap("");
            })}>Connect</Button>
          )}
        </div>
      </Field>
    </> : local.data && !desktop ? <EmptyRow>Use the desktop app to add a mail account.</EmptyRow> : null}
    {error || local.error ? <FieldError className="px-3 py-2">{error ?? cleanMessage(local.error)}</FieldError> : null}
    <ConfirmDialog open={disconnect !== null} onOpenChange={(open) => { if (!open) setDisconnect(null); }}
      title={`Disconnect ${disconnect?.email ?? "mail account"}?`} confirm="Disconnect" destructive
      onConfirm={() => {
        const target = disconnect;
        setDisconnect(null);
        if (target) void change("update", target.key, async () => {
          await disconnectStandardsMail(target.key);
          if (smtp?.key === target.key) setSmtp(null);
        });
      }}>
      <p>Phaethon forgets its passwords, and no space can use the account.</p>
    </ConfirmDialog>
  </div>;
}

/** Accounts Phaethon signs in to itself, without a mail app; the setup guide explains what each needs. */
const directMail = {
  graph: { name: "Outlook or Microsoft 365", tagline: "Needs an app ID from your organization", Component: GraphConnection },
  "google-mail": { name: "Gmail", tagline: "Needs a sign-in file from Google Cloud", Component: GmailConnection },
  "imap-smtp": { name: "Other mail provider", tagline: "Needs an app password", Component: StandardsConnection },
};
type DirectApp = keyof typeof directMail;
function isDirectApp(app: MailAppView["app"]): app is DirectApp {
  return app === "graph" || app === "google-mail" || app === "imap-smtp";
}

function DirectService({ app, open, onToggle, onChanged }: { app: MailAppView & { app: DirectApp }; open: boolean; onToggle: () => void; onChanged: () => Promise<void> }) {
  const { name, tagline, Component } = directMail[app.app];
  const panel = useId();
  return (
    <div>
      <ServiceHeader icon={<AppMark app={app.app} />} name={name} tagline={tagline} label={`Manage ${name}`}
        status={app.enabled ? { tone: "ready", text: "Connected" } : { tone: "neutral", text: "Not connected" }}
        setUp={app.enabled} open={open} panelId={panel} onToggle={onToggle} />
      <ServicePanel id={panel} open={open}><Component onChanged={onChanged} /></ServicePanel>
    </div>
  );
}

function MailApps({ state }: { state: Loaded<MailView> }) {
  const [current, setCurrent] = useState<DirectApp | null>(null);
  // Opened on an account's own row from elsewhere (an email card's "Allow sending in Settings").
  const target = useNav((s) => s.settingsTarget);
  const clearTarget = useNav((s) => s.clearSettingsTarget);
  useEffect(() => {
    if (!target?.brand) return;
    if (isDirectApp(target.brand as MailAppView["app"])) setCurrent(target.brand as DirectApp);
    clearTarget();
  }, [target, clearTarget]);
  const apps = state.data?.apps ?? [];
  const note = apps.some((app) => !isDirectApp(app.app) && app.ok) && !apps.some((app) => app.enabled) ? "Turn on a mail app to see its accounts." : undefined;
  return (
    <SettingsGroup label="Mail apps" note={note} action={apps.some((app) => isDirectApp(app.app)) ? <GuideLink href={MAIL_CALENDAR_GUIDE} /> : null}>
      <Loader state={state} errorTitle="Couldn’t read the mail settings" skeleton={<SkeletonRows count={2} className="px-3 py-2" />}>
        {(view) => {
          const devices = view.apps.filter((app) => !isDirectApp(app.app) && (app.enabled || app.state !== "not-installed"));
          const direct = view.apps.filter((app): app is MailAppView & { app: DirectApp } => isDirectApp(app.app));
          if (!devices.length && !direct.length) return <EmptyRow>No mail app can be used on this computer.</EmptyRow>;
          return (
            <>
              {devices.map((app) => <ConnectorRow key={app.app} app={app} onChanged={state.reload} />)}
              {direct.map((app) => <DirectService key={app.app} app={app} open={current === app.app}
                onToggle={() => setCurrent(current === app.app ? null : app.app)} onChanged={state.reload} />)}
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
      <ProviderConnectors spaces={spaces} />

      <MailApps state={state} />

      {state.data && enabled.size > 0 ? <AccountsGroup view={state.data} accounts={accounts} state={state} spaces={spaces} /> : null}

      {state.data && accounts.length > 0 ? (
        <>
          <SettingsGroup label="Sending">
            <SwitchRow
              label="Let agents send mail"
              description={state.data.settings.allowSend ? undefined : "Agents can only write drafts."}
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
    </>
  );
}
