import type { AudioCategory } from "../../production/types";

export type AudioBusId = AudioCategory | "master";

export type AudioBusSettings = {
  volume: number;
  muted: boolean;
  solo: boolean;
  pan: number;
};

export type AudioBusMetrics = {
  id: AudioBusId;

  volume: number;
  muted: boolean;
  solo: boolean;
  pan: number;

  peak: number;
  rms: number;

  peakDb: number;
  rmsDb: number;

  clipping: boolean;
};

export type AudioMixerSnapshot = {
  contextState: AudioContextState;

  sampleRate: number;

  currentTime: number;

  buses: AudioBusMetrics[];
};

export const AUDIO_CATEGORIES = [
  "narration",
  "dialogue",
  "score",
  "soundtrack",
  "effect",
  "ambience",
] as const satisfies readonly AudioCategory[];

export function createBusSettings(): AudioBusSettings {
  return {
    volume: 1,
    muted: false,
    solo: false,
    pan: 0,
  };
}

export function amplitudeToDb(amplitude: number): number {
  if (amplitude <= 0) {
    return -120;
  }

  return Math.max(-120, 20 * Math.log10(amplitude));
}

export function dbToAmplitude(db: number): number {
  return Math.pow(10, db / 20);
}
