import { AnimatePresence, motion } from "motion/react";
import { useEffect, useId, useRef, useState } from "react";
import { cleanMessage, FieldError, RowError } from "@/components/errors";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { IuEmblem } from "@/components/provider-icon";
import { LmsMark } from "@/components/site-mark";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { lmsConnect, lmsConnectCancel, lmsConnections, lmsSchools, lmsSyncSettingsSet } from "@/features/courses/api";
import { checkAddress, connectionName, hostOf, isCancelled, KINDS, kindLabel } from "@/features/courses/lib/sites";
import type { LmsConnection, LmsKind, LmsSchool } from "@/features/courses/lib/types";
import { useCourses } from "@/features/courses/store";
import { getIuCredentials, saveIuCredentials, type IuCredentialsStatus } from "@/lib/iu-credentials";
import { isIuConnection, isIuHost, IU_CANVAS_ADDRESS, IU_CANVAS_NAME } from "@/lib/school";
import { setSchool } from "@/features/settings/providers/api";
import { cn } from "@/lib/utils";
import { trackOnboardingStep, type Draft } from "./Onboarding";

type Mode =
  | { kind: "pick" }
  | { kind: "iu" }
  | { kind: "lms"; lms: LmsKind }
  | { kind: "waiting"; label: string; shown: boolean }
  | { kind: "connected"; connection: LmsConnection; iu: boolean };

/**
 * Step 2 of onboarding (shown when any space has Study tools on):
 * Lets students connect Canvas / Brightspace / Moodle / Blackboard with familiar
 * logos, offers a calm 1-click Indiana University shortcut, and right after
 * sign-in gently asks about morning auto-sync + local-only keychain login.
 */
export function ClassesStep({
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
  const [mode, setMode] = useState<Mode>(() => (draft.school === "iu" && !draft.lmsConnected ? { kind: "iu" } : { kind: "pick" }));
  const [existing, setExisting] = useState<LmsConnection[]>([]);
  const [query, setQuery] = useState("");
  const [pickedSchool, setPickedSchool] = useState<LmsSchool | null>(null);
  const [address, setAddress] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  // Auto-sync inline prompt state (shown immediately after connecting).
  const [savedIuCreds, setSavedIuCreds] = useState<IuCredentialsStatus | null>(null);
  const [saveLogin, setSaveLogin] = useState(false);
  const [iuUser, setIuUser] = useState("");
  const [iuPass, setIuPass] = useState("");
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const saveLoginId = useId();
  const iuUserId = useId();
  const iuPassId = useId();
  const mountedRef = useRef(true);
  const attemptRef = useRef(0);
  const seenModeRef = useRef("");

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const sig = mode.kind === "lms" ? `lms:${mode.lms}` : mode.kind === "connected" ? `connected:${mode.connection.id}` : mode.kind;
    if (seenModeRef.current === sig) return;
    seenModeRef.current = sig;
    if (mode.kind === "iu") trackOnboardingStep("classes_iu", "viewed", "iu", "canvas");
    else if (mode.kind === "lms") trackOnboardingStep("classes_lms", "viewed", "other", mode.lms);
    else if (mode.kind === "connected") {
      const sch = mode.iu ? "iu" : "other";
      trackOnboardingStep("classes", "completed", sch, mode.connection.kind);
      if (mode.connection.kind === "canvas") trackOnboardingStep("classes_sync", "viewed", sch, "canvas");
    }
  }, [mode]);

  useEffect(() => {
    let live = true;
    lmsConnections()
      .then((list) => {
        if (!live) return;
        setExisting(list);
        const signed = list.find((c) => c.signedIn);
        if (signed) {
          const iu = isIuConnection(signed);
          patch({ lmsConnected: connectionName(signed), ...(iu ? { school: "iu" } : {}) });
        }
      })
      .catch(() => {});
    getIuCredentials()
      .then((creds) => {
        if (live) setSavedIuCreds(creds);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  async function markIu() {
    patch({ school: "iu" });
    try {
      await setSchool("iu");
    } catch {
      // Non-fatal; local draft still tracks IU for onboarding.
    }
  }

  async function connectSite(lms: LmsKind, addr: string, schoolName?: string) {
    const attempt = ++attemptRef.current;
    setError(null);
    setNote(null);
    const label = schoolName ?? (hostOf(addr) || kindLabel(lms));
    setMode({ kind: "waiting", label, shown: false });
    try {
      const conn = await lmsConnect(lms, addr, schoolName, undefined, () => {
        if (mountedRef.current && attemptRef.current === attempt) setMode({ kind: "waiting", label, shown: true });
      });
      if (!mountedRef.current || attemptRef.current !== attempt) return;
      const iu = isIuConnection(conn) || isIuHost(addr);
      if (iu) await markIu();
      if (!mountedRef.current || attemptRef.current !== attempt) return;
      patch({ lmsConnected: connectionName(conn), ...(iu ? { school: "iu" } : {}) });
      setExisting((prev) => [...prev.filter((x) => x.id !== conn.id), conn]);
      void useCourses.getState().loadConnections();
      setMode({ kind: "connected", connection: conn, iu });
    } catch (e) {
      if (!mountedRef.current || attemptRef.current !== attempt) return;
      if (isCancelled(e)) {
        setNote("The sign-in window closed before you finished. You can try again or skip for now.");
      } else {
        setError(cleanMessage(e));
      }
      setMode(isIuHost(addr) ? { kind: "iu" } : { kind: "lms", lms });
    }
  }

  function submitLms(lms: LmsKind) {
    const info = KINDS.find((k) => k.kind === lms)!;
    if (pickedSchool) return void connectSite(lms, pickedSchool.address, pickedSchool.name);
    const checked = checkAddress(address, info.example);
    if (!checked.ok) return setError(checked.problem);
    void connectSite(lms, checked.address);
  }

  async function enableMorningSync(iu: boolean) {
    setSyncError(null);
    const needNewCreds = iu && saveLogin && !savedIuCreds?.saved;
    if (needNewCreds) {
      if (!iuUser.trim()) return setSyncError("Enter your IU username, or turn off saved login.");
      if (!iuPass) return setSyncError("Enter your IU password, or turn off saved login.");
    }
    setSyncBusy(true);
    try {
      if (needNewCreds) {
        await saveIuCredentials({ username: iuUser.trim(), password: iuPass, autoFill: true });
      }
      await lmsSyncSettingsSet({ autoSyncCanvas: true, intervalHours: 24 });
      patch({ autoSync: true });
      trackOnboardingStep("classes_sync", "completed", iu ? "iu" : "other", "canvas");
      onNext();
    } catch (e) {
      setSyncError(cleanMessage(e));
    } finally {
      setSyncBusy(false);
    }
  }

  // ---- Smooth post-connect auto-sync moment ----
  if (mode.kind === "connected") {
    const isCanvas = mode.connection.kind === "canvas";
    const alreadySavedIu = Boolean(savedIuCreds?.saved && savedIuCreds.username);
    return (
      <section>
        <div className="mb-4 inline-flex items-center gap-2 rounded-full bg-success/10 px-3 py-1 text-success-foreground text-xs font-medium">
          <Icon icon={icons.check} className="size-3.5" />
          Connected to {connectionName(mode.connection)}
        </div>
        <Title
          sub={
            isCanvas
              ? "Once you pick your classes in Courses, Phaethon can check Canvas every morning for new slides, assignments, and grades."
              : "Your course site is connected. Pick which classes to import from Courses as soon as you open Phaethon."
          }
        >
          {isCanvas ? "Sync your classes every morning?" : "Classes connected"}
        </Title>

        {isCanvas && mode.iu ? (
          <div className="flex flex-col gap-3">
            {alreadySavedIu ? (
              <div className="flex items-center gap-2.5 rounded-card border bg-card px-4 py-3 text-xs text-muted-foreground">
                <Icon icon={icons.check} className="size-4 shrink-0 text-success-foreground" />
                <span>IU login ({savedIuCreds?.username}) is already saved on this device for automatic sync.</span>
              </div>
            ) : (
            <div className="rounded-card border bg-card px-4 py-3.5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1 space-y-1">
                  <label htmlFor={saveLoginId} className="block cursor-pointer font-medium text-foreground text-sm">
                    Save IU login for automatic sync
                  </label>
                  <p className="text-muted-foreground text-xs leading-relaxed">
                    Don’t worry, your password stays on this device and is never sent to Phaethon.
                  </p>
                </div>
                <Switch
                  id={saveLoginId}
                  checked={saveLogin}
                  onCheckedChange={(v) => {
                    setSaveLogin(v);
                    setSyncError(null);
                  }}
                />
              </div>

              <AnimatePresence initial={false}>
                {saveLogin ? (
                  <motion.div
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: "auto", opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={{ duration: 0.18, ease: "easeOut" }}
                    className="overflow-hidden"
                  >
                    <div className="mt-3.5 flex flex-col gap-2.5 border-t pt-3.5">
                      <div className="space-y-1">
                        <Label htmlFor={iuUserId}>IU username</Label>
                        <Input
                          id={iuUserId}
                          size="sm"
                          value={iuUser}
                          placeholder="jdoe"
                          autoComplete="off"
                          spellCheck={false}
                          onChange={(e) => {
                            setIuUser(e.target.value);
                            setSyncError(null);
                          }}
                        />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor={iuPassId}>IU password</Label>
                        <Input
                          id={iuPassId}
                          size="sm"
                          type="password"
                          value={iuPass}
                          placeholder="Stored only on this device"
                          autoComplete="off"
                          onChange={(e) => {
                            setIuPass(e.target.value);
                            setSyncError(null);
                          }}
                          onKeyDown={(e) => e.key === "Enter" && !syncBusy && void enableMorningSync(true)}
                        />
                      </div>
                    </div>
                  </motion.div>
                ) : null}
              </AnimatePresence>
            </div>
            )}
            {syncError ? <FieldError>{syncError}</FieldError> : null}
          </div>
        ) : null}

        {isCanvas && !mode.iu && syncError ? <FieldError>{syncError}</FieldError> : null}

        <Footer onBack={() => setMode({ kind: "pick" })}>
          {isCanvas ? (
            <>
              <Button
                variant="outline"
                disabled={syncBusy}
                onClick={() => {
                  trackOnboardingStep("classes_sync", "skipped", mode.iu ? "iu" : "other", "canvas");
                  onNext();
                }}
              >
                Not now
              </Button>
              <Button pending={syncBusy} disabled={syncBusy} onClick={() => void enableMorningSync(mode.iu)}>
                Enable morning sync
              </Button>
            </>
          ) : (
            <Button onClick={onNext}>Continue</Button>
          )}
        </Footer>
      </section>
    );
  }

  // ---- Waiting on sign-in window ----
  if (mode.kind === "waiting") {
    return (
      <section>
        {mode.shown ? (
          <Title sub={`Finish signing in inside the ${mode.label} window that opened. This moves on automatically when you’re in.`}>
            Finish signing in
          </Title>
        ) : (
          <Title sub="If your school needs you, for Duo or a password, a window opens for it. This moves on automatically when you’re in.">
            Signing in
          </Title>
        )}
        <div className="flex items-center gap-3 rounded-card border bg-well px-4 py-4 text-muted-foreground text-sm">
          <Spinner size="sm" tone="muted" />
          <span>{mode.shown ? `Waiting for ${mode.label}…` : `Signing in to ${mode.label}…`}</span>
        </div>
        <Footer
          onBack={() => {
            attemptRef.current += 1;
            void lmsConnectCancel().catch(() => {});
            setMode({ kind: "pick" });
          }}
        >
          <Button
            variant="outline"
            onClick={() => {
              attemptRef.current += 1;
              void lmsConnectCancel().catch(() => {});
              trackOnboardingStep("classes", "skipped", draft.school === "iu" ? "iu" : "other");
              onNext();
            }}
          >
            Skip for now
          </Button>
        </Footer>
      </section>
    );
  }

  // ---- IU quick-setup sub-step ----
  if (mode.kind === "iu") {
    return (
      <section>
        <div className="mb-4 inline-flex items-center gap-2 rounded-full border bg-card px-2.5 py-1 text-xs font-medium text-foreground">
          <IuEmblem className="size-4" />
          Indiana University
        </div>
        <Title sub="Sign in to IU Canvas once to pull in your syllabi, slides, and grades. Next we’ll set up your free IU AI.">
          Connect IU Canvas
        </Title>
        <div className="flex flex-col gap-3">
          <button
            type="button"
            onClick={() => void connectSite("canvas", IU_CANVAS_ADDRESS, IU_CANVAS_NAME)}
            className="group flex items-center gap-3.5 rounded-card border bg-card px-4 py-3.5 text-left transition-[border-color,background-color] hover:border-border-strong hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border bg-well">
              <LmsMark kind="canvas" className="size-5.5" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block font-medium text-foreground text-sm">Sign in to IU Canvas</span>
              <span className="block text-muted-foreground text-xs">iu.instructure.com · uses IU Login</span>
            </span>
            <Icon icon={icons.external} className="size-4 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" />
          </button>
          {error ? <FieldError>{error}</FieldError> : null}
          {note ? <p className="text-muted-foreground text-xs">{note}</p> : null}
        </div>
        <Footer
          onBack={() => {
            setError(null);
            setNote(null);
            if (!existing.some((c) => isIuConnection(c) && c.signedIn)) {
              patch({ school: null });
            }
            setMode({ kind: "pick" });
          }}
        >
          <Button
            variant="outline"
            onClick={() => {
              trackOnboardingStep("classes_iu", "skipped", "iu", "canvas");
              trackOnboardingStep("classes", "skipped", "iu");
              void markIu();
              onNext();
            }}
          >
            Skip Canvas for now
          </Button>
        </Footer>
      </section>
    );
  }

  // ---- Generic LMS address / school search sub-step ----
  if (mode.kind === "lms") {
    const info = KINDS.find((k) => k.kind === mode.lms)!;
    const target = pickedSchool?.address ?? address;
    return (
      <section>
        <Title sub="You’ll sign in on your school’s own page. Phaethon never sees your password unless you ask to save it.">
          Connect {kindLabel(mode.lms)}
        </Title>
        <div className="flex flex-col gap-4">
          {mode.lms === "canvas" ? (
            <OnboardingSchoolSearch
              query={query}
              onQuery={setQuery}
              picked={pickedSchool}
              onPick={(s) => {
                setPickedSchool(s);
                setError(null);
              }}
            />
          ) : null}
          <div className="space-y-1.5">
            <Label htmlFor="ob-lms-address">{mode.lms === "canvas" ? "Or paste your Canvas address" : "Site address"}</Label>
            <Input
              id="ob-lms-address"
              autoFocus={mode.lms !== "canvas"}
              value={address}
              placeholder={info.example}
              spellCheck={false}
              autoComplete="off"
              aria-invalid={error && !pickedSchool ? true : undefined}
              onChange={(e) => {
                setAddress(e.target.value);
                setPickedSchool(null);
                setError(null);
              }}
              onKeyDown={(e) => e.key === "Enter" && target.trim() && submitLms(mode.lms)}
            />
            {error ? <FieldError>{error}</FieldError> : <p className="text-2xs text-muted-foreground">Usually {info.hint}</p>}
            {note ? <p className="text-muted-foreground text-xs">{note}</p> : null}
          </div>
        </div>
        <Footer
          onBack={() => {
            setError(null);
            setNote(null);
            setMode({ kind: "pick" });
          }}
        >
          <Button onClick={() => submitLms(mode.lms)} disabled={!target.trim()}>
            Sign in
            <Icon icon={icons.external} />
          </Button>
        </Footer>
      </section>
    );
  }

  // ---- Default picker: subtle IU shortcut + familiar LMS logos ----
  const connected = existing.find((c) => c.signedIn);
  return (
    <section>
      <Title sub="Import your syllabi, slides, and grades from your school’s course site, or skip and add them later.">
        Connect your classes
      </Title>

      {connected ? (
        <p role="status" className="-mt-2 mb-4 flex items-center gap-2 text-sm text-success-foreground">
          <Icon icon={icons.done} className="size-4" />
          <span>Connected to {connectionName(connected)}</span>
        </p>
      ) : null}

      <div className="flex flex-col gap-3">
        <button
          type="button"
          onClick={() => {
            patch({ school: "iu" });
            setError(null);
            setNote(null);
            setMode({ kind: "iu" });
          }}
          className={cn(
            "group flex w-full items-center gap-3 rounded-card border bg-card px-3.5 py-3 text-left transition-[border-color,background-color] hover:border-border-strong hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            draft.school === "iu" && "border-primary/50 bg-primary/[0.03]",
          )}
        >
          <IuEmblem className="size-7 shrink-0" />
          <span className="min-w-0 flex-1">
            <span className="block font-medium text-foreground text-sm">At Indiana University?</span>
            <span className="block text-muted-foreground text-xs">Quick setup for IU Canvas & free AI</span>
          </span>
          <Icon icon={icons.chevronRight} className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-foreground" />
        </button>

        <div className="pt-1">
          <p className="mb-2 px-0.5 text-subtle-foreground text-xs">Or pick your course site</p>
          <div className="grid grid-cols-2 gap-2">
            {KINDS.map((k) => {
              const isConn = existing.some((c) => c.kind === k.kind && c.signedIn);
              return (
                <button
                  key={k.kind}
                  type="button"
                  onClick={() => {
                    setQuery("");
                    setPickedSchool(null);
                    setAddress("");
                    setError(null);
                    setNote(null);
                    setMode({ kind: "lms", lms: k.kind });
                  }}
                  className="group flex min-h-14 items-center gap-3 rounded-card border bg-card px-3 py-2.5 text-left transition-[border-color,background-color] hover:border-border-strong hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-lg border bg-well">
                    <LmsMark kind={k.kind} className="size-4.5" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-foreground text-sm">
                      {k.kind === "brightspace" ? "Brightspace" : k.label}
                    </span>
                    <span className="block truncate text-muted-foreground text-2xs">{isConn ? "Connected" : "Sign in"}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <Footer onBack={onBack}>
        <Button
          variant={connected ? "default" : "outline"}
          onClick={() => {
            trackOnboardingStep(
              "classes",
              connected ? "completed" : "skipped",
              draft.school === "iu" ? "iu" : "other",
              connected?.kind,
            );
            onNext();
          }}
        >
          {connected ? "Continue" : "Skip for now"}
        </Button>
      </Footer>
    </section>
  );
}

/** Canvas school directory lookup inline inside onboarding. */
function OnboardingSchoolSearch({
  query,
  onQuery,
  picked,
  onPick,
}: {
  query: string;
  onQuery: (q: string) => void;
  picked: LmsSchool | null;
  onPick: (s: LmsSchool) => void;
}) {
  const [results, setResults] = useState<LmsSchool[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setResults(null);
      setError(null);
      setLoading(false);
      return;
    }
    let live = true;
    setLoading(true);
    const t = setTimeout(() => {
      lmsSchools("canvas", q).then(
        (r) => {
          if (!live) return;
          setResults(r);
          setError(null);
          setLoading(false);
        },
        (e) => {
          if (!live) return;
          setError(cleanMessage(e));
          setLoading(false);
        },
      );
    }, 220);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [query, tick]);

  return (
    <div className="space-y-1.5">
      <Label htmlFor="ob-lms-school">Find your school</Label>
      <div className="relative">
        <Icon icon={icons.search} className="-translate-y-1/2 pointer-events-none absolute top-1/2 left-2.5 size-3.5 text-muted-foreground" />
        <Input
          id="ob-lms-school"
          autoFocus
          value={query}
          placeholder="Search by school name"
          className="*:data-[slot=input]:ps-8"
          autoComplete="off"
          onChange={(e) => onQuery(e.target.value)}
        />
        {loading ? <Spinner size="sm" tone="muted" className="-translate-y-1/2 absolute top-1/2 right-2.5" /> : null}
      </div>
      {error ? (
        <RowError className="h-7 px-1" message="Couldn’t search schools." onRetry={() => setTick((n) => n + 1)} />
      ) : results && results.length === 0 && !loading ? (
        <p className="px-1 py-1 text-muted-foreground text-xs">No school by that name. Paste its address below.</p>
      ) : results && results.length ? (
        <div className="max-h-40 overflow-y-auto rounded-xl border bg-card p-1">
          {results.map((s) => {
            const on = picked?.name === s.name && picked.address === s.address;
            return (
              <button
                key={`${s.name}\n${s.address}`}
                type="button"
                onClick={() => onPick(s)}
                className={cn("flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-accent", on && "bg-row-selected")}
              >
                <span className="min-w-0 flex-1 truncate">{s.name}</span>
                <span className="max-w-[45%] shrink-0 truncate text-muted-foreground text-xs">{hostOf(s.address)}</span>
                {on ? <Icon icon={icons.check} className="size-3.5 text-primary" /> : <span className="size-3.5 shrink-0" />}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
