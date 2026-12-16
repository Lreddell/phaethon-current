import { createRequire } from "node:module";
import { availableParallelism } from "node:os";
import type { SpeechLanguage } from "../../shared/speech.ts";
import { onStop } from "../lifecycle.ts";
import { Refusal } from "../rpc/registry.ts";
import { speechModel } from "./model.ts";

type WhisperContextInstance = {
  transcribeData(audio: ArrayBuffer, options: { language: SpeechLanguage; maxThreads: number }): {
    stop: () => Promise<void>;
    promise: Promise<{ result: string; isAborted: boolean }>;
  };
  release: () => Promise<void>;
};

type Whisper = {
  WhisperContext: new (options: { filePath: string; useGpu: boolean; maxModelBytes: number }) => WhisperContextInstance;
};

const require = createRequire(import.meta.url);
const packageName = `@fugood/node-whisper-${process.platform}-${process.arch}`;
const IDLE_RELEASE_MS = 90_000;

let cached: { model: string; context: WhisperContextInstance } | undefined;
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

export async function transcribeBundled(model: string, wav: Buffer, language: SpeechLanguage, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  return serialize(async () => {
    signal.throwIfAborted();
    clearIdleTimer();
    if (cached && cached.model !== model) await releaseNow();
    if (!cached) {
      const { WhisperContext } = require(packageName) as Whisper;
      const context = new WhisperContext({ filePath: model, useGpu: false, maxModelBytes: speechModel.bytes });
      cached = { model, context };
    }
    // The stable Linux binding accepts ArrayBuffer. Copy only the PCM bytes so
    // the engine cannot see the WAV header or unrelated bytes from the Buffer pool.
    const pcm = new Uint8Array(wav.subarray(44)).buffer;
    const job = cached.context.transcribeData(pcm, { language, maxThreads: Math.min(4, availableParallelism()) });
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
      throw error;
    } finally {
      signal.removeEventListener("abort", cancel);
      if (cached) scheduleRelease();
    }
  });
}
