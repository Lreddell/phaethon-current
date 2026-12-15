import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { RenderedWebPage } from "#shared/host.ts";
import { host } from "../host.ts";
import { extract } from "../lms/text/index.ts";
import { Refusal } from "../rpc/registry.ts";
import { extractHtml, type ExtractedLink } from "./html.ts";
import { assertPublicUrl, fetchPublic } from "./safety.ts";

export type FetchedPage = {
  kind: "html" | "rendered-html" | "pdf" | "json" | "text";
  url: string;
  title: string;
  description?: string;
  content: string;
  links: ExtractedLink[];
  truncated: boolean;
};

const CACHE_TTL_MS = 5 * 60_000;
const MAX_CACHE = 40;
const MAX_TEXT_BYTES = 5 * 1024 * 1024;
const MAX_PDF_BYTES = 15 * 1024 * 1024;

const cache = new Map<string, { at: number; value: FetchedPage }>();

export function clearWebFetchCache(): void {
  cache.clear();
}

function clipContent(text: string, maxChars: number): { content: string; truncated: boolean } {
  const clean = text.trim();
  if (clean.length <= maxChars) return { content: clean, truncated: false };
  return {
    content: `${clean.slice(0, maxChars).trimEnd()}\n\n...[truncated at ${maxChars} characters]`,
    truncated: true,
  };
}

function looksLikePdf(bytes: Buffer, contentType: string, url: string): boolean {
  if (contentType.includes("application/pdf")) return true;
  if (bytes.subarray(0, 5).toString("latin1") === "%PDF-") return true;
  return url.toLowerCase().endsWith(".pdf") && bytes.subarray(0, 128).toString("latin1").includes("%PDF-");
}

function looksLikeHtml(bytes: Buffer, contentType: string): boolean {
  if (contentType.includes("text/html") || contentType.includes("application/xhtml+xml")) return true;
  const head = bytes.subarray(0, 512).toString("utf8").trimStart().toLowerCase();
  return head.startsWith("<!doctype html") || head.startsWith("<html");
}

async function renderWithHost(url: string, staticTitle: string, staticMarkdown: string, staticLinks: ExtractedLink[]): Promise<FetchedPage | null> {
  if (!host().available) return null;
  try {
    const rendered = await host().call<RenderedWebPage>({ op: "webRender", url, timeoutMs: 12_000 });
    if (!rendered || typeof rendered.text !== "string") return null;
    const safeUrl = rendered.url ? (await assertPublicUrl(rendered.url)).toString() : url;
    const text = rendered.text.replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
    if (!text) return null;
    const links = Array.isArray(rendered.links) && rendered.links.length ? rendered.links.slice(0, 40) : staticLinks;
    if (text.length <= staticMarkdown.length && staticMarkdown.length >= 250) return null;
    return {
      kind: "rendered-html",
      url: safeUrl,
      title: rendered.title?.trim() || staticTitle,
      content: text,
      links,
      truncated: false,
    };
  } catch {
    return null;
  }
}

function storeCache(key: string, value: FetchedPage): void {
  if (cache.size >= MAX_CACHE) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
  cache.set(key, { at: Date.now(), value });
}

/** Fetches and extracts readable text, tables, PDFs, and outgoing links from a public URL. */
export async function fetchWebPage(opts: {
  url: string;
  mode?: "article" | "links";
  render?: boolean;
  maxChars?: number;
  signal?: AbortSignal;
}): Promise<FetchedPage> {
  const mode = opts.mode === "links" ? "links" : "article";
  const render = opts.render === true;
  const maxChars = Math.min(24_000, Math.max(1000, Math.round(opts.maxChars ?? 14_000)));
  const cacheKey = `${opts.url.trim()}\0${mode}\0${render ? 1 : 0}\0${maxChars}`;
  const cached = cache.get(cacheKey);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.value;

  const fetched = await fetchPublic(opts.url, {
    maxBytes: MAX_TEXT_BYTES,
    pdfMaxBytes: MAX_PDF_BYTES,
    timeoutMs: 15_000,
    signal: opts.signal,
  });

  let page: FetchedPage;

  if (looksLikePdf(fetched.bytes, fetched.contentType, fetched.url)) {
    const tmpFile = path.join(os.tmpdir(), `phaethon-web-${crypto.randomUUID()}.pdf`);
    try {
      fs.writeFileSync(tmpFile, fetched.bytes);
      const pdfText = await extract(tmpFile, opts.signal, "pdf");
      const clipped = clipContent(pdfText, maxChars);
      page = {
        kind: "pdf",
        url: fetched.url,
        title: decodeURIComponent(path.posix.basename(new URL(fetched.url).pathname) || "PDF document"),
        content: clipped.content,
        links: [],
        truncated: clipped.truncated,
      };
    } catch (e) {
      if (opts.signal?.aborted) throw new Refusal("cancelled");
      throw new Refusal(`Could not read PDF from ${fetched.url}: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      try {
        fs.unlinkSync(tmpFile);
      } catch {
        // ignore cleanup errors
      }
    }
  } else if (looksLikeHtml(fetched.bytes, fetched.contentType)) {
    const rawHtml = fetched.bytes.toString("utf8");
    const extracted = extractHtml(rawHtml, fetched.url);
    let finalKind: FetchedPage["kind"] = "html";
    let finalUrl = fetched.url;
    let finalTitle = extracted.title;
    let finalBody = extracted.markdown;
    let finalLinks = extracted.links;

    if ((render || extracted.jsShell) && host().available) {
      const rendered = await renderWithHost(fetched.url, extracted.title, extracted.markdown, extracted.links);
      if (rendered) {
        finalKind = "rendered-html";
        finalUrl = rendered.url;
        finalTitle = rendered.title;
        finalBody = rendered.content;
        finalLinks = rendered.links;
      }
    }

    if (mode === "links") {
      const summaryLines = finalLinks.map((l) => `- [${l.text}](${l.url})`);
      const clipped = clipContent(summaryLines.join("\n"), maxChars);
      page = {
        kind: finalKind,
        url: finalUrl,
        title: finalTitle,
        ...(extracted.description ? { description: extracted.description } : {}),
        content: clipped.content || "No outgoing links found.",
        links: finalLinks,
        truncated: clipped.truncated,
      };
    } else {
      const clipped = clipContent(finalBody, maxChars);
      page = {
        kind: finalKind,
        url: finalUrl,
        title: finalTitle,
        ...(extracted.description ? { description: extracted.description } : {}),
        content: clipped.content,
        links: finalLinks,
        truncated: clipped.truncated || fetched.truncatedBytes,
      };
    }
  } else if (fetched.contentType.includes("json")) {
    const raw = fetched.bytes.toString("utf8");
    let formatted = raw;
    try {
      formatted = JSON.stringify(JSON.parse(raw), null, 2);
    } catch {
      // keep raw text if JSON is incomplete due to byte cap
    }
    const clipped = clipContent(formatted, maxChars);
    page = {
      kind: "json",
      url: fetched.url,
      title: fetched.url,
      content: clipped.content,
      links: [],
      truncated: clipped.truncated || fetched.truncatedBytes,
    };
  } else {
    const raw = fetched.bytes.toString("utf8");
    const clipped = clipContent(raw, maxChars);
    page = {
      kind: "text",
      url: fetched.url,
      title: fetched.url,
      content: clipped.content,
      links: [],
      truncated: clipped.truncated || fetched.truncatedBytes,
    };
  }

  storeCache(cacheKey, page);
  return page;
}
