import { useEffect, useRef, useState } from "react";
import { cleanMessage, FieldError, RowError } from "@/components/errors";
import { Icon } from "@/components/icon";
import { LmsMark } from "@/components/site-mark";
import { icons } from "@/components/icons";
import { toast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { fillActiveIuSignIn, getIuCredentials, type IuCredentialsStatus } from "@/lib/iu-credentials";
import { cn } from "@/lib/utils";
import { lmsConnect, lmsConnectCancel, lmsSchools } from "../api";
import { checkAddress, connectionName, hostOf, isCancelled, KINDS, kindLabel } from "../lib/sites";
import type { LmsConnection, LmsKind, LmsSchool } from "../lib/types";
import { useCourses } from "../store";

type Step = "kind" | "address" | "waiting";

function isIuTarget(target: string, schoolName?: string | null): boolean {
  const host = hostOf(target).trim().toLowerCase();
  if (host === "iu.instructure.com" || host === "iu.edu" || host.endsWith(".iu.edu") || host === "indiana.instructure.com") {
    return true;
  }
  const name = (schoolName ?? "").toLowerCase();
  return name.includes("indiana university");
}

/** Each kind's tile: a plain monogram, so the four rows tell apart at a glance without borrowing anyone's logo. */
/**
 * Connect a course site: pick the kind, find the school or paste its address,
 * then sign in inside the core's own window. `again` signs in to an existing
 * connection straight away.
 */
export function ConnectDialog({
  open,
  onOpenChange,
  again,
  onConnected,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  again?: LmsConnection | null;
  onConnected?: (c: LmsConnection) => void;
}) {
  const [step, setStep] = useState<Step>("kind");
  const [kind, setKind] = useState<LmsKind>("canvas");
  const [query, setQuery] = useState("");
  const [school, setSchool] = useState<LmsSchool | null>(null);
  const [address, setAddress] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [iuCreds, setIuCreds] = useState<IuCredentialsStatus | null>(null);
  const [useSavedIu, setUseSavedIu] = useState(true);
  const [fillingIu, setFillingIu] = useState(false);
  /** The sign-in window is in front of the person (until then it signs in out of sight). */
  const [shown, setShown] = useState(false);
  const attempt = useRef(0);
  const loadConnections = useCourses((s) => s.loadConnections);
  const connections = useCourses((s) => s.connections.data);

  useEffect(() => {
    if (!open) return;
    let live = true;
    getIuCredentials()
      .then((creds) => {
        if (!live) return;
        setIuCreds(creds);
        setUseSavedIu(creds.autoFill);
      })
      .catch(() => {
        if (live) setIuCreds(null);
      });
    return () => {
      live = false;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setNote(null);
    if (again) {
      setKind(again.kind);
      setAddress(again.address);
      setSchool(again.schoolName ? { name: again.schoolName, address: again.address } : null);
      void signIn(again.kind, again.address, again.schoolName);
    } else {
      setStep("kind");
      setQuery("");
      setSchool(null);
      setAddress("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, again]);

  const info = KINDS.find((k) => k.kind === kind)!;
  const target = school?.address ?? address;
  const showSavedIu = Boolean(iuCreds?.saved && iuCreds.username && isIuTarget(target, school?.name ?? again?.schoolName));

  async function signIn(k: LmsKind, addr: string, schoolName?: string, useSavedCredentials?: boolean) {
    const mine = ++attempt.current;
    setStep("waiting");
    setShown(false);
    setError(null);
    setNote(null);
    try {
      const c = await lmsConnect(k, addr, schoolName, useSavedCredentials, () => {
        if (mine === attempt.current) setShown(true);
      });
      void loadConnections();
      if (mine !== attempt.current) return;
      toast.success(`Connected to ${connectionName(c)}`);
      onOpenChange(false);
      onConnected?.(c);
    } catch (e) {
      if (mine !== attempt.current) return;
      if (again) {
        if (!isCancelled(e)) toast.error("Couldn’t sign in", cleanMessage(e));
        onOpenChange(false);
        return;
      }
      setStep("address");
      if (isCancelled(e)) setNote("The sign-in window was closed before you finished.");
      else setError(cleanMessage(e));
    }
  }

  function submit() {
    const savedChoice = showSavedIu ? useSavedIu : undefined;
    if (school) return void signIn(kind, school.address, school.name, savedChoice);
    const checked = checkAddress(address, info.example);
    if (!checked.ok) return setError(checked.problem);
    void signIn(kind, checked.address, undefined, savedChoice);
  }

  async function triggerSavedIuFill() {
    setFillingIu(true);
    try {
      await fillActiveIuSignIn();
      toast.success("Filled saved IU login");
    } catch (e) {
      toast.error("Couldn’t fill IU login", cleanMessage(e));
    } finally {
      setFillingIu(false);
    }
  }

  function cancelWaiting() {
    attempt.current++;
    void lmsConnectCancel().catch(() => {});
    if (again) onOpenChange(false);
    else setStep("address");
  }

  return (
    <Dialog open={open} onOpenChange={(o) => (step === "waiting" && !o ? cancelWaiting() : onOpenChange(o))}>
      <DialogPopup className={step === "kind" ? "max-w-xl" : "max-w-md"} showCloseButton={step !== "waiting"}>
        {step === "kind" ? (
          <>
            <DialogHeader>
              <DialogTitle>Connect a course site</DialogTitle>
            </DialogHeader>
            <DialogPanel className="flex flex-col gap-5">
              <div className="flex flex-col gap-1">
                <h3 className="px-1 pb-1 font-medium text-sm">Which one does your school use?</h3>
                <div className="grid grid-cols-2 gap-x-3 gap-y-1">
                  {KINDS.map((k) => {
                    const connected = connections?.some((c) => c.kind === k.kind);
                    return (
                    <button
                      key={k.kind}
                      type="button"
                      onClick={() => {
                        setKind(k.kind);
                        setSchool(null);
                        setAddress("");
                        setQuery("");
                        setError(null);
                        setNote(null);
                        setStep("address");
                      }}
                      className="group flex min-h-14 min-w-0 items-center gap-3 rounded-xl px-1.5 py-2 text-left outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <span aria-hidden className="flex size-8 shrink-0 items-center justify-center">
                        <LmsMark kind={k.kind} className="size-6 text-sm" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium text-sm">{k.label}</span>
                        <span className="block truncate text-muted-foreground text-xs">{connected ? "Connected" : k.example}</span>
                      </span>
                      {connected ? (
                        <span className="flex size-7 shrink-0 items-center justify-center text-primary">
                          <Icon icon={icons.check} className="size-4" />
                        </span>
                      ) : (
                        <span aria-hidden className="flex size-7 shrink-0 items-center justify-center text-muted-foreground transition-colors group-hover:text-foreground">
                          <Icon icon={icons.add} className="size-4" />
                        </span>
                      )}
                    </button>
                    );
                  })}
                </div>
              </div>
            </DialogPanel>
          </>
        ) : null}

        {step === "address" ? (
          <>
            <DialogHeader>
              <DialogTitle>Connect {kindLabel(kind)}</DialogTitle>
              <DialogDescription>You’ll sign in on your school’s own page.</DialogDescription>
            </DialogHeader>
            <DialogPanel className="space-y-4">
              {kind === "canvas" ? <SchoolSearch query={query} onQuery={setQuery} picked={school} onPick={(s) => (setSchool(s), setError(null))} /> : null}
              <div className="space-y-1.5">
                <Label htmlFor="lms-address">{kind === "canvas" ? "Or paste the address" : "Address"}</Label>
                <Input
                  id="lms-address"
                  autoFocus={kind !== "canvas"}
                  value={address}
                  placeholder={info.example}
                  spellCheck={false}
                  autoComplete="off"
                  aria-invalid={error && !school ? true : undefined}
                  onChange={(e) => {
                    setAddress(e.target.value);
                    setSchool(null);
                    setError(null);
                  }}
                  onKeyDown={(e) => e.key === "Enter" && submit()}
                />
                {error ? <FieldError>{error}</FieldError> : <p className="text-2xs text-muted-foreground">Usually {info.hint}</p>}
                {note ? <p className="text-muted-foreground text-xs">{note}</p> : null}
              </div>
              {showSavedIu && iuCreds?.username ? (
                <label className="flex cursor-pointer items-center gap-2 text-foreground text-sm">
                  <Checkbox checked={useSavedIu} onCheckedChange={(v) => setUseSavedIu(v === true)} />
                  <span>Use saved IU login ({iuCreds.username})</span>
                </label>
              ) : null}
            </DialogPanel>
            <DialogFooter>
              {again ? null : (
                <Button variant="ghost" size="sm" onClick={() => setStep("kind")}>
                  Back
                </Button>
              )}
              <Button size="sm" onClick={submit} disabled={!target.trim()}>
                Sign in
                <Icon icon={icons.external} />
              </Button>
            </DialogFooter>
          </>
        ) : null}

        {step === "waiting" ? (
          <>
            <DialogHeader className="items-center pr-5 pt-8 text-center">
              <Spinner size="lg" tone="muted" className="mb-3" />
              {shown ? (
                <>
                  <DialogTitle>Finish signing in</DialogTitle>
                  <DialogDescription className="max-w-xs">
                    Use the window that opened for {school?.name ?? (hostOf(target) || "your school")}. This closes by itself when you’re in.
                  </DialogDescription>
                </>
              ) : (
                <>
                  <DialogTitle>Signing in to {school?.name ?? (hostOf(target) || "your school")}…</DialogTitle>
                  <DialogDescription className="max-w-xs">If your school needs you, for Duo or a password, a window opens for it.</DialogDescription>
                </>
              )}
            </DialogHeader>
            <DialogFooter variant="bare" className="justify-center gap-2 sm:justify-center">
              {showSavedIu && shown ? (
                <Button variant="secondary" size="sm" disabled={fillingIu} onClick={() => void triggerSavedIuFill()}>
                  {fillingIu ? <Spinner size="sm" /> : null}
                  Use saved IU login
                </Button>
              ) : null}
              <Button variant="outline" size="sm" onClick={cancelWaiting}>
                Cancel
              </Button>
            </DialogFooter>
          </>
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

/** Canvas schools by name, from Instructure's directory. */
function SchoolSearch({ query, onQuery, picked, onPick }: { query: string; onQuery: (q: string) => void; picked: LmsSchool | null; onPick: (s: LmsSchool) => void }) {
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
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [query, tick]);

  return (
    <div className="space-y-1.5">
      <Label htmlFor="lms-school">School</Label>
      <div className="relative">
        <Icon icon={icons.search} className="-translate-y-1/2 pointer-events-none absolute top-1/2 left-2.5 size-3.5 text-muted-foreground" />
        <Input id="lms-school" autoFocus value={query} placeholder="Search by name" className="*:data-[slot=input]:ps-8" autoComplete="off" onChange={(e) => onQuery(e.target.value)} />
        {loading ? <Spinner size="sm" tone="muted" className="-translate-y-1/2 absolute top-1/2 right-2.5" /> : null}
      </div>
      {error ? (
        <RowError className="h-7 px-1" message="Couldn’t search schools." onRetry={() => setTick((n) => n + 1)} />
      ) : results && results.length === 0 && !loading ? (
        <p className="px-1 py-1.5 text-muted-foreground text-xs">No school by that name. Paste its address below.</p>
      ) : results && results.length ? (
        <div className="max-h-44 overflow-y-auto rounded-lg border p-1">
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
