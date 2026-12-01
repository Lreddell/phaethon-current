import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { cleanMessage, FieldError, RowError } from "@/components/errors";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { IuEmblem, ProviderIcon } from "@/components/provider-icon";
import { SkeletonRows } from "@/components/skeletons";
import { Truncate } from "@/components/truncate";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { cancelInstanceSignIn, type CliId, type CliStatus, cliStatuses, listInstances, signInInstance } from "@/features/settings/agents/api";
import { canInstall, useCliInstall } from "@/features/settings/agents/install";
import { currentInstance } from "@/features/settings/agents/logic";
import {
  type Backend,
  checkApiKey,
  getSettings,
  listModels,
  type ProviderId,
  type ProviderInfo,
  setApiKey,
  setBackend,
  setProvider,
  setProviderModel,
  type Settings,
  signInReallms,
} from "@/features/settings/providers/api";
import { canSaveUnchecked, checkAndSave, isSaved, type KeyOutcome, outcomeText } from "@/features/settings/providers/logic";
import { cleanModelTitle } from "@/features/chat/model-semantics";
import type { TelemetryIntegrationTarget } from "#shared/telemetry.ts";
import { cn } from "@/lib/utils";
import { trackOnboardingStep, type Draft } from "./Onboarding";

const KEY_PROVIDERS: ProviderId[] = ["google", "anthropic", "openai", "openrouter", "groq", "together", "mistral", "deepseek", "xai"];
const isCancelled = (e: unknown) => String(e).trim().toLowerCase() === "cancelled";

/**
 * Step 3 of onboarding: consumer-first AI setup without developer jargon.
 * IU students see their two free IU options (ChatGPT Edu + IU Campus AI) first;
 * everyone else sees ChatGPT, Claude, Gemini, and other API keys with zero IU clutter.
 */
export function AiStep({
  draft,
  patch,
  onBack,
  onNext,
  Title,
  Footer,
}: {
  draft: Draft;
  patch: (p: Partial<Draft>) => void;
  onBack: () => void;
  onNext: () => void;
  Title: React.ComponentType<{ children: React.ReactNode; sub?: React.ReactNode }>;
  Footer: React.ComponentType<{ onBack?: () => void; children: React.ReactNode }>;
}) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [clis, setClis] = useState<CliStatus[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [signingCli, setSigningCli] = useState<{ cli: CliId; instance: string } | null>(null);
  const [cliError, setCliError] = useState<{ cli: CliId; text: string } | null>(null);
  const [pendingCli, setPendingCli] = useState<CliId | null>(null);

  const [reallmsBusy, setReallmsBusy] = useState(false);
  const [reallmsError, setReallmsError] = useState<string | null>(null);
  const [reallmsModel, setReallmsModel] = useState<string | null>(null);

  const [showOther, setShowOther] = useState(false);
  const [openKey, setOpenKey] = useState(false);

  const refresh = async () => {
    setLoadError(null);
    try {
      const [s, c] = await Promise.all([getSettings(), cliStatuses().catch(() => [] as CliStatus[])]);
      setSettings(s);
      setClis(c);
      const rm = s.providers.find((p) => p.id === "reallms");
      if (rm?.model) setReallmsModel(cleanModelTitle(rm.model, rm.model));
    } catch (e) {
      setLoadError(cleanMessage(e));
    }
  };

  useEffect(() => {
    void refresh();
  }, []);

  const codexStatus = clis?.find((c) => c.id === "codex");
  const claudeStatus = clis?.find((c) => c.id === "claude");
  const reallmsInfo = settings?.providers.find((p) => p.id === "reallms");
  const isIu = draft.school === "iu" || settings?.school === "iu" || Boolean(reallmsInfo?.hasKey);

  const chatgptReady = Boolean(codexStatus?.installed && codexStatus.loggedIn === true);
  const claudeReady = Boolean(claudeStatus?.installed && claudeStatus.loggedIn === true);
  const reallmsReady = Boolean(reallmsInfo?.hasKey);
  const apiReadyProvider = settings?.providers.find(
    (p) => p.id !== "reallms" && (p.hasKey || (p.key !== "required" && Boolean(p.model))),
  );

  const connectedNames: string[] = [];
  if (chatgptReady) connectedNames.push(isIu ? "ChatGPT Edu" : "ChatGPT");
  if (reallmsReady) connectedNames.push("IU Campus AI");
  if (claudeReady) connectedNames.push("Claude");
  if (apiReadyProvider) connectedNames.push(apiReadyProvider.name);

  const summaryAnswer =
    connectedNames.length === 0
      ? null
      : connectedNames.length === 1
        ? connectedNames[0]!
        : `${connectedNames[0]} & ${connectedNames[1]}`;

  useEffect(() => {
    if (settings && summaryAnswer !== draft.answer) patch({ answer: summaryAnswer });
  }, [settings, summaryAnswer]);

  const finishCliSignIn = async (cli: CliId, sso = false) => {
    setCliError(null);
    try {
      const list = await listInstances();
      const inst = currentInstance(list, cli);
      if (!inst) throw new Error(`Couldn’t start ${cli === "codex" ? "ChatGPT" : "Claude"} sign-in.`);
      setSigningCli({ cli, instance: inst.config.id });
      const r = await signInInstance(inst.config.id, { sso });
      setSigningCli(null);
      if (r.status === "signedIn") {
        const backend = `${cli}-cli` as Backend;
        await setBackend(backend);
        await refresh();
      } else if (r.status !== "cancelled") {
        setCliError({ cli, text: r.message });
      }
    } catch (e) {
      setSigningCli(null);
      setCliError({ cli, text: cleanMessage(e) });
    }
  };

  const pendingSsoRef = useRef(false);

  const installer = useCliInstall(async (cli) => {
    const sso = pendingSsoRef.current;
    pendingSsoRef.current = false;
    await refresh();
    await finishCliSignIn(cli, sso);
  });

  const connectPlan = async (cli: CliId, sso = false) => {
    setCliError(null);
    const st = clis?.find((c) => c.id === cli);
    if (st?.installed && st.loggedIn === true) {
      setPendingCli(cli);
      try {
        await setBackend(`${cli}-cli` as Backend);
        await refresh();
      } catch (e) {
        setCliError({ cli, text: cleanMessage(e) });
      } finally {
        setPendingCli(null);
      }
      return;
    }
    if (st?.installed) {
      await finishCliSignIn(cli, sso);
      return;
    }
    if (canInstall(cli)) {
      pendingSsoRef.current = sso;
      await installer.install(cli);
      return;
    }
    setCliError({ cli, text: "This sign-in flow isn’t available on this system yet. Try another option below." });
  };

  const connectReallms = async () => {
    setReallmsBusy(true);
    setReallmsError(null);
    try {
      const res = await signInReallms();
      if (res.defaultModel) setReallmsModel(cleanModelTitle(res.defaultModel, res.defaultModel));
      if (!chatgptReady && !claudeReady) {
        await setBackend("phaethon");
        await setProvider("reallms");
      }
      await refresh();
    } catch (e) {
      if (!isCancelled(e)) setReallmsError(cleanMessage(e));
    } finally {
      setReallmsBusy(false);
    }
  };

  const codexInstalling = installer.installing === "codex";
  const codexSigning = signingCli?.cli === "codex";
  const codexErr = cliError?.cli === "codex" ? cliError.text : installer.error?.cli === "codex" ? installer.error.text : null;

  const claudeInstalling = installer.installing === "claude";
  const claudeSigning = signingCli?.cli === "claude";
  const claudeErr = cliError?.cli === "claude" ? cliError.text : installer.error?.cli === "claude" ? installer.error.text : null;

  const anyReady = connectedNames.length > 0;
  const primaryMethod = (
    chatgptReady
      ? "codex"
      : reallmsReady
        ? "reallms"
        : claudeReady
          ? "claude"
          : apiReadyProvider?.id
  ) as TelemetryIntegrationTarget | undefined;
  const seenAiSchoolRef = useRef<string | null>(null);
  useEffect(() => {
    if (!settings) return;
    const school = isIu ? "iu" : "other";
    if (seenAiSchoolRef.current === school) return;
    const first = seenAiSchoolRef.current === null;
    seenAiSchoolRef.current = school;
    if (first) trackOnboardingStep("ai", "viewed", school);
  }, [settings, isIu]);

  return (
    <section>
      <Title
        sub={
          isIu
            ? "IU already gives you two free ways to use AI here, with no credit card or API keys."
            : "Sign in with an AI plan you already use, or start free with an API key."
        }
      >
        {isIu ? "Free AI with your IU account" : "Connect your AI"}
      </Title>

      {loadError && !settings ? (
        <RowError message="Couldn’t read your AI settings." onRetry={() => void refresh()} />
      ) : !settings ? (
        <SkeletonRows count={2} withIcon />
      ) : isIu ? (
        /* ---- IU Student Path ---- */
        <div className="flex flex-col gap-3">
          <PlanCard
            icon={<ProviderIcon id="openai" className="size-5" />}
            title="ChatGPT Edu"
            badge="Free at IU"
            description="IU gives you a free ChatGPT subscription. Sign in with your @iu.edu email."
            connected={chatgptReady}
            connectedDetail="Signed in with your ChatGPT account"
            busyLabel={codexSigning ? "Finish sign-in with your @iu.edu email…" : codexInstalling ? "Setting up ChatGPT…" : null}
            actionLabel="Connect"
            disabled={!!installer.installing || !!signingCli || pendingCli === "codex"}
            onAction={() => void connectPlan("codex")}
            onCancel={
              codexSigning && signingCli
                ? () => void cancelInstanceSignIn(signingCli.instance)
                : codexInstalling
                  ? () => installer.cancel("codex")
                  : undefined
            }
            error={codexErr}
          />

          <PlanCard
            icon={<IuEmblem className="size-5.5" />}
            title="IU Campus AI"
            badge="Unlimited"
            description="Unlimited free campus-hosted AI models with your IU Login."
            connected={reallmsReady}
            connectedDetail={reallmsModel ? `Ready with ${reallmsModel}` : "Signed in with IU Login"}
            busyLabel={reallmsBusy ? "Finish signing in with IU Login…" : null}
            actionLabel="Sign in"
            disabled={reallmsBusy}
            onAction={() => void connectReallms()}
            error={reallmsError}
          />

          {chatgptReady && reallmsReady ? (
            <p role="status" className="flex items-center gap-2 px-1 text-success-foreground text-xs">
              <Icon icon={icons.done} className="size-3.5 shrink-0" />
              Both connected. Phaethon switches automatically if one is busy.
            </p>
          ) : chatgptReady || reallmsReady ? (
            <p className="px-1 text-muted-foreground text-xs">
              Tip: connect both and Phaethon switches automatically if one hits a limit.
            </p>
          ) : null}

          <div className="pt-1">
            <button
              type="button"
              aria-expanded={showOther}
              onClick={() => setShowOther((v) => !v)}
              className="inline-flex items-center gap-1.5 text-muted-foreground text-xs transition-colors hover:text-foreground"
            >
              <Icon icon={icons.chevronRight} className={cn("size-3.5 transition-transform", showOther && "rotate-90")} />
              Use Claude, Gemini, or an API key instead
            </button>
            <AnimatePresence initial={false}>
              {showOther ? (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: "auto", opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.18, ease: "easeOut" }}
                  className="overflow-hidden"
                >
                  <div className="mt-3 flex flex-col gap-3">
                    <PlanCard
                      icon={<ProviderIcon id="claude" className="size-5" />}
                      title="Claude"
                      description="Sign in with your Claude plan."
                      connected={claudeReady}
                      connectedDetail="Signed in with Claude"
                      busyLabel={claudeSigning ? "Finish signing in in your browser…" : claudeInstalling ? "Setting up Claude…" : null}
                      actionLabel="Connect"
                      disabled={!!installer.installing || !!signingCli || pendingCli === "claude"}
                      onAction={() => void connectPlan("claude")}
                      onCancel={
                        claudeSigning && signingCli
                          ? () => void cancelInstanceSignIn(signingCli.instance)
                          : claudeInstalling
                            ? () => installer.cancel("claude")
                            : undefined
                      }
                      error={claudeErr}
                    />
                    <div className="rounded-card border bg-well px-4 py-3.5">
                      <KeyForm
                        settings={settings}
                        provider={draft.provider}
                        onProvider={(provider) => patch({ provider })}
                        onSaved={() => void refresh()}
                      />
                    </div>
                  </div>
                </motion.div>
              ) : null}
            </AnimatePresence>
          </div>
        </div>
      ) : (
        /* ---- Universal Non-IU Path (zero IU / REALLMS clutter) ---- */
        <div className="flex flex-col gap-3">
          <PlanCard
            icon={<ProviderIcon id="openai" className="size-5" />}
            title="ChatGPT"
            description="Sign in with your ChatGPT plan."
            connected={chatgptReady}
            connectedDetail="Signed in with ChatGPT"
            busyLabel={codexSigning ? "Finish signing in in your browser…" : codexInstalling ? "Setting up ChatGPT…" : null}
            actionLabel="Connect"
            disabled={!!installer.installing || !!signingCli || pendingCli === "codex"}
            onAction={() => void connectPlan("codex")}
            onCancel={
              codexSigning && signingCli
                ? () => void cancelInstanceSignIn(signingCli.instance)
                : codexInstalling
                  ? () => installer.cancel("codex")
                  : undefined
            }
            error={codexErr}
          />

          <PlanCard
            icon={<ProviderIcon id="claude" className="size-5" />}
            title="Claude"
            description="Sign in with your Claude plan."
            connected={claudeReady}
            connectedDetail="Signed in with Claude"
            busyLabel={claudeSigning ? "Finish signing in in your browser…" : claudeInstalling ? "Setting up Claude…" : null}
            actionLabel="Connect"
            disabled={!!installer.installing || !!signingCli || pendingCli === "claude"}
            onAction={() => void connectPlan("claude")}
            onCancel={
              claudeSigning && signingCli
                ? () => void cancelInstanceSignIn(signingCli.instance)
                : claudeInstalling
                  ? () => installer.cancel("claude")
                  : undefined
            }
            error={claudeErr}
            secondaryAction={
              !claudeReady && !claudeSigning && !claudeInstalling
                ? { label: "School or work SSO", onClick: () => void connectPlan("claude", true) }
                : undefined
            }
          />

          <div className={cn("overflow-hidden rounded-card border bg-card transition-[border-color,box-shadow] duration-150", openKey ? "border-primary ring-1 ring-primary" : "hover:border-border-strong")}>
            <button
              type="button"
              aria-expanded={openKey}
              onClick={() => setOpenKey((v) => !v)}
              className="flex w-full items-center gap-3 px-4 py-3.5 text-left outline-none focus-visible:bg-accent"
            >
              <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-well text-muted-foreground">
                <Icon icon={icons.key} className="size-4.5" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block font-medium text-sm">API key</span>
                <span className="block text-muted-foreground text-xs">Start free with Google Gemini, or paste any provider key</span>
              </span>
              {apiReadyProvider ? (
                <span className="flex shrink-0 items-center gap-1 text-success-foreground text-xs font-medium">
                  <Icon icon={icons.check} className="size-3.5" />
                  <Truncate className="max-w-20">{apiReadyProvider.name}</Truncate>
                </span>
              ) : (
                <Icon icon={icons.chevronDown} className={cn("size-4 shrink-0 text-muted-foreground transition-transform", !openKey && "-rotate-90")} />
              )}
            </button>
            <AnimatePresence initial={false}>
              {openKey ? (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: "auto", opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.18, ease: "easeOut" }}
                  className="overflow-hidden"
                >
                  <div className="border-t bg-well px-4 pt-3.5 pb-4">
                    <KeyForm
                      settings={settings}
                      provider={draft.provider}
                      onProvider={(provider) => patch({ provider })}
                      onSaved={() => void refresh()}
                    />
                  </div>
                </motion.div>
              ) : null}
            </AnimatePresence>
          </div>
        </div>
      )}

      <Footer onBack={onBack}>
        <Button
          variant={anyReady ? "default" : "outline"}
          onClick={() => {
            trackOnboardingStep("ai", anyReady ? "completed" : "skipped", isIu ? "iu" : "other", primaryMethod);
            onNext();
          }}
        >
          {anyReady ? "Continue" : "Skip for now"}
        </Button>
      </Footer>
    </section>
  );
}

function PlanCard({
  icon,
  title,
  badge,
  description,
  connected,
  connectedDetail,
  busyLabel,
  actionLabel,
  disabled,
  onAction,
  onCancel,
  error,
  secondaryAction,
}: {
  icon: React.ReactNode;
  title: string;
  badge?: string;
  description: string;
  connected: boolean;
  connectedDetail: string;
  busyLabel: string | null;
  actionLabel: string;
  disabled?: boolean;
  onAction: () => void;
  onCancel?: () => void;
  error: string | null;
  secondaryAction?: { label: string; onClick: () => void };
}) {
  return (
    <div className={cn("rounded-card border bg-card px-4 py-3.5 transition-colors", connected && "border-success/40 bg-success/[0.03]")}>
      <div className="flex items-center gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-well">{icon}</span>
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className="truncate font-medium text-foreground text-sm">{title}</span>
          {badge && !connected ? (
            <span className="shrink-0 whitespace-nowrap rounded-full bg-primary/10 px-2 py-0.5 font-medium text-2xs text-primary">{badge}</span>
          ) : null}
        </div>
        {connected ? (
          <span className="flex shrink-0 items-center gap-1 font-medium text-success-foreground text-xs">
            <Icon icon={icons.check} className="size-3.5" />
            Ready
          </span>
        ) : !busyLabel ? (
          <Button size="xs" variant="outline" disabled={disabled} onClick={onAction} className="shrink-0">
            {actionLabel}
          </Button>
        ) : null}
      </div>
      <p className="mt-2 text-muted-foreground text-xs leading-relaxed">{connected ? connectedDetail : description}</p>

      {busyLabel ? (
        <div className="mt-3 flex items-center justify-between gap-2 rounded-lg bg-well px-3 py-2 text-xs">
          <span role="status" className="flex items-center gap-2 text-muted-foreground">
            <Spinner size="xs" />
            {busyLabel}
          </span>
          {onCancel ? (
            <Button size="xs" variant="ghost" onClick={onCancel}>
              Cancel
            </Button>
          ) : null}
        </div>
      ) : null}

      {secondaryAction ? (
        <button
          type="button"
          disabled={disabled}
          onClick={secondaryAction.onClick}
          className="mt-2 text-muted-foreground text-xs underline decoration-border-strong underline-offset-2 hover:text-foreground disabled:opacity-50"
        >
          {secondaryAction.label}
        </button>
      ) : null}

      {error ? <FieldError className="mt-2">{error}</FieldError> : null}
    </div>
  );
}

function KeyForm({
  settings,
  provider,
  onProvider,
  onSaved,
}: {
  settings: Settings;
  provider: ProviderId;
  onProvider: (p: ProviderId) => void;
  onSaved: (p: string) => void;
}) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<KeyOutcome | null>(null);
  const providers = KEY_PROVIDERS.map((id) => settings.providers.find((p) => p.id === id)).filter((p): p is ProviderInfo => !!p);
  const info = providers.find((p) => p.id === provider) ?? providers[0];
  if (!info) return <p className="text-muted-foreground text-xs">No providers are available.</p>;
  const hadKey = info.hasKey && !outcome;

  const run = async (skipCheck = false) => {
    setBusy(true);
    const o = await checkAndSave(key, info.id, { check: checkApiKey, save: setApiKey }, skipCheck);
    if (isSaved(o)) {
      setKey("");
      try {
        await setBackend("phaethon");
        await setProvider(info.id);
        if (info.id !== "anthropic" && !info.model) {
          const listed = await listModels(info.id);
          if (listed[0]?.id) await setProviderModel(info.id, listed[0].id);
        }
      } catch {
        // Key is saved; provider or model can still be picked in Settings.
      }
      onSaved(info.id);
    }
    setOutcome(o);
    setBusy(false);
  };

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <Label>Provider</Label>
        <Select value={info.id} onValueChange={(v) => (onProvider(v as ProviderId), setOutcome(null))}>
          <SelectTrigger>
            <SelectValue>
              {() => (
                <span className="flex min-w-0 items-center gap-2">
                  <ProviderIcon id={info.id} />
                  <span className="truncate">{info.name}</span>
                </span>
              )}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup alignItemWithTrigger={false}>
            {providers.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                <span className="flex items-center gap-2">
                  <ProviderIcon id={p.id} />
                  {p.name}
                </span>
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <Label htmlFor="ob-key">Key</Label>
          {info.keysUrl ? (
            <a href={info.keysUrl} target="_blank" rel="noreferrer noopener" className="text-primary text-xs hover:underline">
              {info.id === "google" ? "Get a free key" : "Get a key"}
            </a>
          ) : null}
        </div>
        <div className="flex flex-col gap-2">
          <Input
            id="ob-key"
            type="password"
            value={key}
            autoComplete="off"
            spellCheck={false}
            placeholder={hadKey ? "Saved · paste to replace" : info.keyPrefix ? `${info.keyPrefix}…` : "Paste your key"}
            aria-invalid={outcome?.kind === "problem" ? true : undefined}
            onChange={(e) => (setKey(e.target.value), setOutcome(null))}
            onKeyDown={(e) => e.key === "Enter" && !busy && void run()}
          />
          <Button variant="outline" pending={busy} onClick={() => void run()}>
            Check and save
          </Button>
        </div>
        {outcome?.kind === "problem" ? (
          <FieldError>
            {outcomeText(outcome, info)}
            {canSaveUnchecked(outcome) ? (
              <>
                {" "}
                <button type="button" className="font-medium underline underline-offset-2" onClick={() => void run(true)}>
                  Save without checking
                </button>
              </>
            ) : null}
          </FieldError>
        ) : outcome ? (
          <p role="status" className={cn("flex items-start gap-1.5 text-xs", outcome.kind === "no-credit" ? "text-warning-foreground" : "text-success-foreground")}>
            <Icon icon={icons.check} className="mt-0.5 size-3" />
            {outcomeText(outcome, info)}
          </p>
        ) : null}
      </div>
    </div>
  );
}
