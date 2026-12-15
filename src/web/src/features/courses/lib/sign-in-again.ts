/** Says so while Phaethon signs the person back in to a course site, and when the school wants them to do it. */
import { useEffect } from "react";

import { toast, toastManager } from "@/components/toast";
import { Channel, invoke } from "@/lib/core";

/** From the core (`lms/renewal.ts`), only for sign-ins the person is waiting on. */
export type RenewalEvent = { connection: string; site: string; state: "signingIn" | "needsYou" | "signedIn" | "stopped" };

/** What to show for an event: null takes the notice away. */
export function signInAgainNotice(e: RenewalEvent): { type: "loading" | "info"; title: string } | null {
  if (e.state === "signingIn") return { type: "loading", title: `Signing back in to ${e.site}…` };
  if (e.state === "needsYou") return { type: "info", title: `Sign in to ${e.site} in the window that opened` };
  return null;
}

export function useSignInAgainNotices(): void {
  useEffect(() => {
    const shown = new Map<string, string>();
    const ch = new Channel<RenewalEvent>((e) => {
      const old = shown.get(e.connection);
      if (old !== undefined) toastManager.close(old);
      shown.delete(e.connection);
      const notice = signInAgainNotice(e);
      // Stays until the sign-in ends, one way or the other.
      if (notice) shown.set(e.connection, toast.show({ ...notice, timeout: 0 }));
    });
    void invoke("lms_renewal_events", { onEvent: ch }).catch(() => {});
    return () => {
      ch.close();
      for (const id of shown.values()) toastManager.close(id);
    };
  }, []);
}
