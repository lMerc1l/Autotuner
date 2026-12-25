// Plucked-string test signals: decaying, slightly inharmonic overtones plus noise.
let seed = 7;
export const random = () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};

export function pluck(freq, { sampleRate = 48000, seconds = 2, fundamental = 1, decay = 1.6, noise = 0.002, gain = 0.2 } = {}) {
  const out = new Float32Array(Math.round(sampleRate * seconds));
  const B = 0.00005;
  for (let h = 1; h <= 10 && freq * h < sampleRate / 2; h++) {
    const f = freq * h * Math.sqrt((1 + B * h * h) / (1 + B));
    const amp = (gain * (h === 1 ? fundamental : 1)) / h ** 1.2;
    const phase = random() * 2 * Math.PI;
    for (let i = 0; i < out.length; i++) {
      const t = i / sampleRate;
      out[i] += amp * Math.exp((-t * (1 + 0.4 * h)) / decay) * Math.sin(2 * Math.PI * f * t + phase);
    }
  }
  for (let i = 0; i < out.length; i++) out[i] += noise * (random() * 2 - 1);
  return out;
}

export const detune = (freq, cents) => freq * 2 ** (cents / 1200);

export function mix(signals) {
  const out = new Float32Array(Math.max(...signals.map((s) => s.length)));
  for (const s of signals) for (let i = 0; i < s.length; i++) out[i] += s[i];
  return out;
}
