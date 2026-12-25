// Pitch maths only: no DOM and no Web Audio, so it runs in tests as is.

export const centsBetween = (freq, target) => 1200 * Math.log2(freq / target);

export function rms(buf) {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
  return Math.sqrt(sum / buf.length);
}

/** Vertex of the parabola through three equally spaced points, as an offset from the middle. */
function vertex(a, b, c) {
  const d = a - 2 * b + c;
  return d === 0 ? 0 : (0.5 * (a - c)) / d;
}

/**
 * Pitch of a single note, by the McLeod method (normalised autocorrelation).
 * It follows the period of the wave, so it works even when a small microphone
 * barely picks up the fundamental of a low string.
 */
export function detectPitch(buf, sampleRate, minFreq = 48, maxFreq = 1100) {
  const n = buf.length;
  const maxLag = Math.min(Math.ceil(sampleRate / minFreq), n >> 1);
  const minLag = Math.max(2, Math.floor(sampleRate / maxFreq));

  let mean = 0;
  for (let i = 0; i < n; i++) mean += buf[i];
  mean /= n;
  const x = new Float32Array(n);
  let energy = 0;
  for (let i = 0; i < n; i++) {
    x[i] = buf[i] - mean;
    energy += x[i] * x[i];
  }
  if (energy < 1e-9) return null;

  const nsdf = new Float32Array(maxLag + 1);
  let m = 2 * energy;
  for (let lag = 0; lag <= maxLag; lag++) {
    if (lag > 0) m -= x[lag - 1] ** 2 + x[n - lag] ** 2;
    let acf = 0;
    for (let i = 0, end = n - lag; i < end; i++) acf += x[i] * x[i + lag];
    nsdf[lag] = m > 1e-12 ? (2 * acf) / m : 0;
  }

  // One candidate per positive lobe after the first negative dip.
  const peaks = [];
  let lag = 1;
  while (lag < maxLag && nsdf[lag] > 0) lag++;
  let best = -1;
  for (; lag < maxLag; lag++) {
    if (nsdf[lag] > 0) {
      const isPeak = nsdf[lag] > nsdf[lag - 1] && nsdf[lag] >= nsdf[lag + 1];
      if (isPeak && lag >= minLag && (best < 0 || nsdf[lag] > nsdf[best])) best = lag;
    } else if (best >= 0) {
      peaks.push(best);
      best = -1;
    }
  }
  if (best >= 0) peaks.push(best);
  if (!peaks.length) return null;

  // The first lobe close to the strongest one is the true period; later ones are multiples.
  const strongest = Math.max(...peaks.map((p) => nsdf[p]));
  const p = peaks.find((q) => nsdf[q] >= 0.9 * strongest);
  const period = p + vertex(nsdf[p - 1], nsdf[p], nsdf[p + 1]);
  return { freq: sampleRate / period, clarity: Math.min(1, nsdf[p]) };
}

/** In-place radix-2 FFT. */
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = (-2 * Math.PI) / size;
    for (let k = 0; k < half; k++) {
      const wr = Math.cos(step * k);
      const wi = Math.sin(step * k);
      for (let i = k; i < n; i += size) {
        const j = i + half;
        const tr = re[j] * wr - im[j] * wi;
        const ti = re[j] * wi + im[j] * wr;
        re[j] = re[i] - tr;
        im[j] = im[i] - ti;
        re[i] += tr;
        im[i] += ti;
      }
    }
  }
}

/** Samples analyzeStrum needs: about 1.4 s, rounded to a power of two. */
export const strumLength = (sampleRate) => 2 ** Math.round(Math.log2(sampleRate * 1.37));

/**
 * All strings ringing at once. For each target frequency, returns how far off
 * that string is in cents, or null when it could not be heard.
 */
export function analyzeStrum(buf, sampleRate, targets) {
  const n = buf.length;
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let i = 0; i < n; i++) re[i] = buf[i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));
  fft(re, im);
  const top = Math.min(n >> 1, Math.ceil((2000 * n) / sampleRate));
  const mag = new Float64Array(top + 1);
  let loudest = 0;
  for (let i = 0; i <= top; i++) {
    mag[i] = Math.hypot(re[i], im[i]);
    if (i * sampleRate > 45 * n && mag[i] > loudest) loudest = mag[i];
  }
  if (loudest === 0) return targets.map(() => null);

  const strongestPeak = (centre, reach) => {
    const lo = Math.max(1, Math.floor((centre * 2 ** (-reach / 1200) * n) / sampleRate));
    const hi = Math.min(top - 1, Math.ceil((centre * 2 ** (reach / 1200) * n) / sampleRate));
    let at = -1;
    for (let i = lo; i <= hi; i++) {
      if (mag[i] > mag[i - 1] && mag[i] >= mag[i + 1] && (at < 0 || mag[i] > mag[at])) at = i;
    }
    if (at < 0) return null;
    const offset = vertex(Math.log(mag[at - 1] + 1e-12), Math.log(mag[at]), Math.log(mag[at + 1] + 1e-12));
    return { freq: ((at + offset) * sampleRate) / n, level: mag[at] / loudest };
  };

  return targets.map((target, s) => {
    const readings = [];
    for (let h = 1; h <= 5; h++) {
      const centre = target * h;
      if (centre > 1900) break;
      // Distance to the closest overtone of any other string.
      let gap = Infinity;
      let sharedWithLower = false;
      targets.forEach((other, o) => {
        if (o === s || Math.abs(other - target) < 0.01) return;
        for (let k = 1; k <= 8; k++) {
          const d = Math.abs(centsBetween(other * k, centre));
          if (d < 40) sharedWithLower = true;
          else gap = Math.min(gap, d);
        }
      });
      const reach = Math.min(130, gap / 2);
      if (reach < 45) continue;
      const peak = strongestPeak(centre, reach);
      if (!peak || peak.level < 0.012) continue;
      readings.push({ cents: centsBetween(peak.freq, centre), level: peak.level, shared: sharedWithLower });
    }
    // Overtones that no other string can produce are the trustworthy ones.
    const clean = readings.filter((r) => !r.shared);
    const pool = clean.length ? clean : readings.slice(0, 1);
    if (!pool.length) return null;
    return pool.reduce((a, b) => (b.level > a.level ? b : a)).cents;
  });
}
