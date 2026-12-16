import { useEffect, useRef } from "react";
import { useViewActive } from "@/app/Header";
import { useReducedMotion } from "motion/react";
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
import { SPEECH_STATUS, speechStatus } from "./api";

/** The audio worklet posts real peak values at 12 Hz. Keep those updates
 * local so an open chat and its editor do not re-render with each sample. */
function Waveform() {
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
    <svg aria-hidden="true" className="h-6 min-w-0 flex-1 text-muted-foreground" viewBox="0 0 640 24" preserveAspectRatio="none">
      <path ref={trace} stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function DictationControls() {
  const phase = useRecording((s) => s.phase);
  const duration = useRecording((s) => s.elapsed);
  const bytes = useRecording((s) => s.progress);
  const recording = phase === "recording" || phase === "paused";
  if (!recording) {
    const saving = phase === "saving";
    const status = saving ? "Transcribing…" : bytes ? `Preparing voice · ${formatBytes(bytes)}` : "Opening microphone…";
    return (
      <div className="flex h-7 min-w-0 items-center gap-1">
        <Button size="icon-xs" variant="ghost-muted" aria-label="Cancel dictation" title="Cancel dictation" onClick={cancelRecording}>
          {saving ? <Spinner aria-hidden size="sm" /> : <Icon icon={icons.mic} />}
        </Button>
        <span role="status" className="truncate text-xs text-muted-foreground">{status}</span>
      </div>
    );
  }
  return (
    <div className="flex h-7 min-w-0 flex-1 items-center gap-2">
      <Button variant="outline" size="icon-xs" aria-label="Cancel dictation" title="Cancel dictation" onClick={cancelRecording}>
        <Icon icon={icons.close} />
      </Button>
      <Waveform />
      <span role="timer" className="text-muted-foreground text-xs tabular-nums">{clock(duration)}</span>
      <Button size="icon-xs" variant="ghost-muted" onClick={pauseRecording}
        aria-label={phase === "paused" ? "Resume dictation" : "Pause dictation"} title={phase === "paused" ? "Resume" : "Pause"}>
        <Icon icon={phase === "paused" ? icons.play : icons.pause} />
      </Button>
      <Button size="icon-xs" aria-label="Stop recording" title="Stop and insert text" onClick={stopRecording}>
        <Icon icon={icons.stop} />
      </Button>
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
      <TooltipPopup>{canRecord && !state.data.ready ? "Download the voice model (31 MB) and dictate locally" : label}</TooltipPopup>
    </Tooltip>
  );
}
