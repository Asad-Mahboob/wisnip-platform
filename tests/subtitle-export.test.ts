import { describe, expect, it } from "vitest";
import { createProduction, createScene } from "../app/production";
import { exportRange, serializeSubtitles } from "../app/studio/subtitle-export";

describe("Studio subtitle export", () => {
  const production = createProduction();
  production.settings.fps = 30;
  production.scenes = [createScene("Opening", 60), createScene("Closing", 60)];
  production.scenes[0].subtitles = [{
    id: "en", label: "English", language: "en", style: {},
    cues: [{ id: "first", text: "A < B", startFrame: 45, durationInFrames: 15 }],
  }];
  production.scenes[1].subtitles = [{
    id: "hi", label: "Hinglish", language: "hiLatn", style: {},
    cues: [{ id: "second", text: "Gravity dekho", startFrame: 0, durationInFrames: 30 }],
  }];

  it("rebases and clips cues to an exclusive frame range", () => {
    expect(serializeSubtitles(production, { start: 54, end: 67 }, "en", "vtt"))
      .toBe("WEBVTT\n\n00:00:00.000 --> 00:00:00.200\nA &lt; B\n\n");
  });

  it("uses scene duration and language when exporting SRT", () => {
    const range = exportRange(production, production.scenes[1].id);
    expect(range).toEqual({ start: 60, end: 120 });
    expect(serializeSubtitles(production, range, "hiLatn", "srt"))
      .toBe("1\n00:00:00,000 --> 00:00:01,000\nGravity dekho\n\n");
    expect(serializeSubtitles(production, range, "en", "srt")).toBe("");
    expect(() => serializeSubtitles(production, { start: 60, end: 121 }, "en", "srt")).toThrow(RangeError);
  });
});
