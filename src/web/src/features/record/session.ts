import { create } from "zustand";
import type { RecordingInfo } from "#shared/notebooks.ts";
import { SPEECH_SAMPLE_RATE } from "#shared/speech";
import { Channel, errorText, invoke } from "@/lib/core";
import { SPEECH_STATUS } from "@/features/speech/api";
import { invalidate } from "@/lib/query";
import { toast } from "@/components/toast";
import { toBase64 } from "@/features/chat/lib/attachments";
import { pcmWav } from "@/features/speech/audio";
import worklet from "./microphone.js?url&no-inline";

type Phase = "idle" | "starting" | "recording" | "paused" | "saving" | "failed";
export type Note = { id: string; at: number; body: string };
type State = {
  phase: Phase; info?: RecordingInfo; dictation?: string; elapsed: number; level: number; pending: number;
  marks: Note[]; draft: string; notes: string; text: string; error: string; progress: number; saved?: string;
};
const initial: State = { phase: "idle", elapsed: 0, level: 0, pending: 0, marks: [], draft: "", notes: "", text: "", error: "", progress: 0 };
export const useRecording = create<State>(() => initial);
const state = useRecording.getState;
const update = useRecording.setState;
export const transcriptsKey = (space: string) => "transcripts:" + space;
export function clock(seconds: number) {
  const n = Math.floor(seconds);
  return [n >= 3600 ? Math.floor(n / 3600) : null, Math.floor(n / 60) % 60, n % 60]
    .filter((n) => n !== null).map((n) => String(n).padStart(2, "0")).join(":");
}

type Segment = { samples: Float32Array; at: number; overlap: number };

function wordsOf(text: string, previous: string, overlap: number) {
  const words = text.replace(/\[BLANK_AUDIO\]/gi, " ").trim();
  if (!overlap || !words || !previous) return words;
  const parts = words.split(/\s+/);
  const earlier = previous.trim().split(/\s+/);
  const normalize = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  for (let count = Math.min(6, parts.length, earlier.length); count >= 2; count--) {
    const tail = earlier.slice(-count).map(normalize);
    if (tail.every((word, i) => word && word === normalize(parts[i]!))) return parts.slice(count).join(" ");
  }
  return words;
}
type Session = {
  id: string; info: RecordingInfo; dictation?: string; stream?: MediaStream; audio?: AudioContext; node?: AudioWorkletNode;
  lastWords?: string; queue: Segment[]; processing: boolean; ended: boolean; stopping: boolean; checkpoint: boolean;
  interruption?: string;
  timeout?: ReturnType<typeof setTimeout>;
  notesTimer?: ReturnType<typeof setTimeout>;
};
// Dictation is an editable, in-memory result. Deliver to its original draft
// even if another chat becomes visible before the final segment finishes.
export const useDictatedText = create<{ results: Map<string, string> }>(() => ({ results: new Map() }));
export function takeDictation(key: string) {
  const results = new Map(useDictatedText.getState().results);
  const text = results.get(key);
  if (results.delete(key)) useDictatedText.setState({ results });
  return text;
}
export function clearDictation(key: string) {
  const currentResults = useDictatedText.getState().results;
  if (!currentResults.has(key)) return;
  const results = new Map(currentResults);
  results.delete(key);
  useDictatedText.setState({ results });
}

function completeDictation(key: string, error = state().error) {
  const { text } = state();
  cancelRecording();
  if (text) {
    const results = new Map(useDictatedText.getState().results);
    results.set(key, [results.get(key), text].filter(Boolean).join(" "));
    useDictatedText.setState({ results });
  }
  if (error) toast.error("Dictation interrupted", error);
  else if (!text) toast.error("No speech recognized", "Check your microphone and try again.");
}

export function startDictation(space: string, key: string) {
  return startRecording({ space, title: "", folder: "", day: "" }, key);
}

// One microphone per window. It outlives the page, including closing its tab.
let current: Session | undefined;
if (typeof window !== "undefined") window.addEventListener("beforeunload", (event) => {
  if (current) { event.preventDefault(); event.returnValue = true; }
});

function releaseMic(run: Session) {
  clearTimeout(run.timeout);
  clearTimeout(run.notesTimer);
  run.stream?.getTracks().forEach((track) => track.stop());
  run.node?.disconnect();
  run.node?.port.close();
  if (run.audio) void run.audio.close().catch(() => {});
  run.audio = undefined;
  run.stream = undefined;
  run.node = undefined;
}

export function cancelRecording() {
  const run = current;
  if (!run) return;
  current = undefined;
  releaseMic(run);
  void invoke("speech_cancel", { id: run.id }).catch(() => {});
  window.phaethonDesktop?.recording?.(false);
  update(initial, true);
}

function finishAudio(run: Session) {
  if (run !== current || run.ended) return;
  releaseMic(run);
  run.ended = true;
  void drain(run);
}

export function stopRecording() {
  const run = current;
  if (!run || run.stopping) return;
  run.stopping = true;
  update({ phase: "saving", level: 0 });
  // Drain the audio thread before releasing the track to preserve the tail.
  run.node?.port.postMessage("stop");
  run.timeout = setTimeout(() => {
    run.interruption ??= "The microphone stopped responding. The last segment may be missing.";
    update({ error: run.interruption });
    finishAudio(run);
  }, 3000);
}

// Preserve notes even during silence or a long pause. Serialize these writes
// with audio processing so a late partial save can never replace the final file.
export function changeNotes(draft: string, marks = state().marks) {
  const run = current;
  if (!run || run.stopping) return;
  const notes = [
    ...marks.filter((m) => m.body.trim()).map((m) => `**${clock(m.at)}**  ${m.body}`),
    draft.trim() ? draft : "",
  ].filter(Boolean).join("\n\n");
  update({ notes, marks, draft });
  clearTimeout(run.notesTimer);
  run.notesTimer = setTimeout(() => {
    run.checkpoint = true;
    void drain(run);
  }, 1200);
}

export function pauseRecording() {
  if (!current?.node || current.stopping) return;
  const resume = state().phase === "paused";
  current.node.port.postMessage(resume ? "resume" : "pause");
  current.stream?.getTracks().forEach((t) => { t.enabled = resume; });
  update({ phase: resume ? "recording" : "paused", level: 0 });
}

// Consume audio only once and in order. Keep the head of the queue until
// Whisper succeeds. A failed disk checkpoint retries without transcribing twice.
async function drain(run: Session) {
  if (run.processing || run !== current || state().phase === "failed") return;
  run.processing = true;
  try {
    while (run === current) {
      if (run.checkpoint || (run.ended && !run.queue.length)) {
        const finished = run.ended && !run.queue.length;
        const { text, notes } = state();
        if (run.dictation) {
          if (finished) completeDictation(run.dictation);
          run.checkpoint = false;
          continue;
        }
        if (text || notes.trim() || state().saved) {
          const saved = await invoke<string>("speech_checkpoint", { id: run.id, text, notes, seconds: state().elapsed, finished: finished && !run.interruption });
          if (run !== current) return;
          update({ saved });
          invalidate(transcriptsKey(run.info.space));
        }
        run.checkpoint = notes !== state().notes;
        if (finished) {
          const { saved, error } = state();
          cancelRecording();
          if (saved) {
            update({ saved, info: run.info, error });
            if (error) toast.error("Partial transcript saved", error);
            else toast.success("Transcript saved", run.info.title || run.info.day);
          } else update({ info: run.info, error: "No speech recognized. Check your microphone and try again." });
          break;
        }
      }
      const part = run.queue[0];
      if (!part && (run.ended || run.checkpoint)) continue;
      if (!part) break;
      const wav = await toBase64(pcmWav(part.samples));
      if (run !== current) break;
      const { text: raw } = await invoke<{ text: string }>("speech_transcribe", { id: run.id, wav });
      const text = wordsOf(raw, run.lastWords ?? "", part.overlap);
      run.lastWords = raw;
      if (run !== current) break;
      run.queue.shift();
      update({ pending: run.queue.length });
      if (run.dictation) {
        if (text.trim()) update({ text: [state().text, text.trim()].filter(Boolean).join(" ") });
      } else if (text.trim()) {
        update({ text: [state().text, `**${clock(part.at)}**  ${text.trim()}`].filter(Boolean).join("\n\n") });
        run.checkpoint = true;
      }
    }
  } catch (e) {
    if (current !== run) return;
    if (run.dictation) return completeDictation(run.dictation, errorText(e));
    stopRecording();
    update({ phase: "failed", error: errorText(e) });
  } finally { run.processing = false; }
}

export function retryRecording() {
  if (current && state().phase === "failed") {
    update({ error: current.interruption ?? "", phase: "saving" });
    void drain(current);
  }
}

export async function startRecording(info: RecordingInfo, dictation?: string) {
  if (current) return;
  const run: Session = { id: crypto.randomUUID(), info, dictation, queue: [], processing: false, stopping: false, ended: false, checkpoint: false };
  current = run;
  update({ ...initial, info, dictation, phase: "starting" }, true);
  window.phaethonDesktop?.recording?.(true);
  const progress = new Channel<number>((bytes) => { if (run === current) update({ progress: bytes }); });
  try {
    await invoke("speech_prepare", { id: run.id, meeting: dictation ? undefined : info, space: dictation ? info.space : undefined, continuous: true, onProgress: progress });
    if (current !== run) { await invoke("speech_cancel", { id: run.id }); return; }
    invalidate(SPEECH_STATUS);
    run.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 }, video: false });
    if (current !== run) { releaseMic(run); return; }
    await invoke("speech_microphone_acquired", { id: run.id });
    if (current !== run) return;
    const audio = run.audio = new AudioContext({ sampleRate: SPEECH_SAMPLE_RATE });
    await audio.audioWorklet.addModule(worklet);
    if (current !== run) return;
    const node = run.node = new AudioWorkletNode(audio, "lecture-microphone", { numberOfOutputs: 0 });
    const interrupted = () => {
      if (current !== run || run.stopping) return;
      update({ error: (run.interruption = "The microphone disconnected. Check the end of the transcript.") });
      stopRecording();
    };
    node.onprocessorerror = interrupted;
    run.stream.getAudioTracks()[0]!.onended = interrupted;
    node.port.onmessage = ({ data }) => {
      if (current !== run) return;
      if (data.done) {
        update({ elapsed: Math.round(data.seconds) });
        return finishAudio(run);
      }
      if (data.samples) {
        run.queue.push(data);
        update({ pending: run.queue.length });
        if (run.queue.length >= 10 && !run.stopping) {
          update({ error: (run.interruption = "Transcription fell behind. Recording stopped to save the queued audio.") });
          stopRecording();
        }
        void drain(run);
      } else if (state().phase === "recording") update({ elapsed: Math.floor(data.seconds), level: data.level });
    };
    audio.createMediaStreamSource(run.stream).connect(node);
    await audio.resume();
    if (run === current && !run.stopping) update({ phase: "recording" });
  } catch (e) {
    if (run !== current) return;
    cancelRecording();
    const error = e instanceof DOMException && e.name === "NotAllowedError" ? "Allow microphone access for Phaethon in your system settings." :
      e instanceof DOMException && e.name === "NotFoundError" ? "Connect a microphone and try again." : errorText(e);
    if (dictation) toast.error("Couldn’t start dictation", error);
    else update({ error, info });
  } finally { progress.close(); }
}
