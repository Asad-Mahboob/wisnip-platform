import { describe, expect, it } from "vitest";
import { createProduction } from "../app/production";
import { ProductionRuntime } from "../app/runtime/production-runtime";
import type { ClockDriver } from "../app/runtime/clock";
function setup(requireVisual = true) {
  const driver: ClockDriver = { now: () => 0, request: () => 1, cancel: () => {} };
  return new ProductionRuntime(createProduction("Readiness test"), driver, { requireVisual });
}
describe("Production readiness", () => {
  it("resumes a play request held by buffering, even if the buffering was momentary", async () => {
    const r = setup();
    try {
      await r.prepare();
      r.setVisualReady(true);
      r.setSceneBuffering(true);
      await r.play({ silent: true });
      expect(r.getSnapshot().clock.status).toBe("paused");
      r.setSceneBuffering(false);
      expect(r.getSnapshot().clock.status).toBe("playing");
    } finally { r.dispose(); }
  });
  it("resumes playback interrupted by buffering, but not after an explicit pause", async () => {
    const r = setup();
    try {
      await r.prepare();
      r.setVisualReady(true);
      await r.play({ silent: true });
      r.setSceneBuffering(true);
      expect(r.getSnapshot().clock.status).toBe("paused");
      r.setSceneBuffering(false);
      expect(r.getSnapshot().clock.status).toBe("playing");
      r.setSceneBuffering(true);
      r.pause();
      r.setSceneBuffering(false);
      expect(r.getSnapshot().clock.status).toBe("paused");
    } finally { r.dispose(); }
  });
  it("initializes pending", async () => {
    const r = setup();
    try {
      expect(r.getVisualState()).toBe("waiting");
      expect(r.getLifecycle().status).toBe("idle");
    } finally { r.dispose(); }
  });
  it("waits for visuals", async () => {
    const r = setup();
    try {
      await r.prepare();
      expect(r.getLifecycle().status).toBe("preparing");
    } finally { r.dispose(); }
  });
  it("acknowledgement completes readiness", async () => {
    const r = setup();
    try {
      await r.prepare();
      r.setVisualReady(true);
      expect(r.getLifecycle().status).toBe("ready");
    } finally { r.dispose(); }
  });
  it("early visual acknowledgement", async () => {
    const r = setup();
    try {
      r.setVisualReady(true);
      expect(r.getLifecycle().status).not.toBe("ready");
      await r.prepare();
      expect(r.getLifecycle().status).toBe("ready");
    } finally { r.dispose(); }
  });
  it("rejects premature playback", async () => {
    const r = setup();
    try {
      await r.prepare();
      await expect(r.play()).rejects.toThrow();
    } finally { r.dispose(); }
  });
  it("blocks direct clock bypass", async () => {
    const r = setup();
    try {
      await r.prepare();
      expect(()=>r.clock.play()).toThrow();
    } finally { r.dispose(); }
  });
  it("permits ready playback", async () => {
    const r = setup();
    try {
      await r.prepare();
      r.setVisualReady(true);
      await r.play();
      expect(r.clock.getSnapshot().status).toBe("playing");
    } finally { r.dispose(); }
  });
  it("pauses on visual loss", async () => {
    const r = setup();
    try {
      await r.prepare();
      r.setVisualReady(true);
      await r.play();
      r.setVisualReady(false);
      expect(r.clock.getSnapshot().status).toBe("paused");
      expect(r.getLifecycle().status).toBe("preparing");
    } finally { r.dispose(); }
  });
  it("recovers readiness", async () => {
    const r = setup();
    try {
      await r.prepare();
      r.setVisualReady(true);
      r.setVisualReady(false);
      r.setVisualReady(true);
      expect(r.getLifecycle().status).toBe("ready");
    } finally { r.dispose(); }
  });
  it("propagates visual error", async () => {
    const r = setup();
    try {
      await r.prepare();
      r.reportVisualError(new Error("Model loading failed"));
      expect(r.getLifecycle().status).toBe("error");
      expect(r.getLifecycle().error).toBe("Model loading failed");
      expect(r.getVisualState()).toBe("error");
    } finally { r.dispose(); }
  });
  it("stops on render error", async () => {
    const r = setup();
    try {
      await r.prepare();
      r.setVisualReady(true);
      await r.play();
      r.reportVisualError(new Error("Rendering failed"));
      expect(r.clock.getSnapshot().status).toBe("paused");
      await expect(r.play()).rejects.toThrow();
    } finally { r.dispose(); }
  });
  it("ignores late acknowledgement", async () => {
    const r = setup();
    try {
      await r.prepare();
      r.dispose();
      r.setVisualReady(true);
      expect(r.getLifecycle().status).toBe("disposed");
    } finally { r.dispose(); }
  });
  it("non-strict compatibility", async () => {
    const r = setup(false);
    try {
      await r.prepare();
      expect(r.getLifecycle().status).toBe("ready");
      expect(r.getVisualState()).toBe("not-required");
    } finally { r.dispose(); }
  });
});
