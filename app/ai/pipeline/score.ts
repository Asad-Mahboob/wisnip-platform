// Deterministic procedural score. A model chooses the musical direction (key, mode, tempo, mood,
// intensity per scene); this composer turns it into notes for the existing procedural score format.
// The same direction always produces the same score, so revisions deduplicate and exports are stable.
export type MusicDirection = {
  key: string;
  mode: "major" | "minor" | "dorian" | "lydian";
  tempo: number;
  mood: "calm" | "wonder" | "tension" | "triumph" | "mystery";
  intensity: number[]; // per scene, 0..1
};

export type ScoreNote = {
  startTime: number; frequency: number; duration: number;
  waveform?: "sine" | "square" | "sawtooth" | "triangle"; volume?: number; pan?: number;
  envelope?: { attack?: number; decay?: number; sustain?: number; release?: number };
};

const NOTE_INDEX: Record<string, number> = { C: 0, "C#": 1, Db: 1, D: 2, "D#": 3, Eb: 3, E: 4, F: 5, "F#": 6, Gb: 6, G: 7, "G#": 8, Ab: 8, A: 9, "A#": 10, Bb: 10, B: 11 };
const MODES: Record<MusicDirection["mode"], number[]> = {
  major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10], dorian: [0, 2, 3, 5, 7, 9, 10], lydian: [0, 2, 4, 6, 7, 9, 11],
};
const PROGRESSIONS: Record<MusicDirection["mood"], number[]> = {
  calm: [0, 5, 3, 4], wonder: [0, 4, 5, 3], tension: [0, 1, 5, 4], triumph: [0, 3, 4, 4], mystery: [0, 5, 1, 4],
};

function seeded(seed: number) {
  let state = seed >>> 0 || 1;
  return () => { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; return ((state >>> 0) % 10_000) / 10_000; };
}

const frequency = (midi: number) => Math.round(440 * 2 ** ((midi - 69) / 12) * 100) / 100;

/** Composes one scene's score. Times are seconds relative to the scene start. */
export function composeScene(direction: MusicDirection, sceneIndex: number, seconds: number): { notes: ScoreNote[]; volume: number } {
  const root = 48 + (NOTE_INDEX[direction.key.trim().replace(/m$/, "")] ?? 0);
  const scale = MODES[direction.mode] ?? MODES.major;
  const progression = PROGRESSIONS[direction.mood] ?? PROGRESSIONS.calm;
  const intensity = Math.max(0, Math.min(1, direction.intensity[sceneIndex] ?? 0.5));
  const beat = 60 / Math.max(50, Math.min(160, direction.tempo));
  const bar = beat * 4;
  const random = seeded(sceneIndex * 7919 + Math.round(direction.tempo) * 31 + root);
  const degree = (step: number, octave = 0) => {
    const wrapped = ((step % 7) + 7) % 7;
    return root + scale[wrapped] + 12 * (octave + Math.floor(step / 7));
  };
  const notes: ScoreNote[] = [];
  const bars = Math.max(1, Math.ceil(seconds / bar));
  for (let b = 0; b < bars; b++) {
    const start = b * bar;
    if (start >= seconds) break;
    const chord = progression[(b + sceneIndex) % progression.length];
    const length = Math.min(bar, seconds - start);
    // Pad: a sustained triad.
    for (const [i, step] of [chord, chord + 2, chord + 4].entries())
      notes.push({ startTime: round(start), frequency: frequency(degree(step)), duration: round(length), waveform: "sine",
        volume: 0.16 + 0.04 * i * (1 - intensity), pan: [-0.3, 0, 0.3][i], envelope: { attack: 0.6 * bar / 4, decay: 0.4, sustain: 0.7, release: 0.8 } });
    // Bass on the root.
    notes.push({ startTime: round(start), frequency: frequency(degree(chord, -1)), duration: round(Math.min(beat * 2, length)), waveform: "triangle",
      volume: 0.22 + 0.15 * intensity, envelope: { attack: 0.02, decay: 0.3, sustain: 0.5, release: 0.4 } });
    // Arpeggio density follows intensity.
    const pulses = intensity < 0.34 ? 2 : intensity < 0.67 ? 4 : 8;
    const step = bar / pulses;
    for (let p = 0; p < pulses; p++) {
      const time = start + p * step;
      if (time >= seconds || random() < 0.18) continue;
      const tone = chord + [0, 2, 4, 7][Math.floor(random() * 4)];
      notes.push({ startTime: round(time), frequency: frequency(degree(tone, 1)), duration: round(Math.min(step * 0.9, seconds - time)),
        waveform: direction.mood === "tension" ? "sawtooth" : "triangle", volume: 0.08 + 0.1 * intensity, pan: random() * 1.2 - 0.6,
        envelope: { attack: 0.01, decay: 0.15, sustain: 0.3, release: 0.25 } });
    }
  }
  return { notes: notes.slice(0, 4000), volume: 0.8 };
}

const round = (value: number) => Math.round(value * 1000) / 1000;
