import type { Production } from "../production";
import { createAudioResourceResolver, type PreparedResources } from "../resources";
import { AudioMixer } from "../runtime/audio/mixer";
import { AudioScheduler } from "../runtime/audio/scheduler";
import { AudioSourceManager } from "../runtime/audio/sources";
import { buildAudioTimeline } from "../runtime/audio/timeline";
import { renderProceduralAudio } from "../runtime/audio/procedural-renderer";
import { applyMix, readMix } from "../studio/studio-mixer";

export async function renderOfflineAudio(production: Production, prepared: PreparedResources,
  assetUrls: Record<string, string>, start: number, duration: number): Promise<void> {
  const sampleRate = 48_000;
  // Preserve compressor history from the start of the production.
  if (start + duration > 600.1) throw new Error("Audio export supports the first ten minutes of a production.");
  const begin = Math.round(start * sampleRate);
  const length = Math.round(duration * sampleRate);
  const context = new OfflineAudioContext(2, begin + length, sampleRate);
  const timeline = buildAudioTimeline(production).filter((entry) => entry.startTime < start + duration);
  const mixer = new AudioMixer(context);
  const scheduler = new AudioScheduler(mixer, timeline, production.settings.fps);
  const manager = new AudioSourceManager({
    context, resources: production.resources, renderProcedural: renderProceduralAudio,
    resolveResource: createAudioResourceResolver(prepared, async (_source, resource) => {
      const url = assetUrls[resource.revisionId];
      if (!url) throw new Error(`Audio asset unavailable: ${resource.name}`);
      return url;
    }),
  });
  try {
    applyMix(mixer, readMix(production.properties.audioMixer));
    scheduler.setBuffers(await manager.prepare(timeline.map((entry) => entry.element), production.settings.fps, 128 * 1024 * 1024));
    scheduler.scheduleOffline();
    const buffer = await context.startRendering();
    const left = buffer.getChannelData(0);
    const right = buffer.getChannelData(1);
    // Transfer bounded chunks of interleaved PCM to the export worker.
    for (let offset = 0; offset < length; offset += sampleRate) {
      const chunk = new Float32Array(Math.min(sampleRate, length - offset) * 2);
      for (let i = 0; i < chunk.length / 2; i++) {
        chunk[i * 2] = left[begin + offset + i];
        chunk[i * 2 + 1] = right[begin + offset + i];
      }
      const response = await fetch("/audio-pcm", { method: "POST", body: chunk });
      if (!response.ok) throw new Error("Unable to transfer rendered audio.");
    }
  } finally {
    manager.dispose();
    scheduler.dispose();
    await mixer.dispose();
  }
}
