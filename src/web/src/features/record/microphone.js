// Runs on the audio thread, including when another tab has focus. Send a
// contiguous segment at a quiet boundary, with a hard cap below Whisper's
// 30 s window. Reporting progress never transfers a second copy of the PCM.
class LectureMicrophone extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(29 * sampleRate);
    this.length = this.elapsed = this.quiet = this.meter = 0;
    this.peak = this.power = 0;
    this.paused = false;
    this.port.onmessage = ({ data }) => {
      this.paused = data !== "resume";
      if (data === "stop") {
        this.flush();
        this.port.postMessage({ done: true });
      }
    };
  }
  flush() {
    if (this.length && this.peak > 0.003) {
      const samples = this.buffer.slice(0, this.length);
      this.port.postMessage({ samples, at: (this.elapsed - this.length) / sampleRate }, [samples.buffer]);
    }
    this.length = this.peak = this.quiet = 0;
  }
  process(inputs) {
    if (this.paused) return true;
    const data = inputs[0]?.[0];
    if (!data) return true;
    for (const sample of data) {
      this.buffer[this.length++] = sample;
      this.elapsed++;
      const value = Math.abs(sample);
      this.peak = Math.max(this.peak, value);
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
