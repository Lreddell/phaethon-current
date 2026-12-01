import { ArrowRight02Icon, GithubIcon } from "@hugeicons/core-free-icons";
import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/icon";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { trackSiteEvent } from "../analytics.ts";
import { AppWindow } from "../app-window.tsx";
import { DownloadButton } from "../download-button.tsx";
import { formatVersion, size, when } from "../format.ts";
import { REPO_URL, type BuildState, type Platform, type Snapshot } from "../github.ts";
import { Container, type Live } from "../layout.tsx";
import { mountShader } from "../shader.ts";
import { Chapters, WorksWith } from "./chapters.tsx";

export function HomePage({ snap, platform, now, loading }: Live) {
  return (
    <>
      <Hero snap={snap} platform={platform} loading={loading} />
      <WorksWith />
      <Chapters />
      <Facts />
      <Onward snap={snap} now={now} />
    </>
  );
}

/** The headline and download over the shader, which fades into the page behind the app's window. */
function Hero({ snap, platform, loading }: { snap: Snapshot; platform: Platform; loading: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [live, setLive] = useState(false);
  useEffect(() => mountShader(host.current!, canvas.current!, { palette: "hero", darkPalette: "hero-dark", seed: 3, onLive: setLive }), []);
  const files = snap.release?.installers.filter((i) => i.platform === platform) ?? [];
  const first = files[0];
  return (
    <section aria-labelledby="hero-title" className="relative isolate overflow-hidden pt-14">
      <div ref={host} data-stage aria-hidden className="absolute inset-x-0 top-0 -z-10 h-[78%] [mask-image:linear-gradient(to_bottom,#000_50%,transparent)] sm:h-[72%]">
        <div className="hero-art absolute inset-0" />
        <canvas ref={canvas} className={cn("absolute inset-0 size-full opacity-0 transition-opacity duration-700", live && "opacity-100")} />
      </div>
      <Container className="flex flex-col items-center pt-16 text-center sm:pt-28">
        <h1 id="hero-title" className="max-w-4xl text-balance font-medium text-[clamp(2.5rem,1.3rem+4vw,4.5rem)] text-foreground leading-[1.02] tracking-[-0.04em]">
          The AI you choose, in a workspace you own.
        </h1>
        <p className="mt-6 max-w-2xl text-pretty text-[1.0625rem] text-foreground/85 leading-relaxed sm:text-[1.1875rem]">
          Phaethon is a free app for your computer that puts your AI in one place. Use Claude, GPT or a model that runs on your own machine, and give each part of your life its own space, saved as files you keep.
        </p>
        <div className="mt-9 flex flex-wrap items-center justify-center gap-3">
          <DownloadButton snap={snap} platform={platform} source="home-hero" path="/" />
          <a
            href={REPO_URL}
            onClick={() => trackSiteEvent("outbound_click", { path: "/", platform, target: "github-repo" })}
            className={buttonVariants({ size: "xl", variant: "outline", shape: "pill" })}
          >
            <Icon icon={GithubIcon} />
            View source
          </a>
        </div>
        <p className="mt-4 h-4 text-foreground/80 text-xs tabular-nums" aria-busy={loading && !first}>
          {first && snap.release ? (
            <>
              {formatVersion(snap.release.version)} · {platform === "linux" ? first.kind : first.label} · {size(first.size)}
            </>
          ) : loading ? (
            <span className="inline-block h-3 w-44 rounded-full bg-foreground/15 motion-safe:animate-pulse" aria-label="Loading latest release" />
          ) : null}
        </p>
      </Container>
      <Container className="mt-14 pb-16 sm:mt-20 sm:pb-24">
        <AppWindow />
      </Container>
    </section>
  );
}

const facts = [
  { title: "Open source", body: "The code is public under the MIT license, so anyone can read what it does, change it or build it themselves." },
  { title: "Keys stay with you", body: "An API key is the code a provider gives you to use its AI. Phaethon keeps yours in your computer’s password store, never in your files." },
  { title: "Accessible", body: "Everything works from the keyboard and with a screen reader, the software that reads the screen aloud. Motion stops when you turn it off." },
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

/** How the latest automated checks on the code went, as the end of a sentence. */
const checksSay: Record<BuildState, string> = { passing: "passes its automated checks", failing: "is failing its automated checks", running: "is being checked now" };

/** Where to go from here: every download, and where the project stands. */
function Onward({ snap, now }: { snap: Snapshot; now?: number }) {
  const { release, build, commit } = snap;
  const cards = [
    {
      href: "/download",
      title: "Download",
      body: release ? `Version ${release.version} for macOS, Windows and Linux, or build it from source.` : "For macOS, Windows and Linux, or build it from source.",
      cta: "All downloads",
    },
    {
      href: "/status",
      title: "Status",
      body: `Pre-alpha: early and changing fast.${build ? ` The latest code ${checksSay[build.state]}` : ""}${build && commit ? `, and the last change was ${now ? "" : "on "}${when(commit.at, now)}.` : build ? "." : ""}`,
      cta: "Status and roadmap",
    },
  ];
  return (
    <section aria-label="More" className="pb-16 sm:pb-24">
      <Container className="grid gap-4 md:grid-cols-2">
        {cards.map((c) => (
          <Card key={c.href} variant="interactive" render={<a href={c.href} />} className="group gap-2 p-6 sm:p-8">
            <h2 className="type-title">{c.title}</h2>
            <p className="text-pretty text-[0.9375rem] text-muted-foreground">{c.body}</p>
            <span className="mt-4 inline-flex items-center gap-1.5 font-medium text-foreground text-sm">
              {c.cta}
              <Icon icon={ArrowRight02Icon} className="size-4 transition-transform group-hover:translate-x-0.5" />
            </span>
          </Card>
        ))}
      </Container>
    </section>
  );
}
