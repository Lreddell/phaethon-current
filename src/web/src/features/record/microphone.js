// Runs on the audio thread, including when another tab has focus. Send a
// contiguous segment at a quiet boundary, with a hard cap below Whisper's
// 30 s window. Reporting progress never transfers a second copy of the PCM.
class LectureMicrophone extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(29 * sampleRate);
    this.length = this.elapsed = this.quiet = this.meter = 0;
    this.overlap = this.power = 0;
    this.paused = false;
    this.port.onmessage = ({ data }) => {
      this.paused = data !== "resume";
      if (data === "stop") {
        this.flush();
        this.port.postMessage({ done: true, seconds: this.elapsed / sampleRate });
      }
    };
  }
  flush() {
    // Every sample, including very quiet speech, reaches the engine. A hard
    // split includes the last second again to give cut words their context.
    const carry = this.length === this.buffer.length && this.quiet < sampleRate / 4 ? sampleRate : 0;
    if (this.length > this.overlap) {
      const samples = this.buffer.slice(0, this.length);
      this.port.postMessage({ samples, overlap: this.overlap, at: (this.elapsed - this.length + this.overlap) / sampleRate }, [samples.buffer]);
    }
    if (carry) this.buffer.copyWithin(0, this.length - carry, this.length);
    this.length = this.overlap = carry;
    this.quiet = 0;
  }
  process(inputs) {
    if (this.paused) return true;
    const data = inputs[0]?.[0];
    if (!data) return true;
    for (const sample of data) {
      this.buffer[this.length++] = sample;
      this.elapsed++;
      const value = Math.abs(sample);
      this.power += sample * sample;
      this.quiet = value < 0.012 ? this.quiet + 1 : 0;
      if (this.length === this.buffer.length || (this.length >= 20 * sampleRate && this.quiet >= sampleRate / 4)) this.flush();
    }
    this.meter += data.length;
    if (this.meter >= sampleRate / 12) {
      this.port.postMessage({ seconds: this.elapsed / sampleRate, level: Math.min(1, Math.sqrt(this.power / this.meter) * 4) });
      this.meter = this.power = 0;
    }
    return true;
  }
}
registerProcessor("lecture-microphone", LectureMicrophone);
