/**
 * Math in replies: remark-math finds $…$ and $$…$$, rehype-katex draws it.
 * Models write \(…\) and \[…\] too, and dollars that mean money; this turns
 * the text into what remark-math reads as the writer meant, never touching
 * code. Pure, so it is unit-tested.
 */

const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/**
 * Applies `fn` to the prose of `text`: everything outside fenced blocks and
 * inline code spans. Fence lines and code are kept exactly.
 */
export function mapProse(text: string, fn: (prose: string) => string): string {
  const out: string[] = [];
  let fence: string | null = null;
  let prose: string[] = [];
  const flush = () => {
    if (prose.length) out.push(mapInline(prose.join("\n"), fn));
    prose = [];
  };
  for (const line of text.split("\n")) {
    const open = FENCE.exec(line);
    if (fence) {
      out.push(line);
      if (open && line.trim().startsWith(fence) && line.trim().replace(/[`~]/g, "") === "") fence = null;
      continue;
    }
    if (open) {
      flush();
      fence = open[1];
      out.push(line);
      continue;
    }
    prose.push(line);
  }
  flush();
  return out.join("\n");
}

function mapInline(text: string, fn: (prose: string) => string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const tick = text.indexOf("`", i);
    const end = tick < 0 ? text.length : tick;
    out += fn(text.slice(i, end));
    if (tick < 0) break;
    const run = /^`+/.exec(text.slice(tick))![0];
    const close = text.indexOf(run, tick + run.length);
    if (close < 0) {
      out += text.slice(tick);
      break;
    }
    out += text.slice(tick, close + run.length);
    i = close + run.length;
  }
  return out;
}

/** \(…\) → $…$ and \[…\] → $$…$$ (display, on lines of its own). */
export function normalizeMathDelimiters(prose: string): string {
  return prose
    .replace(/\\\[([\s\S]+?)\\\]/g, (_, inner: string) => `\n$$\n${inner.trim()}\n$$\n`)
    .replace(/\\\(([\s\S]+?)\\\)/g, (_, inner: string) => `$${inner.trim()}$`);
}

/**
 * A dollar that starts an amount of money ($5, $10.50, $3,000, $2k) is
 * escaped, so "$5 and $10" stays text. `$2x$` and `$2$` stay math.
 */
export function escapeCurrencyDollars(prose: string): string {
  return prose.replace(/(^|[^\\$])\$(?=\d[\d,]*(?:\.\d+)?(?:[kKmMbB]\b)?(?:\s|$|[.,;:!?)\]—–-]))/g, (match: string, prefix: string, offset: number) => {
    const start = offset + prefix.length;
    // A complete formula such as "$17 + 23 = 40$" takes precedence over money.
    // Stop at the next unescaped dollar: in "$5 and $10", it starts another price.
    for (let i = start + 1; i < prose.length; i++) {
      if (prose[i] === "\\") { i++; continue; }
      if (prose[i] !== "$") continue;
      if (!/\s/.test(prose[i - 1]!) && !/[\p{L}\p{N}_]/u.test(prose[i + 1] ?? "")) return match;
      break;
    }
    return `${prefix}\\$`;
  });
}

/** Where an unescaped `$$` is in `line`, from `from`; -1 when there is none. */
function fenceAt(line: string, from = 0): number {
  for (let i = line.indexOf("$$", from); i !== -1; i = line.indexOf("$$", i + 2)) if (i === 0 || line[i - 1] !== "\\") return i;
  return -1;
}

/**
 * Display math gets its `$$` on lines of their own, the only form remark-math
 * reads as a block. A line that is only `$$…$$` would be inline math in a
 * paragraph; a block written `$$\begin{pmatrix}…` over several lines and
 * closed `…\end{pmatrix}$$` was never closed at all, so everything after it
 * (pictures, the next question) was drawn as one red formula error.
 */
function displayLines(prose: string): string {
  const out: string[] = [];
  let indent: string | null = null;
  for (const line of prose.split("\n")) {
    if (indent === null) {
      const one = /^(\s{0,3})\$\$(?!\$)(.+?)(?<!\\)\$\$\s*$/.exec(line);
      if (one && !one[2].includes("$$")) {
        out.push(`${one[1]}$$`, `${one[1]}${one[2].trim()}`, `${one[1]}$$`);
        continue;
      }
      const open = /^(\s{0,3})\$\$(?!\$)(.*)$/.exec(line);
      if (open && fenceAt(open[2]) === -1) {
        indent = open[1];
        out.push(`${indent}$$`);
        if (open[2].trim()) out.push(`${indent}${open[2].trim()}`);
        continue;
      }
      out.push(line);
      continue;
    }
    const close = fenceAt(line);
    if (close === -1) {
      out.push(line);
      continue;
    }
    const before = line.slice(0, close);
    const after = line.slice(close + 2);
    if (before.trim()) out.push(before.trimEnd());
    out.push(`${indent}$$`);
    if (after.trim()) out.push(after.trim());
    indent = null;
  }
  return out.join("\n");
}

/**
 * The text ready for remark-math. A `$$` block left open is held back while
 * the reply is still `streaming` (nothing half-drawn flashes); once the
 * reply is done it shows as written.
 */
export function prepareMath(text: string, streaming = false): string {
  if (!text.includes("$") && !text.includes("\\(") && !text.includes("\\[")) return text;
  const t = mapProse(text, (p) => displayLines(escapeCurrencyDollars(normalizeMathDelimiters(p))));
  let inFence: string | null = null;
  let open = -1;
  let offset = 0;
  for (const line of t.split("\n")) {
    const f = FENCE.exec(line);
    if (f) {
      if (!inFence) inFence = f[1][0];
      else if (f[1][0] === inFence) inFence = null;
    } else if (!inFence) {
      const bare = line.replace(/`[^`]*`/g, (m) => " ".repeat(m.length));
      for (let i = bare.indexOf("$$"); i !== -1; i = bare.indexOf("$$", i + 2)) {
        if (i > 0 && bare[i - 1] === "\\") continue;
        open = open === -1 ? offset + i : -1;
      }
    }
    offset += line.length + 1;
  }
  if (open === -1) return t;
  return streaming ? t.slice(0, open).trimEnd() : `${t.slice(0, open)}\\$\\$${t.slice(open + 2)}`;
}
