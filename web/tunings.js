// Every tuning is listed from the string nearest your chin to the one nearest
// the floor (left to right when you look at the headstock).
export const INSTRUMENTS = {
  ukulele: {
    label: 'Ukulele',
    head: 'uke',
    tunings: [
      ['standard', 'Standard (high G)', 'G4 C4 E4 A4'],
      ['low-g', 'Low G', 'G3 C4 E4 A4'],
      ['baritone', 'Baritone', 'D3 G3 B3 E4'],
      ['d', 'D tuning', 'A4 D4 F#4 B4'],
      ['half-down', 'Half step down', 'Gb4 B3 Eb4 Ab4'],
      ['slack', 'Slack key (open C)', 'G4 C4 E4 G4'],
    ],
  },
  guitar: {
    label: 'Guitar',
    head: 'acoustic',
    tunings: [
      ['standard', 'Standard', 'E2 A2 D3 G3 B3 E4'],
      ['drop-d', 'Drop D', 'D2 A2 D3 G3 B3 E4'],
      ['half-down', 'Half step down', 'Eb2 Ab2 Db3 Gb3 Bb3 Eb4'],
      ['whole-down', 'Whole step down', 'D2 G2 C3 F3 A3 D4'],
      ['dadgad', 'DADGAD', 'D2 A2 D3 G3 A3 D4'],
      ['double-drop-d', 'Double drop D', 'D2 A2 D3 G3 B3 D4'],
      ['open-g', 'Open G', 'D2 G2 D3 G3 B3 D4'],
      ['open-d', 'Open D', 'D2 A2 D3 F#3 A3 D4'],
      ['open-c', 'Open C', 'C2 G2 C3 G3 C4 E4'],
      ['open-e', 'Open E', 'E2 B2 E3 G#3 B3 E4'],
      ['open-a', 'Open A', 'E2 A2 E3 A3 C#4 E4'],
    ],
  },
  electric: {
    label: 'Electric',
    head: 'inline',
    tunings: [
      ['standard', 'Standard', 'E2 A2 D3 G3 B3 E4'],
      ['drop-d', 'Drop D', 'D2 A2 D3 G3 B3 E4'],
      ['half-down', 'Half step down (E♭)', 'Eb2 Ab2 Db3 Gb3 Bb3 Eb4'],
      ['whole-down', 'Whole step down (D)', 'D2 G2 C3 F3 A3 D4'],
      ['drop-csharp', 'Drop C♯', 'C#2 G#2 C#3 F#3 A#3 D#4'],
      ['drop-c', 'Drop C', 'C2 G2 C3 F3 A3 D4'],
      ['drop-b', 'Drop B', 'B1 F#2 B2 E3 G#3 C#4'],
      ['b-standard', 'B standard (baritone)', 'B1 E2 A2 D3 F#3 B3'],
      ['open-g', 'Open G', 'D2 G2 D3 G3 B3 D4'],
      ['open-e', 'Open E', 'E2 B2 E3 G#3 B3 E4'],
      ['seven', '7-string standard', 'B1 E2 A2 D3 G3 B3 E4'],
      ['seven-drop-a', '7-string drop A', 'A1 E2 A2 D3 G3 B3 E4'],
    ],
  },
};

const SEMITONES = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** 'F#3' -> { letter: 'F', accidental: '♯', octave: 3, midi: 54 } */
export function parseNote(name) {
  const [, letter, acc, octave] = /^([A-G])([#b]?)(\d)$/.exec(name);
  const shift = acc === '#' ? 1 : acc === 'b' ? -1 : 0;
  return {
    letter,
    accidental: acc === '#' ? '♯' : acc === 'b' ? '♭' : '',
    octave: Number(octave),
    midi: 12 * (Number(octave) + 1) + SEMITONES[letter] + shift,
  };
}

export const midiToFreq = (midi, a4 = 440) => a4 * 2 ** ((midi - 69) / 12);

/** The strings of a tuning, each with its target frequency. */
export function getStrings(instrument, tuningId, a4 = 440) {
  const { tunings } = INSTRUMENTS[instrument];
  const tuning = tunings.find(([id]) => id === tuningId) ?? tunings[0];
  return tuning[2].split(' ').map((name) => {
    const note = parseNote(name);
    return { ...note, name: note.letter + note.accidental, freq: midiToFreq(note.midi, a4) };
  });
}
