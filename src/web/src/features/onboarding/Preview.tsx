import { AnimatePresence, motion } from "motion/react";
import type { ReactNode } from "react";
import { HUES } from "@/app/NewSpaceDialog";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { IuEmblem, ProviderIcon } from "@/components/provider-icon";
import { LmsMark } from "@/components/site-mark";
import { cn } from "@/lib/utils";
import type { Draft, OnboardingStep } from "./Onboarding";

/**
 * What each onboarding step sets up, drawn inside the art panel.
 * Mirrors the real Phaethon shell (single-space switcher, vertical sidebar views,
 * tab strip, centered empty-chat hero) at desktop proportions so nothing ever
 * looks squashed or outdated.
 */
export function StepPreview({ step, draft }: { step: OnboardingStep; draft: Draft }) {
  if (step === "spaces") return <SpacePreview draft={draft} />;
  if (step === "classes") return <ClassesPreview draft={draft} />;
  if (step === "ai") return <AiPreview draft={draft} />;
  return <AppPreview draft={draft} done={step === "done"} />;
}

/**
 * A realistic desktop-proportioned Phaethon window framed cleanly inside the art
 * panel, scaled so both the sidebar and full chat hero stay un-squashed and un-clipped.
 */
function Window({ children }: { children: ReactNode }) {
  return (
    <div className="pointer-events-none absolute inset-0 flex select-none items-center justify-center p-6">
      <motion.div
        initial={{ opacity: 0, y: 12, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ type: "spring", stiffness: 420, damping: 40, delay: 0.06 }}
        className="flex items-center justify-center"
      >
        <div className="flex h-[540px] w-[820px] shrink-0 origin-center scale-[0.6] overflow-hidden rounded-2xl border bg-background shadow-[0_28px_70px_-20px_rgba(0,0,0,0.28)] @5xl/onboarding:scale-[0.66] @6xl/onboarding:scale-[0.7]">
          {children}
        </div>
      </motion.div>
    </div>
  );
}

const STUDY_VIEWS = [
  { label: "Study", icon: icons.study },
  { label: "Grades", icon: icons.grades },
  { label: "Plan", icon: icons.plan },
  { label: "Courses", icon: icons.courses },
];

function SpaceDot({ hue }: { hue: number }) {
  return <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: `oklch(0.62 0.17 ${hue})` }} />;
}

function RealSidebar({
  spaceName,
  hue,
  study,
  switcherSpaces,
  recents,
}: {
  spaceName: string;
  hue: number;
  study: boolean;
  switcherSpaces?: { name: string; hue: number }[];
  recents?: string[];
}) {
  return (
    <div className="relative flex w-56 shrink-0 flex-col border-r bg-well/40">
      {/* Brand header */}
      <div className="flex h-12 items-center justify-between px-4">
        <span className="font-semibold text-base tracking-tight text-foreground">
          <span className="text-primary">P</span>haethon
        </span>
        <Icon icon={icons.sidebar} className="size-4 text-muted-foreground" />
      </div>

      {/* Active space switcher (one space at a time, matching real Sidebar.tsx) */}
      <div className="px-2.5">
        <div className="flex h-8 items-center gap-2 rounded-lg px-2 text-sm font-medium text-foreground">
          <SpaceDot hue={hue} />
          <span className="min-w-0 flex-1 truncate">{spaceName}</span>
          <Icon icon={icons.chevronsUpDown} className="size-3.5 shrink-0 text-subtle-foreground" />
        </div>
      </div>

      {/* Optional open switcher popover preview on the Spaces step */}
      {switcherSpaces && switcherSpaces.length > 1 ? (
        <div className="mx-2.5 mt-1 rounded-xl border bg-card p-1 shadow-sm">
          {switcherSpaces.slice(0, 3).map((s, i) => (
            <div
              key={`${s.name}-${i}`}
              className={cn("flex h-7 items-center gap-2 rounded-lg px-2 text-xs", i === 0 ? "bg-row-selected font-medium text-foreground" : "text-muted-foreground")}
            >
              <SpaceDot hue={s.hue} />
              <span className="min-w-0 flex-1 truncate">{s.name}</span>
              {i === 0 ? <Icon icon={icons.check} className="size-3 text-primary" /> : null}
            </div>
          ))}
        </div>
      ) : null}

      {/* Search + New chat */}
      <div className="mt-2 flex items-center gap-1.5 px-2.5">
        <div className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg border bg-card/80 px-2.5 text-xs text-muted-foreground">
          <Icon icon={icons.search} className="size-3.5 shrink-0 text-subtle-foreground" />
          <span className="flex-1 truncate">Search</span>
          <span className="text-2xs text-subtle-foreground">⌘K</span>
        </div>
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground">
          <Icon icon={icons.newChat} className="size-4" />
        </span>
      </div>

      {/* Vertical views list */}
      <div className="mt-2.5 flex flex-col gap-0.5 px-2.5">
        <div className="flex h-7.5 items-center gap-2.5 rounded-lg px-2 text-sm text-foreground/85">
          <Icon icon={icons.folder} className="size-4 text-muted-foreground" />
          <span>Files</span>
        </div>
        <AnimatePresence initial={false}>
          {study
            ? STUDY_VIEWS.map((v, i) => (
                <motion.div
                  key={v.label}
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: 30 }}
                  exit={{ opacity: 0, height: 0 }}
                  transition={{ duration: 0.16, delay: i * 0.02 }}
                  className="flex items-center gap-2.5 overflow-hidden rounded-lg px-2 text-sm text-foreground/85"
                >
                  <Icon icon={v.icon} className="size-4 shrink-0 text-muted-foreground" />
                  <span>{v.label}</span>
                </motion.div>
              ))
            : null}
        </AnimatePresence>
      </div>

      {/* Recents */}
      {recents?.length ? (
        <div className="mt-4 flex flex-col gap-0.5 px-2.5">
          <span className="px-2 pb-1 text-2xs font-medium text-subtle-foreground">Today</span>
          {recents.map((r) => (
            <div key={r} className="flex h-7 items-center truncate rounded-lg px-2 text-xs text-muted-foreground">
              <span className="truncate">{r}</span>
            </div>
          ))}
        </div>
      ) : (
        <p className="mt-5 px-4 text-xs text-subtle-foreground">No conversations yet</p>
      )}

      <div className="flex-1" />

      {/* Footer */}
      <div className="border-t p-2.5">
        <div className="flex h-8 items-center gap-2.5 rounded-lg px-2 text-sm text-muted-foreground">
          <Icon icon={icons.settings} className="size-4" />
          <span>Settings</span>
        </div>
      </div>
    </div>
  );
}

function ChatCanvas({ spaceName, study, modelLabel }: { spaceName: string; study: boolean; modelLabel?: string | null }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col bg-background">
      {/* Real tab strip (New chat +) */}
      <div className="flex h-11 shrink-0 items-center gap-1 border-b bg-well/30 px-2.5">
        <div className="flex h-8 items-center gap-2 rounded-lg border bg-background px-3 text-xs font-medium text-foreground shadow-2xs">
          <Icon icon={icons.newChat} className="size-3.5 text-muted-foreground" />
          <span>New chat</span>
        </div>
        <span className="flex size-7 items-center justify-center rounded-md text-muted-foreground">
          <Icon icon={icons.add} className="size-3.5" />
        </span>
      </div>

      {/* Centered empty-chat hero */}
      <div className="flex flex-1 flex-col items-center justify-center px-10 pb-12">
        <p className="font-medium text-2xl tracking-tight text-foreground">Where should we begin?</p>

        {/* Real composer card */}
        <div className="mt-6 w-full max-w-lg rounded-2xl border bg-card p-3.5 shadow-2xs">
          <p className="h-12 px-1 text-sm text-placeholder">Ask anything…</p>
          <div className="flex items-center gap-2">
            <span className="flex size-7 items-center justify-center rounded-lg text-muted-foreground">
              <Icon icon={icons.attach} className="size-4" />
            </span>
            <span className="flex size-7 items-center justify-center rounded-lg text-muted-foreground">
              <Icon icon={icons.teacher} className="size-4" />
            </span>
            <span className="flex-1" />
            {modelLabel ? (
              <span className="inline-flex h-7 items-center gap-1.5 rounded-lg px-2 text-xs font-medium text-foreground/85">
                {modelLabel.includes("IU") || modelLabel.includes("GLM") ? (
                  <IuEmblem className="size-3.5" />
                ) : (
                  <ProviderIcon id={modelLabel.includes("Claude") ? "claude" : "openai"} className="size-3.5" />
                )}
                <span>{modelLabel}</span>
                <Icon icon={icons.chevronDown} className="size-3 text-muted-foreground" />
              </span>
            ) : null}
            <span className="flex size-7 items-center justify-center rounded-full bg-primary/35 text-primary-foreground">
              <Icon icon={icons.send} className="size-3.5" />
            </span>
          </div>
        </div>

        {/* Prompt chips */}
        <div className="mt-3.5 flex flex-wrap justify-center gap-2">
          {(study
            ? [
                { icon: icons.teacher, title: "Teach me" },
                { icon: icons.quiz, title: "Quiz me" },
                { icon: icons.plan, title: "Plan my week" },
              ]
            : [
                { icon: icons.folder, title: `Add files to ${spaceName}` },
                { icon: icons.plan, title: "Plan my week" },
              ]
          ).map((c) => (
            <span key={c.title} className="inline-flex h-7.5 items-center gap-1.5 rounded-full border bg-card px-3 text-xs text-foreground/85">
              <Icon icon={c.icon} className="size-3.5 text-muted-foreground" />
              {c.title}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

function AppPreview({ draft, done }: { draft: Draft; done: boolean }) {
  const spaceName = (done && draft.spaces[0]) || "School";
  const study = done ? draft.hasStudy : true;
  const primary = done ? (draft.answer?.split(" & ")[0] ?? null) : null;
  const modelLabel = primary === "IU Campus AI" ? "GLM 5.3 Flash" : primary;
  return (
    <Window>
      <RealSidebar
        spaceName={spaceName}
        hue={HUES[0]!}
        study={study}
        recents={study ? ["Plan for the week", "Notes from Tuesday"] : ["Weekly priorities", "Project outline"]}
      />
      <ChatCanvas spaceName={spaceName} study={study} modelLabel={modelLabel} />
    </Window>
  );
}

function SpacePreview({ draft }: { draft: Draft }) {
  const name = draft.name.trim() || draft.spaces[0] || "School";
  const second = draft.spaces.find((s) => s !== name) ?? "Work";
  const study = draft.name.trim() ? draft.edu : draft.hasStudy;
  return (
    <Window>
      <RealSidebar
        spaceName={name}
        hue={HUES[0]!}
        study={study}
        switcherSpaces={[
          { name, hue: HUES[0]! },
          { name: second, hue: HUES[2]! },
        ]}
      />
      <ChatCanvas spaceName={name} study={study} />
    </Window>
  );
}

function ClassesPreview({ draft }: { draft: Draft }) {
  const isIu = draft.school === "iu";
  return (
    <div className="pointer-events-none absolute inset-0 flex select-none items-center justify-center p-12">
      <motion.div
        key={isIu ? "iu-lms" : "generic-lms"}
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ type: "spring", stiffness: 420, damping: 40 }}
        className="w-full max-w-sm rounded-panel border bg-card p-6 shadow-[0_20px_50px_-24px_rgba(0,0,0,0.2)]"
      >
        <div className="flex items-center gap-3">
          <span className="flex size-10 items-center justify-center rounded-xl border bg-well">
            {isIu ? <IuEmblem className="size-6" /> : <LmsMark kind="canvas" className="size-5.5" />}
          </span>
          <div className="min-w-0 flex-1">
            <p className="font-medium text-sm">{draft.lmsConnected ?? (isIu ? "Indiana University" : "Your classes")}</p>
            <p className="text-muted-foreground text-xs">{isIu ? "iu.instructure.com" : "Canvas, Brightspace, Moodle, Blackboard"}</p>
          </div>
          {draft.lmsConnected ? (
            <span className="rounded-full bg-success/12 px-2 py-0.5 font-medium text-2xs text-success-foreground">Signed in</span>
          ) : null}
        </div>
        <div className="mt-4 flex flex-wrap gap-1.5">
          {["Syllabi", "Lecture slides", "Assignments", "Grades"].map((tag) => (
            <span key={tag} className="rounded-full border bg-well px-2.5 py-1 text-muted-foreground text-xs">
              {tag}
            </span>
          ))}
        </div>
        <div className="mt-4 flex items-center justify-between rounded-xl border bg-well/60 px-3.5 py-2.5">
          <div>
            <p className="font-medium text-xs">Morning auto-sync</p>
            <p className="text-muted-foreground text-2xs">Refreshes classes quietly every morning</p>
          </div>
          <span className={cn("flex h-5 w-8 items-center rounded-full p-0.5 transition-colors", draft.autoSync ? "justify-end bg-primary" : "bg-input")}>
            <span className="size-4 rounded-full bg-white" />
          </span>
        </div>
      </motion.div>
    </div>
  );
}

function AiPreview({ draft }: { draft: Draft }) {
  const isIu = draft.school === "iu";
  const rows = isIu
    ? [
        { id: "openai", name: "ChatGPT Edu", sub: "Free with @iu.edu", match: ["chatgpt", "openai"] },
        { id: "reallms", name: "IU Campus AI", sub: "GLM 5.3 Flash & campus models", match: ["iu campus", "reallms"] },
      ]
    : [
        { id: "openai", name: "ChatGPT", sub: "Your ChatGPT plan", match: ["chatgpt", "openai"] },
        { id: "claude", name: "Claude", sub: "Your Claude plan", match: ["claude", "anthropic"] },
        { id: "google", name: "Google Gemini", sub: "Free API key", match: ["google", "gemini"] },
      ];
  return (
    <div className="pointer-events-none absolute inset-0 flex select-none items-center justify-center p-12">
      <motion.div
        key={isIu ? "iu-ai" : "gen-ai"}
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ type: "spring", stiffness: 420, damping: 40 }}
        className="w-full max-w-sm rounded-panel border bg-card p-6 shadow-[0_20px_50px_-24px_rgba(0,0,0,0.2)]"
      >
        <p className="mb-3 font-medium text-base">{isIu ? "Your free IU AI stack" : "AI models"}</p>
        <div className="flex flex-col divide-y">
          {rows.map((r) => {
            const ans = draft.answer?.toLowerCase() ?? "";
            const on = !!ans && r.match.some((m) => ans.includes(m));
            return (
              <div key={r.id} className="flex items-center gap-3 py-3 first:pt-1 last:pb-1">
                <ProviderIcon id={r.id} className="size-5" />
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-sm">{r.name}</p>
                  <p className="text-muted-foreground text-xs">{r.sub}</p>
                </div>
                {on ? <span className="font-medium text-success-foreground text-xs">Ready</span> : null}
              </div>
            );
          })}
        </div>
      </motion.div>
    </div>
  );
}
