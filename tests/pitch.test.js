import test from 'node:test';
import assert from 'node:assert/strict';
import { detectPitch, centsBetween } from '../web/dsp.js';
import { INSTRUMENTS, getStrings, parseNote, midiToFreq } from '../web/tunings.js';
import { pluck, detune, random } from './synth.js';

const everyTuning = Object.entries(INSTRUMENTS).flatMap(([inst, { tunings }]) =>
  tunings.map(([id]) => [inst, id, getStrings(inst, id)]));

test('note names map to the right frequencies', () => {
  assert.equal(midiToFreq(parseNote('A4').midi), 440);
  assert.ok(Math.abs(midiToFreq(parseNote('E2').midi) - 82.407) < 0.001);
  assert.equal(parseNote('Eb2').midi, parseNote('D#2').midi);
});

for (const sampleRate of [44100, 48000]) {
  test(`one string: within 1.5 cents for every string of every tuning at ${sampleRate} Hz`, () => {
    for (const [inst, id, strings] of everyTuning) {
      for (const s of strings) {
        for (const off of [-40, -5, 0, 12]) {
          for (const fundamental of [1, 0.1]) {
            const wave = pluck(detune(s.freq, off), { sampleRate, fundamental, seconds: 0.3 });
            const hit = detectPitch(wave.subarray(4096, 8192), sampleRate);
            const err = centsBetween(hit.freq, s.freq) - off;
            assert.ok(Math.abs(err) < 1.5, `${inst}/${id} ${s.name}${s.octave} ${off}c: error ${err.toFixed(2)}c`);
            assert.ok(hit.clarity > 0.9);
          }
        }
      }
    }
  });
}

test('noise and silence are not mistaken for a note', () => {
  assert.equal(detectPitch(new Float32Array(4096), 48000), null);
  for (let k = 0; k < 20; k++) {
    const noise = Float32Array.from({ length: 4096 }, () => random() * 0.2 - 0.1);
    const hit = detectPitch(noise, 48000);
    assert.ok(!hit || hit.clarity < 0.6);
  }
});
