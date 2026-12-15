import type { Platform } from "./github.ts";

export type SitePath = "/" | "/iu" | "/download" | "/status";
export type SiteEventName = "page_view" | "download_click" | "cta_click" | "outbound_click";

const DEFAULT_ENDPOINT = "https://telemetry.phaethon.app/api/site";
const SESSION_KEY = "phaethon.site.sid";
const VALID_PATHS = new Set<SitePath>(["/", "/iu", "/download", "/status"]);
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function endpoint(): string | null {
  if (typeof window === "undefined") return null;
  const override = import.meta.env.VITE_TELEMETRY_SITE_ENDPOINT;
  if (typeof override === "string" && override.trim()) return override.trim();
  const host = window.location.hostname;
  if (host === "localhost" || host === "127.0.0.1" || host === "::1") return null;
  return DEFAULT_ENDPOINT;
}

export function normalizePath(pathname: string): SitePath {
  const clean = pathname.length > 1 ? pathname.replace(/\/+$/, "").replace(/\.html$/, "") : pathname;
  return VALID_PATHS.has(clean as SitePath) ? (clean as SitePath) : "/";
}

function slug(raw: string): string | undefined {
  const clean = raw
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-._]+|[-._]+$/g, "")
    .slice(0, 64);
  return clean && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(clean) ? clean : undefined;
}

function sessionId(): string | undefined {
  try {
    const existing = sessionStorage.getItem(SESSION_KEY);
    if (existing && UUID_V4.test(existing)) return existing;
    const next = crypto.randomUUID();
    if (!UUID_V4.test(next)) return undefined;
    sessionStorage.setItem(SESSION_KEY, next);
    return next;
  } catch {
    return undefined;
  }
}

function referrerHost(): string | undefined {
  try {
    if (!document.referrer) return undefined;
    const host = new URL(document.referrer).hostname.toLowerCase();
    if (!host || host === "phaethon.app" || host.endsWith(".phaethon.app") || host === window.location.hostname) {
      return undefined;
    }
    return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(host) &&
      host.length <= 100
      ? host
      : undefined;
  } catch {
    return undefined;
  }
}

function utmParam(name: string): string | undefined {
  try {
    const raw = new URLSearchParams(window.location.search).get(name)?.trim() ?? "";
    if (!raw || raw.length > 48 || !/^[A-Za-z0-9._-]{1,48}$/.test(raw)) return undefined;
    return raw;
  } catch {
    return undefined;
  }
}

function send(payload: Record<string, unknown>): void {
  const url = endpoint();
  if (!url) return;
  const body = JSON.stringify(payload);
  try {
    if (typeof fetch === "function") {
      void fetch(url, {
        method: "POST",
        headers: { "Content-Type": "text/plain" },
        body,
        keepalive: true,
        mode: "cors",
        credentials: "omit",
        referrerPolicy: "no-referrer",
      }).catch(() => {});
      return;
    }
    if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
      navigator.sendBeacon(url, body);
    }
  } catch {
    // Analytics must never interrupt site navigation.
  }
}

export function trackPageView(path: SitePath, platform?: Platform): void {
  const sid = sessionId();
  const ref = referrerHost();
  const utmSource = utmParam("utm_source");
  const utmCampaign = utmParam("utm_campaign");
  send({
    event: "page_view",
    path,
    ...(platform ? { platform } : {}),
    ...(ref ? { referrerHost: ref } : {}),
    ...(utmSource ? { utmSource } : {}),
    ...(utmCampaign ? { utmCampaign } : {}),
    ...(sid ? { sessionId: sid } : {}),
  });
}

export function trackSiteEvent(
  event: Exclude<SiteEventName, "page_view">,
  opts: { path?: SitePath; platform?: Platform; target?: string } = {},
): void {
  const path = opts.path ?? (typeof window !== "undefined" ? normalizePath(window.location.pathname) : "/");
  const target = opts.target ? slug(opts.target) : undefined;
  const sid = sessionId();
  send({
    event,
    path,
    ...(opts.platform ? { platform: opts.platform } : {}),
    ...(target ? { target } : {}),
    ...(sid ? { sessionId: sid } : {}),
  });
}
