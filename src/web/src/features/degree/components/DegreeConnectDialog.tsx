import { useEffect, useRef, useState } from "react";
import { cleanMessage, FieldError } from "@/components/errors";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { toast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { checkAddress, isCancelled } from "@/features/courses/lib/sites";
import { fillActiveIuSignIn, getIuCredentials, type IuCredentialsStatus } from "@/lib/iu-credentials";
import { isIuHost } from "@/lib/school";
import type { DegreeView } from "#shared/degree.ts";
import { degreeCancel, degreeConnect } from "../api";
import { hostOf } from "../lib/words";

const EXAMPLE = "stellic.yourschool.edu";

/**
 * Connect the degree audit: type the school's Stellic address, then sign in
 * inside the core's own window. `again` signs in to the connected address
 * straight away.
 */
export function DegreeConnectDialog({
  open,
  onOpenChange,
  again,
  suggested,
  space,
  onConnected,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The connected address, to sign in to again. */
  again?: string | null;
  /** An address to start the field with (the school is already known). */
  suggested?: string;
  /** The space the person is in: it may read the audit once connected. */
  space?: string | null;
  onConnected: (view: DegreeView) => void;
}) {
  const [step, setStep] = useState<"address" | "waiting">("address");
  const [address, setAddress] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [iuCreds, setIuCreds] = useState<IuCredentialsStatus | null>(null);
  const [useSavedIu, setUseSavedIu] = useState(true);
  const [fillingIu, setFillingIu] = useState(false);
  /** The sign-in window is in front of the person (until then it signs in out of sight). */
  const [shown, setShown] = useState(false);
  const attempt = useRef(0);

  useEffect(() => {
    if (!open) return;
    let live = true;
    getIuCredentials().then(
      (creds) => {
        if (!live) return;
        setIuCreds(creds);
        setUseSavedIu(creds.autoFill);
      },
      () => {
        if (live) setIuCreds(null);
      },
    );
    return () => {
      live = false;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setNote(null);
    if (again) {
      setAddress(again);
      void signIn(again);
    } else {
      setStep("address");
      setAddress(suggested ?? "");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, again]);

  const showSavedIu = Boolean(iuCreds?.saved && iuCreds.username && isIuHost(address));
  const host = hostOf(address) || "your school";

  async function signIn(addr: string, useSavedCredentials?: boolean) {
    const mine = ++attempt.current;
    setStep("waiting");
    setShown(false);
    setError(null);
    setNote(null);
    try {
      const view = await degreeConnect(addr, { ...(space && !again ? { space } : {}), ...(useSavedCredentials !== undefined ? { useSavedCredentials } : {}) }, () => {
        if (mine === attempt.current) setShown(true);
      });
      onConnected(view);
      if (mine !== attempt.current) return;
      toast.success(again ? "Signed in to your degree audit" : "Degree audit connected");
      onOpenChange(false);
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
    const checked = checkAddress(address, EXAMPLE);
    if (!checked.ok) return setError(checked.problem);
    void signIn(checked.address, showSavedIu ? useSavedIu : undefined);
  }

  async function fillSavedIu() {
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
    void degreeCancel().catch(() => {});
    if (again) onOpenChange(false);
    else setStep("address");
  }

  return (
    <Dialog open={open} onOpenChange={(o) => (step === "waiting" && !o ? cancelWaiting() : onOpenChange(o))}>
      <DialogPopup className="max-w-md" showCloseButton={step !== "waiting"}>
        {step === "address" ? (
          <>
            <DialogHeader>
              <DialogTitle>Connect Stellic</DialogTitle>
              <DialogDescription>You’ll sign in on your school’s own page. Phaethon only reads your audit.</DialogDescription>
            </DialogHeader>
            <DialogPanel className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="degree-address">Address</Label>
                <Input
                  id="degree-address"
                  autoFocus
                  value={address}
                  placeholder={EXAMPLE}
                  spellCheck={false}
                  autoComplete="off"
                  aria-invalid={error ? true : undefined}
                  onChange={(e) => {
                    setAddress(e.target.value);
                    setError(null);
                  }}
                  onKeyDown={(e) => e.key === "Enter" && address.trim() && submit()}
                />
                {error ? <FieldError>{error}</FieldError> : <p className="text-2xs text-muted-foreground">Usually stellic.&lt;school&gt;.edu or &lt;school&gt;.stellic.com</p>}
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
              <Button size="sm" onClick={submit} disabled={!address.trim()}>
                Sign in
                <Icon icon={icons.external} />
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader className="items-center pt-8 pr-5 text-center">
              <Spinner size="lg" tone="muted" className="mb-3" />
              {shown ? (
                <>
                  <DialogTitle>Finish signing in</DialogTitle>
                  <DialogDescription className="max-w-xs">Use the window that opened for {host}. This closes by itself when you’re in.</DialogDescription>
                </>
              ) : (
                <>
                  <DialogTitle>Signing in to {host}…</DialogTitle>
                  <DialogDescription className="max-w-xs">If your school needs you, for Duo or a password, a window opens for it.</DialogDescription>
                </>
              )}
            </DialogHeader>
            <DialogFooter variant="bare" className="justify-center gap-2 sm:justify-center">
              {showSavedIu && shown ? (
                <Button variant="secondary" size="sm" disabled={fillingIu} onClick={() => void fillSavedIu()}>
                  {fillingIu ? <Spinner size="sm" /> : null}
                  Use saved IU login
                </Button>
              ) : null}
              <Button variant="outline" size="sm" onClick={cancelWaiting}>
                Cancel
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogPopup>
    </Dialog>
  );
}
