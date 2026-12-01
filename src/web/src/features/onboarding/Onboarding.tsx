import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { TelemetryIntegrationTarget, TelemetryOnboardingStatus, TelemetryOnboardingStep, TelemetrySchool } from "#shared/telemetry.ts";
import { api, type SpaceView } from "@/app/api";
import { HUES } from "@/app/NewSpaceDialog";
import { useNav } from "@/app/store";
import { ArtCanvas, type ArtPalette } from "@/components/art";
import { cleanMessage, FieldError, RowError } from "@/components/errors";
import { Icon, type IconData } from "@/components/icon";
import { icons } from "@/components/icons";
import { SkeletonRows } from "@/components/skeletons";
import { SpaceAvatar } from "@/components/space-avatar";
import { Truncate } from "@/components/truncate";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ToggleRow } from "@/components/ui/toggle-row";
import type { ProviderId } from "@/features/settings/providers/api";
import { useDelayed } from "@/hooks/use-delayed";
import { cn } from "@/lib/utils";
import { DEFAULT_TELEMETRY_CHOICES, OnboardingPrivacyNotice } from "@/features/telemetry/Privacy";
import { isDevChannel } from "@/lib/platform";
import { AiStep } from "./AiStep";
import { ClassesStep } from "./ClassesStep";
import { StepPreview } from "./Preview";

/**
 * Progress through first-run setup, kept so a reload loses nothing. Never holds
 * a key or password. Spaces come before AI so we know right away whether the
 * person is studying (and whether they're at IU) before offering course sites
 * and AI accounts.
 */
export type OnboardingStep = "welcome" | "spaces" | "classes" | "ai" | "done";

export type Draft = {
  step: OnboardingStep;
  provider: ProviderId;
  name: string;
  edu: boolean;
  hasStudy: boolean;
  school: "iu" | null;
  lmsConnected: string | null;
  autoSync: boolean;
  answer: string | null;
  spaces: string[];
};

const DRAFT = "phaethon.onboarding";
const VALID_STEPS: readonly OnboardingStep[] = ["welcome", "spaces", "classes", "ai", "done"];
const START: Draft = {
  step: "welcome",
  provider: "google",
  name: "",
  edu: true,
  hasStudy: true,
  school: null,
  lmsConnected: null,
  autoSync: false,
  answer: null,
  spaces: [],
};

function readDraft(): Draft {
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT) ?? "null") as Partial<Draft> | null;
    if (!d) return START;
    const step = typeof d.step === "string" && (VALID_STEPS as readonly string[]).includes(d.step) ? (d.step as OnboardingStep) : "welcome";
    return {
      ...START,
      ...d,
      step,
      school: d.school === "iu" ? "iu" : null,
      spaces: Array.isArray(d.spaces) ? d.spaces.filter((x) => typeof x === "string") : [],
    };
  } catch {
    return START;
  }
}

/** Each step's art (docs/UI-REBUILD.md › Art: onboarding cycles sky → dawn → meadow). */
const PALETTE_OF: Record<OnboardingStep, ArtPalette> = {
  welcome: "sky",
  spaces: "meadow",
  classes: "dawn",
  ai: "sky",
  done: "meadow",
};

export function trackOnboardingStep(
  step: TelemetryOnboardingStep,
  status: TelemetryOnboardingStatus,
  school?: TelemetrySchool,
  method?: TelemetryIntegrationTarget,
): void {
  void api
    .telemetryUsage("onboarding_step", {
      step,
      status,
      ...(school ? { school } : {}),
      ...(method ? { method } : {}),
    })
    .catch(() => {});
}

/** First run: welcome, spaces, optional classes + auto-sync, tailored AI, done. */
export function Onboarding({ onDone }: { onDone: () => void }) {
  const [draft, setDraft] = useState<Draft>(readDraft);
  const [telemetrySaved, setTelemetrySaved] = useState(false);
  const seenStepRef = useRef<OnboardingStep | null>(null);
  const welcomeViewedRef = useRef(false);
  const patch = (p: Partial<Draft>) =>
    setDraft((d) => {
      const n = { ...d, ...p };
      try {
        localStorage.setItem(DRAFT, JSON.stringify(n));
      } catch {
        // Progress lasts for this session only.
      }
      return n;
    });

  const ensureTelemetrySaved = async () => {
    if (isDevChannel() || telemetrySaved) return;
    try {
      const current = await api.telemetry();
      if (!current.configured) await api.saveTelemetry(DEFAULT_TELEMETRY_CHOICES);
      setTelemetrySaved(true);
    } catch {
      // If core isn't ready yet, TelemetryGate handles it as a fallback.
    }
  };

  const finish = async () => {
    await ensureTelemetrySaved();
    trackOnboardingStep("done", "completed", draft.school === "iu" ? "iu" : "other");
    try {
      localStorage.removeItem(DRAFT);
    } catch {
      // ignore
    }
    onDone();
  };

  // Esc never leaves setup or clears anything; it only steps out of a field.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (document.querySelector("[data-slot=select-popup],[role=listbox],[data-slot=dialog-popup]")) return;
      (document.activeElement as HTMLElement | null)?.blur?.();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const reduce = useReducedMotion();
  const visibleSteps: OnboardingStep[] = draft.hasStudy ? ["welcome", "spaces", "classes", "ai", "done"] : ["welcome", "spaces", "ai", "done"];
  const step: OnboardingStep = draft.step === "classes" && !draft.hasStudy ? "ai" : draft.step;
  const dotIndex = Math.max(0, visibleSteps.indexOf(step));

  useEffect(() => {
    if (step === "ai") {
      seenStepRef.current = "ai";
      return;
    }
    if (step === "welcome") {
      if (!telemetrySaved) return;
      seenStepRef.current = "welcome";
      if (!welcomeViewedRef.current) {
        welcomeViewedRef.current = true;
        trackOnboardingStep("welcome", "viewed");
      }
      return;
    }
    if (seenStepRef.current === step) return;
    seenStepRef.current = step;
    trackOnboardingStep(step, "viewed", draft.school === "iu" ? "iu" : undefined);
  }, [step, telemetrySaved]);

  return (
    <main className="@container/onboarding relative flex h-full bg-background">
      <div aria-hidden className="app-drag absolute inset-x-0 top-0 h-(--titlebar-height)" />
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-24 shrink-0 items-end justify-center pb-2">
          <span className="font-medium text-base">Phaethon</span>
        </div>
        <div className="page-scroll min-h-0 flex-1">
          <div className="mx-auto flex min-h-full w-full max-w-sm flex-col justify-start px-6 pt-(--onboarding-top) pb-16">
            <Dots index={dotIndex} count={visibleSteps.length} />
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={step}
                initial={reduce ? false : { opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={reduce ? undefined : { opacity: 0, y: -4 }}
                transition={{ duration: 0.18, ease: "easeOut" }}
              >
                {step === "welcome" ? (
                  <Welcome
                    onPrivacySaved={() => {
                      setTelemetrySaved(true);
                      if (!welcomeViewedRef.current) {
                        welcomeViewedRef.current = true;
                        trackOnboardingStep("welcome", "viewed");
                      }
                    }}
                    onNext={async () => {
                      await ensureTelemetrySaved();
                      if (!welcomeViewedRef.current) {
                        welcomeViewedRef.current = true;
                        trackOnboardingStep("welcome", "viewed");
                      }
                      trackOnboardingStep("welcome", "completed");
                      patch({ step: "spaces" });
                    }}
                  />
                ) : null}
                {step === "spaces" ? (
                  <FirstSpace
                    draft={draft}
                    patch={patch}
                    onBack={() => {
                      trackOnboardingStep("spaces", "back");
                      patch({ step: "welcome" });
                    }}
                    onDone={(spaces, hasStudy) => {
                      trackOnboardingStep("spaces", "completed");
                      patch({ spaces, hasStudy, step: hasStudy ? "classes" : "ai" });
                    }}
                  />
                ) : null}
                {step === "classes" ? (
                  <ClassesStep
                    draft={draft}
                    patch={patch}
                    onBack={() => {
                      trackOnboardingStep("classes", "back", draft.school === "iu" ? "iu" : "other");
                      patch({ step: "spaces" });
                    }}
                    onNext={() => patch({ step: "ai" })}
                    Title={Title}
                    Footer={Footer}
                  />
                ) : null}
                {step === "ai" ? (
                  <AiStep
                    draft={draft}
                    patch={patch}
                    onBack={() => {
                      trackOnboardingStep("ai", "back", draft.school === "iu" ? "iu" : "other");
                      patch({ step: draft.hasStudy ? "classes" : "spaces" });
                    }}
                    onNext={() => patch({ step: "done" })}
                    Title={Title}
                    Footer={Footer}
                  />
                ) : null}
                {step === "done" ? (
                  <AllSet
                    draft={draft}
                    onBack={() => {
                      trackOnboardingStep("done", "back", draft.school === "iu" ? "iu" : "other");
                      patch({ step: "ai" });
                    }}
                    onDone={() => void finish()}
                  />
                ) : null}
              </motion.div>
            </AnimatePresence>
          </div>
        </div>
      </div>
      <aside aria-hidden className="hidden w-1/2 shrink-0 border-l @4xl/onboarding:block">
        <div className="relative size-full overflow-hidden">
          <AnimatePresence initial={false}>
            <motion.div key={step} className="absolute inset-0" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.4 }}>
              <ArtCanvas palette={PALETTE_OF[step]} seed={`onboarding-${step}`} animate className="size-full">
                <StepPreview step={step} draft={draft} />
              </ArtCanvas>
            </motion.div>
          </AnimatePresence>
        </div>
      </aside>
    </main>
  );
}

function Dots({ index, count }: { index: number; count: number }) {
  return (
    <div className="mb-8 flex items-center gap-1.5" role="img" aria-label={`Step ${index + 1} of ${count}`}>
      {Array.from({ length: count }, (_, i) => (
        <motion.span
          key={i}
          layout
          transition={{ type: "spring", stiffness: 480, damping: 38 }}
          className={cn("h-1.5 rounded-full", i === index ? "w-6 bg-primary" : i < index ? "w-1.5 bg-primary/40" : "w-1.5 bg-input")}
        />
      ))}
    </div>
  );
}

function Title({ children, sub }: { children: ReactNode; sub?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-col gap-2">
      <h1 className="type-display">{children}</h1>
      {sub ? <p className="text-muted-foreground text-sm">{sub}</p> : null}
    </div>
  );
}

/** Back on the left, the step's actions filling the rest. */
function Footer({ onBack, children }: { onBack?: () => void; children: ReactNode }) {
  return (
    <div className="mt-8 flex items-center gap-2">
      {onBack ? (
        <Button variant="outline" onClick={onBack} aria-label="Back" size="icon" shape="pill" className="shrink-0">
          <Icon icon={icons.arrowLeft} />
        </Button>
      ) : null}
      <div className="flex flex-1 gap-2 [&>*]:flex-1">{children}</div>
    </div>
  );
}

/**
 * Puts focus on a step's main button when it appears, so Enter presses it,
 * without the keyboard focus ring (e3e4 and c06d show none on load). Tab
 * still shows the ring as usual.
 */
function quietFocus(el: HTMLButtonElement | null) {
  el?.focus({ preventScroll: true, focusVisible: false } as FocusOptions);
}

const FEATURES: { icon: IconData; title: string; text: string }[] = [
  { icon: icons.deck, title: "A space for each part of life", text: "School, work and the rest, kept apart" },
  { icon: icons.courses, title: "Study tools", text: "Courses, flashcards, quizzes and a plan" },
  { icon: icons.folder, title: "Plain files you own", text: "Everything lives in a folder on this computer" },
];

function Welcome({ onNext, onPrivacySaved }: { onNext: () => void | Promise<void>; onPrivacySaved: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <section>
      <Title sub="An assistant that keeps each part of your life in its own space.">Welcome to Phaethon</Title>
      <ul className="divide-y overflow-hidden rounded-card border bg-card">
        {FEATURES.map((f) => (
          <li key={f.title} className="flex items-center gap-4 px-4 py-3.5">
            <Icon icon={f.icon} className="size-5 text-muted-foreground" />
            <span className="flex min-w-0 flex-col">
              <span className="font-medium text-sm">{f.title}</span>
              <span className="text-muted-foreground text-sm">{f.text}</span>
            </span>
          </li>
        ))}
      </ul>
      <Footer>
        <Button
          ref={quietFocus}
          pending={busy}
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void Promise.resolve(onNext()).finally(() => setBusy(false));
          }}
        >
          Get started
        </Button>
      </Footer>
      <OnboardingPrivacyNotice onSaved={onPrivacySaved} />
    </section>
  );
}

// ---- Spaces ----

function FirstSpace({
  draft,
  patch,
  onBack,
  onDone,
}: {
  draft: Draft;
  patch: (p: Partial<Draft>) => void;
  onBack: () => void;
  onDone: (spaces: string[], hasStudy: boolean) => void;
}) {
  const [spaces, setSpaces] = useState<SpaceView[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [making, setMaking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const showSkeleton = useDelayed(!spaces && !loadError);
  const hue = HUES[0]!;

  const load = () => {
    setLoadError(null);
    api.spaces().then(
      (list) => {
        setSpaces(list);
        if (list.length > 0) {
          patch({
            spaces: list.map((x) => x.name),
            hasStudy: list.some((x) => x.educationEnabled),
          });
        }
      },
      (e) => setLoadError(cleanMessage(e)),
    );
  };
  useEffect(load, []);

  const create = async () => {
    const name = draft.name.trim();
    if (!name) return setError("Give the space a name.");
    setBusy(true);
    setError(null);
    try {
      const s = await api.createSpace({ name, hue, educationEnabled: draft.edu });
      await useNav.getState().loadSpaces();
      useNav.getState().selectSpace(s.id, "chat");
      const all = [...(spaces ?? []), s];
      onDone(
        all.map((x) => x.name),
        all.some((x) => x.educationEnabled),
      );
    } catch (e) {
      setError(cleanMessage(e));
      setBusy(false);
    }
  };

  const existing = spaces && spaces.length > 0 && !making;

  return (
    <section>
      <Title
        sub={
          existing
            ? "Your Phaethon folder already has these spaces ready to go. Continue with them, or add another."
            : "A space holds one part of your life, like school or work."
        }
      >
        {existing ? "Your spaces" : "Make your first space"}
      </Title>
      {loadError ? (
        <RowError message="Couldn’t read your spaces." onRetry={load} />
      ) : !spaces ? (
        showSkeleton ? <SkeletonRows count={2} withIcon /> : <div className="h-15" />
      ) : existing ? (
        <div className="flex flex-col gap-3">
          <ul className="flex max-h-64 flex-col gap-2.5 overflow-y-auto py-0.5">
            {spaces.map((s) => (
              <li key={s.id} className="flex items-center gap-3.5 rounded-xl bg-well/70 px-3.5 py-2.5">
                <SpaceAvatar name={s.name} hue={s.hue} className="size-8 rounded-lg text-xs" />
                <div className="min-w-0 flex-1">
                  <Truncate className="font-medium text-foreground text-sm">{s.name}</Truncate>
                  <p className="text-muted-foreground text-xs">
                    {s.educationEnabled ? "Courses, flashcards & grades" : "Chat, files & memory"}
                  </p>
                </div>
                {s.educationEnabled ? (
                  <span className="shrink-0 rounded-full bg-primary/10 px-2.5 py-0.5 font-medium text-2xs text-primary">Study tools</span>
                ) : null}
              </li>
            ))}
          </ul>
          <button
            type="button"
            onClick={() => setMaking(true)}
            className="inline-flex h-9 items-center gap-2 self-start rounded-lg px-2 text-muted-foreground text-sm transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Icon icon={icons.add} className="size-4 text-primary" />
            Add another space
          </button>
        </div>
      ) : (
        <div className="flex flex-col gap-5">
          <div className="flex flex-col gap-2">
            <Label htmlFor="ob-space">Name</Label>
            <div className="flex items-center gap-2">
              <SpaceAvatar name={draft.name || "S"} hue={hue} className="size-8 rounded-lg text-xs" />
              <Input
                id="ob-space"
                autoFocus
                value={draft.name}
                maxLength={60}
                placeholder="School, Work, Thesis…"
                aria-invalid={error ? true : undefined}
                onChange={(e) => (patch({ name: e.target.value }), setError(null))}
                onKeyDown={(e) => e.key === "Enter" && !busy && void create()}
              />
            </div>
            <FieldError>{error}</FieldError>
          </div>
          <div className="rounded-card border bg-card px-4">
            <ToggleRow title="Study tools" description="Courses, flashcards, quizzes, grades and a study plan." checked={draft.edu} onCheckedChange={(edu) => patch({ edu })} />
          </div>
        </div>
      )}
      <Footer onBack={making && spaces?.length ? () => setMaking(false) : onBack}>
        {existing ? (
          <Button
            ref={quietFocus}
            onClick={() =>
              onDone(
                spaces.map((s) => s.name),
                spaces.some((s) => s.educationEnabled),
              )
            }
          >
            Continue
          </Button>
        ) : (
          <Button onClick={() => void create()} disabled={!spaces} pending={busy}>
            Create space
          </Button>
        )}
      </Footer>
    </section>
  );
}

// ---- Done ----

/** "You're all set" (c06d): what was set up, with blue tick discs, then into the app. */
function AllSet({ draft, onBack, onDone }: { draft: Draft; onBack: () => void; onDone: () => void }) {
  const openSettings = () => {
    onDone();
    useNav.getState().openSettings("models");
  };
  const names = draft.spaces;
  const items: { done: boolean; text: string }[] = [
    names.length === 1
      ? { done: true, text: `${names[0]} is ready${draft.edu && draft.name.trim() === names[0] ? ", with study tools" : ""}` }
      : names.length > 1
        ? { done: true, text: `${names.length} spaces ready: ${names.slice(0, 3).join(", ")}${names.length > 3 ? "…" : ""}` }
        : { done: true, text: "Your spaces are ready" },
    ...(draft.lmsConnected
      ? [{ done: true, text: `${draft.lmsConnected} connected${draft.autoSync ? " · morning auto-sync on" : ""}` }]
      : []),
    draft.answer
      ? { done: true, text: `Answers with ${draft.answer}` }
      : { done: false, text: "No AI model connected yet. Add one in Settings anytime." },
    { done: true, text: "Files stay in your Phaethon folder" },
  ];
  return (
    <section>
      <Title>You’re all set</Title>
      <ul className="flex flex-col gap-3.5 rounded-xl border bg-well px-4 py-4">
        {items.map((it, i) => (
          <motion.li
            key={it.text}
            initial={{ opacity: 0, y: 2 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.06 * i, duration: 0.18 }}
            className="flex items-start gap-3 text-sm"
          >
            {it.done ? (
              <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
                <Icon icon={icons.check} className="size-3" />
              </span>
            ) : (
              <Icon icon={icons.pending} className="mt-0.5 size-4 text-subtle-foreground" />
            )}
            <span className={cn("min-w-0", !it.done && "text-muted-foreground")}>{it.text}</span>
          </motion.li>
        ))}
      </ul>
      <Footer onBack={onBack}>
        <Button ref={quietFocus} onClick={onDone}>
          Explore
        </Button>
        {draft.answer ? null : (
          <Button variant="outline" onClick={openSettings}>
            Set up AI
          </Button>
        )}
      </Footer>
    </section>
  );
}
