import { describe, it, expect } from "vitest";

import {
  createProduction,
  createScene,
  createVisual,
  validateProduction,
  parseProduction,
  getProductionDuration,
} from "../app/production";

import { MasterClock, ProductionRuntime } from "../app/runtime";

import type { ClockDriver } from "../app/runtime";

it("accepts authored subtitle references and rejects invalid text ranges", () => {
  const production = createProduction();
  const entryId = "10000000-0000-4000-8000-000000000001";
  const cue = { id: "cue", text: "Wave and wave", startFrame: 0, durationInFrames: 30,
    libraryReferences: [{ entryId, start: 0, end: 4 }] };
  production.scenes[0].subtitles = [{ id: "track", language: "en", label: "English", style: {}, cues: [cue] }];
  expect(validateProduction(production).success).toBe(true);
  cue.libraryReferences.push({ entryId, start: 2, end: 8 });
  expect(validateProduction(production).success).toBe(false);
  delete (production.scenes[0].subtitles[0].cues[0]).libraryReferences;
  expect(validateProduction(production).success).toBe(true);
});

function createTestDriver() {
  let time = 0;
  let nextId = 1;

  const callbacks = new Map<number, (timestamp: number) => void>();

  const driver: ClockDriver = {
    now: () => time,

    request(callback) {
      const id = nextId++;

      callbacks.set(id, callback);

      return id;
    },

    cancel(id) {
      callbacks.delete(id);
    },
  };

  function advance(milliseconds: number) {
    time += milliseconds;

    const pending = [...callbacks.keys()];

    for (const id of pending) {
      const callback = callbacks.get(id);

      callbacks.delete(id);

      callback?.(time);
    }
  }

  return {
    driver,
    advance,

    pendingCount: () => callbacks.size,
  };
}

describe("Production validation", () => {
  it("accepts a valid production", () => {
    const production = createProduction();

    expect(validateProduction(production).success).toBe(true);
  });

  it("rejects malformed JSON", () => {
    expect(parseProduction("{invalid").success).toBe(false);
  });

  it("rejects unsupported versions", () => {
    const production = {
      ...createProduction(),
      version: 99,
    };

    expect(validateProduction(production).success).toBe(false);
  });

  it("rejects invalid FPS", () => {
    const production = createProduction();

    production.settings.fps = 0;

    expect(validateProduction(production).success).toBe(false);
  });

  it("rejects duplicate IDs", () => {
    const production = createProduction();

    production.scenes.push({
      ...production.scenes[0],
    });

    expect(validateProduction(production).success).toBe(false);
  });

  it("rejects unknown resources", () => {
    const production = createProduction();

    const visual = createVisual();

    visual.resourceRefId = "missing";

    production.scenes[0].visuals.push(visual);

    expect(validateProduction(production).success).toBe(false);
  });

  it("rejects visuals exceeding scene duration", () => {
    const production = createProduction();

    production.scenes[0].visuals.push(createVisual("Too long", 900));

    expect(validateProduction(production).success).toBe(false);
  });
});

describe("Master clock", () => {
  it("starts paused at frame zero", () => {
    const test = createTestDriver();

    const clock = new MasterClock(30, 300, test.driver);

    expect(clock.getSnapshot().status).toBe("paused");

    expect(clock.getSnapshot().frame).toBe(0);
  });

  it("advances using elapsed time", () => {
    const test = createTestDriver();

    const clock = new MasterClock(30, 300, test.driver);

    clock.play();

    test.advance(2000);

    expect(clock.getSnapshot().frame).toBe(60);
  });

  it("does not advance while paused", () => {
    const test = createTestDriver();

    const clock = new MasterClock(30, 300, test.driver);

    clock.play();

    test.advance(1000);

    clock.pause();

    test.advance(5000);

    expect(clock.getSnapshot().frame).toBe(30);
  });

  it("supports playback speed", () => {
    const test = createTestDriver();

    const clock = new MasterClock(30, 300, test.driver);

    clock.setPlaybackRate(2);
    clock.play();

    test.advance(1000);

    expect(clock.getSnapshot().frame).toBe(60);
  });

  it("seeks to an exact frame", () => {
    const test = createTestDriver();

    const clock = new MasterClock(30, 300, test.driver);

    clock.seekFrame(121);

    expect(clock.getSnapshot().frame).toBe(121);
  });

  it("ends on the last renderable frame", () => {
    const test = createTestDriver();

    const clock = new MasterClock(30, 300, test.driver);

    clock.play();

    test.advance(15000);

    const snapshot = clock.getSnapshot();

    expect(snapshot.status).toBe("ended");
    expect(snapshot.frame).toBe(299);
    expect(snapshot.progress).toBe(1);

    expect(test.pendingCount()).toBe(0);
  });

  it("releases scheduled work on disposal", () => {
    const test = createTestDriver();

    const clock = new MasterClock(30, 300, test.driver);

    clock.play();
    clock.dispose();

    expect(test.pendingCount()).toBe(0);
  });
});

describe("Production runtime", () => {
  it("calculates total duration", () => {
    const production = createProduction();

    production.scenes.push(createScene("Scene 2", 600));

    expect(getProductionDuration(production)).toBe(900);
  });

  it("resolves scene-local timing", () => {
    const test = createTestDriver();

    const production = createProduction();

    production.scenes.push(createScene("Scene 2", 600));

    const runtime = new ProductionRuntime(production, test.driver);

    runtime.clock.seekFrame(350);

    const snapshot = runtime.getSnapshot();

    expect(snapshot.scene?.sceneIndex).toBe(1);

    expect(snapshot.scene?.localFrame).toBe(50);

    runtime.dispose();
  });

  it("switches scenes at the exact boundary", () => {
    const test = createTestDriver();

    const production = createProduction();

    production.scenes.push(createScene("Scene 2", 300));

    const runtime = new ProductionRuntime(production, test.driver);

    runtime.clock.seekFrame(299);

    expect(runtime.getSnapshot().scene?.sceneIndex).toBe(0);

    runtime.clock.seekFrame(300);

    expect(runtime.getSnapshot().scene?.sceneIndex).toBe(1);

    expect(runtime.getSnapshot().scene?.localFrame).toBe(0);

    runtime.dispose();
  });

  it("resolves nested visual timing", () => {
    const test = createTestDriver();

    const production = createProduction();

    const parent = createVisual("Parent", 200);

    parent.startFrame = 30;

    const child = createVisual("Child", 60);

    child.startFrame = 20;

    parent.children.push(child);

    production.scenes[0].visuals.push(parent);

    const runtime = new ProductionRuntime(production, test.driver);

    runtime.clock.seekFrame(70);

    const snapshot = runtime.getSnapshot();

    expect(snapshot.visuals[0].localFrame).toBe(40);

    expect(snapshot.visuals[0].children[0].localFrame).toBe(20);

    runtime.dispose();
  });
});

describe("Timeline resolution", () => {
  it("resolves a frame once and reuses it until the frame or the scene definition changes", () => {
    const test = createTestDriver();
    const production = createProduction();
    production.scenes[0].visuals.push(createVisual("Layer", 60));
    const runtime = new ProductionRuntime(production, test.driver, { audioRequired: false });
    const first = runtime.getSnapshot();
    const again = runtime.getSnapshot();
    // Clock ticks above the production's frame rate repeat a frame: its timeline state is shared.
    expect(again.visuals).toBe(first.visuals);
    expect(again.scene).toBe(first.scene);
    expect(first.visuals.map(visual => visual.element.name)).toEqual(["Layer"]);
    runtime.seekFrame(10);
    const later = runtime.getSnapshot();
    expect(later.visuals).not.toBe(first.visuals);
    expect(later.visuals[0].localFrame).toBe(10);
    runtime.updateSceneVisuals(0, []);
    expect(runtime.getSnapshot().visuals).toEqual([]);
    runtime.dispose();
  });
});
