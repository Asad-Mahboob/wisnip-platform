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
  signal?: AbortSignal,
): Promise<AudioBuffer> {
  signal?.throwIfAborted();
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

  // Keep graph construction interruptible even for very dense passages.
  let slice = performance.now();
  // Mono voices with identical static pan can share one linear stereo mix.
  // Keep the graph local to this offline render and its master gain.
  const panners = new Map<number, StereoPannerNode>();

  // A connected oscillator costs work every render quantum, even before
  // its start time. Attach future voices in batches on the same timeline.
  // Leave a guard before each boundary for suspend's quantum rounding.
  const batch = notes.length >= 64 && duration > 8 && typeof context.suspend === "function";
  const ordered = batch ? [...notes].sort((a, b) => a.startTime - b.startTime) : notes;
  let rendering: Promise<AudioBuffer> | undefined;
  let boundary = 4;
  for (const note of ordered) {
    if (note.startTime < 0 || note.startTime >= duration) {
      continue;
    }

    if (batch && note.startTime >= boundary) {
      const paused = context.suspend(note.startTime - 0.05);
      if (rendering) await context.resume();
      else rendering = context.startRendering();
      await paused;
      boundary = note.startTime + 4;
    }
    if (signal?.aborted) {
      // OfflineAudioContext has no close(). Let the silent graph finish
      // without allocating the remaining voices or publishing its buffer.
      master.disconnect();
      if (rendering) {
        void rendering.catch(() => {});
        await context.resume();
      }
      signal.throwIfAborted();
    }
    scheduleTone(context, master, note.startTime, note, panners);

    if (performance.now() - slice > 8) {
      await yieldToMain();
      slice = performance.now();
    }
  }

  if (!rendering) return context.startRendering();
  await context.resume();
  return rendering;
}
