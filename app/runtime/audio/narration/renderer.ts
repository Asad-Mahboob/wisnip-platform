import type { NarrationAudioRenderer } from "../sources";

import type { NarrationGenerator } from "./generator";

export function createNarrationRenderer(
  generator: NarrationGenerator,
): NarrationAudioRenderer {
  return async ({ element, context }) => {
    const source = element.source;

    if (source.type !== "narration") {
      throw new Error("Expected a narration audio source.");
    }

    if (source.language !== "en") {
      throw new Error("Only English narration is currently supported.");
    }

    const speed =
      typeof element.properties.speed === "number"
        ? element.properties.speed
        : 1;

    const result = await generator.generate({
      id: crypto.randomUUID(),
      text: source.text,
      voice: source.voice,
      language: "en",
      speed,
    });

    if (
      !Number.isFinite(result.sampleRate) ||
      result.sampleRate <= 0 ||
      result.samples.length === 0
    ) {
      throw new Error(`Invalid narration audio: ${element.name}`);
    }

    const buffer = context.createBuffer(
      1,
      result.samples.length,
      result.sampleRate,
    );

    buffer.getChannelData(0).set(result.samples);

    return buffer;
  };
}
