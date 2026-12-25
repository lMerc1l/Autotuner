import { INSTRUMENTS, getStrings } from './tunings.js';
import { detectPitch, analyzeStrum, strumLength, centsBetween, rms } from './dsp.js';
import { Audio } from './audio.js';
import { drawHeadstock } from './headstock.js';

const IN_TUNE = 4; // cents
const STILL_IN_TUNE = 6; // a little slack once in, so the panel doesn't flicker
const STRUM_IN_TUNE = 7;
const HOLD_MS = 450; // in tune for this long ticks the string off
const TRAIL_MS = 3000;

const $ = (id) => document.getElementById(id);
const app = $('app');
const desktop = new URLSearchParams(location.search).has('desktop');
const calm = matchMedia('(prefers-reduced-motion: reduce)');

// ---- Settings ----

const settings = { instrument: 'ukulele', tunings: {}, a4: 440, mic: '', mode: 'string' };
try {
  Object.assign(settings, JSON.parse(localStorage.getItem('autotuner')));
  if (!INSTRUMENTS[settings.instrument]) settings.instrument = 'ukulele';
} catch { /* first visit, or storage is off */ }
function save() {
  try {
    localStorage.setItem('autotuner', JSON.stringify(settings));
  } catch { /* storage is off: settings last until the page closes */ }
}

// ---- State ----

let strings = [];
let done = new Set();
let locked = null; // index of the string the player picked, or null for auto
let current = null; // index of the string being heard
let head = null;
let pegButtons = [];
let listening = false;
let deafUntil = 0; // don't listen to our own reference note

let recent = []; // last few raw frequencies
let candidate = { index: null, frames: 0 };
let lastHeard = 0;
let inTuneSince = 0;
let state = 'idle';
let trail = [];

let noiseFloor = 0.001;
let blockCount = 0;
let levels = [];
let strum = null; // { from } while a strum is being recorded

const audio = new Audio({ onBlock, onLost: () => showProblem({ name: 'Lost' }) });

// ---- Building the page ----

const label = (s) => `${s.letter}${s.accidental}`;

function build() {
  const inst = INSTRUMENTS[settings.instrument];
  for (const b of $('instruments').children) b.setAttribute('aria-pressed', b.dataset.id === settings.instrument);
  $('tuning').replaceChildren(...inst.tunings.map(([id, name, notes]) => {
    const pretty = notes.split(' ').map((n) => n.replace(/\d/, '').replace('#', '♯').replace('b', '♭')).join(' ');
    return new Option(name === 'DADGAD' ? name : `${name}  ·  ${pretty}`, id);
  }));
  const saved = settings.tunings[settings.instrument];
  $('tuning').value = inst.tunings.some(([id]) => id === saved) ? saved : inst.tunings[0][0];
  strings = getStrings(settings.instrument, $('tuning').value, settings.a4);
  $('a4').textContent = `A = ${settings.a4}`;

  head = drawHeadstock($('drawing'), inst.head, strings.length);
  $('pegs').dataset.head = inst.head;
  const box = $('buttons');
  box.className = inst.head !== 'inline' ? '' : strings.length === 7 ? 'seven' : 'six';
  pegButtons = strings.map((s, i) => {
    const b = document.createElement('button');
    b.className = 'peg';
    b.textContent = label(s);
    Object.assign(b.style, head.positions[i]);
    b.setAttribute('aria-label', `String ${strings.length - i}, ${label(s)}${s.octave}`);
    b.addEventListener('click', () => lock(locked === i ? null : i));
    return b;
  });
  box.replaceChildren(...pegButtons);

  $('rows').replaceChildren(...strings.map((s, i) => {
    const row = document.createElement('button');
    row.className = 'row';
    row.innerHTML = '<span class="name"></span><span class="track"><i class="dot" hidden></i></span><span class="verdict"></span>';
    row.firstChild.textContent = label(s);
    row.addEventListener('click', () => {
      setMode('string');
      lock(i);
    });
    return row;
  }));

  done = new Set();
  locked = null;
  resetReading();
}

function setMode(mode) {
  settings.mode = mode;
  save();
  strum = null;
  resetReading();
}

function lock(i) {
  if (settings.mode === 'strum') setMode('string');
  locked = i;
  resetReading();
}

/** Back to waiting for a note. */
function resetReading() {
  current = locked;
  recent = [];
  trail = [];
  candidate = { index: null, frames: 0 };
  inTuneSince = 0;
  $('single').classList.remove('faded');
  for (const b of $('modes').children) b.setAttribute('aria-pressed', b.dataset.mode === settings.mode);
  $('welcome').hidden = listening;
  $('modes').hidden = !listening;
  $('single').hidden = !listening || settings.mode !== 'string';
  $('strum').hidden = !listening || settings.mode !== 'strum';
  $('auto').setAttribute('aria-pressed', locked === null && settings.mode === 'string');
  setState('idle');
  showNote();
  if (locked !== null) say(`Pluck the ${label(strings[locked])} string`, `${strings[locked].freq.toFixed(1)} Hz`);
  else say('Pluck any string', 'One at a time');
  clearRows();
  $('strum-advice').textContent = 'Strum all the open strings once and let them ring';
  paintPegs();
}

function setState(next) {
  state = next;
  app.dataset.state = next;
}

function say(main, detail) {
  if ($('advice').textContent !== main) $('advice').textContent = main;
  $('detail').textContent = detail;
}

function showNote() {
  const s = strings[current];
  const text = s ? label(s) : '–';
  if ($('note').dataset.text === text) return;
  $('note').dataset.text = text;
  $('note').textContent = s ? s.letter : '–';
  if (s?.accidental) {
    const sup = document.createElement('sup');
    sup.textContent = s.accidental;
    $('note').append(sup);
  }
}

function paintPegs() {
  pegButtons.forEach((b, i) => {
    b.classList.toggle('active', i === current);
    b.classList.toggle('done', done.has(i));
    b.setAttribute('aria-pressed', i === locked);
  });
  document.querySelectorAll('.string').forEach((p, i) => p.classList.toggle('active', i === current));
  $('hear').disabled = current === null;
}

// ---- Listening ----

function onBlock(block) {
  const level = rms(block);
  // Falls quickly to the quietest moment and creeps up slowly, so hum is ignored but strings aren't.
  noiseFloor = level < noiseFloor ? noiseFloor * 0.8 + level * 0.2 : noiseFloor * 1.002 + 1e-8;
  noiseFloor = Math.min(noiseFloor, 0.02);
  levels.push(level);
  if (levels.length > 12) levels.shift();
  if (performance.now() < deafUntil) {
    strum = null;
    return;
  }
  if (settings.mode === 'strum') return listenForStrum(level);
  // Two blocks of 1024 per look: about 23 readings a second.
  if (++blockCount % 2) return;
  const wide = audio.sampleRate > 50000;
  let samples = audio.latest(wide ? 8192 : 4096);
  let rate = audio.sampleRate;
  if (wide) {
    samples = Float32Array.from({ length: 4096 }, (_, i) => (samples[2 * i] + samples[2 * i + 1]) / 2);
    rate /= 2;
  }
  const loud = rms(samples) > Math.max(0.0006, noiseFloor * 2.2);
  const hit = loud ? detectPitch(samples, rate) : null;
  heard(hit && hit.clarity > 0.88 ? hit.freq : null, level);
}

function nearest(freq) {
  let best = 0;
  strings.forEach((s, i) => {
    if (Math.abs(centsBetween(freq, s.freq)) < Math.abs(centsBetween(freq, strings[best].freq))) best = i;
  });
  // Two strings can share a note: stay on the one already showing.
  return current !== null && strings[current].midi === strings[best].midi ? current : best;
}

function heard(freq, level) {
  const now = performance.now();
  if (freq === null) {
    if (now - lastHeard > 350) {
      recent = [];
      inTuneSince = 0;
      candidate = { index: null, frames: 0 };
      if (state !== 'idle') $('single').classList.add('faded'); // keep the last reading on show
    }
    return;
  }

  const index = locked ?? nearest(freq);
  if (index !== current || state === 'idle') {
    // A pluck starts messy: wait for three readings that agree before moving.
    candidate = candidate.index === index ? { index, frames: candidate.frames + 1 } : { index, frames: 1 };
    if (candidate.frames < 3) return;
    if (index !== current) {
      trail = [];
      recent = [];
    }
    current = index;
    inTuneSince = 0;
    showNote();
    paintPegs();
  }
  candidate = { index, frames: 3 };
  lastHeard = now;
  $('single').classList.remove('faded');
  recent.push(freq);
  if (recent.length > 5) recent.shift();
  const middle = [...recent].sort((a, b) => a - b)[recent.length >> 1];
  const cents = centsBetween(middle, strings[current].freq);
  head.pluck(current, Math.min(1, level * 12));

  const off = Math.abs(cents);
  const ok = off <= (state === 'ok' ? STILL_IN_TUNE : IN_TUNE);
  setState(ok ? 'ok' : cents < 0 ? 'low' : 'high');
  trail.push({ t: now, cents, ok });

  if (ok) {
    inTuneSince ||= now;
    if (now - inTuneSince > HOLD_MS && !done.has(current)) {
      done.add(current);
      paintPegs();
    }
    const all = done.size === strings.length;
    say(all ? 'All tuned. Go play!' : 'In tune', `${middle.toFixed(1)} Hz`);
    return;
  }
  inTuneSince = 0;
  if (off > 25 && done.delete(current)) paintPegs();
  const side = cents < 0 ? 'Too low' : 'Too high';
  const turn = cents < 0 ? 'tighten' : 'loosen';
  if (off > 650) say(`${side}: right string?`, `Expecting ${label(strings[current])}, ${strings[current].freq.toFixed(1)} Hz`);
  else {
    const steps = Math.round(off / 100);
    const amount = off < 95 ? `${Math.round(off)} cents` : `About ${steps} semitone${steps > 1 ? 's' : ''}`;
    say(`${side}, ${turn}${off < 12 ? ' a hair' : ''}`, `${amount} ${cents < 0 ? 'flat' : 'sharp'}`);
  }
}

// ---- Strum check ----

function listenForStrum(level) {
  const need = strumLength(audio.sampleRate);
  if (!strum) {
    const before = Math.min(...levels.slice(0, 6));
    if (levels.length < 12 || level < Math.max(0.004, noiseFloor * 4) || level < before * 2.5) return;
    strum = { from: audio.written };
    clearRows();
    setState('idle');
    $('strum-advice').textContent = 'Listening… let it ring';
    strings.forEach((_, i) => head.pluck(i, 1));
    return;
  }
  // Skip the pick noise at the very start.
  if (audio.written - strum.from < need + 0.08 * audio.sampleRate) return;
  strum = null;
  levels = [];
  showStrum(analyzeStrum(audio.latest(need), audio.sampleRate, strings.map((s) => s.freq)));
}

function clearRows() {
  for (const row of $('rows').children) {
    delete row.dataset.state;
    row.querySelector('.dot').hidden = true;
    row.lastChild.textContent = '';
  }
}

function showStrum(results) {
  const off = [];
  let missing = 0;
  results.forEach((cents, i) => {
    const row = $('rows').children[i];
    const dot = row.querySelector('.dot');
    dot.hidden = cents === null;
    if (cents === null) {
      missing++;
      row.dataset.state = 'none';
      row.lastChild.textContent = 'Not heard';
      return;
    }
    const ok = Math.abs(cents) <= STRUM_IN_TUNE;
    row.dataset.state = ok ? 'ok' : cents < 0 ? 'low' : 'high';
    dot.style.left = `${50 + Math.max(-50, Math.min(50, cents))}%`;
    row.lastChild.textContent = ok ? 'In tune' : cents < 0 ? `${Math.round(-cents)} low ↑` : `${Math.round(cents)} high ↓`;
    if (ok) done.add(i);
    else {
      done.delete(i);
      off.push(label(strings[i]));
    }
  });
  paintPegs();
  if (missing === strings.length) $('strum-advice').textContent = "Didn't catch that. Strum again, closer to the mic";
  else if (off.length) $('strum-advice').textContent = `Fix ${new Intl.ListFormat('en').format(off)}. Tap a string to tune it`;
  else if (missing) $('strum-advice').textContent = 'Good so far. Strum again for the rest';
  else {
    $('strum-advice').textContent = 'All in tune. Go play!';
    setState('ok');
  }
}

// ---- Microphone ----

async function start(deviceId = settings.mic) {
  $('start').disabled = true;
  // Opened without a click, the browser may keep the audio paused until there is one.
  const nudge = setTimeout(() => {
    if (audio.ctx?.state !== 'suspended' || !audio.stream) return;
    $('welcome-title').textContent = 'Click anywhere to start tuning';
    $('welcome-text').textContent = 'Your microphone is ready.';
    $('start').hidden = true;
    addEventListener('pointerdown', () => audio.wake(), { once: true });
  }, 1500);
  try {
    await audio.open(deviceId);
    listening = true;
    noiseFloor = 0.001;
    levels = [];
    strum = null;
    await listMicrophones();
    resetReading();
    keepAwake();
  } catch (err) {
    showProblem(err);
  } finally {
    clearTimeout(nudge);
    $('start').hidden = false;
    $('start').disabled = false;
  }
}

async function listMicrophones() {
  const mics = await audio.microphones();
  $('mic').disabled = !mics.length;
  $('mic').replaceChildren(...mics.map((d, i) => new Option(d.label || `Microphone ${i + 1}`, d.deviceId)));
  const used = audio.stream?.getAudioTracks()[0];
  // When the system default is in use, find it by name.
  const match = mics.find((d) => d.deviceId === audio.deviceId) ?? mics.find((d) => used?.label && used.label.includes(d.label));
  if (match) $('mic').value = match.deviceId;
}

const blockedHelp = () => {
  if (desktop) return 'In Windows, open Settings, Privacy & security, Microphone, and allow desktop apps to use it. Then try again.';
  if (/iPhone|iPad/.test(navigator.userAgent)) return 'Close and reopen Autotuner and tap Allow. If it never asks, open Settings, Apps, Safari, Microphone, and choose Ask.';
  return 'Click the icon beside the address bar, allow the microphone, and try again.';
};

function showProblem(err) {
  listening = false;
  audio.close();
  const [title, text] = {
    NotAllowedError: ['The microphone is blocked', blockedHelp()],
    NotFoundError: ['No microphone found', 'Plug one in or connect a headset, then try again.'],
    NotReadableError: ['The microphone is busy', 'Another app may be using it. Close that app and try again.'],
    Lost: ['The microphone was disconnected', 'Turn it on again to keep tuning.'],
    Paused: ['Ready when you are', 'The microphone was paused while you were away.'],
  }[err.name] ?? ["The microphone didn't start", err.message || 'Please try again.'];
  $('welcome-title').textContent = title;
  $('welcome-text').textContent = text;
  $('start').textContent = 'Turn on microphone';
  $('level').style.transform = 'scaleX(0)';
  resetReading();
}

async function keepAwake() {
  try {
    await navigator.wakeLock?.request('screen');
  } catch { /* low battery mode refuses; harmless */ }
}

// ---- Drawing ----

const canvas = $('trail');
const pen = canvas.getContext('2d');

function drawTrail(now) {
  const { clientWidth: w, clientHeight: h } = canvas;
  if (!w || !h) return;
  const scale = devicePixelRatio;
  if (canvas.width !== Math.round(w * scale) || canvas.height !== Math.round(h * scale)) {
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
  }
  pen.setTransform(scale, 0, 0, scale, 0, 0);
  pen.clearRect(0, 0, w, h);
  const ok = state === 'ok';
  const top = 22;
  const half = w / 2 - 26;
  // Square-root scale: the last few cents get the most room.
  const x = (cents) => w / 2 + Math.sign(cents) * half * Math.sqrt(Math.min(1, Math.abs(cents) / 50));
  const ink = ok ? '7 50 42' : '165 198 193';

  // The target slot, and ticks at 10, 25 and 50 cents.
  pen.fillStyle = `rgb(${ink} / .16)`;
  pen.beginPath();
  pen.roundRect(x(-IN_TUNE), 4, x(IN_TUNE) - x(-IN_TUNE), h - 4, [14, 14, 0, 0]);
  pen.fill();
  pen.fillStyle = `rgb(${ink} / .5)`;
  for (const c of [-50, -25, -10, 10, 25, 50]) pen.fillRect(x(c) - 1, top - 7, 2, 14);

  trail = trail.filter((p) => now - p.t < TRAIL_MS);
  const last = trail.at(-1);
  if (!last) {
    pen.fillStyle = `rgb(${ink} / .5)`;
    pen.beginPath();
    pen.arc(w / 2, top, 6, 0, 7);
    pen.fill();
    return;
  }
  // Older readings sink and fade, so you can see the pitch homing in.
  pen.lineCap = 'round';
  pen.lineWidth = 5;
  const colour = ok ? '7 50 42' : '255 122 92';
  for (let i = 1; i < trail.length; i++) {
    const a = trail[i - 1];
    const b = trail[i];
    if (b.t - a.t > 300) continue;
    const y = (p) => top + ((now - p.t) / TRAIL_MS) * (h - top);
    pen.strokeStyle = `rgb(${b.ok && !ok ? '131 230 197' : colour} / ${(0.75 * (1 - (now - b.t) / TRAIL_MS)).toFixed(3)})`;
    pen.beginPath();
    pen.moveTo(x(a.cents), y(a));
    pen.lineTo(x(b.cents), y(b));
    pen.stroke();
  }
  drawTrail.x = Math.abs((drawTrail.x ?? w / 2) - x(last.cents)) > w ? x(last.cents) : (drawTrail.x ?? w / 2) * 0.7 + x(last.cents) * 0.3;
  pen.fillStyle = `rgb(${colour})`;
  pen.beginPath();
  pen.arc(drawTrail.x, top, 13, 0, 7);
  pen.fill();
}

function frame(now) {
  requestAnimationFrame(frame);
  if (!calm.matches) head.frame(now);
  if (!listening) return;
  if (settings.mode === 'string') drawTrail(now);
  const level = levels.at(-1) ?? 0;
  // -66 dB to -12 dB
  $('level').style.transform = `scaleX(${Math.max(0, Math.min(1, (20 * Math.log10(level + 1e-6) + 66) / 54)).toFixed(3)})`;
}

// ---- Wiring ----

$('instruments').replaceChildren(...Object.entries(INSTRUMENTS).map(([id, { label: name }]) => {
  const b = document.createElement('button');
  b.textContent = name;
  b.dataset.id = id;
  b.addEventListener('click', () => {
    settings.instrument = id;
    save();
    build();
  });
  return b;
}));
$('tuning').addEventListener('change', (e) => {
  settings.tunings[settings.instrument] = e.target.value;
  save();
  build();
});
for (const b of $('modes').children) b.addEventListener('click', () => setMode(b.dataset.mode));
$('start').addEventListener('click', () => start());
$('auto').addEventListener('click', () => lock(null));
$('mic').addEventListener('change', (e) => {
  settings.mic = e.target.value;
  save();
  start();
});

const changeA4 = (step) => {
  settings.a4 = Math.max(415, Math.min(466, settings.a4 + step));
  save();
  build();
};
$('a4-down').addEventListener('click', () => changeA4(-1));
$('a4-up').addEventListener('click', () => changeA4(1));

async function hear() {
  if (current === null) return;
  const index = current;
  if (settings.mode === 'strum') setMode('string');
  lock(index);
  say(`This is ${label(strings[index])}`, 'Match it, then pluck');
  head.pluck(index, 1);
  deafUntil = Infinity;
  try {
    const seconds = await audio.playNote(strings[index].freq);
    deafUntil = performance.now() + seconds * 1000 + 150;
  } catch {
    deafUntil = 0;
  }
}
$('hear').addEventListener('click', hear);

addEventListener('keydown', (e) => {
  if (e.target.matches('select') || e.ctrlKey || e.metaKey || e.altKey) return;
  const n = Number(e.key);
  if (n >= 1 && n <= strings.length) lock(n - 1);
  else if (e.key === 'Escape' || e.key === 'a') lock(null);
  else if (e.key === 'h') hear();
});

navigator.mediaDevices?.addEventListener?.('devicechange', () => {
  if (listening) listMicrophones();
});

// Phones pause the mic when the app is in the background.
document.addEventListener('visibilitychange', async () => {
  if (document.hidden || !listening) return;
  keepAwake();
  try {
    await Promise.race([audio.wake(), new Promise((r) => setTimeout(r, 1200))]);
  } catch { /* handled below */ }
  if (!audio.live) showProblem({ name: 'Paused' });
});

if (/iPhone|iPad/.test(navigator.userAgent) && !navigator.standalone && !localStorage.getItem('install-seen')) {
  $('install').hidden = false;
  $('install-close').addEventListener('click', () => {
    $('install').hidden = true;
    localStorage.setItem('install-seen', '1');
  });
}

if (!desktop && 'serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');

build();
requestAnimationFrame(frame);
if (desktop) start();
