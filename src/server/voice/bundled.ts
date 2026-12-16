import { createRequire } from "node:module";
import { availableParallelism } from "node:os";
import type { SpeechLanguage } from "../../shared/speech.ts";
import { onStop } from "../lifecycle.ts";
import { Refusal } from "../rpc/registry.ts";

/** The options @fugood/node-whisper 1.1.3 reads (src/common.cpp, WhisperContext.cpp); see docs/LOCAL-SPEECH.md. */
type TranscribeOptions = { language: SpeechLanguage; maxThreads: number; prompt?: string };

type WhisperContextInstance = {
  transcribeData(audio: ArrayBuffer, options: TranscribeOptions): {
    stop: () => Promise<void>;
    promise: Promise<{ result: string; isAborted: boolean }>;
  };
  release: () => Promise<void>;
};

type Whisper = {
  WhisperContext: new (options: { filePath: string; useGpu: boolean; useFlashAttn?: boolean; maxModelBytes: number }) => WhisperContextInstance;
};

const require = createRequire(import.meta.url);
const packageName = `@fugood/node-whisper-${process.platform}-${process.arch}`;
const IDLE_RELEASE_MS = 90_000;

let cached: { model: string; context: WhisperContextInstance; gpu: boolean } | undefined;
// Only the Apple silicon build has a GPU backend (Metal); the default Windows and
// Linux builds are CPU only. If Metal fails once, this process stays on the CPU.
const GPU = process.platform === "darwin" && process.arch === "arm64";
let gpuFailed = false;
let idleTimer: NodeJS.Timeout | undefined;
let chain: Promise<void> = Promise.resolve();

function clearIdleTimer(): void {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = undefined;
  }
}

async function releaseNow(): Promise<void> {
  clearIdleTimer();
  const prev = cached;
  cached = undefined;
  if (prev) await prev.context.release().catch(() => {});
}

function scheduleRelease(): void {
  clearIdleTimer();
  idleTimer = setTimeout(() => {
    void serialize(() => releaseNow());
  }, IDLE_RELEASE_MS);
  idleTimer.unref?.();
}

function serialize<T>(task: () => Promise<T>): Promise<T> {
  const next = chain.then(task, task);
  chain = next.then(() => {}, () => {});
  return next;
}

onStop("voice: release cached whisper context", () => serialize(() => releaseNow()));

export function releaseBundledSpeech(): Promise<void> {
  return serialize(() => releaseNow());
}

export function bundledSpeechError(): string | undefined {
  try {
    if (typeof (require(packageName) as Whisper).WhisperContext === "function") return;
  } catch (error) {
    if (process.platform === "linux" && error instanceof Error && error.message.startsWith("libgomp.so.1:"))
      return "Voice input needs the OpenMP runtime. Install it through your system’s software manager or use Phaethon’s Debian package.";
  }
  return "Local voice input is unavailable in this build.";
}

function open(filePath: string, maxModelBytes: number): NonNullable<typeof cached> {
  const { WhisperContext } = require(packageName) as Whisper;
  if (GPU && !gpuFailed) {
    try { return { model: filePath, gpu: true, context: new WhisperContext({ filePath, useGpu: true, useFlashAttn: true, maxModelBytes }) }; }
    catch { gpuFailed = true; }
  }
  return { model: filePath, gpu: false, context: new WhisperContext({ filePath, useGpu: false, maxModelBytes }) };
}

export async function transcribeBundled(model: { file: string; bytes: number }, wav: Buffer, options: { language: SpeechLanguage; prompt?: string }, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  // The binding takes an ArrayBuffer. Copy only the PCM bytes so
  // the engine cannot see the WAV header or unrelated bytes from the Buffer pool.
  const pcm = new Uint8Array(wav.subarray(44)).buffer;
  const transcribe = async (): Promise<string> => {
    signal.throwIfAborted();
    clearIdleTimer();
    if (cached && cached.model !== model.file) await releaseNow();
    cached ??= open(model.file, model.bytes);
    const gpu = cached.gpu;
    const job = cached.context.transcribeData(pcm.slice(0), {
      language: options.language, maxThreads: Math.min(4, availableParallelism()), ...(options.prompt ? { prompt: options.prompt } : {}),
    });
    const cancel = () => { void job.stop().catch(() => {}); };
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
    try {
      const result = await job.promise;
      signal.throwIfAborted();
      if (result.isAborted) throw new Refusal("Voice input was cancelled.");
      const text = result.result.trim();
      if (text.length > 100_000) throw new Refusal("The transcription was too long to insert.");
      return text;
    } catch (error) {
      await releaseNow();
      // A Metal failure: transcribe this audio again on the CPU, and stay there.
      if (gpu && !signal.aborted && !(error instanceof Refusal)) {
        gpuFailed = true;
        return transcribe();
      }
      throw error;
    } finally {
      signal.removeEventListener("abort", cancel);
      if (cached) scheduleRelease();
    }
  };
  return serialize(transcribe);
}
