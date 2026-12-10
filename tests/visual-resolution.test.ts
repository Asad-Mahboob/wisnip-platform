import { describe, expect, it } from "vitest";
import { resolutionScale, scaledResolution } from "../app/runtime/visual/resolution";

describe("Engine-managed resolution", () => {
  it("keeps the authored resolution at fixed high quality", () => {
    expect(resolutionScale(false, 0.42, 1)).toBe(1);
    expect(scaledResolution(640, 800, 1)).toEqual({ scale: 1, width: 640, height: 800 });
  });
  it("follows the governor in automatic quality, quantised to 1/20", () => {
    expect(resolutionScale(true, 0.62)).toBe(0.6);
    expect(resolutionScale(true, 0.68)).toBe(0.7);
  });
  it("applies a fixed level's render scale within bounds", () => {
    expect(resolutionScale(false, 1, 0.5)).toBe(0.5);
    expect(resolutionScale(false, 1, 0.1)).toBe(0.35);
    expect(resolutionScale(false, 1, 3)).toBe(2);
  });
  it("scales the buffer without changing the aspect ratio and never below one pixel", () => {
    expect(scaledResolution(640, 360, 0.5)).toEqual({ scale: 0.5, width: 320, height: 180 });
    expect(scaledResolution(1, 1, 0.35)).toEqual({ scale: 0.35, width: 1, height: 1 });
  });
});
