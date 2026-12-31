'use strict';

// One mono input bus, already resampled by Web Audio. Leave the output silent
// so that the operator's speakers never play the microphone mix.
class AudioCuePCM extends AudioWorkletProcessor {
  constructor() {
    super();
    this.samples = new Int16Array(1600); // 100 ms at 16 kHz
    this.offset = 0;
    this.peak = 0;
    this.live = false;
    this.port.onmessage = event => { this.live = event.data === 'start'; };
  }

  process(inputs) {
    const channel = inputs[0][0];
    if (!this.live || !channel) return true;
    for (let i = 0; i < channel.length; i++) {
      const sample = channel[i];
      // Preserve normal levels and gently limit loud overlapping voices.
      const value = Math.abs(sample) <= 0.85 ? sample :
        Math.sign(sample) * (0.85 + 0.15 * Math.tanh((Math.abs(sample) - 0.85) / 0.15));
      this.peak = Math.max(this.peak, Math.abs(value));
      this.samples[this.offset++] = value * 32767;
      if (this.offset === this.samples.length) {
        const buffer = this.samples.buffer;
        this.port.postMessage({buffer, peak: Math.round(this.peak * 100)}, [buffer]);
        this.samples = new Int16Array(1600);
        this.offset = 0;
        this.peak = 0;
      }
    }
    return true;
  }
}
registerProcessor('audio-cue-pcm', AudioCuePCM);
