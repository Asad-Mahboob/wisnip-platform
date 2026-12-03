import { describe, expect, it } from "vitest";

import { PerformanceRecorder } from "../app/runtime/performance/recorder";

describe("PerformanceRecorder", () => {
  it("records samples with relative timestamps", () => {
    const recorder = new PerformanceRecorder<number>();

    recorder.start(1000);
    recorder.record(1100, 25);
    recorder.record(1500, 30);

    expect(recorder.report().samples).toEqual([
      { elapsedMs: 100, value: 25 },
      { elapsedMs: 500, value: 30 },
    ]);
  });

  it("ignores samples outside an active recording", () => {
    const recorder = new PerformanceRecorder<number>();

    recorder.record(100, 1);

    recorder.start(200);
    recorder.record(300, 2);

    recorder.stop();
    recorder.record(400, 3);

    expect(recorder.report().samples).toEqual([{ elapsedMs: 100, value: 2 }]);
  });

  it("enforces bounded recording capacity", () => {
    const recorder = new PerformanceRecorder<number>(2);

    recorder.start(0);
    recorder.record(100, 1);
    recorder.record(200, 2);
    recorder.record(300, 3);

    const report = recorder.report();

    expect(report.dropped).toBe(1);

    expect(report.samples).toEqual([
      { elapsedMs: 200, value: 2 },
      { elapsedMs: 300, value: 3 },
    ]);
  });

  it("resets previous samples when starting again", () => {
    const recorder = new PerformanceRecorder<number>(1);

    recorder.start(0);
    recorder.record(100, 1);
    recorder.record(200, 2);

    recorder.start(1000);

    expect(recorder.report().samples).toEqual([]);
    expect(recorder.report().dropped).toBe(0);
  });

  it("protects recorded data from external mutation", () => {
    const recorder = new PerformanceRecorder<{ fps: number }>();

    const sample = { fps: 30 };

    recorder.start(0);
    recorder.record(100, sample);

    sample.fps = 10;

    const report = recorder.report();

    expect(report.samples[0].value.fps).toBe(30);

    report.samples[0].value.fps = 5;

    expect(recorder.report().samples[0].value.fps).toBe(30);
  });

  it("rejects invalid capacities and timestamps", () => {
    expect(() => new PerformanceRecorder(0)).toThrow(RangeError);

    expect(() => new PerformanceRecorder(10001)).toThrow(RangeError);

    const recorder = new PerformanceRecorder<number>();

    expect(() => recorder.start(NaN)).toThrow(RangeError);

    recorder.start(1000);

    expect(() => recorder.record(900, 1)).toThrow(RangeError);

    recorder.record(1200, 2);

    expect(() => recorder.record(1100, 3)).toThrow(RangeError);
  });
});
