import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { appFiles } from "../core/vault.ts";
import { Refusal } from "../rpc/registry.ts";
import type { SpeechModelChoice } from "../../shared/speech.ts";

export type SpeechModel = {
  /** What the user picks; Tiny is only kept working for installs that predate the choice. */
  choice: SpeechModelChoice | "legacy";
  name: string;
  filename: string;
  revision: string;
  bytes: number;
  sha256: string;
};

/** Every Whisper model Phaethon knows, pinned by commit and verified by size and SHA-256 (from the Hugging Face LFS pointers). */
export const SPEECH_MODEL_TABLE: SpeechModel[] = [
  { choice: "standard", name: "Whisper Small multilingual", filename: "ggml-small-q5_1.bin", revision: "f281eb45af861ab5e5297d23694b7d46e090c02c",
    bytes: 190_085_487, sha256: "ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb" },
  { choice: "best", name: "Whisper Large v3 Turbo", filename: "ggml-large-v3-turbo-q5_0.bin", revision: "5359861c739e955e79d9a303bcbc70fb988958b1",
    bytes: 574_041_195, sha256: "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2" },
  { choice: "legacy", name: "Whisper Tiny multilingual", filename: "ggml-tiny-q5_1.bin", revision: "f281eb45af861ab5e5297d23694b7d46e090c02c",
    bytes: 32_152_673, sha256: "818710568da3ca15689e31a743197b520007872ff9576237bda97bd1b469c3d7" },
];

export function speechModelFor(choice: SpeechModelChoice): SpeechModel {
  return SPEECH_MODEL_TABLE.find((model) => model.choice === choice)!;
}
export const speechModelPath = (model: SpeechModel) => appFiles.speechModel(model.filename);

function allowedHost(hostname: string): boolean {
  return hostname === "huggingface.co" || hostname.endsWith(".huggingface.co") || hostname.endsWith(".hf.co");
}

async function modelStream(model: SpeechModel, signal: AbortSignal): Promise<ReadableStream<Uint8Array>> {
  let url = new URL(`https://huggingface.co/ggerganov/whisper.cpp/resolve/${model.revision}/${model.filename}`);
  for (let hop = 0; hop < 5; hop++) {
    if (url.protocol !== "https:" || url.port || !allowedHost(url.hostname) || url.username || url.password) break;
    let response: Response;
    try { response = await fetch(url, { signal, redirect: "manual" }); }
    catch { throw new Refusal("Couldn’t download the speech model. Check your internet connection."); }
    if (response.status === 200 && response.body) return response.body;
    await response.body?.cancel().catch(() => {});
    const next = response.headers.get("location");
    if (response.status < 300 || response.status >= 400 || !next) break;
    url = new URL(next, url);
  }
  throw new Refusal("The model host returned an unexpected download response.");
}

export async function installSpeechModel(model: SpeechModel, signal: AbortSignal, progress: (bytes: number) => void): Promise<void> {
  await installVerifiedFile(speechModelPath(model), await modelStream(model, signal), model, signal, progress);
}

async function renameFile(from: string, to: string, signal: AbortSignal): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (process.platform !== "win32" || (code !== "EPERM" && code !== "EBUSY") || attempt >= 5) throw error;
      signal.throwIfAborted();
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          clearTimeout(timer);
          reject(signal.reason);
        };
        const timer = setTimeout(() => {
          signal.removeEventListener("abort", onAbort);
          resolve();
        }, 100 * (attempt + 1));
        signal.addEventListener("abort", onAbort, { once: true });
      });
    }
  }
}

/** Stream under a strict size cap and rename only after verification. */
export async function installVerifiedFile(file: string, stream: ReadableStream<Uint8Array>, expected: { bytes: number; sha256: string }, signal: AbortSignal, progress: (bytes: number) => void): Promise<void> {
  const partial = `${file}.${randomUUID()}.download`;
  const reader = stream.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  const hash = createHash("sha256");
  let bytes = 0;
  let lastProgress = 0;
  try {
    signal.throwIfAborted();
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const handle = await fs.open(partial, "wx", 0o600);
    try {
      for (;;) {
        const { value, done } = await reader.read();
        signal.throwIfAborted();
        if (done) break;
        bytes += value.length;
        if (bytes > expected.bytes) throw new Refusal("The model download exceeded its verified size.");
        hash.update(value);
        if ((await handle.write(value)).bytesWritten !== value.length) throw new Refusal("Couldn’t save the model on this device.");
        if (bytes - lastProgress >= 256 * 1024) {
          progress(bytes);
          lastProgress = bytes;
        }
      }
      if (bytes !== expected.bytes || hash.digest("hex") !== expected.sha256) throw new Refusal("The speech model failed its integrity check.");
      await handle.sync();
    } finally { await handle.close(); }
    signal.throwIfAborted();
    await renameFile(partial, file, signal);
    progress(bytes);
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
    await fs.rm(partial, { force: true }).catch(() => {});
  }
}
