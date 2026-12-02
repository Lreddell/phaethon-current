import { createRequire } from "node:module";
import { availableParallelism } from "node:os";
import type { SpeechLanguage } from "../../shared/speech.ts";
import { Refusal } from "../rpc/registry.ts";
import { speechModel } from "./model.ts";

type Whisper = {
  WhisperContext: new (options: { filePath: string; useGpu: boolean; maxModelBytes: number }) => {
    transcribeData(audio: ArrayBuffer, options: { language: SpeechLanguage; maxThreads: number }): {
      stop: () => Promise<void>;
      promise: Promise<{ result: string; isAborted: boolean }>;
    };
    release: () => Promise<void>;
  };
};

const require = createRequire(import.meta.url);
const packageName = `@fugood/node-whisper-${process.platform}-${process.arch}`;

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
  const { WhisperContext } = require(packageName) as Whisper;
  const context = new WhisperContext({ filePath: model, useGpu: false, maxModelBytes: speechModel.bytes });
  try {
    // The stable Linux binding accepts ArrayBuffer. Copy only the PCM bytes so
    // the engine cannot see the WAV header or unrelated bytes from the Buffer pool.
    const pcm = new Uint8Array(wav.subarray(44)).buffer;
    const job = context.transcribeData(pcm, { language, maxThreads: Math.min(4, availableParallelism()) });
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
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  } finally {
    await context.release();
  }
}
