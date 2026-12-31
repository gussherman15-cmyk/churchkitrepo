'use strict';

// The listener protocol is always a single 16 kHz mono stream, regardless of
// how many capture devices are open or what sample rates their drivers use.
class AudioCueMixer {
  constructor(onDisconnect) {
    this.onDisconnect = onDisconnect;
    this.inputs = new Map();
    this.context = new AudioContext({sampleRate: 16000});
    this.closed = false;
  }

  async prepare() {
    await this.context.resume();
    if (this.context.state !== 'running' || this.context.sampleRate !== 16000) {
      throw Error('Could not start the 16 kHz audio mixer.');
    }
    await this.context.audioWorklet.addModule('/audio-pcm.js');
    this.processor = new AudioWorkletNode(this.context, 'audio-cue-pcm', {
      channelCount: 1, channelCountMode: 'explicit', outputChannelCount: [1]
    });
  }

  async add(id, getVolume) {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: {exact: id},
        echoCancellation: false, noiseSuppression: false, autoGainControl: false
      },
      video: false
    });
    try {
      // The permission request can complete after the operator presses Stop.
      if (this.closed) return;
      const track = stream.getAudioTracks()[0];
      if (!track || track.readyState !== 'live') throw Error('Microphone disconnected.');
      const actual = track.getSettings().deviceId || id;
      if (Array.from(this.inputs.values()).some(input => input.actual === actual)) {
        throw Error('This microphone is already in the mix.');
      }
      if (actual !== id) throw Error('The selected microphone is unavailable. Refresh devices.');
      const source = this.context.createMediaStreamSource(stream);
      const analyser = this.context.createAnalyser();
      analyser.fftSize = 2048;
      analyser.channelCountMode = 'explicit';
      analyser.channelCount = 1;
      const gain = this.context.createGain();
      gain.gain.value = getVolume();
      source.connect(analyser).connect(gain).connect(this.processor);
      const samples = new Float32Array(analyser.fftSize);
      this.inputs.set(id, {actual, stream, source, analyser, gain, samples, track});
      track.onended = () => {
        if (!this.inputs.has(id)) return;
        this.remove(id);
        this.onDisconnect(id);
      };
    } finally {
      if (this.inputs.get(id)?.stream !== stream) {
        for (const track of stream.getTracks()) track.stop();
      }
    }
  }

  setVolume(id, value) {
    const input = this.inputs.get(id);
    if (input) input.gain.gain.setTargetAtTime(value, this.context.currentTime, 0.005);
  }

  level(id) {
    const input = this.inputs.get(id);
    if (!input || input.track.muted) return 0;
    const {analyser, samples} = input;
    analyser.getFloatTimeDomainData(samples);
    let peak = 0;
    for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
    return Math.round(Math.min(peak, 1) * 100);
  }

  start(onFrame, onError) {
    this.processor.port.onmessage = event => onFrame(event.data);
    this.processor.onprocessorerror = () => onError('Audio processing stopped. Start the broadcast again.');
    // The worklet only sends PCM to the app. Its speaker output contains zeros.
    this.processor.connect(this.context.destination);
    this.processor.port.postMessage('start');
  }

  remove(id) {
    const input = this.inputs.get(id);
    if (!input) return;
    this.inputs.delete(id);
    input.track.onended = null;
    for (const track of input.stream.getTracks()) track.stop();
    input.source.disconnect();
    input.analyser.disconnect();
    input.gain.disconnect();
  }

  close() {
    this.closed = true;
    for (const id of this.inputs.keys()) this.remove(id);
    if (this.processor) {
      this.processor.port.onmessage = this.processor.onprocessorerror = null;
      this.processor.port.close();
      this.processor.disconnect();
    }
    void this.context.close().catch(() => {});
  }
}
