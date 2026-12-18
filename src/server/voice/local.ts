import type { RecordingInfo } from "#shared/notebooks.ts";
import { meetingWriter } from "../notebooks/transcripts.ts";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import { SPEECH_MODEL_CHOICES, SPEECH_SAMPLE_RATE, SPEECH_WAV_BYTES, isSpeechLanguage, isSpeechModelChoice, type SpeechLanguage, type SpeechModelChoice, type SpeechStatus } from "../../shared/speech.ts";
import { fileStamp, prettyJson, readJson, writeFileAtomic } from "../core/fsx.ts";
import { appFiles } from "../core/vault.ts";
import { host } from "../host.ts";
import { commands, Refusal, type Channel } from "../rpc/registry.ts";
import { lookup } from "../notebooks/folders.ts";
import { readSpaceMeta } from "../spaces/meta.ts";
import { installSpeechModel, SPEECH_MODEL_TABLE, speechModelFor, speechModelPath, type SpeechModel } from "./model.ts";
import { bundledSpeechError, releaseBundledSpeech, transcribeBundled } from "./bundled.ts";
import { cleanTranscript, looksEnglish } from "./cleanup.ts";
import { contextSentences, echoesPrompt, speechPrompt, type SpeechContext } from "./prompt.ts";

type Settings = { version: 1; language: SpeechLanguage; model: SpeechModelChoice };
type Capture = {
  continuous?: boolean; space?: string; write?: ReturnType<typeof meetingWriter>; id: string; abort: AbortController;
  stage: "preparing" | "capture" | "transcribing"; timer?: NodeJS.Timeout;
  /** The verified model this capture transcribes with, its prompt's context sentences and the end of the last text. */
  model?: SpeechModel; context: string; previous: string;
};

/**
 * `<app data>/speech/settings.json`: the dictation language and the chosen model
 * (a missing `model` means Standard). An `engine` an earlier build stored is ignored and dropped on the next save.
 */
function settings(): Settings {
  const stored = readJson<Partial<Settings>>(appFiles.speechSettings(), { version: 1, language: "auto" });
  if (stored?.version !== 1) throw new Refusal("The local speech settings couldn’t be read.");
  return { version: 1, language: isSpeechLanguage(stored.language) ? stored.language : "auto", model: isSpeechModelChoice(stored.model) ? stored.model : "standard" };
}
function save(settings: Settings): void {
  writeFileAtomic(appFiles.speechSettings(), prettyJson(settings) + "\n", { mode: 0o600 });
}

let capture: Capture | undefined;

export function recordingIn(space: string): boolean {
  return capture?.space === space;
}
const verified = new Map<string, string>();

async function verifyModel(model: SpeechModel, signal: AbortSignal): Promise<void> {
  const file = speechModelPath(model);
  try {
    const stat = await fsp.lstat(file, { bigint: true });
    if (!stat.isFile() || stat.size !== BigInt(model.bytes)) throw new Error();
    const stamp = fileStamp(stat);
    if (verified.get(file) === stamp) return;
    const hash = createHash("sha256");
    for await (const chunk of fs.createReadStream(file, { signal })) hash.update(chunk);
    if (hash.digest("hex") !== model.sha256 || stamp !== fileStamp(await fsp.lstat(file, { bigint: true }))) throw new Error();
    verified.set(file, stamp);
  } catch {
    verified.delete(file);
    signal.throwIfAborted();
    throw new Refusal("The speech model is damaged. Record again to download it.");
  }
}
const isVerified = (model: SpeechModel, signal: AbortSignal) => verifyModel(model, signal).then(() => true, () => false);
const present = (model: SpeechModel) => fsp.lstat(speechModelPath(model)).then(() => true, () => false);

/** The chosen model if it is verified, else another verified one, best first, so an older install keeps working until the new download finishes. */
async function usableModel(chosen: SpeechModel, signal: AbortSignal): Promise<SpeechModel | undefined> {
  const others = SPEECH_MODEL_TABLE.filter((model) => model !== chosen);
  for (const model of [chosen, ...others]) if (await present(model) && await isVerified(model, signal)) return model;
}

const rank = (model: SpeechModel) => model.choice === "legacy" ? 0 : SPEECH_MODEL_CHOICES.findIndex(([id]) => id === model.choice) + 1;

/**
 * How long a model's download may take: a slow link gets roughly 100 KB/s, and
 * never less than five minutes. A whole number of milliseconds: a timer takes nothing else.
 */
export const downloadLimitMs = (model: Pick<SpeechModel, "bytes">): number => Math.max(300_000, Math.ceil(model.bytes / 100));

const downloads = new Map<string, Promise<void>>();
/** One download per model at a time. */
async function download(model: SpeechModel, signal: AbortSignal, progress: (bytes: number) => void): Promise<void> {
  const file = speechModelPath(model);
  if (downloads.has(file)) throw new Refusal("The speech model is already downloading. Try again when it finishes.");
  const run = installSpeechModel(model, AbortSignal.any([signal, AbortSignal.timeout(downloadLimitMs(model))]), progress);
  downloads.set(file, run);
  try { await run; } finally { downloads.delete(file); }
  await verifyModel(model, signal);
}

/** Once the chosen model is verified, remove the others, unless a recording is still using one. */
async function removeOthers(keep: SpeechModel): Promise<void> {
  if (capture && capture.model !== keep) return;
  const stale = [];
  for (const model of SPEECH_MODEL_TABLE) if (model !== keep && await present(model) && !downloads.has(speechModelPath(model))) stale.push(model);
  if (!stale.length) return;
  await releaseBundledSpeech();
  for (const model of stale) {
    verified.delete(speechModelPath(model));
    await fsp.rm(speechModelPath(model), { force: true }).catch(() => {});
  }
}

/** Names from the recording's own space only: the space, and the folder or course it is filed in. */
function captureContext(space: unknown, folder?: string, title?: string): SpeechContext {
  if (typeof space !== "string") return {};
  try {
    const notebook = folder ? lookup(space, folder) : undefined;
    return { space: readSpaceMeta(space).name, folder: notebook?.name, course: notebook?.course, title };
  } catch { return {}; }
}

export function decodeSpeechWav(raw: unknown): Buffer {
  if (typeof raw !== "string" || raw.length > Math.ceil(SPEECH_WAV_BYTES / 3) * 4 || raw.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(raw))
    throw new Refusal("The recording is invalid or too long.");
  const buf = Buffer.from(raw, "base64");
  if (buf.length <= 44 || buf.length > SPEECH_WAV_BYTES || buf.length % 2 || buf.toString("ascii", 0, 4) !== "RIFF" ||
      buf.readUInt32LE(4) !== buf.length - 8 || buf.toString("ascii", 8, 16) !== "WAVEfmt " || buf.readUInt32LE(16) !== 16 ||
      buf.readUInt16LE(20) !== 1 || buf.readUInt16LE(22) !== 1 || buf.readUInt32LE(24) !== SPEECH_SAMPLE_RATE ||
      buf.readUInt32LE(28) !== SPEECH_SAMPLE_RATE * 2 || buf.readUInt16LE(32) !== 2 || buf.readUInt16LE(34) !== 16 ||
      buf.toString("ascii", 36, 40) !== "data" || buf.readUInt32LE(40) !== buf.length - 44)
    throw new Refusal("The recording isn’t 16 kHz mono PCM audio.");
  return buf;
}

async function status(): Promise<SpeechStatus> {
  const { language, model: choice } = settings();
  const chosen = speechModelFor(choice);
  // Hashing a large model the first time can take a few seconds on a slow disk.
  const active = await usableModel(chosen, AbortSignal.timeout(30_000));
  const downloaded = (await Promise.all(SPEECH_MODEL_TABLE.map(present))).some(Boolean);
  const desktop = host().available;
  const unavailable = !desktop ? "Local microphone capture is available in the Phaethon desktop app."
    : bundledSpeechError();
  const canPrepare = !unavailable;
  const reason = unavailable ?? (!active ? "Voice input prepares automatically the first time you record." : undefined);
  const choiceBytes = Object.fromEntries(SPEECH_MODEL_CHOICES.map(([id]) => [id, speechModelFor(id).bytes])) as Record<SpeechModelChoice, number>;
  const choiceNames = Object.fromEntries(SPEECH_MODEL_CHOICES.map(([id]) => [id, speechModelFor(id).name])) as Record<SpeechModelChoice, string>;
  return {
    desktop, canPrepare, choice, model: chosen.name, modelBytes: chosen.bytes, modelInstalled: active === chosen, choiceBytes, choiceNames,
    ...(active && active !== chosen ? { fallback: { name: active.name, older: rank(active) < rank(chosen) } } : {}),
    downloaded, language, ready: !reason, reason,
  };
}

const MEETING_IDLE_MS = 6 * 60 * 60 * 1000;
const DICTATION_IDLE_MS = 30 * 60 * 1000;
const SINGLE_CLIP_IDLE_MS = 110_000;

// A meeting reuses the original permission for a single, continuous stream.
// Dictation remains single-shot or continuous. A lost renderer or abandoned
// paused session cannot keep capture locked indefinitely.
function arm(current: Capture) {
  clearTimeout(current.timer);
  const ms = current.continuous
    ? (current.write ? MEETING_IDLE_MS : DICTATION_IDLE_MS)
    : SINGLE_CLIP_IDLE_MS;
  current.timer = setTimeout(() => void finish(current), ms);
  current.timer.unref?.();
}

async function finish(current: Capture): Promise<void> {
  if (capture === current) capture = undefined;
  clearTimeout(current.timer);
  current.abort.abort();
  await host().call({ op: "microphoneRelease", id: current.id }).catch(() => {});
}

commands({
  speech_status: status,
  speech_set_language: ({ language }: { language: unknown }) => {
    if (!host().available) throw new Refusal("That needs the Phaethon desktop app.");
    if (!isSpeechLanguage(language)) throw new Refusal("Choose a supported speech language.");
    save({ ...settings(), language });
    return status();
  },
  speech_set_model: ({ model }: { model: unknown }) => {
    if (!host().available) throw new Refusal("That needs the Phaethon desktop app.");
    if (!isSpeechModelChoice(model)) throw new Refusal("Choose a supported speech model.");
    save({ ...settings(), model });
    return status();
  },
  /** Download the chosen model now; the model in use keeps working until it is verified. */
  speech_download: async (input: { onProgress?: Channel<number> } = {}, ctx) => {
    if (!host().available) throw new Refusal("That needs the Phaethon desktop app.");
    const unavailable = bundledSpeechError();
    if (unavailable) throw new Refusal(unavailable);
    const chosen = speechModelFor(settings().model);
    if (!(await isVerified(chosen, ctx.signal))) await download(chosen, ctx.signal, (bytes) => input.onProgress?.send(bytes));
    await removeOthers(chosen);
    return status();
  },
  speech_clear_setup: async () => {
    if (!host().available) throw new Refusal("That needs the Phaethon desktop app.");
    if (capture) throw new Refusal("Stop the recording before removing the speech download.");
    if (downloads.size) throw new Refusal("Wait for the speech model to finish downloading.");
    await releaseBundledSpeech();
    for (const model of SPEECH_MODEL_TABLE) {
      verified.delete(speechModelPath(model));
      await fsp.rm(speechModelPath(model), { force: true });
    }
    return status();
  },
  speech_prepare: async (input: { continuous?: boolean; meeting?: RecordingInfo; space?: unknown; id?: unknown; onProgress?: Channel<number> } = {}, ctx) => {
    if (!host().available) throw new Refusal("That needs the Phaethon desktop app.");
    if (capture) throw new Refusal("A recording is already running. Stop it first.");
    const id = typeof input.id === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(input.id) ? input.id : randomUUID();
    const current: Capture = { id, continuous: input.continuous === true || !!input.meeting, abort: new AbortController(), stage: "preparing", context: "", previous: "" };
    if (input.meeting) {
      current.write = meetingWriter(input.meeting);
      current.space = input.meeting.space;
    }
    const { meeting } = input;
    const { language } = settings();
    current.context = contextSentences(meeting ? captureContext(meeting.space, meeting.folder, meeting.title) : captureContext(input.space), !meeting,
      language === "en" || language === "auto");
    capture = current;
    // A crashed renderer must not block subsequent microphone requests.
    ctx.signal.addEventListener("abort", () => void finish(current), { once: true, signal: current.abort.signal });
    const session = AbortSignal.any([ctx.signal, current.abort.signal]);
    let signal = AbortSignal.any([session, AbortSignal.timeout(300_000)]);
    try {
      const unavailable = bundledSpeechError();
      if (unavailable) throw new Refusal(unavailable);
      const chosen = speechModelFor(settings().model);
      current.model = await usableModel(chosen, signal);
      signal.throwIfAborted();
      if (!current.model) {
        // A first recording waits for the download, which can take longer than the rest of setup.
        await download(chosen, session, (bytes) => input.onProgress?.send(bytes));
        current.model = chosen;
        signal = AbortSignal.any([session, AbortSignal.timeout(300_000)]);
      }
      if (current.model === chosen) await removeOthers(chosen);
      signal.throwIfAborted();
      try {
        await host().call({ op: "microphoneGrant", id: current.id });
      } catch (error) {
        if (error instanceof Refusal) throw error;
        if (error instanceof Error && error.message) throw new Refusal(error.message);
        throw error;
      }
      signal.throwIfAborted();
      current.stage = "capture";
      arm(current);
      return { id: current.id };
    } catch (error) {
      await finish(current);
      if (error instanceof Refusal) throw error;
      throw new Refusal("Couldn’t start microphone capture.");
    }
  },
  speech_cancel: async ({ id }: { id: unknown }) => { if (capture && capture.id === id) await finish(capture); },
  speech_microphone_acquired: async ({ id }: { id: unknown }) => {
    if (capture?.id === id && capture?.stage === "capture") await host().call({ op: "microphoneRelease", id: capture.id });
  },
  speech_checkpoint: ({ id, text, notes, finished, seconds }: { id: string; text: string; notes: string; finished: boolean; seconds?: number }) => {
    if (!capture?.write || id !== capture.id || capture.stage !== "capture") throw new Refusal("The recording session ended.");
    arm(capture);
    return capture.write(text, notes, finished === true, seconds);
  },
  speech_transcribe: async ({ id, wav }: { id: unknown; wav: unknown }, ctx) => {
    const current = capture;
    if (!current || current.id !== id || current.stage !== "capture") throw new Refusal("Start a new recording to transcribe audio.");
    current.stage = "transcribing";
    clearTimeout(current.timer);
    const signal = AbortSignal.any([current.abort.signal, ctx.signal, AbortSignal.timeout(180_000)]);
    try {
      await host().call({ op: "microphoneRelease", id });
      const model = current.model;
      if (!model) throw new Refusal("Start a new recording to transcribe audio.");
      await verifyModel(model, signal);
      const { language } = settings();
      const prompt = speechPrompt(current.context, current.previous);
      const raw = await transcribeBundled({ file: speechModelPath(model), bytes: model.bytes }, decodeSpeechWav(wav), { language, prompt }, signal);
      let text = cleanTranscript(raw, { english: language === "en" || (language === "auto" && looksEnglish(raw)) });
      if (echoesPrompt(text, prompt)) text = "";
      if (text) current.previous = text;
      return { text };
    } catch (error) {
      if (error instanceof Refusal) throw error;
      throw new Refusal(signal.aborted ? "The transcription was cancelled or timed out." : "Couldn’t transcribe the recording. Try again.");
    } finally {
      if (current.continuous && capture === current && !current.abort.signal.aborted) {
        current.stage = "capture";
        arm(current);
      } else await finish(current);
    }
  },
});
