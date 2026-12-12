import type { SignInPage } from "#shared/host.ts";
import { host } from "../host.ts";
import { isDuoHost } from "./iu-credentials.ts";

/**
 * Deciding when a hidden sign-in window needs the person. The window stays out
 * of sight while the school's sign-in passes by itself (a session it still
 * knows, a remembered device, a saved IU login filled in and sent) and is shown
 * only when a page waits for them: a login form nobody is filling in, a Duo
 * prompt, or a page that stops moving.
 */

/** Why a hidden sign-in needs the person: a password, Duo, a page that sat still, or the time ran out. */
export type InteractionReason = "password" | "duo" | "stalled" | "timeout";

export type WatchTiming = {
  /** How long Duo may show, in case a remembered device passes by itself. */
  duoGrace: number;
  /** How long a login form may stay up when nothing will fill it in. */
  formGrace: number;
  /** How long a page may sit still. */
  stall: number;
  /** After a saved login was sent: how long the page may sit still, the form included, before it needs the person. */
  submittedStall: number;
};

/** The waits a real sign-in uses. */
export const WATCH_DEFAULTS: WatchTiming = { duoGrace: 5_000, formGrace: 1_500, stall: 8_000, submittedStall: 20_000 };

/** What a hidden sign-in window's page is asking for; null when the shell can't say. */
export async function inspectSignInPage(windowId: number): Promise<SignInPage | null> {
  try {
    const page = await host().call<SignInPage | null>({ op: "windowInspect", window: windowId });
    return page && typeof page === "object" ? page : null;
  } catch {
    return null;
  }
}

/** Follows one hidden sign-in window's pages and says when the person is needed. */
export class NeedsPersonWatch {
  private at: string | null = null;
  private movedAt = Date.now();
  private duoSince: number | null = null;
  private formSince: number | null = null;

  constructor(private readonly timing: () => WatchTiming) {}

  /** The window went to `url`. */
  navigated(url: string): void {
    if (url !== this.at) {
      this.movedAt = Date.now();
      this.formSince = null;
    }
    this.at = url;
    try {
      if (isDuoHost(new URL(url).hostname)) this.duoSince ??= Date.now();
      else this.duoSince = null;
    } catch {
      // an unparseable address says nothing about Duo
    }
  }

  /** Starts the still-page clock again, as when the window was just shown. */
  restart(): void {
    this.movedAt = Date.now();
    this.formSince = null;
    this.duoSince = null;
  }

  /**
   * Looks at the page at `url` and says whether it waits for the person.
   * `submitted`: a saved login was already filled in and sent, so a form still
   * up is the school answering it, and the page gets longer before it counts.
   */
  async check(windowId: number, url: URL, submitted: boolean): Promise<InteractionReason | null> {
    const t = this.timing();
    const page = await inspectSignInPage(windowId);
    const now = Date.now();
    // Duo can also sit in a frame of the school's own page.
    if (page && (page.duo || page.frames.some(isDuoHost))) this.duoSince ??= now;
    else if (!isDuoHost(url.hostname)) this.duoSince = null;
    if (page && (page.password || page.username)) this.formSince ??= now;
    else this.formSince = null;
    if (this.duoSince !== null && now - this.duoSince >= t.duoGrace) return "duo";
    if (submitted) {
      // A login form back after the saved one was sent (a wrong or changed password).
      if (this.formSince !== null && now - this.formSince >= t.stall) return "password";
      return now - this.movedAt >= t.submittedStall ? "stalled" : null;
    }
    if (this.formSince !== null && now - this.formSince >= t.formGrace) return "password";
    return now - this.movedAt >= t.stall ? "stalled" : null;
  }
}
