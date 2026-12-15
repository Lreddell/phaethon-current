/**
 * Copying math from a reply. KaTeX draws each formula twice (MathML for screen
 * readers, HTML for the eye), so a plain copy pastes both: "M = B − λ I . M=B−λI".
 * Here each formula becomes its TeX source in `$…$` (`$$…$$` on its own line
 * when it is displayed), and the rest keeps its line breaks.
 */

const TEX = 'annotation[encoding="application/x-tex"]';

function katexOf(node: Node): Element | null {
  const el = node instanceof Element ? node : node.parentElement;
  const k = el?.closest(".katex") ?? null;
  return k?.parentElement?.classList.contains("katex-display") ? k.parentElement : k;
}

/** Swaps every formula under `root` for its TeX source, in place. */
export function mathToTex(root: ParentNode): void {
  for (const k of [...root.querySelectorAll(".katex")]) {
    const tex = k.querySelector(TEX)?.textContent?.trim();
    if (tex === undefined) continue;
    const display = k.parentElement?.classList.contains("katex-display") ?? false;
    k.replaceWith(document.createTextNode(display ? `$$${tex}$$` : `$${tex}$`));
  }
}

/** The text of `nodes` as it reads on screen (paragraphs, lists), with formulas as TeX. */
export function textWithTex(nodes: Node): string {
  const box = document.createElement("div");
  // innerText needs a laid-out element: off screen, never shown or announced.
  box.setAttribute("aria-hidden", "true");
  box.style.cssText = "position:fixed;left:-100000px;top:0;width:60rem;white-space:normal;pointer-events:none";
  box.append(nodes);
  mathToTex(box);
  document.body.append(box);
  try {
    return box.innerText.replace(/\n{3,}/g, "\n\n").trim();
  } finally {
    box.remove();
  }
}

/** The reply's words as shown, for its Copy item. */
export function elementTextWithTex(el: HTMLElement): string {
  const frag = document.createDocumentFragment();
  frag.append(...el.cloneNode(true).childNodes);
  return textWithTex(frag);
}

let installed = false;

/** A selection with math in it copies as text with TeX (the HTML copy is left as it is). */
export function installMathCopy(): void {
  if (installed || typeof document === "undefined") return;
  installed = true;
  document.addEventListener("copy", (e) => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount || !e.clipboardData) return;
    const range = sel.getRangeAt(0).cloneRange();
    // A selection that starts or ends inside a formula takes the whole formula.
    const start = katexOf(range.startContainer);
    if (start) range.setStartBefore(start);
    const end = katexOf(range.endContainer);
    if (end) range.setEndAfter(end);
    const frag = range.cloneContents();
    if (!frag.querySelector(".katex-mathml")) return;
    const html = document.createElement("div");
    html.append(frag.cloneNode(true));
    e.clipboardData.setData("text/html", html.innerHTML);
    e.clipboardData.setData("text/plain", textWithTex(frag));
    e.preventDefault();
  });
}
