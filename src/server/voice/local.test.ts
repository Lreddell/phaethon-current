import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { tempHome, call } from "../../../tests/harness.ts";
import { SPEECH_SAMPLE_RATE } from "../../shared/speech.ts";
import { fileStamp } from "../core/fsx.ts";
import { spacesRoot } from "../core/vault.ts";
import { host, setHost, type Host } from "../host.ts";
import { editFolder, folderRoots, folders } from "../notebooks/folders.ts";
import { handlerFor, Refusal } from "../rpc/registry.ts";
import { decodeSpeechWav } from "./local.ts";
import { installVerifiedFile, speechModel, speechModelPath } from "./model.ts";

const env = tempHome("phaethon-speech-tests-");
const defaultHost: Host = host();
afterEach(() => setHost(defaultHost));
afterAll(() => env.cleanup());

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
    await expect(call("speech_prepare")).rejects.toThrow("isn’t permitted");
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

  it("does not expose removed speech engine registration commands", () => {
    expect(handlerFor("speech_choose_engine")).toBeUndefined();
    expect(handlerFor("speech_register_engine")).toBeUndefined();
  });

  it("preserves microphoneGrant error messages when starting capture", async () => {
    const modelFile = speechModelPath();
    const settingsFile = path.join(env.appData, "speech", "settings.json");
    const engineName = process.platform === "win32" ? "whisper-cli.exe" : "whisper-cli";
    const enginePath = path.join(env.home, "bin", engineName);
    fs.mkdirSync(path.dirname(modelFile), { recursive: true });
    fs.mkdirSync(path.dirname(enginePath), { recursive: true });
    const sample = Buffer.from("tiny-model-fixture");
    fs.writeFileSync(modelFile, sample);
    fs.writeFileSync(enginePath, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const realEngine = fs.realpathSync(enginePath);
    const stamp = fileStamp(fs.statSync(realEngine, { bigint: true }));
    fs.writeFileSync(settingsFile, JSON.stringify({ version: 1, language: "auto", engine: { path: realEngine, stamp } }));

    const origBytes = speechModel.bytes;
    const origSha = speechModel.sha256;
    speechModel.bytes = sample.length;
    speechModel.sha256 = createHash("sha256").update(sample).digest("hex");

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
      speechModel.bytes = origBytes;
      speechModel.sha256 = origSha;
      fs.rmSync(modelFile, { force: true });
      fs.rmSync(settingsFile, { force: true });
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
  });
});
