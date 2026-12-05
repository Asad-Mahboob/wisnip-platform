import type { AudioElement } from "../production/types";
import { renderProceduralAudio } from "../runtime/audio/procedural-renderer";
const cache = new Map<string, { peaks: number[]; duration: number }>();
const listeners = new Set<() => void>();
function key(a: AudioElement, fps: number) {
  return JSON.stringify([
    a.source,
    a.properties,
    a.source.type === "code" ? a.durationInFrames / fps : null,
  ]);
}
export function subscribeWaveforms(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
export function rememberWaveform(a: AudioElement, fps: number, b: AudioBuffer) {
  const peaks = Array.from({ length: 256 }, () => 0);
  for (let c = 0; c < b.numberOfChannels; c++) {
    const data = b.getChannelData(c);
    for (let i = 0; i < data.length; i++) {
      const j = Math.min(255, Math.floor((i * 256) / data.length));
      peaks[j] = Math.max(peaks[j], Math.abs(data[i]));
    }
  }
  const k = key(a, fps);
  cache.delete(k);
  cache.set(k, { peaks, duration: b.duration });
  while (cache.size > 256) cache.delete(cache.keys().next().value!);
  listeners.forEach((fn) => fn());
}
export function clipPeaks(a: AudioElement, fps: number) {
  const w = cache.get(key(a, fps));
  if (!w) return null;
  return Array.from({ length: 96 }, (_, i) => {
    let t = a.offsetInSeconds + ((i / 96) * a.durationInFrames) / fps;
    if (a.loop) t %= w.duration;
    return t >= w.duration
      ? 0
      : w.peaks[Math.min(255, Math.floor((t / w.duration) * 256))];
  });
}
export const waveformNarration: typeof import("./shared-narration").sharedNarration = async (r) => {
  const { sharedNarration } = await import("./shared-narration");
  const b = await sharedNarration(r);
  rememberWaveform(r.element, r.fps, b);
  return b;
};
export const waveformProcedural: typeof renderProceduralAudio = async (r) => {
  const b = await renderProceduralAudio(r);
  rememberWaveform(r.element, r.fps, b);
  return b;
};
