import { useId, useState } from "react";
import type { CalendarAccount, CalendarProviderId } from "#shared/calendar";
import { cleanMessage, FieldError } from "@/components/errors";
import { ConnectorMark } from "@/components/connector-mark";
import { icons } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { invoke } from "@/lib/core";
import { AccountMenu, GuideLink, MAIL_CALENDAR_GUIDE, ServiceHeader, ServicePanel, SignInWait } from "../ServiceDisclosure";
import { ConfirmDialog, EmptyRow, Field, Loader, Row, SettingsGroup, useLoad } from "../ui";
import { ProviderConnectors } from "./ProviderConnectors";
import { useSpaceList } from "./shared";

type CalendarStatus = { desktop: boolean; accounts: CalendarAccount[] };
const loadStatus = () => invoke<CalendarStatus>("calendar_status");

function CalendarConnection({ provider, view, reload, open, onToggle }: {
  provider: CalendarProviderId; view: CalendarStatus; reload: () => Promise<void>; open: boolean; onToggle: () => void;
}) {
  const microsoft = provider === "microsoft";
  const panel = useId();
  const clientField = useId();
  const accounts = view.accounts.filter((account) => account.provider === provider);
  const [clientId, setClientId] = useState("");
  // Which account a sign-in is for ("" for a new one), or which one is being disconnected.
  const [pending, setPending] = useState<{ kind: "sign-in" | "other"; key: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [disconnect, setDisconnect] = useState<CalendarAccount | null>(null);
  const change = async (kind: "sign-in" | "other", key: string, task: () => Promise<unknown>) => {
    setError(null);
    setPending({ kind, key });
    try { await task(); await reload(); }
    catch (reason) { setError(cleanMessage(reason)); }
    finally { setPending(null); }
  };
  const command = (action: "connect" | "cancel" | "disconnect", args?: Record<string, unknown>) => invoke(`calendar_${provider}_${action}`, args);
  const connect = (args: Record<string, unknown>) => change("sign-in", typeof args.key === "string" ? args.key : "", () => command("connect", args));
  const waiting = (key: string) => pending?.kind === "sign-in" && pending.key === key;
  const cancel = () => void command("cancel");
  return (
    <div>
      <ServiceHeader icon={<ConnectorMark name={microsoft ? "Outlook" : "Google Calendar"} />} name={microsoft ? "Outlook or Microsoft 365" : "Google Calendar"}
        tagline={microsoft ? "Needs an app ID from your organization" : "Needs a sign-in file from Google Cloud"}
        status={accounts.length ? { tone: "ready", text: accounts.length === 1 ? "Connected" : accounts.length + " accounts" } : { tone: "neutral", text: "Not connected" }}
        setUp={accounts.length > 0} secondary={accounts.length === 1 ? accounts[0]?.email : null} open={open} panelId={panel} onToggle={onToggle} />
      <ServicePanel id={panel} open={open}>
        {accounts.map((account) => (
          <Row key={account.key} label={account.name} description={account.email}>
            {waiting(account.key) ? <SignInWait onCancel={cancel} /> : <>
              <AccountMenu name={account.name} disabled={pending !== null} busy={pending?.kind === "other" && pending.key === account.key}
                items={[
                  { label: "Sign in again", icon: icons.signIn, onClick: () => void connect({ key: account.key }) },
                  !microsoft && { label: "Replace sign-in file", icon: icons.file, onClick: () => void connect({ key: account.key, replaceClient: true }) },
                ]}
                onDisconnect={() => setDisconnect(account)} />
            </>}
          </Row>
        ))}
        {!view.desktop && !accounts.length ? <EmptyRow>Use the desktop app to connect a calendar directly.</EmptyRow> : null}
        {view.desktop ? microsoft ? (
          <Field label="App ID from your organization" htmlFor={clientField}>
            <div className="flex items-center gap-2">
              <Input id={clientField} size="sm" value={clientId} onChange={(e) => setClientId(e.target.value)} disabled={pending !== null} />
              {waiting("") ? <SignInWait onCancel={cancel} /> : (
                <Button size="xs" variant="outline" disabled={pending !== null || !clientId.trim()} onClick={() => void connect({ clientId })}>Sign in</Button>
              )}
            </div>
          </Field>
        ) : (
          <Row label="Add a Google account">
            {waiting("") ? <SignInWait onCancel={cancel} /> : <Button size="xs" variant="outline" disabled={pending !== null} onClick={() => void connect({})}>Choose sign-in file</Button>}
          </Row>
        ) : null}
        {error ? <div className="px-3 py-2"><FieldError>{error}</FieldError></div> : null}
      </ServicePanel>
      <ConfirmDialog open={disconnect !== null} onOpenChange={(open) => { if (!open) setDisconnect(null); }} title={`Disconnect ${disconnect?.name ?? "calendar account"}?`} confirm="Disconnect" destructive
        onConfirm={() => { const target = disconnect; setDisconnect(null); if (target) void change("other", target.key, () => command("disconnect", { key: target.key })); }}>
        <p>Phaethon forgets this sign-in.</p>
      </ConfirmDialog>
    </div>
  );
}

export function CalendarSection() {
  const status = useLoad(loadStatus, [], "calendar:status");
  const spaces = useSpaceList();
  const [open, setOpen] = useState<CalendarProviderId | null>(null);
  return (
    <>
      <ProviderConnectors spaces={spaces} calendarOnly />
      <Loader state={status} errorTitle="Couldn’t load calendar connections">
        {(view) => <>
          <SettingsGroup label="Direct calendar accounts" action={<GuideLink href={MAIL_CALENDAR_GUIDE} />}>
            {(["microsoft", "google"] as const).map((provider) => (
              <CalendarConnection key={provider} provider={provider} view={view} reload={status.reload}
                open={open === provider} onToggle={() => setOpen(open === provider ? null : provider)} />
            ))}
          </SettingsGroup>
        </>}
      </Loader>
    </>
  );
}
