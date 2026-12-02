import { Refusal } from "../rpc/registry.ts";
import { assertPublicUrl, USER_AGENT } from "./safety.ts";

export type SearchHit = {
  title: string;
  url: string;
  published?: string;
  snippet: string;
};

export type SearchResponse = {
  provider: string;
  query: string;
  results: SearchHit[];
  note?: string;
};

const CACHE_TTL_MS = 5 * 60_000;
const MAX_CACHE = 60;
const DEFAULT_EXA_MCP = "https://mcp.exa.ai/mcp";
const WIKI_API = "https://en.wikipedia.org/w/api.php";

const cache = new Map<string, { at: number; value: SearchResponse }>();

export function clearWebSearchCache(): void {
  cache.clear();
}

export function cleanSiteDomain(raw: string | undefined): string | undefined {
  if (!raw || !raw.trim()) return undefined;
  let s = raw.trim().replace(/^site:/i, "").trim();
  if (/^https?:\/\//i.test(s)) {
    try {
      s = new URL(s).hostname;
    } catch {
      return undefined;
    }
  } else {
    s = s.split("/")[0] ?? "";
  }
  s = s.replace(/^\.+|\.+$/g, "").toLowerCase();
  if (!s || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(s)) return undefined;
  return s;
}

function clipSnippet(text: string, max = 900): string {
  const cleaned = text.replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (cleaned.length <= max) return cleaned;
  return `${cleaned.slice(0, max - 3).trimEnd()}...`;
}

/** Parses Exa MCP `web_search_exa` text entries ("Title: ...\nURL: ...\nHighlights:\n...") into structured results. */
export function parseExaMcpText(rawText: string, maxResults: number): SearchHit[] {
  const normalized = rawText.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];

  // Split on top-level `Title: ` headers at start of text or after blank/newline boundaries when followed closely by `URL: `.
  const blocks = normalized
    .split(/\n(?=Title:\s[^\n]+\nURL:\shttps?:\/\/)/)
    .map((b) => b.trim())
    .filter(Boolean);

  const hits: SearchHit[] = [];
  for (const block of blocks) {
    const titleMatch = /^Title:\s*(.+)$/m.exec(block);
    const urlMatch = /^URL:\s*(https?:\/\/\S+)$/m.exec(block);
    if (!urlMatch?.[1]) continue;
    const pubMatch = /^Published(?:\s*Date)?:\s*(.+)$/m.exec(block);
    const published = pubMatch?.[1] && pubMatch[1] !== "N/A" ? pubMatch[1].trim() : undefined;

    const bodyMatch = /^(?:Highlights|Text|Summary):\s*([\s\S]*)$/m.exec(block);
    let snippet = bodyMatch?.[1] ?? "";
    if (!snippet) {
      snippet = block
        .replace(/^Title:.*\n?/m, "")
        .replace(/^URL:.*\n?/m, "")
        .replace(/^Published(?:\s*Date)?:.*\n?/m, "")
        .replace(/^Author:.*\n?/m, "")
        .trim();
    }
    hits.push({
      title: (titleMatch?.[1] ?? urlMatch[1]).trim(),
      url: urlMatch[1].trim(),
      ...(published ? { published } : {}),
      snippet: clipSnippet(snippet),
    });
    if (hits.length >= maxResults) break;
  }
  return hits;
}

function parseJsonOrSse(body: string, contentType: string): unknown {
  if (contentType.includes("text/event-stream") || /^event:\s*|^data:\s*/m.test(body)) {
    const dataLines: string[] = [];
    for (const line of body.replace(/\r\n/g, "\n").split("\n")) {
      if (line.startsWith("data:")) {
        const piece = line.slice(5).trim();
        if (piece && piece !== "[DONE]") dataLines.push(piece);
      }
    }
    for (let i = dataLines.length - 1; i >= 0; i--) {
      try {
        return JSON.parse(dataLines[i]!);
      } catch {
        // try prior data frame
      }
    }
  }
  return JSON.parse(body);
}

async function searchExaMcp(effectiveQuery: string, maxResults: number, signal: AbortSignal): Promise<SearchHit[]> {
  const endpoint =
    process.env.PHAETHON_TEST === "1" && process.env.PHAETHON_EXA_MCP_URL
      ? process.env.PHAETHON_EXA_MCP_URL
      : DEFAULT_EXA_MCP;
  const response = await fetch(endpoint, {
    method: "POST",
    signal,
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "User-Agent": USER_AGENT,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "web_search_exa",
        arguments: { query: effectiveQuery, numResults: maxResults },
      },
    }),
  });
  if (!response.ok) throw new Error(`Exa MCP returned HTTP ${response.status}`);
  const text = await response.text();
  const parsed = parseJsonOrSse(text, (response.headers.get("content-type") ?? "").toLowerCase()) as {
    error?: { message?: unknown };
    result?: { isError?: boolean; content?: { type?: string; text?: string }[] };
  };
  if (parsed?.error) throw new Error(String(parsed.error.message ?? "Exa search error"));
  const blocks = (parsed?.result?.content ?? [])
    .filter((c) => c?.type === "text" && typeof c.text === "string")
    .map((c) => c.text!)
    .join("\n\n");
  if (parsed?.result?.isError) throw new Error(blocks || "Exa search returned an error");
  return parseExaMcpText(blocks, maxResults);
}

async function searchTavily(key: string, effectiveQuery: string, maxResults: number, signal: AbortSignal): Promise<SearchHit[]> {
  const response = await fetch("https://api.tavily.com/search", {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json", "User-Agent": USER_AGENT },
    body: JSON.stringify({ api_key: key, query: effectiveQuery, max_results: maxResults, include_answer: false }),
  });
  if (!response.ok) throw new Error(`Tavily returned HTTP ${response.status}`);
  const data = (await response.json()) as { results?: { title?: string; url?: string; content?: string; published_date?: string }[] };
  return (data.results ?? [])
    .filter((r) => typeof r.url === "string")
    .slice(0, maxResults)
    .map((r) => ({
      title: String(r.title ?? r.url),
      url: r.url!,
      ...(r.published_date ? { published: r.published_date } : {}),
      snippet: clipSnippet(String(r.content ?? "")),
    }));
}

async function searchBrave(key: string, effectiveQuery: string, maxResults: number, signal: AbortSignal): Promise<SearchHit[]> {
  const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(effectiveQuery)}&count=${maxResults}`;
  const response = await fetch(url, {
    method: "GET",
    signal,
    headers: { Accept: "application/json", "X-Subscription-Token": key, "User-Agent": USER_AGENT },
  });
  if (!response.ok) throw new Error(`Brave Search returned HTTP ${response.status}`);
  const data = (await response.json()) as { web?: { results?: { title?: string; url?: string; description?: string; age?: string }[] } };
  return (data.web?.results ?? [])
    .filter((r) => typeof r.url === "string")
    .slice(0, maxResults)
    .map((r) => ({
      title: String(r.title ?? r.url),
      url: r.url!,
      ...(r.age ? { published: r.age } : {}),
      snippet: clipSnippet(String(r.description ?? "")),
    }));
}

async function searchExaApi(key: string, effectiveQuery: string, maxResults: number, signal: AbortSignal): Promise<SearchHit[]> {
  const response = await fetch("https://api.exa.ai/search", {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json", "x-api-key": key, "User-Agent": USER_AGENT },
    body: JSON.stringify({ query: effectiveQuery, numResults: maxResults, contents: { highlights: true } }),
  });
  if (!response.ok) throw new Error(`Exa API returned HTTP ${response.status}`);
  const data = (await response.json()) as {
    results?: { title?: string; url?: string; publishedDate?: string; highlights?: string[]; text?: string }[];
  };
  return (data.results ?? [])
    .filter((r) => typeof r.url === "string")
    .slice(0, maxResults)
    .map((r) => ({
      title: String(r.title ?? r.url),
      url: r.url!,
      ...(r.publishedDate ? { published: r.publishedDate } : {}),
      snippet: clipSnippet((r.highlights?.join("\n") ?? r.text ?? "")),
    }));
}

async function searchSearxng(baseUrl: string, effectiveQuery: string, maxResults: number, signal: AbortSignal): Promise<SearchHit[]> {
  const checked = await assertPublicUrl(baseUrl);
  const endpoint = new URL("/search", checked);
  endpoint.searchParams.set("q", effectiveQuery);
  endpoint.searchParams.set("format", "json");
  const response = await fetch(endpoint.toString(), {
    method: "GET",
    signal,
    headers: { Accept: "application/json", "User-Agent": USER_AGENT },
  });
  if (!response.ok) throw new Error(`SearXNG returned HTTP ${response.status}`);
  const data = (await response.json()) as { results?: { title?: string; url?: string; content?: string; publishedDate?: string }[] };
  return (data.results ?? [])
    .filter((r) => typeof r.url === "string")
    .slice(0, maxResults)
    .map((r) => ({
      title: String(r.title ?? r.url),
      url: r.url!,
      ...(r.publishedDate ? { published: r.publishedDate } : {}),
      snippet: clipSnippet(String(r.content ?? "")),
    }));
}

async function searchCustomEndpoint(endpoint: string, query: string, site: string | undefined, maxResults: number, signal: AbortSignal): Promise<SearchHit[]> {
  const response = await fetch(endpoint, {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json", "User-Agent": USER_AGENT },
    body: JSON.stringify({ query, site, maxResults }),
  });
  if (!response.ok) throw new Error(`Search endpoint returned HTTP ${response.status}`);
  const data = (await response.json()) as { results?: SearchHit[] };
  return (data.results ?? [])
    .filter((r) => typeof r?.url === "string")
    .slice(0, maxResults)
    .map((r) => ({
      title: String(r.title ?? r.url),
      url: r.url,
      ...(r.published ? { published: String(r.published) } : {}),
      snippet: clipSnippet(String(r.snippet ?? "")),
    }));
}

async function searchWikipedia(query: string, maxResults: number, signal: AbortSignal): Promise<SearchHit[]> {
  const endpoint =
    process.env.PHAETHON_TEST === "1" && process.env.PHAETHON_WIKIPEDIA_API_URL
      ? process.env.PHAETHON_WIKIPEDIA_API_URL
      : WIKI_API;
  const u = new URL(endpoint);
  u.searchParams.set("action", "query");
  u.searchParams.set("list", "search");
  u.searchParams.set("srsearch", query);
  u.searchParams.set("format", "json");
  u.searchParams.set("srlimit", String(Math.min(5, maxResults)));
  const response = await fetch(u.toString(), { signal, headers: { "User-Agent": USER_AGENT } });
  if (!response.ok) throw new Error(`Wikipedia API returned HTTP ${response.status}`);
  const data = (await response.json()) as {
    query?: { search?: { title?: string; pageid?: number; snippet?: string; timestamp?: string }[] };
  };
  return (data.query?.search ?? []).map((r) => {
    const title = String(r.title ?? "Wikipedia");
    const slug = encodeURIComponent(title.replaceAll(" ", "_"));
    const snippet = String(r.snippet ?? "")
      .replace(/<[^>]+>/g, "")
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, "&")
      .trim();
    return {
      title,
      url: `https://en.wikipedia.org/wiki/${slug}`,
      ...(r.timestamp ? { published: r.timestamp } : {}),
      snippet: clipSnippet(snippet),
    };
  });
}

function storeCache(key: string, value: SearchResponse): void {
  if (cache.size >= MAX_CACHE) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
  cache.set(key, { at: Date.now(), value });
}

/** Searches the open web using configured BYO keys, Exa hosted MCP (zero-key default), and Wikipedia fallback. */
export async function searchWeb(opts: {
  query: string;
  site?: string;
  maxResults?: number;
  signal?: AbortSignal;
}): Promise<SearchResponse> {
  const rawQuery = typeof opts.query === "string" ? opts.query.replace(/\s+/g, " ").trim() : "";
  if (!rawQuery) throw new Refusal("query is required and must be a non-empty string.");
  if (rawQuery.length > 400) throw new Refusal("query must be at most 400 characters.");

  const site = cleanSiteDomain(opts.site);
  const maxResults = Math.min(10, Math.max(1, Math.round(opts.maxResults ?? 6)));
  const effectiveQuery = site && !/\bsite:/i.test(rawQuery) ? `site:${site} ${rawQuery}` : rawQuery;

  const cacheKey = `${effectiveQuery}\0${maxResults}`;
  const cached = cache.get(cacheKey);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.value;

  const timeoutSignal = AbortSignal.timeout(12_000);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeoutSignal]) : timeoutSignal;

  const attempts: { name: string; run: () => Promise<SearchHit[]> }[] = [];
  if (process.env.PHAETHON_TEST === "1" && process.env.PHAETHON_WEB_SEARCH_ENDPOINT) {
    const customUrl = process.env.PHAETHON_WEB_SEARCH_ENDPOINT;
    attempts.push({ name: "custom", run: () => searchCustomEndpoint(customUrl, rawQuery, site, maxResults, signal) });
  }
  if (process.env.PHAETHON_TAVILY_API_KEY) {
    const k = process.env.PHAETHON_TAVILY_API_KEY;
    attempts.push({ name: "tavily", run: () => searchTavily(k, effectiveQuery, maxResults, signal) });
  }
  if (process.env.PHAETHON_BRAVE_API_KEY) {
    const k = process.env.PHAETHON_BRAVE_API_KEY;
    attempts.push({ name: "brave", run: () => searchBrave(k, effectiveQuery, maxResults, signal) });
  }
  if (process.env.PHAETHON_EXA_API_KEY) {
    const k = process.env.PHAETHON_EXA_API_KEY;
    attempts.push({ name: "exa", run: () => searchExaApi(k, effectiveQuery, maxResults, signal) });
  }
  if (process.env.PHAETHON_SEARXNG_URL) {
    const s = process.env.PHAETHON_SEARXNG_URL;
    attempts.push({ name: "searxng", run: () => searchSearxng(s, effectiveQuery, maxResults, signal) });
  }
  attempts.push({ name: "exa-mcp", run: () => searchExaMcp(effectiveQuery, maxResults, signal) });

  const errors: string[] = [];
  for (const provider of attempts) {
    try {
      const results = await provider.run();
      if (results.length > 0) {
        const res: SearchResponse = { provider: provider.name, query: effectiveQuery, results };
        storeCache(cacheKey, res);
        return res;
      }
    } catch (e) {
      if (opts.signal?.aborted) throw new Refusal("cancelled");
      errors.push(`${provider.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // Last-resort fallback: Wikipedia search API (never returns CAPTCHAs).
  try {
    const wiki = await searchWikipedia(rawQuery, maxResults, signal);
    const res: SearchResponse = {
      provider: "wikipedia",
      query: effectiveQuery,
      results: wiki,
      note:
        errors.length > 0
          ? `General web search failed (${errors.join("; ")}), so Wikipedia was searched as a fallback. You can still call web_fetch directly on known official domains (such as campus .edu URLs).`
          : "General web search returned no matches, so Wikipedia was searched instead. Try broadening the query or fetching an official domain directly with web_fetch.",
    };
    storeCache(cacheKey, res);
    return res;
  } catch (e) {
    if (opts.signal?.aborted) throw new Refusal("cancelled");
    throw new Refusal(`Web search failed: ${[...errors, `wikipedia: ${e instanceof Error ? e.message : String(e)}`].join("; ")}`);
  }
}
