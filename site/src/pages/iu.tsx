import { ArrowDown02Icon, ArrowRight02Icon, Tick02Icon } from "@hugeicons/core-free-icons";
import { useEffect, useRef, useState } from "react";
import { BrandMark } from "@/components/brand-mark";
import { Icon } from "@/components/icon";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { trackSiteEvent } from "../analytics.ts";
import { AppWindow } from "../app-window.tsx";
import { DownloadButton } from "../download-button.tsx";
import { formatVersion, size } from "../format.ts";
import type { Platform, Snapshot } from "../github.ts";
import { CanvasLogo, ChatGptLogo, IuEmblem, IuTrident } from "../iu-logos.tsx";
import { Container, type Live } from "../layout.tsx";
import { mountShader } from "../shader.ts";

export function IuPage({ snap, platform, loading }: Live) {
  return (
    <>
      <Hero snap={snap} platform={platform} loading={loading} />
      <IuLogoStrip />
      <Chapters />
      <QuickSetup snap={snap} platform={platform} />
      <Facts />
    </>
  );
}

/** IU Crimson shader fading behind the real app window — same rhythm as the home hero. */
function Hero({ snap, platform, loading }: { snap: Snapshot; platform: Platform; loading: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [live, setLive] = useState(false);
  useEffect(() => mountShader(host.current!, canvas.current!, { palette: "iu", darkPalette: "iu-dark", seed: 5, onLive: setLive }), []);
  const files = snap.release?.installers.filter((i) => i.platform === platform) ?? [];
  const first = files[0];
  return (
    <section aria-labelledby="iu-hero-title" className="relative isolate overflow-hidden pt-14">
      <div ref={host} data-stage aria-hidden className="absolute inset-x-0 top-0 -z-10 h-[78%] [mask-image:linear-gradient(to_bottom,#000_50%,transparent)] sm:h-[72%]">
        <div className="hero-art-iu absolute inset-0" />
        <canvas ref={canvas} className={cn("absolute inset-0 size-full opacity-0 transition-opacity duration-700", live && "opacity-100")} />
      </div>
      <Container className="flex flex-col items-center pt-14 text-center sm:pt-24">
        <div className="inline-flex items-center gap-2.5 rounded-full border border-foreground/10 bg-background/75 px-3.5 py-1.5 text-foreground text-sm backdrop-blur-md">
          <IuEmblem className="h-5 w-auto" />
          <span className="font-medium">Indiana University</span>
          <span aria-hidden className="text-foreground/45">×</span>
          <BrandMark className="size-4 text-primary" />
        </div>
        <h1 id="iu-hero-title" className="mt-6 max-w-4xl text-balance font-medium text-[clamp(2.5rem,1.3rem+4vw,4.5rem)] text-foreground leading-[1.02] tracking-[-0.04em]">
          Your IU classes and free campus AI, in one app.
        </h1>
        <p className="mt-5 max-w-xl text-pretty text-[1.0625rem] text-foreground/85 leading-relaxed sm:text-[1.1875rem]">
          Connect IU Canvas, REALLMS and ChatGPT Edu in two minutes for practically unlimited free AI grounded in your actual coursework.
        </p>
        <div className="mt-9 flex flex-wrap items-center justify-center gap-3">
          <DownloadButton snap={snap} platform={platform} source="iu-hero" path="/iu" />
          <a
            href="#setup"
            onClick={() => trackSiteEvent("cta_click", { path: "/iu", platform, target: "iu-3-step-setup" })}
            className={buttonVariants({ size: "xl", variant: "outline", shape: "pill" })}
          >
            3-step setup
            <Icon icon={ArrowDown02Icon} />
          </a>
        </div>
        <p className="mt-4 h-4 text-foreground/80 text-xs tabular-nums" aria-busy={loading && !first}>
          {first && snap.release ? (
            <>
              {formatVersion(snap.release.version)} · {platform === "linux" ? first.kind : first.label} · {size(first.size)} · Free
            </>
          ) : loading ? (
            <span className="inline-block h-3 w-44 rounded-full bg-foreground/15 motion-safe:animate-pulse" aria-label="Loading latest release" />
          ) : (
            "Free and open source · macOS, Windows and Linux"
          )}
        </p>
      </Container>
      <Container className="mt-14 pb-16 sm:mt-20 sm:pb-24">
        <AppWindow />
      </Container>
    </section>
  );
}

/** Real brand marks for the IU stack, mirroring the home page's WorksWith strip. */
function IuLogoStrip() {
  const items = [
    { name: "IU Canvas", logo: <CanvasLogo className="size-6" /> },
    { name: "IU REALLMS", logo: <IuEmblem className="h-6 w-auto" /> },
    { name: "ChatGPT Edu", logo: <ChatGptLogo className="size-5.5" /> },
    { name: "IU Login", logo: <IuTrident className="h-5.5 w-auto" /> },
  ];
  return (
    <section aria-labelledby="iu-works-title" className="pb-20 sm:pb-28">
      <Container className="flex flex-col items-center gap-6 text-center">
        <h2 id="iu-works-title" data-reveal="" className="text-muted-foreground text-sm">
          Works with the tools IU already gives you
        </h2>
        <ul className="flex flex-wrap items-center justify-center gap-x-10 gap-y-4">
          {items.map((item, i) => (
            <li key={item.name} data-reveal="" style={{ ["--i" as string]: i }} className="flex items-center gap-2.5 font-medium text-[1rem] text-foreground/85">
              {item.logo}
              {item.name}
            </li>
          ))}
        </ul>
      </Container>
    </section>
  );
}

function Toggle({ on }: { on: boolean }) {
  return (
    <span aria-hidden className={cn("inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors", on ? "bg-primary justify-end" : "bg-muted justify-start")}>
      <span className="size-4 rounded-full bg-white shadow-xs" />
    </span>
  );
}

/** Visual card for IU Canvas + saved IU login + automatic background sync. */
function CanvasVisual() {
  return (
    <Card className="overflow-hidden p-5 shadow-xs sm:p-6" aria-label="IU Canvas connected with auto-sync and saved IU login enabled">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border bg-well">
            <CanvasLogo className="size-6" />
          </span>
          <div>
            <p className="font-medium text-foreground text-sm">Indiana University</p>
            <p className="font-mono text-muted-foreground text-xs">iu.instructure.com</p>
          </div>
        </div>
        <Badge variant="success" size="lg">
          <Icon icon={Tick02Icon} className="size-3" />
          Signed in
        </Badge>
      </div>

      <div className="mt-4 flex flex-wrap gap-1.5">
        {["CSCI-C241", "MATH-M301", "INFO-I210", "Syllabi & slides", "Grades"].map((tag) => (
          <span key={tag} className="rounded-full border bg-well px-2.5 py-1 text-foreground/80 text-xs">
            {tag}
          </span>
        ))}
      </div>

      <div className="mt-5 divide-y rounded-xl border bg-well/60">
        <div className="flex items-center justify-between gap-3 px-3.5 py-3">
          <div className="flex items-center gap-2.5">
            <IuTrident className="h-4.5 w-auto" />
            <div>
              <p className="font-medium text-foreground text-xs">Saved IU login</p>
              <p className="text-muted-foreground text-[11px]">Stored only in your computer’s keychain</p>
            </div>
          </div>
          <Toggle on />
        </div>
        <div className="flex items-center justify-between gap-3 px-3.5 py-3">
          <div>
            <p className="font-medium text-foreground text-xs">Auto-sync Canvas</p>
            <p className="text-muted-foreground text-[11px]">Refreshes in the background when Duo isn’t needed</p>
          </div>
          <Toggle on />
        </div>
      </div>
    </Card>
  );
}

/** Visual card for IU REALLMS + IU ChatGPT Edu + automatic fallback. */
function AiStackVisual() {
  return (
    <Card className="overflow-hidden p-5 shadow-xs sm:p-6" aria-label="IU REALLMS and IU ChatGPT Edu connected with automatic fallback">
      <div className="divide-y rounded-xl border bg-background">
        <div className="flex items-center justify-between gap-3 p-3.5">
          <div className="flex items-center gap-3">
            <IuEmblem className="h-8 w-auto" />
            <div>
              <p className="font-medium text-foreground text-sm">IU REALLMS</p>
              <p className="text-muted-foreground text-xs">Free campus models · IU sign-in</p>
            </div>
          </div>
          <Badge variant="success" size="lg">Signed in</Badge>
        </div>
        <div className="flex items-center justify-between gap-3 p-3.5">
          <div className="flex items-center gap-3">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border bg-well">
              <ChatGptLogo className="size-5" />
            </span>
            <div>
              <p className="font-medium text-foreground text-sm">ChatGPT Edu</p>
              <p className="text-muted-foreground text-xs">Included with your @iu.edu account</p>
            </div>
          </div>
          <Badge variant="success" size="lg">Connected</Badge>
        </div>
      </div>

      <div className="mt-4 flex items-center justify-between gap-3 rounded-xl border bg-well/60 px-3.5 py-3">
        <div>
          <p className="font-medium text-foreground text-xs">Automatic fallback</p>
          <p className="text-muted-foreground text-[11px]">Switches seamlessly between REALLMS and ChatGPT</p>
        </div>
        <Toggle on />
      </div>
    </Card>
  );
}

/** Two alternating chapters matching the home page's exact editorial rhythm. */
function Chapters() {
  return (
    <div className="flex flex-col gap-24 pb-24 sm:gap-32 sm:pb-32">
      <section aria-labelledby="iu-canvas-title">
        <Container className="grid items-center gap-x-14 gap-y-10 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
          <div className="max-w-lg">
            <p data-reveal="" className="font-medium text-[#990000] text-sm dark:text-[#e64646]">
              IU Canvas
            </p>
            <h2 id="iu-canvas-title" data-reveal="" style={{ ["--i" as string]: 1 }} className="mt-3 text-balance font-medium text-[clamp(1.75rem,1.3rem+1.2vw,2.25rem)] text-foreground leading-[1.1] tracking-[-0.03em]">
              Every class, kept fresh automatically.
              <span className="text-muted-foreground"> Syllabi, slides, PDFs and grades.</span>
            </h2>
            <p data-reveal="" style={{ ["--i" as string]: 2 }} className="mt-4 text-pretty text-[1.0625rem] text-muted-foreground leading-relaxed">
              Sign in once with IU Login to pull your courses into your School space. Save your IU login in your keychain and turn on auto-sync so Canvas stays up to date whenever Duo isn’t needed.
            </p>
          </div>
          <div data-reveal="" style={{ ["--i" as string]: 1 }}>
            <CanvasVisual />
          </div>
        </Container>
      </section>

      <section aria-labelledby="iu-ai-title">
        <Container className="grid items-center gap-x-14 gap-y-10 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
          <div className="max-w-lg lg:order-last">
            <p data-reveal="" className="font-medium text-[#990000] text-sm dark:text-[#e64646]">
              REALLMS + ChatGPT Edu
            </p>
            <h2 id="iu-ai-title" data-reveal="" style={{ ["--i" as string]: 1 }} className="mt-3 text-balance font-medium text-[clamp(1.75rem,1.3rem+1.2vw,2.25rem)] text-foreground leading-[1.1] tracking-[-0.03em]">
              Practically unlimited free AI.
              <span className="text-muted-foreground"> No API keys or billing.</span>
            </h2>
            <p data-reveal="" style={{ ["--i" as string]: 2 }} className="mt-4 text-pretty text-[1.0625rem] text-muted-foreground leading-relaxed">
              Sign in directly to IU REALLMS with your IU account, and connect IU’s ChatGPT Edu plan beside it. Automatic fallback switches between them so you never stall mid-assignment.
            </p>
          </div>
          <div data-reveal="" style={{ ["--i" as string]: 1 }}>
            <AiStackVisual />
          </div>
        </Container>
      </section>
    </div>
  );
}

/** Ultra-scannable 3-step install funnel — zero essays, straight to download. */
function QuickSetup({ snap, platform }: { snap: Snapshot; platform: Platform }) {
  const steps = [
    {
      num: "1",
      title: "Connect IU Canvas",
      logo: <CanvasLogo className="size-6" />,
      where: (
        <>
          Open <b>Courses → Connect site</b> and pick <b>Indiana University</b>.
        </>
      ),
    },
    {
      num: "2",
      title: "Sign in to REALLMS",
      logo: <IuEmblem className="h-6 w-auto" />,
      where: (
        <>
          Open <b>Settings → AI & Models → IU REALLMS</b> and click <b>Sign in with IU</b>.
        </>
      ),
    },
    {
      num: "3",
      title: "Connect ChatGPT Edu",
      logo: <ChatGptLogo className="size-6" />,
      where: (
        <>
          Open <b>Settings → AI & Models → ChatGPT</b> and click <b>Install and connect</b>.
        </>
      ),
    },
  ];

  return (
    <section id="setup" aria-labelledby="iu-setup-title" className="scroll-mt-20 pb-20 sm:pb-28">
      <Container>
        <div className="mx-auto max-w-2xl text-center">
          <p data-reveal="" className="font-medium text-[#990000] text-sm dark:text-[#e64646]">
            Two-minute setup
          </p>
          <h2 id="iu-setup-title" data-reveal="" style={{ ["--i" as string]: 1 }} className="mt-3 text-balance font-medium text-[clamp(1.75rem,1.3rem+1.2vw,2.25rem)] text-foreground leading-[1.1] tracking-[-0.03em]">
            Install once. Three clicks to connect.
          </h2>
        </div>

        <ol className="mt-10 grid gap-4 md:grid-cols-3">
          {steps.map((s, i) => (
            <li key={s.num} data-reveal="" style={{ ["--i" as string]: i }}>
              <Card className="h-full gap-4 p-6">
                <div className="flex items-center justify-between">
                  <span className="flex size-10 items-center justify-center rounded-xl border bg-well">{s.logo}</span>
                  <span className="font-mono text-muted-foreground text-xs">0{s.num}</span>
                </div>
                <div>
                  <h3 className="font-medium text-base text-foreground">{s.title}</h3>
                  <p className="mt-1.5 text-pretty text-muted-foreground text-sm leading-relaxed [&_b]:font-medium [&_b]:text-foreground">{s.where}</p>
                </div>
              </Card>
            </li>
          ))}
        </ol>

        <div data-reveal="" className="mt-10 flex flex-wrap items-center justify-center gap-3">
          <DownloadButton snap={snap} platform={platform} source="iu-setup" path="/iu" />
          <a
            href="/download"
            onClick={() => trackSiteEvent("cta_click", { path: "/iu", platform, target: "iu-all-platforms" })}
            className={buttonVariants({ size: "xl", variant: "ghost", shape: "pill" })}
          >
            All platforms
            <Icon icon={ArrowRight02Icon} />
          </a>
        </div>
      </Container>
    </section>
  );
}

const facts = [
  { title: "Free for IU students", body: "Phaethon is free and MIT open source, powered by the REALLMS and ChatGPT Edu access IU already pays for." },
  { title: "Stays on your computer", body: "Your notes and Canvas files live in a local folder; optional saved IU login stays in your OS keychain." },
  { title: "Built for exams", body: "Practice quizzes grounded strictly in your course files, step-by-step tutoring, KaTeX math and scanned PDF OCR." },
];

function Facts() {
  return (
    <Container className="pb-16 sm:pb-24">
      <h2 className="sr-only">Also</h2>
      <div className="grid gap-x-10 gap-y-8 sm:grid-cols-3">
        {facts.map((f, i) => (
          <div key={f.title} data-reveal="" style={{ ["--i" as string]: i }} className="border-t pt-5">
            <h3 className="font-medium text-[0.9375rem] text-foreground">{f.title}</h3>
            <p className="mt-1.5 text-pretty text-[0.9375rem] text-muted-foreground leading-relaxed">{f.body}</p>
          </div>
        ))}
      </div>
    </Container>
  );
}
