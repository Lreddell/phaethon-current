import openai from "@/assets/providers/openai.svg";
import {
  ArrowDown01Icon,
  ArrowDown02Icon,
  ArrowLeft02Icon,
  ArrowReloadHorizontalIcon,
  ArrowRight02Icon,
  Cards01Icon,
  CheckmarkCircle02Icon,
  Folder01Icon,
  FolderOpenIcon,
  Idea01Icon,
  Key01Icon,
  Login01Icon,
  MortarboardIcon,
  Pdf01Icon,
  ServerStack01Icon,
  Settings01Icon,
  ShieldUserIcon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "@/components/icon";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { DownloadButton } from "../download-button.tsx";
import { formatVersion, size } from "../format.ts";
import type { Platform, Snapshot } from "../github.ts";
import { Container, type Live } from "../layout.tsx";
import { mountShader } from "../shader.ts";

export function IuPage({ snap, platform, loading }: Live) {
  return (
    <>
      <Hero snap={snap} platform={platform} loading={loading} />
      <Connections />
      <SetupWalkthrough />
      <Coursework />
      <Questions />
      <ClosingCta snap={snap} platform={platform} />
    </>
  );
}

/** Headline, student pitch and download over the hero shader, matching the home page. */
function Hero({ snap, platform, loading }: { snap: Snapshot; platform: Platform; loading: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [live, setLive] = useState(false);
  useEffect(() => mountShader(host.current!, canvas.current!, { palette: "hero", darkPalette: "hero-dark", seed: 7, onLive: setLive }), []);
  const files = snap.release?.installers.filter((i) => i.platform === platform) ?? [];
  const first = files[0];
  return (
    <section aria-labelledby="iu-hero-title" className="relative isolate overflow-hidden pt-14">
      <div ref={host} data-stage aria-hidden className="absolute inset-x-0 top-0 -z-10 h-full [mask-image:linear-gradient(to_bottom,#000_55%,transparent)]">
        <div className="hero-art absolute inset-0" />
        <canvas ref={canvas} className={cn("absolute inset-0 size-full opacity-0 transition-opacity duration-700", live && "opacity-100")} />
      </div>
      <Container className="flex flex-col items-center pt-14 pb-20 text-center sm:pt-24 sm:pb-28">
        <Badge variant="outline" size="lg" className="rounded-full bg-background/75 px-3 text-foreground backdrop-blur-sm">
          <Icon icon={MortarboardIcon} className="size-3.5 text-info-foreground" />
          For Indiana University students
        </Badge>
        <h1 id="iu-hero-title" className="mt-6 max-w-4xl text-balance font-medium text-[clamp(2.35rem,1.3rem+3.6vw,4.15rem)] text-foreground leading-[1.03] tracking-[-0.04em]">
          Your IU coursework, Canvas and free campus AI in one workspace.
        </h1>
        <p className="mt-6 max-w-2xl text-pretty text-[1.0625rem] text-foreground/85 leading-relaxed sm:text-[1.1875rem]">
          Indiana University already pays for ChatGPT Edu and runs REALLMS on campus. Phaethon connects both to your IU Canvas classes on your own computer for practically unlimited free study usage.
        </p>
        <div className="mt-9 flex flex-wrap items-center justify-center gap-3">
          <DownloadButton snap={snap} platform={platform} />
          <a href="#setup" className={buttonVariants({ size: "xl", variant: "outline", shape: "pill" })}>
            Walk through setup
            <Icon icon={ArrowDown02Icon} />
          </a>
        </div>
        <p className="mt-4 min-h-4 text-foreground/80 text-xs tabular-nums" aria-busy={loading && !first}>
          {first && snap.release ? (
            <>
              {formatVersion(snap.release.version)} · {platform === "linux" ? first.kind : first.label} · {size(first.size)} · Free and open source
            </>
          ) : loading ? (
            <span className="inline-block h-3 w-52 rounded-full bg-foreground/15 motion-safe:animate-pulse" aria-label="Loading latest release" />
          ) : (
            "Free and open source · macOS, Windows and Linux"
          )}
        </p>
      </Container>
    </section>
  );
}

type ConnectionItem = {
  id: string;
  name: string;
  host: string;
  note: string;
  icon: ReactNode;
  body: ReactNode;
};

const CONNECTIONS: ConnectionItem[] = [
  {
    id: "canvas",
    name: "IU Canvas",
    host: "iu.instructure.com",
    note: "Saved locally in your vault",
    icon: <Icon icon={MortarboardIcon} className="size-4 text-foreground" />,
    body: (
      <>
        Pulls syllabi, lecture slides, PDFs, assignments and grades into your dedicated <b>school</b> space — a separate room in the app stored as ordinary folders in your <b>vault</b> (the folder on your computer that holds everything). Optional background auto-sync refreshes classes whenever Duo isn’t needed.
      </>
    ),
  },
  {
    id: "reallms",
    name: "IU REALLMS",
    host: "reallms.rescloud.iu.edu",
    note: "Free · Hosted in the IU Data Center",
    icon: <Icon icon={ServerStack01Icon} className="size-4 text-foreground" />,
    body: (
      <>
        IU’s free on-campus Research and Academic LLM Services, hosted by UITS Research Technologies with open models like Gemma, Qwen and Llama. Sign in with IU inside Phaethon — no API keys or billing — for everyday reading, flashcards and practice quizzes.
      </>
    ),
  },
  {
    id: "chatgpt",
    name: "IU ChatGPT Edu",
    host: "ChatGPT plan",
    note: "Included with your @iu.edu account",
    icon: <img src={openai} alt="" width={16} height={16} className="size-4 dark:invert" />,
    body: (
      <>
        Connect your IU ChatGPT subscription through <b>Settings › AI & Models › ChatGPT</b> for deeper reasoning and coding. Turn on <b>Automatic fallback</b> so Phaethon hands off smoothly between REALLMS and ChatGPT if one is busy or hits a limit.
      </>
    ),
  },
];

function Connections() {
  return (
    <section id="stack" aria-labelledby="stack-title" className="scroll-mt-20 pb-20 sm:pb-28">
      <Container>
        <div className="max-w-2xl">
          <p data-reveal="" className="font-medium text-info-foreground text-sm">
            Practically unlimited free usage
          </p>
          <h2 id="stack-title" data-reveal="" style={{ ["--i" as string]: 1 }} className="mt-3 text-balance font-medium text-[clamp(1.75rem,1.3rem+1.2vw,2.25rem)] text-foreground leading-[1.1] tracking-[-0.03em]">
            Three IU tools you already have.
            <span className="text-muted-foreground"> Connected in one desktop app.</span>
          </h2>
          <p data-reveal="" style={{ ["--i" as string]: 2 }} className="mt-4 text-pretty text-[1.0625rem] text-muted-foreground leading-relaxed">
            No extra AI subscriptions, no API keys to buy and no dragging lecture PDFs into browser tabs before every question.
          </p>
        </div>

        <div className="mt-10 grid grid-cols-1 gap-4 md:grid-cols-3">
          {CONNECTIONS.map((c, i) => (
            <Card key={c.id} data-reveal="" style={{ ["--i" as string]: i }} className="gap-4 p-6">
              <div className="flex items-start justify-between gap-3">
                <span className="grid size-9 shrink-0 place-items-center rounded-lg border bg-well">{c.icon}</span>
                <span className="rounded-md bg-well px-2 py-1 font-mono text-muted-foreground text-xs">{c.host}</span>
              </div>
              <div className="flex flex-col gap-2">
                <h3 className="type-title">{c.name}</h3>
                <p className="text-pretty text-[0.9375rem] text-muted-foreground leading-relaxed [&_b]:font-medium [&_b]:text-foreground">{c.body}</p>
              </div>
              <p className="mt-auto border-t pt-3 text-muted-foreground text-xs">{c.note}</p>
            </Card>
          ))}
        </div>

        <Card variant="well" data-reveal="" style={{ ["--i" as string]: 3 }} className="mt-4 gap-4 p-5 sm:flex-row sm:items-center sm:justify-between sm:gap-6 sm:p-6">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Badge variant="outline" size="lg">
              IU Canvas files
            </Badge>
            <Icon icon={ArrowRight02Icon} className="size-3.5 text-muted-foreground" />
            <Badge variant="info" size="lg">
              IU REALLMS
            </Badge>
            <Icon icon={ArrowReloadHorizontalIcon} className="size-3.5 text-muted-foreground" />
            <Badge variant="outline" size="lg">
              IU ChatGPT Edu
            </Badge>
          </div>
          <p className="max-w-2xl text-pretty text-[0.9375rem] text-muted-foreground leading-relaxed [&_b]:font-medium [&_b]:text-foreground">
            A <b>fallback</b> automatically switches to your second connected AI if the first is busy or reaches a usage limit. Pairing REALLMS with IU ChatGPT Edu gives you virtually unlimited free coursework AI grounded directly in your real class files.
          </p>
        </Card>
      </Container>
    </section>
  );
}

type SetupStep = {
  id: string;
  number: string;
  title: string;
  crumb: string;
  summary: string;
  body: ReactNode;
};

const SETUP_STEPS: SetupStep[] = [
  {
    id: "space",
    number: "01",
    title: "Open your School space",
    crumb: "Spaces › school",
    summary: "Keep classes in their own local folder.",
    body: (
      <>
        Download Phaethon and open the built-in <b>school</b> space. It keeps your classes, chats and notes apart from personal or work files, saved as plain folders in your local vault.
      </>
    ),
  },
  {
    id: "canvas",
    number: "02",
    title: "Connect IU Canvas",
    crumb: "Courses › Connect site",
    summary: "Import syllabi, slides, PDFs and grades.",
    body: (
      <>
        Open <b>Courses</b>, choose <b>Connect site</b> and pick <b>Indiana University</b> (<code className="rounded bg-well px-1 py-0.5 font-mono text-foreground text-xs">iu.instructure.com</code>). Sign in with IU Login and check “Remember me” in Duo. Optionally save your IU login in your computer’s <b>keychain</b> (its built-in password store) and turn on <b>Sync Canvas automatically</b>.
      </>
    ),
  },
  {
    id: "reallms",
    number: "03",
    title: "Sign in to IU REALLMS",
    crumb: "Settings › AI & Models › IU REALLMS",
    summary: "Use IU’s free on-campus models with no API key.",
    body: (
      <>
        Open <b>Settings › AI & Models › IU REALLMS</b> and click <b>Sign in with IU</b>. Sign in with the same IU account — usually instant right after Canvas — and pick a default model. No API keys or DevTools copy-paste; tokens last 7 days and refresh in one click.
      </>
    ),
  },
  {
    id: "chatgpt",
    number: "04",
    title: "Connect IU’s ChatGPT subscription",
    crumb: "Settings › AI & Models › ChatGPT",
    summary: "Add ChatGPT Edu and keep Automatic fallback on.",
    body: (
      <>
        Open <b>Settings › AI & Models › ChatGPT</b>, stay on the <b>ChatGPT plan</b> tab and click <b>Install and connect</b>. Sign in with your <code className="rounded bg-well px-1 py-0.5 font-mono text-foreground text-xs">@iu.edu</code> account and leave <b>Automatic fallback</b> on so REALLMS and ChatGPT cover for each other.
      </>
    ),
  },
];

function SetupWalkthrough() {
  const [active, setActive] = useState(0);
  const current = SETUP_STEPS[active]!;

  return (
    <section id="setup" aria-labelledby="setup-title" className="scroll-mt-20 pb-20 sm:pb-28">
      <Container>
        <div className="max-w-2xl">
          <p data-reveal="" className="font-medium text-info-foreground text-sm">
            Step-by-step setup
          </p>
          <h2 id="setup-title" data-reveal="" style={{ ["--i" as string]: 1 }} className="mt-3 text-balance font-medium text-[clamp(1.75rem,1.3rem+1.2vw,2.25rem)] text-foreground leading-[1.1] tracking-[-0.03em]">
            Four steps from download to studying.
            <span className="text-muted-foreground"> Everything stays inside the app.</span>
          </h2>
          <p data-reveal="" style={{ ["--i" as string]: 2 }} className="mt-4 text-pretty text-[1.0625rem] text-muted-foreground leading-relaxed">
            Pick any step below to preview the exact screen and buttons you will see inside Phaethon.
          </p>
        </div>

        <div className="mt-10 grid gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] lg:items-start">
          <ol aria-label="IU setup steps" className="flex flex-col gap-3">
            {SETUP_STEPS.map((step, index) => {
              const selected = index === active;
              return (
                <li key={step.id}>
                  <button
                    type="button"
                    onClick={() => setActive(index)}
                    aria-current={selected ? "step" : undefined}
                    className={cn(
                      "group flex w-full flex-col gap-2 rounded-card border p-5 text-left outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring",
                      selected ? "border-border-strong bg-card" : "border-border/80 bg-well/60 hover:border-border-strong hover:bg-card/80",
                    )}
                  >
                    <div className="flex items-center gap-3">
                      <span
                        className={cn(
                          "type-live inline-flex size-7 shrink-0 items-center justify-center rounded-full font-medium text-xs transition-colors",
                          selected ? "bg-ink text-ink-foreground" : "border bg-background text-muted-foreground group-hover:text-foreground",
                        )}
                      >
                        {step.number}
                      </span>
                      <span className="font-medium text-base text-foreground">{step.title}</span>
                      {selected ? (
                        <Badge variant="info" size="sm" className="ml-auto">
                          Viewing
                        </Badge>
                      ) : null}
                    </div>
                    <p className="pl-10 text-pretty text-[0.9375rem] text-muted-foreground leading-relaxed [&_b]:font-medium [&_b]:text-foreground">{step.body}</p>
                  </button>
                </li>
              );
            })}
          </ol>

          <Card className="lg:sticky lg:top-20" aria-live="polite">
            <div className="flex items-center justify-between gap-3 border-b bg-well px-5 py-3">
              <div className="flex min-w-0 items-center gap-2 text-muted-foreground text-xs">
                <Icon icon={active === 0 ? FolderOpenIcon : active === 1 ? MortarboardIcon : Settings01Icon} className="size-3.5 shrink-0 text-foreground" />
                <span className="truncate font-medium text-foreground">{current.crumb}</span>
              </div>
              <span className="type-live shrink-0 text-muted-foreground text-xs">Step {active + 1} of 4</span>
            </div>

            <div className="p-5 sm:p-6">
              {active === 0 ? <PreviewSpace /> : active === 1 ? <PreviewCanvas /> : active === 2 ? <PreviewReallms /> : <PreviewChatGpt />}
            </div>

            <div className="flex items-center justify-between gap-3 border-t bg-well px-5 py-3">
              <p className="truncate text-muted-foreground text-xs">{current.summary}</p>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => setActive((i) => Math.max(0, i - 1))}
                  disabled={active === 0}
                  className={buttonVariants({ variant: "outline", size: "sm", shape: "pill" })}
                >
                  <Icon icon={ArrowLeft02Icon} />
                  Previous
                </button>
                <button
                  type="button"
                  onClick={() => setActive((i) => Math.min(SETUP_STEPS.length - 1, i + 1))}
                  disabled={active === SETUP_STEPS.length - 1}
                  className={buttonVariants({ variant: "default", size: "sm", shape: "pill" })}
                >
                  Next
                  <Icon icon={ArrowRight02Icon} />
                </button>
              </div>
            </div>
          </Card>
        </div>
      </Container>
    </section>
  );
}

function PreviewSpace() {
  const spaces = [
    { name: "school", detail: "Classes, notes and Canvas files", active: true, hue: "254" },
    { name: "personal", detail: "Private notes and projects", active: false, hue: "152" },
    { name: "work", detail: "Internships and job search", active: false, hue: "44" },
  ];
  const folders = ["CSCI-C241 · Discrete Structures", "MATH-M301 · Linear Algebra", "INFO-I210 · Information Infrastructure"];
  return (
    <div className="flex flex-col gap-5">
      <div>
        <p className="type-label">Spaces in your vault</p>
        <div className="mt-2.5 flex flex-col gap-2">
          {spaces.map((s) => (
            <div key={s.name} className={cn("flex items-center gap-3 rounded-xl border px-3.5 py-2.5", s.active ? "border-border-strong bg-accent/70" : "bg-background")}>
              <span aria-hidden className="space-dot size-2.5 shrink-0 rounded-full" style={{ ["--hue" as string]: s.hue }} />
              <div className="min-w-0 flex-1">
                <p className="font-medium text-foreground text-sm">{s.name}</p>
                <p className="truncate text-muted-foreground text-xs">{s.detail}</p>
              </div>
              {s.active ? (
                <Badge variant="info" size="default">
                  Active
                </Badge>
              ) : null}
            </div>
          ))}
        </div>
      </div>

      <div className="rounded-xl border bg-well p-4">
        <div className="flex items-center gap-2 font-mono text-muted-foreground text-xs">
          <Icon icon={FolderOpenIcon} className="size-3.5 text-foreground" />
          <span>~/Phaethon/school/</span>
        </div>
        <ul className="mt-3 flex flex-col gap-2 text-sm">
          {folders.map((folder) => (
            <li key={folder} className="flex items-center gap-2.5 text-foreground">
              <Icon icon={Folder01Icon} className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">{folder}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function PreviewCanvas() {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-background p-4">
        <div className="flex items-center gap-3">
          <span className="grid size-9 place-items-center rounded-lg border bg-well">
            <Icon icon={MortarboardIcon} className="size-4 text-foreground" />
          </span>
          <div>
            <p className="font-medium text-foreground text-sm">Indiana University</p>
            <p className="font-mono text-muted-foreground text-xs">iu.instructure.com</p>
          </div>
        </div>
        <Badge variant="success" size="default">
          <Icon icon={Tick02Icon} className="size-3" />
          Signed in with IU
        </Badge>
      </div>

      <div className="rounded-xl border bg-well p-4">
        <p className="type-label">Imported into school</p>
        <div className="mt-2.5 flex flex-wrap gap-2">
          {["Syllabi", "Lecture slides", "Course PDFs", "Assignments", "Grades"].map((item) => (
            <Badge key={item} variant="outline" size="default">
              {item}
            </Badge>
          ))}
        </div>
      </div>

      <div className="flex flex-col divide-y rounded-xl border bg-background">
        <SettingToggleRow
          icon={<Icon icon={Key01Icon} className="size-4 text-muted-foreground" />}
          label="Save IU login in keychain"
          detail="Optional · stored only in your computer’s OS keychain"
          on
        />
        <SettingToggleRow
          icon={<Icon icon={ArrowReloadHorizontalIcon} className="size-4 text-muted-foreground" />}
          label="Sync Canvas automatically"
          detail="Refreshes classes in the background while Duo is remembered"
          on
        />
      </div>
    </div>
  );
}

function PreviewReallms() {
  const models = [
    { name: "Gemma", detail: "Fast everyday reading and flashcards", selected: true },
    { name: "Qwen", detail: "Strong at math, code and structured notes", selected: false },
    { name: "Llama", detail: "General study and practice quizzes", selected: false },
  ];
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-background p-4">
        <div className="flex items-center gap-3">
          <span className="grid size-9 place-items-center rounded-lg border bg-well">
            <Icon icon={ServerStack01Icon} className="size-4 text-foreground" />
          </span>
          <div>
            <p className="font-medium text-foreground text-sm">IU REALLMS</p>
            <p className="font-mono text-muted-foreground text-xs">reallms.rescloud.iu.edu</p>
          </div>
        </div>
        <span className={cn(buttonVariants({ variant: "default", size: "sm", shape: "pill" }), "pointer-events-none")}>
          <Icon icon={Login01Icon} />
          Sign in with IU
        </span>
      </div>

      <div className="flex items-center justify-between gap-3 rounded-xl border bg-well px-4 py-3 text-xs">
        <span className="inline-flex items-center gap-2 font-medium text-success-foreground">
          <Icon icon={CheckmarkCircle02Icon} className="size-4" />
          Connected with your IU account
        </span>
        <span className="text-muted-foreground">7-day session · 1-click refresh</span>
      </div>

      <div>
        <p className="type-label">Default campus model</p>
        <div className="mt-2.5 flex flex-col gap-2">
          {models.map((m) => (
            <div key={m.name} className={cn("flex items-center gap-3 rounded-xl border px-3.5 py-2.5", m.selected ? "border-border-strong bg-accent/70" : "bg-background")}>
              <div className="min-w-0 flex-1">
                <p className="font-medium text-foreground text-sm">{m.name}</p>
                <p className="text-muted-foreground text-xs">{m.detail}</p>
              </div>
              {m.selected ? <Icon icon={Tick02Icon} className="size-4 shrink-0 text-primary" /> : null}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function PreviewChatGpt() {
  return (
    <div className="flex flex-col gap-4">
      <div className="inline-flex w-fit rounded-lg border bg-well p-1 text-xs">
        <span className="rounded-md bg-background px-3 py-1 font-medium text-foreground shadow-xs">ChatGPT plan</span>
        <span className="px-3 py-1 text-muted-foreground">API key</span>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-background p-4">
        <div className="flex items-center gap-3">
          <span className="grid size-9 place-items-center rounded-lg border bg-well">
            <img src={openai} alt="" width={16} height={16} className="size-4 dark:invert" />
          </span>
          <div>
            <p className="font-medium text-foreground text-sm">IU ChatGPT Edu</p>
            <p className="text-muted-foreground text-xs">Sign in with your @iu.edu account</p>
          </div>
        </div>
        <span className={cn(buttonVariants({ variant: "default", size: "sm", shape: "pill" }), "pointer-events-none")}>Install and connect</span>
      </div>

      <div className="flex flex-col divide-y rounded-xl border bg-background">
        <SettingToggleRow
          icon={<Icon icon={ArrowReloadHorizontalIcon} className="size-4 text-primary" />}
          label="Automatic fallback"
          detail="Hands off smoothly between IU REALLMS and ChatGPT if one is busy or hits a limit"
          on
        />
        <div className="flex flex-wrap items-center gap-2 bg-well px-4 py-3 text-muted-foreground text-xs">
          <span className="font-medium text-foreground">Fallback order:</span>
          <span>IU REALLMS</span>
          <Icon icon={ArrowRight02Icon} className="size-3.5" />
          <span>ChatGPT (IU Edu)</span>
        </div>
      </div>
    </div>
  );
}

function SettingToggleRow({ icon, label, detail, on }: { icon: ReactNode; label: string; detail: string; on: boolean }) {
  return (
    <div className="flex items-center gap-3 px-4 py-3">
      <span className="shrink-0">{icon}</span>
      <div className="min-w-0 flex-1">
        <p className="font-medium text-foreground text-sm">{label}</p>
        <p className="text-pretty text-muted-foreground text-xs">{detail}</p>
      </div>
      <span aria-hidden className={cn("inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors", on ? "justify-end bg-primary" : "justify-start bg-muted")}>
        <span className="size-4 rounded-full bg-primary-foreground shadow-xs" />
      </span>
    </div>
  );
}

const COURSEWORK_CARDS = [
  {
    title: "Exam-scoped practice quizzes and flashcards",
    icon: Cards01Icon,
    body: "Generated strictly from cited files in your imported Canvas modules, so review sessions never pull in topics your professor hasn’t covered yet.",
  },
  {
    title: "Step-by-step tutor mode",
    icon: Idea01Icon,
    body: "Works through problem sets and proofs with predict, teach and check cycles instead of dumping a final answer you still have to piece together.",
  },
  {
    title: "Math, diagrams and scanned PDFs",
    icon: Pdf01Icon,
    body: "Renders KaTeX math inline, compiles LaTeX and TikZ diagrams and runs local OCR on scanned lecture handouts so imaged sheets become searchable.",
  },
  {
    title: "Your files and IU login stay local",
    icon: ShieldUserIcon,
    body: "Everything is plain files in your vault folder on your computer. Optional saved IU login lives only in your OS keychain and is only filled on IU Login.",
  },
];

function Coursework() {
  return (
    <section id="coursework" aria-labelledby="coursework-title" className="scroll-mt-20 pb-20 sm:pb-28">
      <Container>
        <div className="max-w-2xl">
          <p data-reveal="" className="font-medium text-info-foreground text-sm">
            Built for real coursework
          </p>
          <h2 id="coursework-title" data-reveal="" style={{ ["--i" as string]: 1 }} className="mt-3 text-balance font-medium text-[clamp(1.75rem,1.3rem+1.2vw,2.25rem)] text-foreground leading-[1.1] tracking-[-0.03em]">
            Study from your actual classes.
            <span className="text-muted-foreground"> Not generic guesses from the web.</span>
          </h2>
        </div>

        <div className="mt-10 grid gap-4 sm:grid-cols-2">
          {COURSEWORK_CARDS.map((item, i) => (
            <Card key={item.title} data-reveal="" style={{ ["--i" as string]: i }} className="gap-3 p-6">
              <span className="grid size-9 place-items-center rounded-lg border bg-well">
                <Icon icon={item.icon} className="size-4 text-foreground" />
              </span>
              <h3 className="type-title">{item.title}</h3>
              <p className="text-pretty text-[0.9375rem] text-muted-foreground leading-relaxed">{item.body}</p>
            </Card>
          ))}
        </div>
      </Container>
    </section>
  );
}

const FAQS = [
  {
    question: "Does Phaethon cost anything?",
    answer:
      "No. Phaethon is free and open source under the MIT license. Connecting IU Canvas, IU REALLMS and your IU ChatGPT Edu subscription adds no extra cost.",
  },
  {
    question: "Why connect both IU REALLMS and IU ChatGPT Edu?",
    answer:
      "IU REALLMS runs free open models in the IU Data Center, which makes it great for everyday reading, summaries, flashcards and practice quizzes without burning limits. IU ChatGPT Edu handles harder reasoning and coding. With Automatic fallback enabled, Phaethon moves cleanly between them if one is busy or hits a limit.",
  },
  {
    question: "Is saving my IU login safe?",
    answer:
      "Saving your IU login is optional. If you turn it on, Phaethon stores it only in your computer’s OS keychain — never in plain text or inside your vault folder — and only fills it on IU’s official login page.",
  },
  {
    question: "How does automatic Canvas syncing work with Duo?",
    answer:
      "Check “Remember me” in Duo the first time you sign in to IU Canvas. While that Duo session stays active, optional background syncing refreshes your classes, assignments and new files automatically. When IU eventually asks for Duo again, Phaethon waits quietly until you approve the prompt.",
  },
];

function Questions() {
  return (
    <section id="faq" aria-labelledby="faq-title" className="scroll-mt-20 pb-20 sm:pb-28">
      <Container className="max-w-4xl">
        <div>
          <p data-reveal="" className="font-medium text-info-foreground text-sm">
            Common questions
          </p>
          <h2 id="faq-title" data-reveal="" style={{ ["--i" as string]: 1 }} className="mt-3 text-balance font-medium text-[clamp(1.75rem,1.3rem+1.2vw,2.25rem)] text-foreground leading-[1.1] tracking-[-0.03em]">
            Answers before you install.
          </h2>
        </div>

        <Card data-reveal="" style={{ ["--i" as string]: 2 }} className="mt-8 divide-y">
          {FAQS.map((item, index) => (
            <details key={item.question} open={index === 0} className="group">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-5 py-4 font-medium text-[0.9375rem] text-foreground outline-none transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:px-6 [&::-webkit-details-marker]:hidden">
                <span>{item.question}</span>
                <Icon icon={ArrowDown01Icon} className="size-4 shrink-0 text-muted-foreground transition-transform duration-150 group-open:rotate-180" />
              </summary>
              <p className="px-5 pt-0.5 pb-5 text-pretty text-[0.9375rem] text-muted-foreground leading-relaxed sm:px-6">{item.answer}</p>
            </details>
          ))}
        </Card>
      </Container>
    </section>
  );
}

function ClosingCta({ snap, platform }: { snap: Snapshot; platform: Platform }) {
  return (
    <section aria-labelledby="iu-cta-title" className="pb-20 sm:pb-28">
      <Container>
        <Card variant="well" data-reveal="" className="items-start gap-6 p-7 sm:p-10 lg:flex-row lg:items-center lg:justify-between">
          <div className="max-w-xl">
            <h2 id="iu-cta-title" className="text-balance font-medium text-[clamp(1.5rem,1.2rem+1vw,2rem)] text-foreground leading-[1.12] tracking-[-0.03em]">
              Ready for your IU classes.
            </h2>
            <p className="mt-2.5 text-pretty text-[0.9375rem] text-muted-foreground leading-relaxed [&_b]:font-medium [&_b]:text-foreground">
              Download Phaethon for macOS, Windows or Linux, open your <b>school</b> space and connect Canvas, REALLMS and ChatGPT Edu in a few minutes.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <DownloadButton snap={snap} platform={platform} />
            <a href="/download" className={buttonVariants({ size: "xl", variant: "outline", shape: "pill" })}>
              All downloads
            </a>
            <a href="/" className={buttonVariants({ size: "xl", variant: "ghost", shape: "pill" })}>
              About Phaethon
              <Icon icon={ArrowRight02Icon} />
            </a>
          </div>
        </Card>
      </Container>
    </section>
  );
}
