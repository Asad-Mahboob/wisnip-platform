import { expect, it, vi } from "vitest";
import { createAudio, createProduction, createScene, createVisual } from "../app/production";
import { extractProductionText } from "../app/public/production-text.server";
import { sceneAtTime } from "../app/public/journey-start";
import { ProductionRuntime } from "../app/runtime/production-runtime";

it("selects the requested scene at the same boundaries as the playback clock", () => {
  const format = { fps: 30, frames: [3810, 4740, 3960] };
  expect([0, 126.99, 127, 135, 285, 417].map(t => sceneAtTime(format, t))).toEqual([0, 0, 1, 1, 2, 2]);
  expect(sceneAtTime(undefined, 135)).toBe(0);
});

it("retains references shared with nested visuals in a later scene", () => {
  const film = createProduction("Shared");
  for (const id of ["shared", "voice"]) {
    film.scenes[0].audio.push(createAudio({
      type: "narration", text: "Speech", language: "en", voice: "af_heart", preparedResourceRefId: id,
    }, id, "narration", 30));
  }
  const later = createScene("Later");
  const parent = createVisual();
  parent.children.push({ ...createVisual(), resourceRefId: "shared" });
  later.visuals.push(parent);
  film.scenes.push(later);
  expect(extractProductionText(film).format.audioOnly).toEqual(["voice"]);
});

it("does not gate the first visual on deferred narration", async () => {
  const film = createProduction("Speech");
  film.resources.push({ id: "voice", resourceId: crypto.randomUUID(), revisionId: crypto.randomUUID(), parameters: {} });
  const runtime = new ProductionRuntime(film);
  const provider = vi.fn();
  runtime.attachResources({ provider, audioOnly: new Set(["voice"]) });
  try {
    await runtime.prepare();
    expect(provider).not.toHaveBeenCalled();
    expect(runtime.getResourceState().status).toBe("ready");
  } finally { runtime.dispose(); }
});

it("uses the same timeline for successive batches and stops adding voices on disposal", async () => {
  const { renderComposition } = await import("../app/runtime/audio/composition");
  const controller = new AbortController();
  const starts: number[] = [];
  const stops: number[] = [];
  const disconnect = vi.fn();
  const resume = vi.fn(async () => {});
  const param = { setValueAtTime() {}, linearRampToValueAtTime() {} };
  class Offline {
    createGain() { return { gain: param, connect() {}, disconnect }; }
    createStereoPanner() { return { pan: {}, connect() {} }; }
    createOscillator() {
      return { frequency: param, connect() {}, start: (t: number) => starts.push(t), stop() {} };
    }
    async suspend(time: number) {
      stops.push(time);
      if (stops.length === 2) controller.abort();
    }
    resume = resume;
    async startRendering() { return {}; }
  }
  vi.stubGlobal("OfflineAudioContext", Offline);
  const notes = Array.from({ length: 96 }, (_, index) => ({
    frequency: 220, duration: 1, startTime: index / 8,
  })).reverse();
  try {
    await expect(renderComposition({ sampleRate: 48000, duration: 12, notes }, controller.signal))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(stops).toEqual([3.95, 7.95]);
    expect(starts).toEqual(Array.from({ length: 64 }, (_, i) => i / 8));
    expect(notes[0].startTime).toBe(95 / 8);
    expect(disconnect).toHaveBeenCalledOnce();
    expect(resume).toHaveBeenCalledTimes(2);
  } finally { vi.unstubAllGlobals(); }
});
