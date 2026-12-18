import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { tempHome, call, channel } from "../../../tests/harness.ts";
import { SPEECH_SAMPLE_RATE } from "../../shared/speech.ts";
import { spacesRoot } from "../core/vault.ts";
import { host, setHost, type Host } from "../host.ts";
import { editFolder, folderRoots, folders } from "../notebooks/folders.ts";
import { handlerFor, Refusal } from "../rpc/registry.ts";
import { createSpace } from "../spaces/meta.ts";
import { transcribeBundled } from "./bundled.ts";
import { decodeSpeechWav, downloadLimitMs } from "./local.ts";
import { installVerifiedFile, speechModelFor, speechModelPath, SPEECH_MODEL_TABLE, type SpeechModel } from "./model.ts";

// The speech engine itself is native; these tests cover what happens around it.
vi.mock("./bundled.ts", () => ({ bundledSpeechError: () => undefined, releaseBundledSpeech: async () => {}, transcribeBundled: vi.fn() }));

const env = tempHome("phaethon-speech-tests-");
const defaultHost: Host = host();
afterEach(() => setHost(defaultHost));
afterAll(() => env.cleanup());

/** Put a small stand-in for `model` on disk and make the table expect it; returns the undo. */
function fakeModel(model: SpeechModel, content: string): () => void {
  const file = speechModelPath(model);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return expectModel(model, content);
}
function expectModel(model: SpeechModel, content: string): () => void {
  const { bytes, sha256 } = model;
  model.bytes = Buffer.byteLength(content);
  model.sha256 = createHash("sha256").update(content).digest("hex");
  return () => Object.assign(model, { bytes, sha256 });
}
const tiny = speechModelFor("fast");
const desktop = (): Host => ({ available: true, call: async () => undefined as never, on: () => () => {} });

function wavFixture(): Buffer {
  const header = Buffer.alloc(52);
  header.write("RIFF");
  header.writeUInt32LE(header.length - 8, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(SPEECH_SAMPLE_RATE, 24);
  header.writeUInt32LE(SPEECH_SAMPLE_RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(8, 40);
  return header;
}

describe("local speech input", () => {
  it("shows setup and refuses microphone use without a desktop, consent and a verified provider", async () => {
    expect(await call("speech_status")).toMatchObject({ desktop: false, ready: false, modelInstalled: false });
    await expect(call("speech_prepare")).rejects.toThrow("That needs the Phaethon desktop app.");
    await expect(call("speech_transcribe", { id: "unsolicited", wav: wavFixture().toString("base64") })).rejects.toThrow("Start a new recording");
  });

  it("accepts only a bounded mono PCM recording of the expected format", () => {
    const audio = wavFixture();
    expect(decodeSpeechWav(audio.toString("base64"))).toEqual(audio);
    expect(() => decodeSpeechWav("untrusted path.wav")).toThrow("invalid or too long");
    audio.writeUInt16LE(2, 22);
    expect(() => decodeSpeechWav(audio.toString("base64"))).toThrow("16 kHz mono PCM");
    expect(() => decodeSpeechWav(wavFixture().subarray(0, 44).toString("base64"))).toThrow("16 kHz mono PCM");
  });

  it("installs verified model weights atomically and keeps the previous file on verification failure", async () => {
    const target = path.join(env.home, "weights", "fixture.bin");
    const bytes = Buffer.from("verified sample");
    const expected = { bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
    const progress: number[] = [];
    await installVerifiedFile(target, new Blob([bytes]).stream(), expected, new AbortController().signal, (n) => progress.push(n));
    expect(fs.readFileSync(target)).toEqual(bytes);
    expect(progress.at(-1)).toBe(bytes.length);
    const corrupt = Buffer.from(bytes);
    corrupt[0] = 0;
    await expect(installVerifiedFile(target, new Blob([corrupt]).stream(), expected, new AbortController().signal, () => {})).rejects.toThrow("integrity check");
    await expect(installVerifiedFile(target, new Blob([bytes, bytes]).stream(), expected, new AbortController().signal, () => {})).rejects.toThrow("exceeded its verified size");
    expect(fs.readFileSync(target)).toEqual(bytes);
    expect(fs.readdirSync(path.dirname(target))).toEqual(["fixture.bin"]);
  });

  it("cleans up a cancelled download", async () => {
    const target = path.join(env.home, "cancelled", "fixture.bin");
    const controller = new AbortController();
    const bytes = Buffer.alloc(256 * 1024);
    const hash = createHash("sha256").update(bytes).digest("hex");
    await expect(installVerifiedFile(target, new Blob([bytes]).stream(), { bytes: bytes.length, sha256: hash }, controller.signal, () => controller.abort())).rejects.toThrow();
    expect(fs.readdirSync(path.dirname(target))).toEqual([]);
  });

  it("keeps the language and drops an engine an earlier build stored", async () => {
    const settingsFile = path.join(env.appData, "speech", "settings.json");
    fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
    fs.writeFileSync(settingsFile, JSON.stringify({ version: 1, language: "fr", engine: { path: "/usr/local/bin/whisper-cli", stamp: "1" } }));
    setHost({ available: true, call: async () => undefined as never, on: () => () => {} });
    try {
      expect(await call("speech_status")).toMatchObject({ language: "fr" });
      expect(await call("speech_status")).not.toHaveProperty("engine");
      await call("speech_set_language", { language: "de" });
      expect(JSON.parse(fs.readFileSync(settingsFile, "utf8"))).toEqual({ version: 1, language: "de", model: "standard" });
    } finally {
      fs.rmSync(settingsFile, { force: true });
    }
  });

  it("does not expose removed speech engine registration commands", () => {
    expect(handlerFor("speech_choose_engine")).toBeUndefined();
    expect(handlerFor("speech_register_engine")).toBeUndefined();
  });

  it("preserves microphoneGrant error messages when starting capture", async () => {
    const standard = speechModelFor("standard");
    const restore = fakeModel(standard, "small-model-fixture");

    setHost({
      available: true,
      async call(op) {
        if (op.op === "microphoneGrant") throw new Error("Microphone permission denied by macOS.");
        return undefined as never;
      },
      on: () => () => {},
    });

    try {
      await expect(call("speech_prepare")).rejects.toThrow("Microphone permission denied by macOS.");
    } finally {
      restore();
      fs.rmSync(speechModelPath(standard), { force: true });
    }
  });

  it("gives every model's download a time limit a timer accepts", () => {
    // A model's size over 100 is a fraction for all three, and a timer refuses a fraction: no model could be downloaded.
    for (const model of SPEECH_MODEL_TABLE) {
      const ms = downloadLimitMs(model);
      expect(Number.isInteger(ms)).toBe(true);
      expect(ms).toBeGreaterThanOrEqual(Math.max(300_000, model.bytes / 100));
      expect(() => AbortSignal.timeout(ms)).not.toThrow();
    }
    expect(downloadLimitMs({ bytes: 574_041_195 })).toBe(5_740_412);
    expect(downloadLimitMs({ bytes: 1 })).toBe(300_000);
  });

  it("means Standard when no model was chosen, and saves the choice readably", async () => {
    const settingsFile = path.join(env.appData, "speech", "settings.json");
    setHost(desktop());
    try {
      expect(await call("speech_status")).toMatchObject({ choice: "standard", model: "Whisper Small multilingual", modelBytes: 190_085_487,
        choiceBytes: { fast: 32_152_673, standard: 190_085_487, best: 574_041_195 },
        choiceNames: { fast: "Whisper Tiny multilingual", standard: "Whisper Small multilingual", best: "Whisper Large v3 Turbo" }, ready: false, downloaded: false });
      expect(await call("speech_set_model", { model: "fast" })).toMatchObject({ choice: "fast", model: "Whisper Tiny multilingual", modelBytes: 32_152_673 });
      expect(await call("speech_set_model", { model: "best" })).toMatchObject({ choice: "best", model: "Whisper Large v3 Turbo", modelBytes: 574_041_195 });
      const text = fs.readFileSync(settingsFile, "utf8");
      expect(text).toBe(JSON.stringify({ version: 1, language: "auto", model: "best" }, null, 2) + "\n");
      await expect(call("speech_set_model", { model: "tiny" })).rejects.toThrow("Choose a supported speech model.");
    } finally {
      fs.rmSync(settingsFile, { force: true });
    }
  });

  it("keeps an older install transcribing with Tiny, with the space, folder and earlier text as context", async () => {
    const restore = fakeModel(tiny, "tiny-model-fixture");
    const download = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network in tests"));
    const transcribe = vi.mocked(transcribeBundled);
    setHost(desktop());
    const space = createSpace("Biology 101").id;
    const { id: folder } = editFolder({ space, folder: { id: "", name: "Cell Biology", icon: "folder", hue: 200 } });
    try {
      expect(await call("speech_status")).toMatchObject({ ready: true, modelInstalled: false, fallback: { name: "Whisper Tiny multilingual", older: true }, downloaded: true });
      const { id } = await call<{ id: string }>("speech_prepare", { meeting: { space, folder, day: "2026-12-16", title: "Krebs cycle" }, continuous: true });
      expect(download).not.toHaveBeenCalled();

      transcribe.mockResolvedValueOnce("Um, so the the Krebs cycle makes NADH.");
      expect(await call("speech_transcribe", { id, wav: wavFixture().toString("base64") })).toEqual({ text: "So the Krebs cycle makes NADH." });
      expect(transcribe.mock.calls[0]![0]).toEqual({ file: speechModelPath(tiny), bytes: tiny.bytes });
      expect(transcribe.mock.calls[0]![2]).toEqual({ language: "auto",
        prompt: "A recording made in Biology 101, in the folder Cell Biology. Title: Krebs cycle." });

      transcribe.mockResolvedValueOnce(" [BLANK_AUDIO]");
      expect(await call("speech_transcribe", { id, wav: wavFixture().toString("base64") })).toEqual({ text: "" });
      // Whisper reading its prompt back on silence is dropped too.
      transcribe.mockResolvedValueOnce("Title: Krebs cycle.");
      expect(await call("speech_transcribe", { id, wav: wavFixture().toString("base64") })).toEqual({ text: "" });
      expect(transcribe.mock.calls[2]![2].prompt).toBe("A recording made in Biology 101, in the folder Cell Biology. Title: Krebs cycle. So the Krebs cycle makes NADH.");
      await call("speech_cancel", { id });
    } finally {
      restore();
      download.mockRestore();
      transcribe.mockReset();
      fs.rmSync(speechModelPath(tiny), { force: true });
    }
  });

  it("gives dictation its space's name only, and nothing for a space that isn't there", async () => {
    const restore = fakeModel(speechModelFor("standard"), "small-model-fixture");
    const transcribe = vi.mocked(transcribeBundled).mockResolvedValue("Send the notes.");
    setHost(desktop());
    const space = createSpace("History of Art").id;
    try {
      let { id } = await call<{ id: string }>("speech_prepare", { space, continuous: true });
      await call("speech_transcribe", { id, wav: wavFixture().toString("base64") });
      expect(transcribe.mock.calls.at(-1)![2]).toEqual({ language: "auto", prompt: "A message written in History of Art." });
      await call("speech_cancel", { id });
      ({ id } = await call<{ id: string }>("speech_prepare", { space: "../outside", continuous: true }));
      await call("speech_transcribe", { id, wav: wavFixture().toString("base64") });
      expect(transcribe.mock.calls.at(-1)![2]).toEqual({ language: "auto", prompt: undefined });
      await call("speech_cancel", { id });
    } finally {
      restore();
      transcribe.mockReset();
      fs.rmSync(speechModelPath(speechModelFor("standard")), { force: true });
    }
  });

  it("downloads the chosen model with progress, then removes the one it replaces", async () => {
    const standard = speechModelFor("standard");
    const restoreTiny = fakeModel(tiny, "tiny-model-fixture");
    const weights = "verified small weights";
    const restoreStandard = expectModel(standard, weights);
    const fetched: string[] = [];
    const download = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      fetched.push(String(url));
      return new Response(weights, { status: 200 });
    });
    setHost(desktop());
    const progress = channel<number>();
    try {
      const after = await call<Record<string, unknown>>("speech_download", { onProgress: progress });
      expect(fetched).toEqual(["https://huggingface.co/ggerganov/whisper.cpp/resolve/f281eb45af861ab5e5297d23694b7d46e090c02c/ggml-small-q5_1.bin"]);
      expect(after).toMatchObject({ ready: true, modelInstalled: true, downloaded: true });
      expect(after).not.toHaveProperty("fallback");
      expect(progress.messages.at(-1)).toBe(Buffer.byteLength(weights));
      expect(fs.existsSync(speechModelPath(tiny))).toBe(false);
      expect(fs.readFileSync(speechModelPath(standard), "utf8")).toBe(weights);
      await call("speech_clear_setup");
      expect(fs.existsSync(speechModelPath(standard))).toBe(false);
    } finally {
      restoreTiny();
      restoreStandard();
      download.mockRestore();
      fs.rmSync(speechModelPath(standard), { force: true });
      fs.rmSync(speechModelPath(tiny), { force: true });
    }
  });
});

describe("chat folders validation", () => {
  it("refuses corrupt folders.json instead of throwing a raw parse error", () => {
    const space = "corrupt-folders";
    const dir = path.join(spacesRoot(), space, ".phaethon");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "folders.json"), "{not valid json");
    expect(() => folders(space)).toThrow(Refusal);
    expect(() => folders(space)).toThrow("Couldn’t read this space’s chat folders.");
  });

  it("prefixes reserved space root directory names when creating chat folders", () => {
    const space = "reserved-folders";
    fs.mkdirSync(path.join(spacesRoot(), space), { recursive: true });
    for (const name of ["Files", "Notes", "Study", "Courses", "Attachments"]) {
      const { id } = editFolder({ space, folder: { id: "", name, icon: "folder", hue: 200 } });
      expect(folderRoots(space)[id]).toBe(`_${name}`);
    }
    // Written readably, as every other file in the space's .phaethon folder.
    const text = fs.readFileSync(path.join(spacesRoot(), space, ".phaethon", "folders.json"), "utf8");
    expect(text).toBe(JSON.stringify(JSON.parse(text), null, 2) + "\n");
    expect(JSON.parse(text).items[0]).toMatchObject({ name: "Files", icon: "folder", hue: 200 });
  });
});
