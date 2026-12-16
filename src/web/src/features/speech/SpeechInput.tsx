import { type ReactNode, useEffect, useRef } from "react";
import { useViewActive } from "@/app/Header";
import { useReducedMotion } from "motion/react";
import { LiveFigures } from "@/components/live-figures";
import { Spinner } from "@/components/ui/spinner";
import { cancelRecording, clock, pauseRecording, startDictation, stopRecording, takeDictation, useDictatedText, useRecording } from "@/features/record/session";
import { Icon } from "@/components/icon";
import { icons } from "@/components/icons";
import { toast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@/components/ui/tooltip";
import { errorText, invoke } from "@/lib/core";
import { formatBytes } from "@/features/chat/lib/attachments";
import { platform } from "@/lib/platform";
import { useQuery } from "@/lib/query";
import { useCoreStatus } from "@/hooks/use-core-status";
import { cn } from "@/lib/utils";
import { SPEECH_STATUS, speechStatus } from "./api";

/** The audio worklet posts real peak values at 12 Hz. Keep those updates
 * local so an open chat and its editor do not re-render with each sample. */
export function Waveform({ className }: { className?: string }) {
  const trace = useRef<SVGPathElement>(null);
  const reduced = useReducedMotion();
  useEffect(() => {
    const peaks = new Float32Array(128);
    return useRecording.subscribe((next, prev) => {
      if (!trace.current || next.phase !== "recording" || next.level === prev.level) return;
      if (!reduced) peaks.copyWithin(0, 1);
      peaks[peaks.length - 1] = next.level;
      let path = "";
      for (let i = 0; i < peaks.length; i++) {
        const h = Math.round(Math.pow(peaks[i]!, 0.7) * 10) + 0.5;
        path += `M${i * 5 + 2} ${12 - h}v${2 * h}`;
      }
      trace.current.setAttribute("d", path);
    });
  }, [reduced]);
  return (
    <svg aria-hidden="true" className={cn("h-6 min-w-0 flex-1 text-muted-foreground", className)} viewBox="0 0 640 24" preserveAspectRatio="none">
      <path ref={trace} stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** A quiet toolbar icon button whose tooltip says the same as its name. */
function ToolButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<Button size="icon-xs" variant="ghost-muted" aria-label={label} onClick={onClick} />}>{children}</TooltipTrigger>
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  );
}

function DictationControls() {
  const phase = useRecording((s) => s.phase);
  const duration = useRecording((s) => s.elapsed);
  const bytes = useRecording((s) => s.progress);
  const recording = phase === "recording" || phase === "paused";
  const cancel = <ToolButton label="Cancel dictation" onClick={cancelRecording}><Icon icon={icons.close} /></ToolButton>;
  if (!recording) {
    const status = phase === "saving" ? "Transcribing…" : bytes ? `Preparing voice · ${formatBytes(bytes)}` : "Opening microphone…";
    return (
      <div className="flex h-7 min-w-0 items-center gap-1">
        {cancel}
        <span role="status" className="flex min-w-0 items-center gap-1.5 text-muted-foreground text-xs">
          <Spinner aria-hidden size="xs" tone="muted" className="shrink-0" />
          <span className="truncate"><LiveFigures text={status} /></span>
        </span>
      </div>
    );
  }
  const paused = phase === "paused";
  return (
    <div className="flex h-7 min-w-0 flex-1 items-center gap-1">
      {cancel}
      <Waveform className="mx-1" />
      <span role="timer" className="type-meta type-live mr-1">{clock(duration)}</span>
      <ToolButton label={paused ? "Resume dictation" : "Pause dictation"} onClick={pauseRecording}>
        <Icon icon={paused ? icons.play : icons.pause} />
      </ToolButton>
      <Tooltip>
        <TooltipTrigger render={<button type="button" aria-label="Stop dictation" onClick={stopRecording}
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-ink text-ink-foreground transition-opacity hover:opacity-85" />}>
          <span className="size-2.5 rounded-xs bg-current" />
        </TooltipTrigger>
        <TooltipPopup>Stop dictation</TooltipPopup>
      </Tooltip>
    </div>
  );
}

export function SpeechInput({ space, draftKey, disabled, onTranscript, focusComposer, openSetup }: {
  space: string;
  draftKey: string;
  disabled: boolean;
  onTranscript: (text: string) => void;
  focusComposer: () => void;
  openSetup: () => void;
}) {
  const occupied = useRecording((s) => s.phase !== "idle");
  const state = useQuery(window.phaethonDesktop ? SPEECH_STATUS : null, speechStatus);
  const mine = useRecording((s) => s.dictation === draftKey);
  const ready = useDictatedText((s) => s.results.has(draftKey));
  const active = useViewActive();
  const status = useCoreStatus();
  useEffect(() => {
    if (!mine) return;
    if (status !== "open") {
      cancelRecording();
      return;
    }
    if (!disabled) return;
    const session = useRecording.getState();
    if (session.dictation !== draftKey) return;
    if (session.phase === "starting") cancelRecording();
    else if (session.phase === "recording" || session.phase === "paused") stopRecording();
  }, [mine, status, disabled, draftKey]);
  useEffect(() => {
    if (!active) return;
    return () => {
      const session = useRecording.getState();
      if (session.dictation !== draftKey) return;
      if (session.phase === "starting") cancelRecording();
      else stopRecording();
    };
  }, [active, draftKey]);
  useEffect(() => {
    if (!active || !ready) return;
    const text = takeDictation(draftKey);
    if (text) onTranscript(text);
  }, [active, ready, draftKey, onTranscript]);
  if (mine) return <DictationControls />;
  if (!state.data?.desktop || occupied) return null;
  const mac = platform() === "darwin";
  const canRecord = state.data.ready || state.data.canPrepare;
  const label = canRecord ? "Record voice for this message" : mac ? "Start Mac dictation" : "Voice input settings";
  return (
    <Tooltip>
      <TooltipTrigger render={<Button size="icon-xs" variant="ghost-muted" aria-label={label} disabled={disabled} onClick={() => {
        if (canRecord) void startDictation(space, draftKey);
        else if (mac) {
          focusComposer();
          void invoke("voice_dictation_start").catch((e) => toast.error("Couldn’t start dictation", errorText(e)));
        } else openSetup();
      }} />}><Icon icon={icons.mic} /></TooltipTrigger>
      <TooltipPopup>{canRecord && !state.data.ready ? `${label} · downloads ${formatBytes(state.data.modelBytes)} the first time` : label}</TooltipPopup>
    </Tooltip>
  );
}
