import { renderComposition } from "./composition";

import type { CompositionNote } from "./composition";

import type { ProceduralAudioRenderer } from "./sources";

export const renderProceduralAudio: ProceduralAudioRenderer = async ({
  element,
  fps,
  sampleRate,
  signal,
}) => {
  if (element.source.type !== "code") {
    throw new Error("Expected a procedural audio source.");
  }

  const composition = JSON.parse(element.source.code.source) as {
    notes: CompositionNote[];
    volume?: number;
  };

  if (!Array.isArray(composition.notes)) {
    throw new Error("Composition must contain a notes array.");
  }

  if (composition.notes.length > 10000) {
    throw new Error("Composition contains too many notes.");
  }

  return renderComposition({
    duration: element.durationInFrames / fps,

    sampleRate,

    notes: composition.notes,

    volume: composition.volume ?? 0.8,
  }, signal);
};
