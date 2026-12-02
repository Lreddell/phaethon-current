export type ExtractedLink = { text: string; url: string };

export type ExtractedHtml = {
  title: string;
  description: string;
  markdown: string;
  links: ExtractedLink[];
  jsShell: boolean;
};

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "-",
  mdash: "-",
  lsquo: "'",
  rsquo: "'",
  ldquo: '"',
  rdquo: '"',
  hellip: "...",
  middot: "·",
  bull: "•",
  copy: "©",
  reg: "®",
  trade: "™",
  rarr: "->",
  larr: "<-",
  times: "×",
};

export function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi, (m, code: string) => {
    const lower = code.toLowerCase();
    if (lower.startsWith("#x")) {
      const cp = Number.parseInt(lower.slice(2), 16);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    }
    if (lower.startsWith("#")) {
      const cp = Number.parseInt(lower.slice(1), 10);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    }
    return NAMED_ENTITIES[lower] ?? m;
  });
}

function stripNonContent(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|template|iframe)\b[^>]*>[\s\S]*?<\/\1>/gi, " ");
}

function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function resolveHttpUrl(href: string, baseUrl: string): string | null {
  const raw = decodeHtmlEntities(href).trim();
  if (!raw || raw.startsWith("#") || /^(?:javascript|mailto|tel|data):/i.test(raw)) return null;
  try {
    const u = new URL(raw, baseUrl);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    u.hash = "";
    return u.toString();
  } catch {
    return null;
  }
}

function extractMeta(html: string, key: string): string {
  const reA = new RegExp(`<meta\\b[^>]*\\b(?:name|property)=["']${key}["'][^>]*\\bcontent=["']([^"']*)["'][^>]*>`, "i");
  const reB = new RegExp(`<meta\\b[^>]*\\bcontent=["']([^"']*)["'][^>]*\\b(?:name|property)=["']${key}["'][^>]*>`, "i");
  const m = reA.exec(html) ?? reB.exec(html);
  return m?.[1] ? decodeHtmlEntities(m[1]).replace(/\s+/g, " ").trim() : "";
}

/** Collects deduplicated outgoing links, prioritizing same-origin and meaningful labels. */
export function extractLinks(html: string, baseUrl: string, limit = 40): ExtractedLink[] {
  const cleaned = stripNonContent(html);
  let baseOrigin = "";
  let baseNoHash = baseUrl;
  try {
    const b = new URL(baseUrl);
    b.hash = "";
    baseOrigin = b.origin;
    baseNoHash = b.toString();
  } catch {
    // ignore
  }

  const seen = new Map<string, { text: string; sameOrigin: boolean; order: number }>();
  const linkRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let order = 0;
  let match: RegExpExecArray | null;
  while ((match = linkRe.exec(cleaned)) !== null) {
    const attrs = match[1] ?? "";
    const hrefMatch = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
    const href = hrefMatch?.[1] ?? hrefMatch?.[2] ?? hrefMatch?.[3] ?? "";
    const resolved = resolveHttpUrl(href, baseUrl);
    if (!resolved || resolved === baseNoHash) continue;
    const text = stripTags(match[2] ?? "").slice(0, 120);
    if (!text || /^(\d+|top|skip to .*|close|menu)$/i.test(text)) continue;

    const sameOrigin = resolved.startsWith(baseOrigin);
    const existing = seen.get(resolved);
    if (!existing || (text.length > existing.text.length && existing.text.length < 12)) {
      seen.set(resolved, { text, sameOrigin, order: existing?.order ?? order++ });
    }
  }

  return [...seen.entries()]
    .sort(([, a], [, b]) => {
      if (a.sameOrigin !== b.sameOrigin) return a.sameOrigin ? -1 : 1;
      return a.order - b.order;
    })
    .slice(0, limit)
    .map(([url, v]) => ({ text: v.text, url }));
}

function tableToMarkdown(tableHtml: string, baseUrl: string): string {
  const rows: string[][] = [];
  const rowRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let rMatch: RegExpExecArray | null;
  while ((rMatch = rowRe.exec(tableHtml)) !== null) {
    const cells: string[] = [];
    const cellRe = /<(th|td)\b[^>]*>([\s\S]*?)<\/\1>/gi;
    let cMatch: RegExpExecArray | null;
    while ((cMatch = cellRe.exec(rMatch[1] ?? "")) !== null) {
      const cell = inlineToMarkdown(cMatch[2] ?? "", baseUrl)
        .replace(/\n+/g, " ")
        .replace(/\|/g, "\\|")
        .trim();
      cells.push(cell);
    }
    if (cells.length && cells.some(Boolean)) rows.push(cells);
  }
  if (!rows.length) return "";
  const cols = Math.max(...rows.map((r) => r.length));
  const pad = (r: string[]) => Array.from({ length: cols }, (_, i) => r[i] ?? "");
  const header = pad(rows[0]!);
  const sep = Array.from({ length: cols }, () => "---");
  const lines = [`| ${header.join(" | ")} |`, `| ${sep.join(" | ")} |`, ...rows.slice(1).map((r) => `| ${pad(r).join(" | ")} |`)];
  return `\n\n${lines.join("\n")}\n\n`;
}

function inlineToMarkdown(fragment: string, baseUrl: string): string {
  let s = fragment;
  s = s.replace(/<br\s*\/?>/gi, "\n");
  s = s.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, inner: string) => {
    const txt = stripTags(inner);
    return txt ? `\`${txt.replaceAll("`", "'")}\`` : "";
  });
  s = s.replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, __, inner: string) => {
    const txt = stripTags(inner);
    return txt ? `**${txt}**` : "";
  });
  s = s.replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, __, inner: string) => {
    const txt = stripTags(inner);
    return txt ? `*${txt}*` : "";
  });
  s = s.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_, attrs: string, inner: string) => {
    const hrefMatch = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
    const href = hrefMatch?.[1] ?? hrefMatch?.[2] ?? hrefMatch?.[3] ?? "";
    const label = stripTags(inner);
    if (!label) return "";
    const resolved = resolveHttpUrl(href, baseUrl);
    if (!resolved || resolved === label) return label;
    return `[${label}](${resolved})`;
  });
  s = s.replace(/<[^>]+>/g, " ");
  return decodeHtmlEntities(s)
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/ *\n */g, "\n");
}

function htmlFragmentToMarkdown(fragment: string, baseUrl: string): string {
  let s = fragment;

  // Code blocks first
  s = s.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_, inner: string) => {
    const code = decodeHtmlEntities(inner.replace(/<[^>]+>/g, "")).trim();
    return code ? `\n\n\`\`\`\n${code}\n\`\`\`\n\n` : "\n\n";
  });

  // Tables
  s = s.replace(/<table\b[^>]*>[\s\S]*?<\/table>/gi, (tbl) => tableToMarkdown(tbl, baseUrl));

  // Headings
  for (let level = 1; level <= 6; level++) {
    const re = new RegExp(`<h${level}\\b[^>]*>([\\s\\S]*?)<\\/h${level}>`, "gi");
    s = s.replace(re, (_, inner: string) => {
      const text = stripTags(inner);
      return text ? `\n\n${"#".repeat(level)} ${text}\n\n` : "\n\n";
    });
  }

  // Blockquotes
  s = s.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_, inner: string) => {
    const text = stripTags(inner);
    return text ? `\n\n> ${text}\n\n` : "\n\n";
  });

  // List items
  s = s.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_, inner: string) => {
    const text = inlineToMarkdown(inner, baseUrl).replace(/\n+/g, " ").trim();
    return text ? `\n- ${text}` : "";
  });

  // Paragraphs & blocks
  s = s.replace(/<(hr)\b[^>]*\/?>/gi, "\n\n---\n\n");
  s = s.replace(/<\/?(?:p|div|section|article|header|footer|ul|ol|dl|dt|dd|figure|figcaption|tr)\b[^>]*>/gi, "\n");

  const out = inlineToMarkdown(s, baseUrl)
    .split("\n")
    .map((line) => line.trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return out;
}

function selectContentRegion(strippedHtml: string): string {
  const mainMatch = /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(strippedHtml);
  const articleMatch = /<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(strippedHtml);
  const candidate = mainMatch?.[1] ?? articleMatch?.[1];
  if (candidate && stripTags(candidate).length >= 200) {
    return candidate.replace(/<(nav|footer)\b[^>]*>[\s\S]*?<\/\1>/gi, " ");
  }
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(strippedHtml);
  const body = bodyMatch?.[1] ?? strippedHtml;
  const withoutChrome = body.replace(/<(nav|footer|aside|header)\b[^>]*>[\s\S]*?<\/\1>/gi, " ");
  return stripTags(withoutChrome).length >= 200 ? withoutChrome : body;
}

/** Extracts title, meta description, readable Markdown, outgoing links, and SPA shell heuristic from HTML. */
export function extractHtml(html: string, baseUrl: string): ExtractedHtml {
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = titleMatch?.[1] ? decodeHtmlEntities(titleMatch[1]).replace(/\s+/g, " ").trim() : "";
  const description = extractMeta(html, "description") || extractMeta(html, "og:description");

  const stripped = stripNonContent(html);
  const region = selectContentRegion(stripped);
  const markdown = htmlFragmentToMarkdown(region, baseUrl);
  const links = extractLinks(html, baseUrl, 40);

  const plainLen = markdown.replace(/\[[^\]]+\]\([^)]+\)/g, "").trim().length;
  const jsShell =
    html.length > 1500 &&
    plainLen < 250 &&
    /<script\b|id=["'](?:root|app|__next|__nuxt)["']|enable javascript|requires javascript/i.test(html);

  return { title, description, markdown, links, jsShell };
}
