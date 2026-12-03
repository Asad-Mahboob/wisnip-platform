import { scheduleTone } from "./synthesis";

import type { ToneOptions } from "./synthesis";

export type CompositionNote = ToneOptions & {
  startTime: number;
};

export type AudioComposition = {
  duration: number;
  sampleRate: number;

  notes: CompositionNote[];

  volume?: number;
};

export async function renderComposition(
  composition: AudioComposition,
): Promise<AudioBuffer> {
  const { duration, sampleRate, notes, volume = 0.8 } = composition;

  if (
    !Number.isFinite(duration) ||
    duration <= 0 ||
    !Number.isFinite(sampleRate) ||
    sampleRate <= 0 ||
    !Number.isFinite(volume) ||
    volume < 0
  ) {
    throw new Error("Invalid composition settings.");
  }

  const length = Math.ceil(duration * sampleRate);

  const bytes = length * 2 * 4;

  if (bytes > 128 * 1024 * 1024) {
    throw new Error(
      "Composition exceeds the current audio rendering memory limit.",
    );
  }

  const context = new OfflineAudioContext(2, length, sampleRate);

  const master = context.createGain();

  master.gain.value = volume;

  master.connect(context.destination);

  for (const note of notes) {
    if (note.startTime < 0 || note.startTime >= duration) {
      continue;
    }

    scheduleTone(context, master, note.startTime, note);
  }

  return context.startRendering();
}
