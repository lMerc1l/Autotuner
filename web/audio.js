// Microphone in, reference notes out.

const RING = 2 ** 18;

export class Audio {
  /** onBlock() runs each time fresh samples are ready; onLost() when the mic goes away. */
  constructor({ onBlock, onLost }) {
    this.onBlock = onBlock;
    this.onLost = onLost;
    this.ring = new Float32Array(RING);
    this.written = 0;
    this.stream = null;
  }

  get sampleRate() {
    return this.ctx.sampleRate;
  }

  get deviceId() {
    return this.stream?.getAudioTracks()[0]?.getSettings().deviceId ?? '';
  }

  get live() {
    return this.stream?.getAudioTracks()[0]?.readyState === 'live' && this.ctx?.state === 'running';
  }

  /** Must first be called from a tap or click, or phones keep the audio paused. */
  async wake() {
    // Without this, iPhones can silence the reference notes while the mic is on.
    if (navigator.audioSession) navigator.audioSession.type = 'play-and-record';
    if (!this.ctx) {
      this.ctx = new (window.AudioContext ?? window.webkitAudioContext)({ latencyHint: 'interactive' });
      this.loading = this.ctx.audioWorklet.addModule('recorder-worklet.js');
    }
    if (this.ctx.state !== 'running') await this.ctx.resume();
  }

  async open(deviceId) {
    if (!navigator.mediaDevices?.getUserMedia) throw new DOMException('No microphone support', 'NotSupportedError');
    // The first resume() can stay pending until the mic is granted, so don't wait for it yet.
    const waking = this.wake();
    waking.catch(() => {});
    // Call "clean-up" for speech would eat a ringing string.
    const raw = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: deviceId ? { ...raw, deviceId: { exact: deviceId } } : raw,
      });
    } catch (err) {
      // The remembered microphone may be unplugged: use the default one.
      if (!deviceId || !['OverconstrainedError', 'NotFoundError'].includes(err.name)) throw err;
      stream = await navigator.mediaDevices.getUserMedia({ audio: raw });
    }
    this.close();
    this.stream = stream;
    stream.getAudioTracks()[0].addEventListener('ended', () => {
      if (this.stream === stream) this.onLost();
    });
    await waking;
    await this.loading;
    if (this.stream !== stream) return; // another microphone was picked meanwhile

    this.source = this.ctx.createMediaStreamSource(stream);
    this.recorder = new AudioWorkletNode(this.ctx, 'recorder');
    this.recorder.port.onmessage = ({ data }) => this.push(data);
    // Browsers only run nodes that lead to the output, so connect it silently.
    this.sink = this.ctx.createGain();
    this.sink.gain.value = 0;
    this.source.connect(this.recorder).connect(this.sink).connect(this.ctx.destination);
  }

  close() {
    if (this.recorder) this.recorder.port.onmessage = null;
    this.source?.disconnect();
    this.recorder?.disconnect();
    this.sink?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = this.source = this.recorder = this.sink = null;
  }

  push(block) {
    for (let i = 0; i < block.length; i++) this.ring[(this.written + i) % RING] = block[i];
    this.written += block.length;
    this.onBlock(block);
  }

  /** The newest n samples. */
  latest(n) {
    const out = new Float32Array(n);
    const from = this.written - n;
    for (let i = Math.max(0, -from); i < n; i++) out[i] = this.ring[(from + i) % RING];
    return out;
  }

  async microphones() {
    const all = await navigator.mediaDevices.enumerateDevices();
    // Windows lists the default device again under these two aliases.
    return all.filter((d) => d.kind === 'audioinput' && d.deviceId && !['default', 'communications'].includes(d.deviceId));
  }

  /** A plucked reference note. Returns how long it rings, in seconds. */
  async playNote(freq) {
    await this.wake();
    this.stopNote();
    const seconds = 2.6;
    const t = this.ctx.currentTime + 0.02;
    const overtones = [0, 1, 0.7, 0.45, 0.3, 0.2, 0.12, 0.08];
    const osc = this.ctx.createOscillator();
    osc.setPeriodicWave(this.ctx.createPeriodicWave(new Float32Array(overtones.length), Float32Array.from(overtones)));
    osc.frequency.value = freq;
    const tone = this.ctx.createBiquadFilter();
    tone.type = 'lowpass';
    tone.frequency.setValueAtTime(Math.min(freq * 9, 6000), t);
    tone.frequency.exponentialRampToValueAtTime(freq * 2.5, t + seconds);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.5, t + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.001, t + seconds);
    osc.connect(tone).connect(gain).connect(this.ctx.destination);
    osc.start(t);
    osc.stop(t + seconds);
    this.note = osc;
    return seconds;
  }

  stopNote() {
    try {
      this.note?.stop();
    } catch { /* already finished */ }
    this.note = null;
  }
}
