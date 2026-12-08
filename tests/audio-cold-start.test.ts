import { describe, expect, it, vi } from "vitest";
import { createProduction, createScene, createAudio } from "../app/production";
import { AudioScheduler, buildAudioTimeline } from "../app/runtime/audio";
import type { AudioMixer } from "../app/runtime/audio";
import { MasterClock, type ClockDriver } from "../app/runtime/clock";

// Reproduces the narration flutter reported on budget Android devices
// (e.g. Galaxy A70): right after AudioContext.resume() the output stream is
// still opening, so currentTime stalls and then advances in large, irregular
// hardware-buffer sized chunks while the performance.now() clock keeps moving.

function environment() {
  const param = () => ({ value: 0, setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() });
  const node = () => ({ connect: vi.fn(), disconnect: vi.fn() });
  const sources: { start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> }[] = [];
  const context = {
    currentTime: 0, state: "running",
    createBufferSource: vi.fn(() => {
      const source = { ...node(), buffer: null, loop: false, playbackRate: param(), start: vi.fn(), stop: vi.fn(), onended: null };
      sources.push(source);
      return source;
    }),
    createGain: vi.fn(() => ({ ...node(), gain: param() })),
    createStereoPanner: vi.fn(() => ({ ...node(), pan: param() })),
  };
  const mixer = { context, getInput: vi.fn(() => node()) } as unknown as AudioMixer;
  return { context, mixer, sources };
}

function simulateColdStart(options: { stallMs: number; chunkMs: number; jitterMs: number; seconds: number; seed?: number }) {
  const production = createProduction("Cold start", { fps: 30, width: 1280, height: 720 });
  const scene = createScene("Narration", 30 * 60);
  const narration = createAudio({ type: "code", code: { language: "javascript", source: "{}" } }, "Narration", "narration", 30 * 60);
  scene.audio.push(narration);
  production.scenes = [scene];
  const env = environment();
  const scheduler = new AudioScheduler(env.mixer, buildAudioTimeline(production), 30);
  scheduler.setBuffer(narration.id, { duration: 60, length: 48000 * 60, numberOfChannels: 2, sampleRate: 48000 } as AudioBuffer);

  let now = 0;
  const driver: ClockDriver = { now: () => now, request: () => 0, cancel: () => {} };
  const clock = new MasterClock(30, 30 * 60, driver);
  let seed = options.seed ?? 7;
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  clock.play();
  let corrections = 0;
  let previousVisual = 0;
  let maxBackward = 0;
  const frameMs = 1000 / 30; // a struggling device rendering at ~30 fps
  for (let elapsed = 0; elapsed < options.seconds * 1000; elapsed += frameMs + random() * 12) {
    now = elapsed;
    // Audio thread time as observed from the main thread.
    const audible = Math.max(0, elapsed - options.stallMs);
    const chunk = Math.floor(audible / options.chunkMs) * options.chunkMs;
    env.context.currentTime = Math.max(0, chunk - random() * options.jitterMs) / 1000;
    const snapshot = clock.getSnapshot();
    maxBackward = Math.max(maxBackward, previousVisual - snapshot.time);
    previousVisual = snapshot.time;
    const correction = scheduler.update(snapshot);
    if (correction) { corrections++; clock.correct(correction); }
  }
  const final = clock.getSnapshot().time - env.context.currentTime;
  return { metrics: scheduler.getMetrics(), sources: env.sources.length, corrections, maxBackward, finalDriftMs: final * 1000 };
}

describe("Cold-start audio stability", () => {
  it("does not restart narration while the output stream warms up", () => {
    const result = simulateColdStart({ stallMs: 280, chunkMs: 85, jitterMs: 25, seconds: 8 });
    // eslint-disable-next-line no-console
    console.log("cold-start simulation", JSON.stringify(result));
    // One source for the whole narration; no destructive resynchronization
    // beyond the initial anchor.
    expect(result.metrics.resynchronizations).toBe(1);
    expect(result.sources).toBe(1);
    // The visual clock converges on the audio clock without moving backwards.
    expect(Math.abs(result.finalDriftMs)).toBeLessThan(100);
    expect(result.maxBackward).toBeLessThanOrEqual(0);
  });

  it("stays stable with large hardware buffers and no stall", () => {
    const result = simulateColdStart({ stallMs: 0, chunkMs: 64, jitterMs: 40, seconds: 8, seed: 11 });
    expect(result.metrics.resynchronizations).toBe(1);
    expect(result.sources).toBe(1);
  });
});
