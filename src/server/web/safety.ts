import dns from "node:dns";
import net from "node:net";
import { Refusal } from "../rpc/registry.ts";

export const MAX_URL_LENGTH = 2048;
export const MAX_REDIRECTS = 5;
export const USER_AGENT = "Phaethon/0.4 (+https://phaethon.app)";

/** Test-only escape hatch so local Vitest HTTP servers can be fetched when explicitly enabled. */
export function allowLoopbackInTest(): boolean {
  return process.env.PHAETHON_TEST === "1" && process.env.PHAETHON_WEB_ALLOW_LOOPBACK === "1";
}

function parseIpv4(ip: string): number[] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : -1));
  return nums.every((n) => n >= 0 && n <= 255) ? nums : null;
}

function isPrivateIpv4(octets: number[]): boolean {
  const [a, b, c] = octets;
  if (a === 0 || a === 10 || a === 127) return true; // 0.0.0.0/8, 10.0.0.0/8, loopback
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true; // link-local & cloud metadata 169.254.0.0/16
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // IETF protocol / TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmark 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast & reserved (including 255.255.255.255)
  return false;
}

function expandIpv6(ip: string): number[] | null {
  const clean = ip.toLowerCase().split("%")[0] ?? "";
  if (!clean || !clean.includes(":")) return null;
  const doubleColons = clean.split("::");
  if (doubleColons.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const tokens = side.split(":");
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i]!;
      if (tok.includes(".")) {
        if (i !== tokens.length - 1) return null;
        const v4 = parseIpv4(tok);
        if (!v4) return null;
        out.push((v4[0]! << 8) | v4[1]!, (v4[2]! << 8) | v4[3]!);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
        out.push(Number.parseInt(tok, 16));
      }
    }
    return out;
  };

  const left = parseSide(doubleColons[0]!);
  if (!left) return null;
  if (doubleColons.length === 1) return left.length === 8 ? left : null;
  const right = parseSide(doubleColons[1]!);
  if (!right) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;
  return [...left, ...Array<number>(missing).fill(0), ...right];
}

/** True for loopback, private, link-local, metadata, multicast, CGNAT, ULA, or reserved IPs. */
export function isPrivateIp(rawIp: string): boolean {
  const stripped = rawIp.trim().split("%")[0] ?? "";
  if (net.isIPv4(stripped)) {
    const octets = parseIpv4(stripped);
    return octets ? isPrivateIpv4(octets) : true;
  }
  if (!net.isIPv6(stripped)) return true;
  const hextets = expandIpv6(stripped);
  if (!hextets) return true;

  // Unspecified (::) and loopback (::1)
  if (hextets.slice(0, 7).every((h) => h === 0) && (hextets[7] === 0 || hextets[7] === 1)) return true;
  // IPv4-mapped (::ffff:a.b.c.d) & IPv4-translated (::ffff:0:a.b.c.d) & NAT64 (64:ff9b::/96)
  if (
    (hextets.slice(0, 5).every((h) => h === 0) && hextets[5] === 0xffff) ||
    (hextets.slice(0, 4).every((h) => h === 0) && hextets[4] === 0xffff && hextets[5] === 0) ||
    (hextets[0] === 0x0064 && hextets[1] === 0xff9b && hextets.slice(2, 6).every((h) => h === 0))
  ) {
    const h6 = hextets[6]!;
    const h7 = hextets[7]!;
    return isPrivateIpv4([(h6 >> 8) & 0xff, h6 & 0xff, (h7 >> 8) & 0xff, h7 & 0xff]);
  }
  const first = hextets[0]!;
  if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 Unique Local
  if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 Link-Local
  if ((first & 0xffc0) === 0xfec0) return true; // fec0::/10 Deprecated Site-Local
  if ((first & 0xff00) === 0xff00) return true; // ff00::/8 Multicast
  if (first === 0x2001 && hextets[1] === 0x0db8) return true; // 2001:db8::/32 Documentation
  return false;
}

export function normalizeHostname(hostname: string): string {
  const lower = hostname.trim().toLowerCase().replace(/\.+$/, "");
  return lower.startsWith("[") && lower.endsWith("]") ? lower.slice(1, -1) : lower;
}

export function isLoopbackHostname(hostname: string): boolean {
  const h = normalizeHostname(hostname);
  return h === "localhost" || h.endsWith(".localhost") || h === "127.0.0.1" || h === "::1";
}

export function isBlockedHostname(hostname: string): boolean {
  const h = normalizeHostname(hostname);
  if (!h) return true;
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || h.endsWith(".localdomain") || h.endsWith(".arpa")) {
    return true;
  }
  if (net.isIP(h)) return isPrivateIp(h);
  return false;
}

/** Parses an http(s) URL and rejects embedded credentials or non-public host literals synchronously. */
export function parsePublicUrl(raw: string): URL {
  if (typeof raw !== "string") throw new Refusal("URL must be a string.");
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH) {
    throw new Refusal(`URL must be non-empty and at most ${MAX_URL_LENGTH} characters.`);
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Refusal(`Invalid URL: ${trimmed.slice(0, 120)}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Refusal("Only http:// and https:// web URLs are allowed.");
  }
  if (url.username || url.password) {
    throw new Refusal("URLs containing a username or password are not allowed.");
  }
  const host = normalizeHostname(url.hostname);
  if (!host) throw new Refusal("URL must include a hostname.");
  if (allowLoopbackInTest() && isLoopbackHostname(host)) return url;
  if (isBlockedHostname(host)) {
    throw new Refusal(`Refusing non-public host "${url.hostname}".`);
  }
  return url;
}

/** Verifies the URL syntax and resolves DNS to ensure every target IP is publicly routable. */
export async function assertPublicUrl(raw: string): Promise<URL> {
  const url = parsePublicUrl(raw);
  const host = normalizeHostname(url.hostname);
  if (allowLoopbackInTest() && isLoopbackHostname(host)) return url;
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new Refusal(`Refusing non-public IP "${host}".`);
    return url;
  }
  let addresses: dns.LookupAddress[];
  try {
    addresses = await dns.promises.lookup(host, { all: true, verbatim: true });
  } catch {
    throw new Refusal(`Could not resolve hostname "${url.hostname}".`);
  }
  if (!addresses.length) throw new Refusal(`Could not resolve hostname "${url.hostname}".`);
  for (const addr of addresses) {
    if (isPrivateIp(addr.address)) {
      throw new Refusal(`Refusing private or internal address for "${url.hostname}".`);
    }
  }
  return url;
}

const BINARY_MEDIA = /^(?:video\/|audio\/|image\/|font\/|application\/(?:octet-stream|zip|gzip|x-tar|x-7z-compressed|x-rar-compressed|vnd\.ms-|vnd\.openxmlformats-|msword|wasm))/i;

export type PublicFetchResult = {
  url: string;
  status: number;
  contentType: string;
  bytes: Buffer;
  truncatedBytes: boolean;
};

/**
 * Fetches a public web resource while validating every redirect hop against SSRF
 * and streaming the response up to `maxBytes` (or `pdfMaxBytes` for PDFs).
 */
export async function fetchPublic(
  rawUrl: string,
  opts: {
    accept?: string;
    maxBytes: number;
    pdfMaxBytes?: number;
    timeoutMs: number;
    signal?: AbortSignal;
    headers?: Record<string, string>;
  },
): Promise<PublicFetchResult> {
  const timeoutSignal = AbortSignal.timeout(opts.timeoutMs);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeoutSignal]) : timeoutSignal;
  let current = await assertPublicUrl(rawUrl);
  let response: Response | undefined;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    response = await fetch(current.toString(), {
      method: "GET",
      redirect: "manual",
      signal,
      headers: {
        "User-Agent": USER_AGENT,
        Accept: opts.accept ?? "text/html,application/xhtml+xml,application/pdf,text/plain,application/json;q=0.9,*/*;q=0.5",
        "Accept-Language": "en-US,en;q=0.9",
        ...opts.headers,
      },
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      await response.body?.cancel().catch(() => {});
      if (!location) break;
      if (hop === MAX_REDIRECTS) throw new Refusal(`Too many redirects fetching ${current.hostname}.`);
      const next = new URL(location, current).toString();
      current = await assertPublicUrl(next);
      continue;
    }
    break;
  }

  if (!response) throw new Refusal("No response received from remote host.");
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Refusal(`Remote site returned HTTP ${response.status} for ${current.hostname}.`);
  }

  const contentType = (response.headers.get("content-type") ?? "").trim().toLowerCase();
  const isPdf = contentType.includes("application/pdf") || current.pathname.toLowerCase().endsWith(".pdf");
  if (!isPdf && BINARY_MEDIA.test(contentType)) {
    await response.body?.cancel().catch(() => {});
    throw new Refusal(`Unsupported binary content type "${contentType.split(";")[0]}" at ${current.hostname}.`);
  }

  const limit = isPdf ? (opts.pdfMaxBytes ?? opts.maxBytes) : opts.maxBytes;
  const declared = response.headers.get("content-length");
  if (declared && /^\d+$/.test(declared)) {
    const len = Number(declared);
    if (isPdf && len > limit) {
      await response.body?.cancel().catch(() => {});
      throw new Refusal(`PDF is too large to read (${Math.round(len / (1024 * 1024))} MB; limit is ${Math.round(limit / (1024 * 1024))} MB).`);
    }
  }

  if (!response.body) {
    return { url: current.toString(), status: response.status, contentType, bytes: Buffer.alloc(0), truncatedBytes: false };
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncatedBytes = false;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (total + value.byteLength > limit) {
        if (isPdf) {
          await reader.cancel().catch(() => {});
          throw new Refusal(`PDF exceeded the ${Math.round(limit / (1024 * 1024))} MB download limit.`);
        }
        const room = limit - total;
        if (room > 0) chunks.push(value.subarray(0, room));
        total = limit;
        truncatedBytes = true;
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }

  return {
    url: current.toString(),
    status: response.status,
    contentType,
    bytes: Buffer.concat(chunks, total),
    truncatedBytes,
  };
}
