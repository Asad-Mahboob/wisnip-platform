import { scheduleTone } from "./synthesis";
import { yieldToMain } from "../yield";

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

  // Building thousands of nodes is synchronous; nothing renders until
  // startRendering, so release the thread between short batches.
  let slice = performance.now();
  // Mono voices with identical static pan can share one linear stereo mix.
  // Keep the graph local to this offline render and its master gain.
  const panners = new Map<number, StereoPannerNode>();

  for (const note of notes) {
    if (note.startTime < 0 || note.startTime >= duration) {
      continue;
    }

    scheduleTone(context, master, note.startTime, note, panners);

    if (performance.now() - slice > 8) {
      await yieldToMain();
      slice = performance.now();
    }
  }

  return context.startRendering();
}
