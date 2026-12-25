import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeStrum, strumLength } from '../web/dsp.js';
import { INSTRUMENTS, getStrings } from '../web/tunings.js';
import { pluck, detune, mix, random } from './synth.js';

const everyTuning = Object.entries(INSTRUMENTS).flatMap(([inst, { tunings }]) =>
  tunings.map(([id]) => [inst, id, getStrings(inst, id)]));

test('strum: finds which strings are off, for every tuning', () => {
  const n = strumLength(48000);
  const errors = [];
  for (const [inst, id, strings] of everyTuning) {
    for (let round = 0; round < 3; round++) {
      const offs = strings.map(() => Math.round(random() * 60 - 30));
      const wave = mix(strings.map((s, i) => pluck(detune(s.freq, offs[i]), { gain: 0.05 + random() * 0.04 })));
      const got = analyzeStrum(wave.subarray(4000, 4000 + n), 48000, strings.map((s) => s.freq));
      got.forEach((c, i) => errors.push({ at: `${inst}/${id} ${strings[i].name}${strings[i].octave}`, off: offs[i], c, err: c === null ? 999 : Math.abs(c - offs[i]) }));
    }
  }
  const good = errors.filter((e) => e.err <= 5).length / errors.length;
  assert.ok(good > 0.9, `only ${(good * 100).toFixed(1)}% within 5 cents`);
});
