import { VISEMES, type Viseme } from "./face";

// Dialogue mouth timing.
//
// Two sources exist and they are always labelled:
//  - "authored": viseme keys written by an animator (or imported from a phoneme
//    aligner outside Wisnip). Sampled exactly as written.
//  - "estimated": derived from the line's text alone by `estimateVisemes`. Letters are
//    mapped to mouth shapes and spread over the line's duration in proportion to
//    approximate syllable weight. It is NOT phoneme-aligned lip synchronisation: it knows
//    nothing about the voice's actual timing, so it reads as plausible speech movement
//    but can drift from the audio within a line. Wisnip narration (Kokoro) does not
//    currently expose phoneme timestamps, so estimated timing is the fallback until an
//    aligner is added; authors who need accuracy supply authored keys.

export type VisemeKey = { time: number; viseme: Viseme; weight?: number };
export type VisemeTrack = { source: "authored" | "estimated"; keys: VisemeKey[] };

export type DialogueLine = {
  /** Seconds, on the same clock as the performance (scene-local production time). */
  start: number;
  duration: number;
  text: string;
  /** Times relative to `start`. When absent, timing is estimated from `text`. */
  visemes?: VisemeKey[];
};

const VOWELS: Record<string, Viseme> = { a: "aa", e: "ee", i: "ih", y: "ih", o: "oh", u: "ou" };
const CLOSED = new Set(["m", "b", "p"]);
const ROUND = new Set(["w", "q"]);

/** Splits text into mouth events: one per vowel group, closed shapes for m/b/p, rests at punctuation. */
function events(text: string): { viseme: Viseme; weight: number }[] {
  const result: { viseme: Viseme; weight: number }[] = [];
  const lower = text.toLowerCase();
  let previousVowel = false;
  for (const char of lower) {
    if (VOWELS[char]) {
      if (previousVowel) { result[result.length - 1].weight += 0.35; continue; }
      result.push({ viseme: VOWELS[char], weight: 1 });
      previousVowel = true;
      continue;
    }
    previousVowel = false;
    if (CLOSED.has(char)) result.push({ viseme: "nn", weight: 0.45 });
    else if (ROUND.has(char)) result.push({ viseme: "ou", weight: 0.4 });
    else if (/[.,!?;:—–-]/.test(char)) result.push({ viseme: "nn", weight: char === "," ? 0.8 : 1.3 });
  }
  return result;
}

export function estimateVisemes(text: string, duration: number): VisemeTrack {
  const list = events(text);
  if (!list.length || !(duration > 0)) return { source: "estimated", keys: [] };
  const total = list.reduce((sum, item) => sum + item.weight, 0);
  const keys: VisemeKey[] = [];
  let cursor = 0;
  for (const item of list) {
    keys.push({ time: (cursor / total) * duration, viseme: item.viseme, weight: item.viseme === "nn" ? 1 : 0.85 });
    cursor += item.weight;
  }
  keys.push({ time: duration, viseme: "nn", weight: 1 });
  return { source: "estimated", keys };
}

export function lineTrack(line: DialogueLine): VisemeTrack {
  if (line.visemes?.length) return { source: "authored", keys: [...line.visemes].sort((a, b) => a.time - b.time) };
  return estimateVisemes(line.text, line.duration);
}

/**
 * Viseme weights at `time` (seconds relative to the line start). Neighbouring keys are
 * cross-faded (simple coarticulation) so shapes never pop. Pure function of time.
 */
export function sampleVisemeTrack(track: VisemeTrack, time: number, duration: number): Partial<Record<Viseme, number>> {
  const keys = track.keys;
  if (!keys.length || time < 0 || time > duration) return {};
  let index = 0;
  while (index + 1 < keys.length && keys[index + 1].time <= time) index++;
  const current = keys[index];
  const next = keys[index + 1];
  const result: Partial<Record<Viseme, number>> = {};
  const add = (viseme: Viseme, weight: number) => { result[viseme] = (result[viseme] ?? 0) + weight; };
  if (!next || time < current.time) {
    add(current.viseme, current.weight ?? 1);
  } else {
    const span = Math.max(1e-3, next.time - current.time);
    const local = (time - current.time) / span;
    // Hold most of the segment, transition in the last 45 % with smoothstep.
    const u = Math.max(0, Math.min(1, (local - 0.55) / 0.45));
    const mix = u * u * (3 - 2 * u);
    add(current.viseme, (current.weight ?? 1) * (1 - mix));
    add(next.viseme, (next.weight ?? 1) * mix);
  }
  // Ease into and out of the line.
  const envelope = Math.min(1, time / 0.06, (duration - time) / 0.08);
  for (const viseme of VISEMES) if (result[viseme] !== undefined) result[viseme] = Math.max(0, result[viseme]! * envelope);
  return result;
}

export function sampleDialogue(lines: readonly DialogueLine[], time: number):
  { visemes: Partial<Record<Viseme, number>>; line: DialogueLine | null; source: VisemeTrack["source"] | null } {
  for (const line of lines) {
    if (time < line.start || time > line.start + line.duration) continue;
    const track = lineTrack(line);
    return { visemes: sampleVisemeTrack(track, time - line.start, line.duration), line, source: track.source };
  }
  return { visemes: {}, line: null, source: null };
}
