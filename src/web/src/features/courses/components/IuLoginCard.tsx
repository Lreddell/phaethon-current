import { useCallback, useEffect, useId, useState } from "react";
import { cleanMessage, FieldError, SurfaceError } from "@/components/errors";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { SkeletonCard } from "@/components/skeletons";
import { toast } from "@/components/toast";
import { Truncate } from "@/components/truncate";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { useDelayed } from "@/hooks/use-delayed";
import {
  clearIuCredentials,
  getIuCredentials,
  saveIuCredentials,
  setIuAutoFill,
  type IuCredentialsStatus,
} from "@/lib/iu-credentials";

/** Saved IU Login credentials card (Settings › Courses). Secrets stay in the OS keychain. */
export function IuLoginCard() {
  const [status, setStatus] = useState<IuCredentialsStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [autoFill, setAutoFill] = useState(true);

  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [forgetting, setForgetting] = useState(false);
  const [confirmForget, setConfirmForget] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const autoFillId = useId();
  const usernameId = useId();
  const passwordId = useId();
  const showSkeleton = useDelayed(loading && !status);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const next = await getIuCredentials();
      setStatus(next);
      setAutoFill(next.autoFill);
      if (next.saved && next.username) {
        setUsername(next.username);
      }
    } catch (e) {
      setLoadError(cleanMessage(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function onSave(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const trimmed = username.trim();
    if (!trimmed) {
      setError("Enter your IU username.");
      return;
    }
    if (!status?.saved && !password) {
      setError("Enter your IU password.");
      return;
    }
    setSaving(true);
    try {
      const next = await saveIuCredentials({
        username: trimmed,
        ...(password ? { password } : {}),
        autoFill,
      });
      setStatus(next);
      setUsername(next.username ?? "");
      setPassword("");
      setAutoFill(next.autoFill);
      setEditing(false);
      toast.success(status?.saved ? "Updated saved IU login" : "Saved IU login to keychain");
    } catch (err) {
      setError(cleanMessage(err));
    } finally {
      setSaving(false);
    }
  }

  async function onToggleAutoFill(checked: boolean) {
    if (!status?.saved) {
      setAutoFill(checked);
      return;
    }
    const prev = status.autoFill;
    setToggling(true);
    setStatus({ ...status, autoFill: checked });
    setAutoFill(checked);
    try {
      const next = await setIuAutoFill(checked);
      setStatus(next);
      setAutoFill(next.autoFill);
    } catch (err) {
      setStatus({ ...status, autoFill: prev });
      setAutoFill(prev);
      toast.error("Couldn’t update IU login setting", cleanMessage(err));
    } finally {
      setToggling(false);
    }
  }

  async function onForget() {
    setForgetting(true);
    try {
      const next = await clearIuCredentials();
      setStatus(next);
      setUsername("");
      setPassword("");
      setAutoFill(true);
      setEditing(false);
      setError(null);
      setConfirmForget(false);
      toast.success("Removed saved IU login from keychain");
    } catch (err) {
      toast.error("Couldn’t forget saved IU login", cleanMessage(err));
    } finally {
      setForgetting(false);
    }
  }

  if (loadError && !status) {
    return <SurfaceError title="Couldn’t read your saved IU login" message={loadError} onRetry={() => void load()} />;
  }

  if (!status) {
    return showSkeleton ? <SkeletonCard rows={2} /> : <div className="h-24" />;
  }

  return (
    <div className="space-y-1.5">
      {status.saved ? (
        <div className="divide-y overflow-hidden rounded-card border bg-card">
          <div className="flex min-h-12 items-center gap-3 px-4 py-2.5">
            <span className="flex size-6 shrink-0 items-center justify-center text-muted-foreground">
              <Icon icon={icons.key} className="size-4" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-2">
                <Truncate className="min-w-0 font-medium text-sm">{status.username}</Truncate>
                <Badge variant="success" size="lg" className="shrink-0">
                  Saved in keychain
                </Badge>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  setError(null);
                  setUsername(status.username ?? "");
                  setPassword("");
                  setEditing((v) => !v);
                }}
              >
                {editing ? "Close" : "Update"}
              </Button>
              <Button size="xs" variant="ghost" onClick={() => setConfirmForget(true)}>
                Forget
              </Button>
            </div>
          </div>

          {editing ? (
            <form onSubmit={(e) => void onSave(e)} className="space-y-3 bg-well px-4 py-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor={usernameId}>IU username</Label>
                  <Input
                    id={usernameId}
                    size="sm"
                    value={username}
                    placeholder="IU username"
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(e) => {
                      setUsername(e.target.value);
                      setError(null);
                    }}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor={passwordId}>New password</Label>
                  <Input
                    id={passwordId}
                    size="sm"
                    type="password"
                    value={password}
                    placeholder="Leave blank to keep current"
                    autoComplete="off"
                    onChange={(e) => {
                      setPassword(e.target.value);
                      setError(null);
                    }}
                  />
                </div>
              </div>
              {error ? <FieldError>{error}</FieldError> : null}
              <div className="flex items-center justify-end gap-2">
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    setEditing(false);
                    setPassword("");
                    setError(null);
                  }}
                >
                  Cancel
                </Button>
                <Button type="submit" size="xs" disabled={saving || !username.trim()}>
                  {saving ? <Spinner size="sm" /> : null}
                  {saving ? "Saving…" : "Save"}
                </Button>
              </div>
            </form>
          ) : null}

          <div className="flex min-h-10 items-center justify-between gap-4 px-4 py-2">
            <label htmlFor={autoFillId} className="cursor-pointer text-foreground text-sm">
              Fill IU login automatically
            </label>
            <Switch
              id={autoFillId}
              checked={status.autoFill}
              disabled={toggling}
              aria-busy={toggling || undefined}
              onCheckedChange={(v) => void onToggleAutoFill(v)}
            />
          </div>
        </div>
      ) : (
        <form onSubmit={(e) => void onSave(e)} className="divide-y overflow-hidden rounded-card border bg-card">
          <div className="space-y-3 px-4 py-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor={usernameId}>IU username</Label>
                <Input
                  id={usernameId}
                  size="sm"
                  value={username}
                  placeholder="IU username"
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => {
                    setUsername(e.target.value);
                    setError(null);
                  }}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor={passwordId}>Password</Label>
                <Input
                  id={passwordId}
                  size="sm"
                  type="password"
                  value={password}
                  placeholder="IU password"
                  autoComplete="off"
                  onChange={(e) => {
                    setPassword(e.target.value);
                    setError(null);
                  }}
                />
              </div>
            </div>
            {error ? <FieldError>{error}</FieldError> : null}
          </div>

          <div className="flex min-h-10 items-center justify-between gap-4 px-4 py-2">
            <label htmlFor={autoFillId} className="cursor-pointer text-foreground text-sm">
              Fill IU login automatically
            </label>
            <Switch id={autoFillId} checked={autoFill} onCheckedChange={(v) => setAutoFill(v)} />
          </div>

          <div className="flex items-center justify-end px-4 py-2.5">
            <Button type="submit" size="xs" disabled={saving || !username.trim() || !password}>
              {saving ? <Spinner size="sm" /> : null}
              {saving ? "Saving…" : "Save to keychain"}
            </Button>
          </div>
        </form>
      )}

      <p className="px-1 text-muted-foreground text-xs">Stored only in your computer’s keychain and used only on IU Login.</p>

      <AlertDialog open={confirmForget} onOpenChange={(o) => !forgetting && setConfirmForget(o)}>
        <AlertDialogPopup className="max-w-sm">
          <AlertDialogHeader>
            <AlertDialogTitle>Forget saved IU login?</AlertDialogTitle>
            <AlertDialogDescription>
              Your IU username and password will be removed from this computer’s keychain.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="ghost" size="sm" />} disabled={forgetting}>
              Cancel
            </AlertDialogClose>
            <Button variant="destructive" size="sm" disabled={forgetting} onClick={() => void onForget()}>
              {forgetting ? <Spinner size="sm" /> : null}
              {forgetting ? "Removing…" : "Forget"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}
