import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { INTERACTIVE_FRAME_PATH } from "#shared/interactive";
import { useTheme } from "@/app/theme";
import { RowError } from "@/components/errors";
import { Skeleton } from "@/components/ui/skeleton";
import {
  CHANNEL,
  clampStage,
  DEFAULT_HEIGHT,
  fragmentTitle,
  MAX_HEIGHT,
  MAX_HEIGHT_EXPANDED,
  parseFrameMessage,
  STAGE_HEIGHT,
  THEME_KEYS,
  themeColor,
  type FrameTheme,
  type HostMessage,
  type Layout,
  type ThemeKey,
} from "@/features/interactive/protocol";
import { cn } from "@/lib/utils";
import { CodeBlock } from "./CodeBlock";

/**
 * An ```interactive fence: an HTML fragment a model wrote, run live in a
 * frame with three.js and the `viz` helpers (src/shared/interactive.ts).
 *
 * The frame is sandboxed to scripts alone, so it has an opaque origin: no
 * storage, no cookies, no core connection, no app API, and a policy of its
 * own that forbids every request. All it can do is post messages, and each
 * one is checked here: it must come from this frame's window and be one of
 * four known shapes, its height is clamped, and its text is shown as text.
 */

/** The app's tokens, under the names a figure uses for them. */
const TOKENS: Record<ThemeKey, string> = {
  bg: "--background",
  surface: "--card",
  fg: "--foreground",
  muted: "--muted-foreground",
  subtle: "--subtle-foreground",
  border: "--border",
  "border-strong": "--border-strong",
  input: "--input",
  accent: "--primary",
  "accent-fg": "--primary-foreground",
  hover: "--accent",
  code: "--code",
  error: "--error",
  success: "--success",
  warning: "--warning",
};

function readTheme(): FrameTheme {
  const root = document.documentElement;
  const style = getComputedStyle(root);
  const colors: FrameTheme["colors"] = {};
  for (const key of THEME_KEYS) {
    const value = themeColor(style.getPropertyValue(TOKENS[key]));
    if (value) colors[key] = value;
  }
  const fontSize = Number.parseFloat(style.fontSize);
  return { dark: root.classList.contains("dark"), colors, ...(Number.isFinite(fontSize) ? { fontSize } : {}) };
}

const themeListeners = new Set<() => void>();
let watchingTheme = false;

/** Calls `fn` when the app's colours may have changed: the theme class, the interface scale, the system's contrast. */
function onThemeChange(fn: () => void): () => void {
  if (!watchingTheme) {
    watchingTheme = true;
    const changed = () => themeListeners.forEach((listener) => listener());
    new MutationObserver(changed).observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style"] });
    for (const query of ["(forced-colors: active)", "(prefers-contrast: more)", "(prefers-color-scheme: dark)"]) window.matchMedia(query).addEventListener("change", changed);
  }
  themeListeners.add(fn);
  return () => void themeListeners.delete(fn);
}

/** Heights figures settled at, by source: a conversation opened again holds their place at once. */
const heights = new Map<string, number>();

const TOOL = "rounded-md px-1.5 py-0.5 text-muted-foreground text-xs transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export function InteractiveBlock({ code, streaming }: { code: string; streaming: boolean }) {
  const dark = useTheme((s) => s.dark);
  const [showSource, setShowSource] = useState(false);
  const [expanded, setExpanded] = useState(false);
  /** Counts restarts: each is a fresh frame, so nothing of the last run is left. */
  const [run, setRun] = useState(0);
  const [fatal, setFatal] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [rendered, setRendered] = useState(false);
  const [height, setHeight] = useState(() => heights.get(code) ?? DEFAULT_HEIGHT);
  /** A figure far down a long conversation isn't loaded until it is nearly in view. */
  const [near, setNear] = useState(false);
  const box = useRef<HTMLElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const title = useMemo(() => fragmentTitle(code) || "Interactive figure", [code]);
  const src = useMemo(() => new URL(INTERACTIVE_FRAME_PATH, document.baseURI).href, []);
  const maxHeight = expanded ? MAX_HEIGHT_EXPANDED : MAX_HEIGHT;
  const layout = useMemo<Layout>(() => ({ stage: expanded ? clampStage(window.innerHeight * 0.72) : STAGE_HEIGHT, scroll: height >= maxHeight }), [expanded, height, maxHeight]);
  // What the message handler reads without being set up again for each change.
  const live = useRef({ code, layout, maxHeight, showSource });
  live.current = { code, layout, maxHeight, showSource };

  const send = (message: HostMessage) => frame.current?.contentWindow?.postMessage(message, "*");

  const restart = () => {
    setFatal(null);
    setNotice(null);
    setRendered(false);
    setRun((n) => n + 1);
  };

  // New source (it only changes while a reply is still arriving) is a new figure.
  const first = useRef(code);
  useEffect(() => {
    if (first.current === code) return;
    first.current = code;
    restart();
  }, [code]);

  useEffect(() => {
    const el = box.current;
    if (!el || near) return;
    if (typeof IntersectionObserver !== "function") {
      setNear(true);
      return;
    }
    const observer = new IntersectionObserver((entries) => entries.some((entry) => entry.isIntersecting) && setNear(true), { rootMargin: "800px 0px" });
    observer.observe(el);
    return () => observer.disconnect();
  }, [near, streaming, fatal]);

  // Before the frame can have loaded: its first message must not be missed.
  useLayoutEffect(() => {
    if (streaming || !near || fatal) return;
    const onMessage = (event: MessageEvent) => {
      const target = frame.current?.contentWindow;
      if (!target || event.source !== target) return;
      const message = parseFrameMessage(event.data, live.current.maxHeight);
      if (!message) return;
      if (message.type === "ready") {
        target.postMessage({ channel: CHANNEL, type: "render", source: live.current.code, theme: readTheme(), layout: live.current.layout } satisfies HostMessage, "*");
      } else if (message.type === "rendered") {
        setRendered(true);
      } else if (message.type === "height") {
        // Hidden behind its source, the frame measures nothing worth keeping.
        if (live.current.showSource) return;
        if (heights.size > 200) heights.clear();
        heights.set(live.current.code, message.height);
        setHeight(message.height);
      } else if (message.fatal) {
        setFatal(message.message);
      } else {
        setNotice(message.message);
      }
    };
    window.addEventListener("message", onMessage);
    const stop = onThemeChange(() => send({ channel: CHANNEL, type: "theme", theme: readTheme() }));
    return () => {
      window.removeEventListener("message", onMessage);
      stop();
    };
  }, [streaming, near, fatal, run]);

  useEffect(() => {
    if (rendered) send({ channel: CHANNEL, type: "layout", layout });
  }, [layout, rendered]);

  if (streaming) return <Skeleton data-pending="" className="my-3 h-40 w-full rounded-lg" />;
  if (fatal) {
    return (
      <div className="my-3 flex flex-col gap-1.5" data-interactive="failed">
        <Problem title="Couldn’t run this figure" detail={fatal} onRetry={restart} />
        <CodeBlock code={code} lang="html" />
      </div>
    );
  }
  return (
    <figure ref={box} className="group/interactive relative my-3 flex flex-col gap-1.5" data-interactive={rendered ? "ready" : "loading"}>
      {/* One toolbar in both views, so the button that was pressed keeps the focus. */}
      <div
        className={cn(
          "flex items-center justify-end gap-0.5",
          !showSource &&
            "absolute top-1.5 right-1.5 z-10 rounded-md bg-background/85 opacity-0 backdrop-blur-sm transition-opacity focus-within:opacity-100 group-hover/interactive:opacity-100 forced-colors:opacity-100",
        )}
      >
        <button type="button" className={TOOL} onClick={() => setShowSource((on) => !on)}>
          {showSource ? "Figure" : "Source"}
        </button>
        {showSource ? null : (
          <>
            <button type="button" className={TOOL} onClick={restart}>
              Restart
            </button>
            <button type="button" className={TOOL} aria-expanded={expanded} onClick={() => setExpanded((on) => !on)}>
              {expanded ? "Collapse" : "Expand"}
            </button>
          </>
        )}
      </div>
      {showSource ? <CodeBlock code={code} lang="html" /> : null}
      <div className={cn("relative w-full", showSource && "hidden")} style={{ height }}>
        {rendered ? null : <Skeleton data-pending="" className="absolute inset-0 rounded-lg" />}
        {near ? (
          <iframe
            key={run}
            ref={frame}
            src={src}
            title={title}
            // Scripts and nothing else: no same-origin, popups, forms, top navigation, modals or downloads.
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            allow=""
            className={cn("block h-full w-full border-0 bg-transparent", rendered ? "opacity-100" : "opacity-0")}
            // The frame is see-through only while its colour scheme matches the element's.
            style={{ colorScheme: dark ? "dark" : "light" }}
          />
        ) : null}
      </div>
      {notice ? <Problem title="Something in this figure failed" detail={notice} /> : null}
    </figure>
  );
}

/** What went wrong, in full: the message says how to fix the call, and it is what gets pasted back to the model. */
function Problem({ title, detail, onRetry }: { title: string; detail: string; onRetry?: () => void }) {
  return (
    <div className="flex flex-col gap-0.5" role="group" aria-label={title}>
      <RowError message={title} onRetry={onRetry} />
      <p className="select-text whitespace-pre-wrap break-words pl-5.5 text-muted-foreground text-xs">{detail}</p>
    </div>
  );
}
