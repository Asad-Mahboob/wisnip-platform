// Semantic facial control contract, independent of how a character draws its face.
//
// A backend realises channels with whatever it has: the procedural anime face draws
// eyes, brows and mouth analytically in its face shader; an imported model maps channels
// to morph targets (blendshapes) or bones through the character document's `morphMap`.
// A channel a character cannot realise is reported by `capabilities()`; it is never
// silently ignored.

export const FACE_CHANNELS = [
  "blinkLeft", "blinkRight", "eyeWide", "eyeSquint", "eyeHappy",
  "browUp", "browDown", "browInnerUp", "browAngry",
  "smile", "frown", "mouthOpen", "mouthWide", "mouthRound", "mouthPout",
  "blush", "gazeX", "gazeY",
] as const;
export type FaceChannel = (typeof FACE_CHANNELS)[number];
export type FaceState = Partial<Record<FaceChannel, number>>;

/** Mouth shapes for dialogue, following the five-vowel set common to anime lip sync, plus closed. */
export const VISEMES = ["aa", "ih", "ou", "ee", "oh", "nn"] as const;
export type Viseme = (typeof VISEMES)[number];
export type MouthShape = { open: number; wide: number; round: number };

export const DEFAULT_MOUTH_SHAPES: Record<Viseme, MouthShape> = {
  aa: { open: 0.9, wide: 0.35, round: 0 },
  ih: { open: 0.3, wide: 0.75, round: 0 },
  ou: { open: 0.35, wide: 0, round: 0.85 },
  ee: { open: 0.45, wide: 0.6, round: 0 },
  oh: { open: 0.65, wide: 0.1, round: 0.6 },
  nn: { open: 0, wide: 0.1, round: 0 },
};

export const EXPRESSIONS: Record<string, FaceState> = {
  neutral: {},
  happy: { smile: 0.85, eyeSquint: 0.25, browUp: 0.25, blush: 0.25 },
  joy: { smile: 1, eyeHappy: 1, mouthOpen: 0.45, browUp: 0.4, blush: 0.45 },
  sad: { frown: 0.75, browInnerUp: 0.9, eyeSquint: 0.2, browDown: 0.1 },
  surprised: { eyeWide: 1, browUp: 1, mouthOpen: 0.55, mouthRound: 0.65 },
  angry: { browAngry: 1, browDown: 0.6, frown: 0.55, eyeSquint: 0.35 },
  thinking: { browInnerUp: 0.35, browDown: 0.2, mouthPout: 0.5, gazeX: 0.35, gazeY: 0.4 },
  shy: { blush: 1, smile: 0.35, gazeY: -0.45, gazeX: -0.25, browInnerUp: 0.45 },
  determined: { browAngry: 0.45, browDown: 0.35, smile: 0.2, eyeSquint: 0.15 },
};

const SIGNED = new Set<FaceChannel>(["gazeX", "gazeY"]);
export function clampChannel(channel: FaceChannel, value: number): number {
  if (!Number.isFinite(value)) return 0;
  return SIGNED.has(channel) ? Math.max(-1, Math.min(1, value)) : Math.max(0, Math.min(1, value));
}

/** Weighted mix toward `layer` (weight 1 replaces the channels `layer` sets). */
/** Blends only the channels `layer` defines; every other channel of `base` is kept. */
export function overlayFace(base: FaceState, layer: FaceState, weight: number): FaceState {
  const w = Math.max(0, Math.min(1, weight));
  const result: FaceState = { ...base };
  for (const channel of Object.keys(layer) as FaceChannel[]) {
    const from = base[channel] ?? 0;
    result[channel] = clampChannel(channel, from + ((layer[channel] ?? 0) - from) * w);
  }
  return result;
}

/** Cross-fades whole face states: channels missing from either side count as 0. */
export function mixFace(base: FaceState, layer: FaceState, weight: number): FaceState {
  const w = Math.max(0, Math.min(1, weight));
  const result: FaceState = { ...base };
  const channels = new Set([...Object.keys(base), ...Object.keys(layer)] as FaceChannel[]);
  for (const channel of channels) {
    const from = base[channel] ?? 0;
    const to = layer[channel] ?? 0;
    result[channel] = clampChannel(channel, from + (to - from) * w);
  }
  return result;
}

/** Applies visemes on top of an expression: dialogue owns the mouth, expressions keep eyes and brows. */
export function applyMouth(face: FaceState, visemes: Partial<Record<Viseme, number>>, shapes: Record<Viseme, MouthShape> = DEFAULT_MOUTH_SHAPES): FaceState {
  let total = 0, open = 0, wide = 0, round = 0;
  for (const viseme of VISEMES) {
    const weight = visemes[viseme] ?? 0;
    if (weight <= 0) continue;
    total += weight;
    open += shapes[viseme].open * weight;
    wide += shapes[viseme].wide * weight;
    round += shapes[viseme].round * weight;
  }
  if (total <= 0) return face;
  const speaking = Math.min(1, total);
  const blend = (channel: FaceChannel, value: number) =>
    clampChannel(channel, (face[channel] ?? 0) * (1 - speaking) + (value / total) * speaking);
  return { ...face, mouthOpen: blend("mouthOpen", open), mouthWide: blend("mouthWide", wide), mouthRound: blend("mouthRound", round),
    mouthPout: (face.mouthPout ?? 0) * (1 - speaking) };
}

/** Deterministic integer hash (seeded blinks, idle variation). */
export function hash(value: number): number {
  let x = Math.imul(value | 0, 0x45d9f3b) ^ 0x2c1b3c6d;
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

/**
 * Blink amount at `time`, a pure function of time and seed: blinks every 2.4–5.4 s,
 * each lasting about 0.16 s (close fast, open slower), with an occasional double blink.
 */
export function blinkAt(time: number, seed = 0, rate = 1): number {
  if (rate <= 0 || !Number.isFinite(time)) return 0;
  const t = time * rate;
  const interval = 3.9;
  const index = Math.floor(t / interval);
  for (let i = index - 1; i <= index; i++) {
    const start = i * interval + hash(i * 7919 + seed) * 1.5;
    const local = t - start;
    const one = blinkShape(local);
    if (one > 0) return one;
    if (hash(i * 104729 + seed) > 0.82) {
      const second = blinkShape(local - 0.26);
      if (second > 0) return second;
    }
  }
  return 0;
}

function blinkShape(local: number): number {
  if (local < 0 || local > 0.17) return 0;
  return local < 0.06 ? local / 0.06 : 1 - (local - 0.06) / 0.11;
}
