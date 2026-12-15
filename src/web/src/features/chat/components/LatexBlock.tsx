import type { PDFDocumentProxy } from "pdfjs-dist";
import { useEffect, useRef, useState } from "react";
import { ClampedText } from "@/components/errors";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { toast } from "@/components/toast";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { errorText, invoke } from "@/lib/core";
import { openPdf, renderPage } from "@/lib/pdf";
import { cn } from "@/lib/utils";
import { CodeBlock, CopyButton } from "./CodeBlock";

type Outcome =
  | { status: "ok"; id: string; engine: string; warnings?: string[] }
  | { status: "failed"; message: string; line: number | null; log: string }
  | { status: "noEngine"; message: string }
  | { status: "unavailable"; message: string };

/**
 * What this window has already compiled and drawn, so a conversation opened
 * again shows its documents at once and at their size, instead of a skeleton
 * that grows (and moves the conversation) when the PDF arrives.
 */
const outcomes = new Map<string, Outcome>();
const heights = new Map<string, number>();
const remember = <V,>(map: Map<string, V>, key: string, value: V) => {
  if (map.size > 100) map.clear();
  map.set(key, value);
};

/** The tallest a figure is drawn: the whole picture fits in the block, with nothing hidden below a scroll. */
const FIGURE_MAX_HEIGHT = 480;

function PdfPages({ id, figure }: { id: string; figure: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const pages = doc?.numPages ?? 0;

  useEffect(() => {
    let live = true;
    let opened: PDFDocumentProxy | null = null;
    setDoc(null);
    setError(null);
    void (async () => {
      try {
        const bytes = await invoke<ArrayBuffer>("latex_pdf", { id });
        const loaded = await openPdf(bytes);
        if (!live) {
          void loaded.loadingTask.destroy().catch(() => {});
          return;
        }
        opened = loaded;
        setDoc(loaded);
      } catch (e) {
        // Gone from the core's cache: compile it again next time instead of remembering this id.
        for (const [k, o] of outcomes) if (o.status === "ok" && o.id === id) outcomes.delete(k);
        if (live) setError(errorText(e));
      }
    })();
    return () => {
      live = false;
      void opened?.loadingTask.destroy().catch(() => {});
    };
  }, [id]);

  useEffect(() => {
    if (!doc || !box.current) return;
    let live = true;
    void (async () => {
      try {
        if (!box.current) return;
        const width = Math.min(box.current.clientWidth - 2, 720);
        const canvases = [...box.current.querySelectorAll("canvas")];
        const count = Math.min(doc.numPages, canvases.length);
        for (let i = 0; i < count; i++) {
          if (!live) return;
          await renderPage(doc, i + 1, canvases[i]!, width, figure ? FIGURE_MAX_HEIGHT : undefined);
        }
        if (live && box.current) remember(heights, id, box.current.offsetHeight);
      } catch (e) {
        if (live) setError(errorText(e));
      }
    })();
    return () => {
      live = false;
    };
  }, [doc, id, figure]);

  if (error) return <p className="p-3 text-muted-foreground text-xs">Couldn’t show the PDF: {error}</p>;
  return (
    <div ref={box} className="flex max-h-128 flex-col items-center gap-2 overflow-auto bg-muted/40 p-3" style={{ minHeight: heights.get(id) }}>
      {Array.from({ length: Math.max(1, Math.min(pages, 12)) }, (_, i) => (
        <canvas key={i} className={cn("rounded-sm bg-white", pages === 0 && "h-40 w-full animate-skeleton")} />
      ))}
      {pages > 12 ? <p className="text-muted-foreground text-xs">First 12 of {pages} pages. Save it to see the rest.</p> : null}
    </div>
  );
}

/** A LaTeX document compiled on this computer and shown as its PDF, with its source one tab away. */
export function LatexBlock({ source, space, streaming }: { source: string; space: string; streaming: boolean }) {
  const figure = !/\\documentclass/.test(source);
  const key = `${figure}\n${source}`;
  const [outcome, setOutcome] = useState<Outcome | null>(() => (streaming ? null : (outcomes.get(key) ?? null)));
  const [tab, setTab] = useState<"pdf" | "source">("pdf");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (streaming) return;
    const hit = outcomes.get(key);
    if (hit) return setOutcome(hit);
    let live = true;
    setOutcome(null);
    invoke<Outcome>("latex_compile", { source, figure }).then(
      (o) => {
        if (o.status !== "unavailable") remember(outcomes, key, o);
        if (live) setOutcome(o);
      },
      (e) => live && setOutcome({ status: "unavailable", message: errorText(e) }),
    );
    return () => {
      live = false;
    };
  }, [key, source, figure, streaming]);

  if (streaming) return <CodeBlock code={source} lang="latex" />;
  const save = async () => {
    setSaving(true);
    try {
      const title = /\\title\{([^}]{1,80})\}/.exec(source)?.[1] ?? "document";
      const saved = await invoke<{ tex: string; pdf: string | null; note: string | null }>("latex_save", { space, source, title, figure });
      toast.success("Saved to the space", saved.pdf ?? saved.tex);
    } catch (e) {
      toast.error("Couldn’t save the document", errorText(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="md-code my-3">
      <div className="flex h-8 items-center gap-1 border-b px-2">
        <div className="flex items-center gap-0.5 rounded-md bg-muted p-0.5">
          {(["pdf", "source"] as const).map((t) => (
            <button key={t} type="button" onClick={() => setTab(t)} className={cn("h-5 rounded-sm px-1.5 font-medium text-xs", tab === t ? "bg-background text-foreground dark:bg-white/10" : "text-muted-foreground hover:text-foreground")}>
              {t === "pdf" ? "PDF" : "LaTeX"}
            </button>
          ))}
        </div>
        <span className="ml-1.5 min-w-0 flex-1 truncate text-muted-foreground text-xs">
          {outcome === null ? (
            <span className="inline-flex items-center gap-1.5">
              <Spinner size="xs" /> Compiling…
            </span>
          ) : outcome.status === "ok" ? (
            `Compiled with ${outcome.engine}`
          ) : null}
        </span>
        <CopyButton text={source} className="size-6" label="Copy LaTeX" />
        <button type="button" onClick={() => void save()} disabled={saving} className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-muted-foreground text-xs hover:bg-accent hover:text-foreground disabled:opacity-60">
          {saving ? <Spinner size="xs" /> : <Icon icon={icons.download} className="size-3.5" />}
          Save
        </button>
      </div>
      {tab === "source" ? (
        <pre className="md-code-body"><code>{source}</code></pre>
      ) : outcome === null ? (
        <div className="p-3">
          <Skeleton data-pending="" className="h-48 w-full rounded-md" />
        </div>
      ) : outcome.status === "ok" ? (
        <PdfPages id={outcome.id} figure={figure} />
      ) : (
        <div className="flex flex-col gap-2 p-3">
          <div className="flex items-start gap-2 text-sm">
            <Icon icon={icons.fileMissing} className="mt-0.5 size-4 text-warning" />
            <div className="min-w-0 flex-1">
              <p className="font-medium">{outcome.status === "failed" ? `Didn’t compile${outcome.line ? ` (line ${outcome.line})` : ""}` : outcome.status === "noEngine" ? "No TeX on this computer" : "Can’t compile here"}</p>
              <ClampedText className="text-muted-foreground text-xs" text={outcome.message} />
            </div>
          </div>
          {outcome.status === "failed" && outcome.log ? (
            <details className="text-xs">
              <summary className="cursor-pointer text-muted-foreground hover:text-foreground">TeX log</summary>
              <pre className="mt-1.5 max-h-48 overflow-auto rounded-md bg-muted p-2 font-mono text-2xs">{outcome.log}</pre>
            </details>
          ) : null}
        </div>
      )}
    </div>
  );
}
