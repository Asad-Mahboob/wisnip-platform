import { ProductionRuntime } from "../app/runtime/production-runtime";
import { createResource, createRuntimeAudioResolver } from "../app/resources";
import { narrationKey, narrationSettings } from "../app/runtime/audio/narration/prepared";
import { describe, expect, it, vi } from "vitest";

import { createProduction, createScene, createAudio } from "../app/production";

import {
  AudioBufferCache,
  AudioRuntime,
  AudioSourceManager,
  buildAudioTimeline,
  getActiveAudio,
  getUpcomingAudio,
  midiToFrequency,
  createEnvelope,
  amplitudeToDb,
  dbToAmplitude,
  createBusSettings,
  AUDIO_CATEGORIES,
  AudioScheduler,
} from "../app/runtime/audio";

import type { AudioMixer } from "../app/runtime/audio";

import type { ClockSnapshot } from "../app/runtime/clock";

// --------------------------------------------------
// Test helpers
// --------------------------------------------------

function createBuffer(length = 48000, channels = 2): AudioBuffer {
  return {
    length,
    numberOfChannels: channels,
    sampleRate: 48000,
    duration: length / 48000,
  } as AudioBuffer;
}

function createTestProduction() {
  const production = createProduction("Audio regression test", {
    fps: 30,
    width: 1280,
    height: 720,
  });

  const first = createScene("Scene 1", 300);
  const second = createScene("Scene 2", 300);

  const source = {
    type: "code" as const,
    code: {
      language: "javascript" as const,
      source: "{}",
    },
  };

  const score = createAudio(source, "Score", "score", 150);

  score.startFrame = 30;

  const effect = createAudio(source, "Effect", "effect", 60);

  effect.startFrame = 60;

  const disabled = createAudio(source, "Disabled", "ambience", 30);

  disabled.enabled = false;

  first.audio.push(score, disabled);
  second.audio.push(effect);

  production.scenes = [first, second];

  return { production, score, effect };
}

function createClock(
  time = 0,
  status: ClockSnapshot["status"] = "playing",
  playbackRate = 1,
): ClockSnapshot {
  return {
    status,
    time,
    frame: Math.floor(time * 30),
    fps: 30,
    durationInFrames: 600,
    durationInSeconds: 20,
    playbackRate,
    progress: time / 20,
  };
}

// --------------------------------------------------
// Audio timeline
// --------------------------------------------------

describe("Audio timeline", () => {
  it("converts scene timing to global timing", () => {
    const { production } = createTestProduction();

    const timeline = buildAudioTimeline(production);

    expect(timeline[0].startFrame).toBe(30);
    expect(timeline[0].startTime).toBe(1);

    expect(timeline[1].startFrame).toBe(360);
    expect(timeline[1].startTime).toBe(12);
  });

  it("calculates audio duration correctly", () => {
    const { production } = createTestProduction();

    const timeline = buildAudioTimeline(production);

    expect(timeline[0].duration).toBe(5);
    expect(timeline[0].endTime).toBe(6);

    expect(timeline[1].duration).toBe(2);
    expect(timeline[1].endTime).toBe(14);
  });

  it("excludes disabled audio", () => {
    const { production } = createTestProduction();

    const timeline = buildAudioTimeline(production);

    expect(timeline).toHaveLength(2);
  });

  it("finds active audio at an exact time", () => {
    const { production, score } = createTestProduction();

    const timeline = buildAudioTimeline(production);

    expect(getActiveAudio(timeline, 0)).toHaveLength(0);

    expect(getActiveAudio(timeline, 1)[0].id).toBe(score.id);

    expect(getActiveAudio(timeline, 3)).toHaveLength(1);
  });

  it("excludes audio at its exact ending boundary", () => {
    const { production } = createTestProduction();

    const timeline = buildAudioTimeline(production);

    expect(getActiveAudio(timeline, 5.99)).toHaveLength(1);

    expect(getActiveAudio(timeline, 6)).toHaveLength(0);
  });

  it("finds upcoming audio inside a scheduling window", () => {
    const { production, effect } = createTestProduction();

    const timeline = buildAudioTimeline(production);

    const upcoming = getUpcomingAudio(timeline, 11.8, 12.2);

    expect(upcoming).toHaveLength(1);
    expect(upcoming[0].id).toBe(effect.id);
  });

  it("excludes audio outside the scheduling window", () => {
    const { production } = createTestProduction();

    const timeline = buildAudioTimeline(production);

    expect(getUpcomingAudio(timeline, 7, 8)).toHaveLength(0);
  });
});

// --------------------------------------------------
// Audio buffer cache
// --------------------------------------------------

describe("Audio buffer cache", () => {
  it("stores and retrieves audio buffers", () => {
    const cache = new AudioBufferCache();

    const buffer = createBuffer();

    cache.set("score", buffer);

    expect(cache.get("score")).toBe(buffer);
    expect(cache.getMetrics().entries).toBe(1);
  });

  it("calculates decoded memory usage", () => {
    const cache = new AudioBufferCache();

    cache.set("audio", createBuffer(1000, 2));

    expect(cache.getMetrics().usedBytes).toBe(8000);
  });

  it("records cache hits and misses", () => {
    const cache = new AudioBufferCache();

    cache.set("audio", createBuffer());

    cache.get("audio");
    cache.get("missing");

    expect(cache.getMetrics().hits).toBe(1);
    expect(cache.getMetrics().misses).toBe(1);
  });

  it("evicts the least recently used buffer", () => {
    const cache = new AudioBufferCache(1600);

    cache.set("a", createBuffer(100));
    cache.set("b", createBuffer(100));

    cache.get("a");

    cache.set("c", createBuffer(100));

    expect(cache.get("a")).toBeDefined();
    expect(cache.get("b")).toBeUndefined();
    expect(cache.get("c")).toBeDefined();

    expect(cache.getMetrics().evictions).toBe(1);
  });

  it("does not cache oversized buffers", () => {
    const cache = new AudioBufferCache(100);

    cache.set("large", createBuffer(1000));

    expect(cache.getMetrics().entries).toBe(0);
    expect(cache.getMetrics().usedBytes).toBe(0);
  });

  it("does not double-count replaced buffers", () => {
    const cache = new AudioBufferCache();

    cache.set("audio", createBuffer(100));
    cache.set("audio", createBuffer(200));

    expect(cache.getMetrics().entries).toBe(1);
    expect(cache.getMetrics().usedBytes).toBe(1600);
  });

  it("deduplicates simultaneous loading requests", async () => {
    const cache = new AudioBufferCache();

    const buffer = createBuffer();

    const loader = vi.fn(async () => buffer);

    const [first, second] = await Promise.all([
      cache.getOrLoad("score", loader),
      cache.getOrLoad("score", loader),
    ]);

    expect(first).toBe(buffer);
    expect(second).toBe(buffer);

    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("allows retrying a failed loading request", async () => {
    const cache = new AudioBufferCache();

    await expect(
      cache.getOrLoad("audio", async () => {
        throw new Error("Loading failed");
      }),
    ).rejects.toThrow("Loading failed");

    const buffer = createBuffer();

    const result = await cache.getOrLoad("audio", async () => buffer);

    expect(result).toBe(buffer);
  });

  it("clears cached memory", () => {
    const cache = new AudioBufferCache();

    cache.set("audio", createBuffer());

    cache.clear();

    expect(cache.getMetrics().entries).toBe(0);
    expect(cache.getMetrics().usedBytes).toBe(0);
  });

  it("prevents loading after disposal", async () => {
    const cache = new AudioBufferCache();

    cache.dispose();

    await expect(
      cache.getOrLoad("audio", async () => createBuffer()),
    ).rejects.toThrow("disposed");
  });

  it("does not restore cleared pending buffers", async () => {
    const cache = new AudioBufferCache();

    let resolve!: (buffer: AudioBuffer) => void;

    const pending = cache.getOrLoad(
      "audio",
      () =>
        new Promise<AudioBuffer>((done) => {
          resolve = done;
        }),
    );

    await Promise.resolve();

    cache.clear();

    resolve(createBuffer());

    await pending;

    expect(cache.getMetrics().entries).toBe(0);
    expect(cache.getMetrics().usedBytes).toBe(0);
  });
});

// --------------------------------------------------
// Musical synthesis utilities
// --------------------------------------------------

describe("Musical synthesis utilities", () => {
  it("converts MIDI A4 to 440 Hz", () => {
    expect(midiToFrequency(69)).toBe(440);
  });

  it("doubles frequency for an octave", () => {
    expect(midiToFrequency(81)).toBe(880);
  });

  it("halves frequency for a lower octave", () => {
    expect(midiToFrequency(57)).toBe(220);
  });

  it("creates a default ADSR envelope", () => {
    const envelope = createEnvelope();

    expect(envelope.attack).toBe(0.01);
    expect(envelope.decay).toBe(0.1);
    expect(envelope.sustain).toBe(0.7);
    expect(envelope.release).toBe(0.15);
  });

  it("supports custom envelope parameters", () => {
    const envelope = createEnvelope({
      attack: 2,
      release: 3,
    });

    expect(envelope.attack).toBe(2);
    expect(envelope.release).toBe(3);
    expect(envelope.sustain).toBe(0.7);
  });
});

// --------------------------------------------------
// Mixer utilities
// --------------------------------------------------

describe("Audio mixer utilities", () => {
  it("provides all six audio categories", () => {
    expect(AUDIO_CATEGORIES).toHaveLength(6);

    expect(AUDIO_CATEGORIES).toContain("narration");
    expect(AUDIO_CATEGORIES).toContain("dialogue");
    expect(AUDIO_CATEGORIES).toContain("score");
    expect(AUDIO_CATEGORIES).toContain("soundtrack");
    expect(AUDIO_CATEGORIES).toContain("effect");
    expect(AUDIO_CATEGORIES).toContain("ambience");
  });

  it("creates neutral mixer settings", () => {
    expect(createBusSettings()).toEqual({
      volume: 1,
      muted: false,
      solo: false,
      pan: 0,
    });
  });

  it("converts unity amplitude to zero decibels", () => {
    expect(amplitudeToDb(1)).toBe(0);
  });

  it("converts half amplitude correctly", () => {
    expect(amplitudeToDb(0.5)).toBeCloseTo(-6.0206, 3);
  });

  it("handles silent audio", () => {
    expect(amplitudeToDb(0)).toBe(-120);
  });

  it("converts decibels back to amplitude", () => {
    expect(dbToAmplitude(0)).toBe(1);

    expect(dbToAmplitude(-6.0206)).toBeCloseTo(0.5, 4);
  });
});

// --------------------------------------------------
// Mock Web Audio environment
// --------------------------------------------------

function createMockAudioEnvironment() {
  function createParam() {
    return {
      value: 1,
      setValueAtTime: vi.fn(),
      linearRampToValueAtTime: vi.fn(),
      cancelScheduledValues: vi.fn(),
    };
  }

  function createNode() {
    return {
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
  }

  function createSource() {
    return {
      ...createNode(),

      buffer: null as AudioBuffer | null,

      loop: false,

      playbackRate: createParam(),

      start: vi.fn(),
      stop: vi.fn(),

      onended: null as (() => void) | null,
    };
  }

  const sources: ReturnType<typeof createSource>[] = [];

  const gains: ReturnType<typeof createGain>[] = [];

  function createGain() {
    return {
      ...createNode(),
      gain: createParam(),
    };
  }

  const context = {
    currentTime: 0,

    state: "running",

    createBufferSource: vi.fn(() => {
      const source = createSource();

      sources.push(source);

      return source;
    }),

    createGain: vi.fn(() => {
      const gain = createGain();

      gains.push(gain);

      return gain;
    }),

    createStereoPanner: vi.fn(() => ({
      ...createNode(),
      pan: createParam(),
    })),
  };

  const mixer = {
    context,
    getInput: vi.fn(() => createNode()),
  } as unknown as AudioMixer;

  return {
    mixer,
    context,
    sources,
    gains,
  };
}

function createSchedulerTest() {
  const { production, score, effect } = createTestProduction();

  const environment = createMockAudioEnvironment();

  const timeline = buildAudioTimeline(production);

  const scheduler = new AudioScheduler(environment.mixer, timeline, 30);

  scheduler.setBuffer(score.id, createBuffer(48000 * 5));

  scheduler.setBuffer(effect.id, createBuffer(48000 * 2));

  return {
    ...environment,
    scheduler,
    timeline,
    score,
    effect,
  };
}

// --------------------------------------------------
// Audio scheduler
// --------------------------------------------------

describe("Audio scheduler", () => {
  it("does not schedule audio while paused", () => {
    const { scheduler, sources } = createSchedulerTest();

    scheduler.update(createClock(1, "paused"));

    expect(sources).toHaveLength(0);
    expect(scheduler.getMetrics().playing).toBe(false);
  });

  it("schedules audio inside the lookahead window", () => {
    const { scheduler, sources } = createSchedulerTest();

    scheduler.update(createClock(0.8));

    expect(sources).toHaveLength(1);

    expect(sources[0].start).toHaveBeenCalledWith(expect.closeTo(0.2, 5), 0);
  });

  it("does not schedule the same audio twice", () => {
    const { scheduler, sources } = createSchedulerTest();

    scheduler.update(createClock(1));
    scheduler.update(createClock(1));

    expect(sources).toHaveLength(1);
  });

  it("does not recreate a completed source when the audio clock is a sample behind", () => {
    const { scheduler, sources, context, score } = createSchedulerTest();
    scheduler.setBuffer(score.id, createBuffer());
    scheduler.update(createClock(1));
    sources[0].onended?.();
    context.currentTime = 1 - 1 / 48000;
    scheduler.update(createClock(2));
    expect(sources).toHaveLength(1);

    scheduler.reset();
    scheduler.update(createClock(1.5));
    expect(sources[1].start).toHaveBeenCalledWith(context.currentTime, 0.5);
  });

  it("starts at the correct offset after seeking", () => {
    const { scheduler, sources } = createSchedulerTest();

    scheduler.update(createClock(3));

    expect(sources[0].start).toHaveBeenCalledWith(0, 2);
  });

  it("stops active sources when paused", () => {
    const { scheduler, sources } = createSchedulerTest();

    scheduler.update(createClock(1));

    scheduler.update(createClock(1, "paused"));

    expect(sources[0].stop).toHaveBeenCalled();
    expect(sources[0].disconnect).toHaveBeenCalled();

    expect(scheduler.getMetrics().activeNodes).toBe(0);
  });

  it("resynchronizes when playback speed changes", () => {
    const { scheduler, sources } = createSchedulerTest();

    scheduler.update(createClock(1));

    scheduler.update(createClock(1, "playing", 2));

    expect(sources).toHaveLength(2);

    expect(sources[1].playbackRate.value).toBe(2);
  });

  it("follows the audio clock for moderate drift instead of restarting audio", () => {
    const { scheduler, context, sources } = createSchedulerTest();

    scheduler.update(createClock(1));

    context.currentTime = 0.1;

    const correction = scheduler.update(createClock(1.9));

    expect(sources).toHaveLength(1);
    expect(correction).toBeLessThan(0);
    expect(scheduler.getMetrics().resynchronizations).toBe(1);
    expect(scheduler.getMetrics().clockCorrections).toBe(1);
  });

  it("rebuilds audio only for a genuine discontinuity", () => {
    const { scheduler, context, sources } = createSchedulerTest();

    scheduler.update(createClock(1));

    context.currentTime = 0.1;

    scheduler.update(createClock(2.5));

    expect(sources).toHaveLength(2);

    expect(scheduler.getMetrics().resynchronizations).toBe(2);
  });

  it("does not resynchronize for minor clock drift", () => {
    const { scheduler, context, sources } = createSchedulerTest();

    scheduler.update(createClock(1));

    context.currentTime = 0.1;

    scheduler.update(createClock(1.12));

    expect(sources).toHaveLength(1);

    expect(scheduler.getMetrics().resynchronizations).toBe(1);
  });

  it("supports explicit reset before seeking", () => {
    const { scheduler, sources } = createSchedulerTest();

    scheduler.update(createClock(1));

    scheduler.reset();

    scheduler.update(createClock(1.03));

    expect(sources).toHaveLength(2);

    expect(sources[1].start).toHaveBeenCalledWith(0, expect.closeTo(0.03, 5));
  });

  it("reports missing audio buffers", () => {
    const { mixer, timeline } = createSchedulerTest();

    const scheduler = new AudioScheduler(mixer, timeline, 30);

    scheduler.update(createClock(1));

    expect(scheduler.getMetrics().missingBuffers).toBe(1);

    expect(scheduler.getMetrics().activeNodes).toBe(0);
  });

  it("schedules fade-in and fade-out automation", () => {
    const { scheduler, timeline, gains } = createSchedulerTest();

    timeline[0].element.fadeInFrames = 30;
    timeline[0].element.fadeOutFrames = 30;

    scheduler.update(createClock(1));

    const gain = gains[0].gain;

    expect(gain.setValueAtTime).toHaveBeenCalledWith(0, 0);

    expect(gain.linearRampToValueAtTime).toHaveBeenCalledWith(1, 1);

    expect(gain.linearRampToValueAtTime).toHaveBeenCalledWith(1, 4);

    expect(gain.linearRampToValueAtTime).toHaveBeenCalledWith(0, 5);
  });

  it("supports looping audio with wrapped offsets", () => {
    const { scheduler, timeline, sources, score } = createSchedulerTest();

    timeline[0].element.loop = true;

    scheduler.setBuffer(score.id, createBuffer(48000));

    scheduler.update(createClock(3.5));

    expect(sources[0].loop).toBe(true);

    expect(sources[0].start).toHaveBeenCalledWith(0, 0.5);
  });

  it("releases audio nodes when disposed", () => {
    const { scheduler, sources } = createSchedulerTest();

    scheduler.update(createClock(1));

    scheduler.dispose();

    expect(sources[0].disconnect).toHaveBeenCalled();

    expect(scheduler.getMetrics().activeNodes).toBe(0);

    scheduler.update(createClock(2));

    expect(sources).toHaveLength(1);
  });
});

it("recovers playback from a saved production with a pinned narration revision", async () => {
  const production = createProduction("Narration recovery");
  const clip = createAudio({ type: "narration", text: "Gravity.", voice: "af_heart", language: "en" }, "Narration", "narration", 90);
  production.scenes[0].audio.push(clip);

  const driver = { now: () => 0, request: () => 1, cancel: () => {} };
  const environment = createMockAudioEnvironment();
  const context = {
    ...environment.context,
    destination: {},
    createDynamicsCompressor: () => ({
      connect() {}, disconnect() {}, threshold: {}, knee: {}, ratio: {}, attack: {}, release: {},
    }),
    createAnalyser: () => ({ connect() {}, disconnect() {}, fftSize: 0 }),
    decodeAudioData: vi.fn(async () => createBuffer()),
  } as unknown as AudioContext;

  const failed = new ProductionRuntime(production, driver);
  failed.attachAudio({ context, resolveResource: async () => { throw new Error("Unexpected asset"); } });
  try {
    await expect(failed.prepare()).rejects.toThrow("has not been prepared");
    expect(failed.getLifecycle().status).toBe("error");
  } finally { failed.dispose(); }

  const resource = createResource("Speech", "audio", {
    type: "asset", bucket: "test", path: "narration.ogg", mimeType: "audio/ogg", byteSize: 4, checksum: null,
  });
  production.resources.push({ id: "speech", resourceId: resource.id, revisionId: resource.revisionId, parameters: {} });
  if (clip.source.type !== "narration") throw new Error("Expected narration");
  clip.source.preparedKey = await narrationKey(narrationSettings(clip));
  clip.source.preparedResourceRefId = "speech";
  const recovered = new ProductionRuntime(JSON.parse(JSON.stringify(production)), driver);
  const provider = vi.fn(async () => resource);
  recovered.attachResources({ provider });
  recovered.attachAudio({ context,
    resolveResource: createRuntimeAudioResolver(recovered, async () => "data:audio/ogg;base64,T2dnUw=="),
  });
  try {
    await recovered.prepare();
    expect(provider).toHaveBeenCalledWith({ resourceId: resource.id, revisionId: resource.revisionId });
    expect(context.decodeAudioData).toHaveBeenCalledOnce();
    await recovered.play();
    expect(recovered.getLifecycle().status).toBe("ready");
    expect(environment.sources.at(-1)?.start).toHaveBeenCalled();
  } finally { recovered.dispose(); }
});

describe("Public playback readiness", () => {
  it("keeps a long overlapping soundtrack in late audio windows", () => {
    const { mixer } = createMockAudioEnvironment();
    const [clip] = buildAudioTimeline(createTestProduction().production);
    const soundtrack = { ...clip, id: "soundtrack", startTime: 0, endTime: 2700 };
    const narration = Array.from({ length: 90 }, (_, scene) => ({
      ...clip, id: "narration-" + scene, startTime: scene * 30, endTime: scene * 30 + 3,
    }));
    const scheduler = new AudioScheduler(mixer as unknown as AudioMixer, [soundtrack, ...narration], 30);
    expect(scheduler.getUpcoming(2669.75, 2670.25).map(item => item.id)).toEqual(["soundtrack", "narration-89"]);
    expect(scheduler.getUpcoming(2673, 2674).map(item => item.id)).toEqual(["soundtrack"]);
    scheduler.dispose();
  });

  it.each([["running", false], ["suspended", false], ["running", true]] as const)(
    "handles opening narration with a %s audio context and deferred preload %s", async (initialState, deferPreloadWhenMuted) => {
    const production = createProduction("Progressive audio");
    production.scenes[0].audio.push(createAudio({
      type: "code", code: { language: "javascript", source: "{}" },
    }, "Opening score", "score", 300));
    production.scenes.push(createScene("Later"));
    production.scenes[1].audio.push(createAudio({
      type: "code", code: { language: "javascript", source: '{"notes":[]}' },
    }, "Later score", "score"));
    const { context, sources } = createMockAudioEnvironment();
    const audioContext = {
      ...context, state: initialState as AudioContextState, destination: {},
      async resume() { this.state = "running"; },
      close: vi.fn(),
      createDynamicsCompressor: () => ({
        ...context.createGain(), threshold: {}, knee: {}, ratio: {}, attack: {}, release: {},
      }),
      createAnalyser: () => ({ ...context.createGain(), fftSize: 0 }),
    };
    const runtime = new ProductionRuntime(production, { now: () => 0, request: () => 1, cancel: () => {} },
      { audioRequired: false });
    let decoded!: (buffer: AudioBuffer) => void;
    const render = vi.fn(() => new Promise<AudioBuffer>(resolve => { decoded = resolve; }));
    const onBuffering = vi.fn();
    try {
      const audio = runtime.attachAudio({ context: audioContext as unknown as AudioContext, resolveResource: vi.fn(),
        onBuffering, renderProcedural: render, deferPreloadWhenMuted });
      if (deferPreloadWhenMuted) audio.setOutputEnabled(false);
      await runtime.prepare();
      if (deferPreloadWhenMuted) {
        expect(render).not.toHaveBeenCalled();
        expect(sources).toHaveLength(0);
        audio.setOutputEnabled(true);
      }
      await runtime.play({ silent: true });
      if (initialState === "suspended") {
        expect(runtime.clock.getSnapshot().status).toBe("playing");
        runtime.seek(2);
        await runtime.unlockAudio();
      }
      expect(runtime.clock.getSnapshot().status).toBe("paused");
      expect(audio.isBuffering()).toBe(true);
      expect(sources).toHaveLength(0);
      expect(render).toHaveBeenCalledOnce();

      decoded(createBuffer(480000));
      await vi.waitFor(() => expect(audio.isBuffering()).toBe(false));
      await runtime.play({ silent: true });
      expect(sources[0].start).toHaveBeenCalledWith(0, initialState === "suspended" ? 2 : 0);
      expect(onBuffering.mock.calls).toEqual([[true], [false]]);
      expect(render).toHaveBeenCalledOnce();

      runtime.pause();
      expect(audio.scheduler.getMetrics().activeNodes).toBe(0);
    } finally {
      runtime.dispose();
    }
  });

  it("refreshes an inaccessible signed audio URL once before decoding", async () => {
    const reference = { id: "clip", resourceId: "audio", revisionId: "one", parameters: {} };
    const element = createAudio({ type: "resource", resourceRefId: reference.id });
    const resolveUrl = vi.fn(async (refresh?: boolean) => refresh ? "https://example.test/fresh" : "https://example.test/expired");
    const decodeAudioData = vi.fn(async () => createBuffer());
    const context = { sampleRate: 48000, decodeAudioData } as unknown as AudioContext;
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockResolvedValueOnce(new Response(new Uint8Array([1])));
    vi.stubGlobal("fetch", fetcher);
    const manager = new AudioSourceManager({ context, resources: [reference], onState: vi.fn(),
      resolveResource: async () => ({ cacheKey: "published", resolveUrl }) });
    try {
      await manager.resolve(element, 30);
      expect(resolveUrl.mock.calls).toEqual([[], [true]]);
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(decodeAudioData).toHaveBeenCalledOnce();
    } finally {
      manager.dispose();
      vi.unstubAllGlobals();
    }
  });

  it("keeps visual playback ready when audio preparation fails after the first frame", async () => {
    const { production } = createTestProduction();
    const { context } = createMockAudioEnvironment();
    const audioContext = {
      ...context, destination: {},
      createDynamicsCompressor: () => ({
        ...context.createGain(), threshold: {}, knee: {}, ratio: {}, attack: {}, release: {},
      }),
      createAnalyser: () => ({ ...context.createGain(), fftSize: 0 }),
    } as unknown as AudioContext;
    let finish!: (error: Error) => void;
    const prepare = vi.spyOn(AudioRuntime.prototype, "prepare")
      .mockImplementationOnce(() => new Promise((_, reject) => { finish = reject; }));
    const runtime = new ProductionRuntime(production, { now: () => 0, request: () => 1, cancel: () => {} },
      { requireVisual: true, audioRequired: false });
    const error = vi.fn();
    try {
      runtime.attachAudio({ context: audioContext, resolveResource: vi.fn(), onError: error });
      await runtime.prepare();
      runtime.setVisualReady(true);
      await runtime.play({ silent: true });
      finish(new Error("Unsupported audio encoding"));
      await vi.waitFor(() => expect(error).toHaveBeenCalledOnce());
      expect(runtime.getLifecycle().status).toBe("ready");
      expect(runtime.clock.getSnapshot().status).toBe("playing");
    } finally {
      runtime.dispose();
      prepare.mockRestore();
    }
  });

  it("reuses verified decoded audio without signing or downloading it again", async () => {
    const reference = { id: "clip", resourceId: "audio", revisionId: "one", parameters: {} };
    const element = createAudio({ type: "resource", resourceRefId: reference.id });
    const sharedAssetCache = new AudioBufferCache();
    const resolveUrl = vi.fn(async () => "https://example.test/file");
    const decodeAudioData = vi.fn(async () => createBuffer());
    const context = { sampleRate: 48000, decodeAudioData } as unknown as AudioContext;
    const fetcher = vi.fn(async () => new Response(new Uint8Array([1])));
    vi.stubGlobal("fetch", fetcher);
    const options = { context, resources: [reference], sharedAssetCache,
      resolveResource: async () => ({ cacheKey: "published", resolveUrl }) };
    const first = new AudioSourceManager(options);
    const second = new AudioSourceManager(options);
    try {
      const [firstBuffer, secondBuffer] = await Promise.all([
        first.resolve(element, 30),
        second.resolve(element, 30),
      ]);
      expect(firstBuffer).toBe(secondBuffer);
      expect(await second.resolve(element, 30)).toBe(firstBuffer);
      expect(resolveUrl).toHaveBeenCalledOnce();
      expect(fetcher).toHaveBeenCalledOnce();
      expect(decodeAudioData).toHaveBeenCalledOnce();
    } finally {
      first.dispose();
      second.dispose();
      vi.unstubAllGlobals();
    }
  });
});
