import { describe, expect, it } from "vitest";
import { createProduction } from "../app/production/create";
import { validateProduction } from "../app/production/validation";
import { buildRenderRequest } from "../app/runtime/visual/frame-builder";
import { authoredViewport, flowAspectRange, flowCoreComposition, stageSize, stageViewport, viewportPresets } from "../app/runtime/visual/viewport";

const flow = () => {
  const production = createProduction("Responsive", { width: 1080, height: 1350 });
  production.settings.responsive = { ...flowAspectRange };
  return production;
};

describe("responsive viewport", () => {
  it("accepts resolution overrides only from the resource preview host", () => {
    const previewResolution = { mode: "ultra" as const, dpr: 2 };
    const settings = { ...flow().settings, previewResolution };
    const stage = { width: 720, height: 900 };
    expect(stageViewport(settings, stage)).not.toHaveProperty("previewResolution");
    expect(authoredViewport(settings)).not.toHaveProperty("previewResolution");
    for (const factor of [0.5, 1.25]) {
      const view = stageViewport(settings, stage, { width: 720 * factor, height: 900 * factor }, undefined, previewResolution);
      expect(view).toMatchObject({ ...stage, displayScale: factor, previewResolution });
    }
  });
  it("keeps fixed productions on their authored canvas", () => {
    const fixed = createProduction("Fixed", { width: 1920, height: 1080 });
    expect(stageSize(fixed.settings, { width: 393, height: 789 })).toEqual({ width: 1920, height: 1080 });
    const viewport = stageViewport(fixed.settings, { width: 1920, height: 1080 }, { width: 393, height: 789 },
      { top: 56, right: 0, bottom: 198, left: 0 });
    // Letterboxed: the overlays fall outside the picture, so nothing is inset.
    expect(viewport.safeArea).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
    expect(viewport.responsive).toBe(false);
  });

  it("follows the container while preserving the reference area", () => {
    const { settings } = flow();
    const phone = stageSize(settings, { width: 393, height: 789 });
    expect(phone.width / phone.height).toBeCloseTo(393 / 789, 2);
    expect(phone.width * phone.height / (1080 * 1350)).toBeCloseTo(1, 2);
    expect(stageSize(settings, { width: 603, height: 754 })).toEqual({ width: 1080, height: 1350 });
    const wide = stageSize(settings, { width: 1280, height: 720 });
    expect(wide.width / wide.height).toBeCloseTo(16 / 9, 2);
    // Beyond the range the stage stops at the limit (and letterboxes).
    const strip = stageSize(settings, { width: 300, height: 1000 });
    expect(strip.width / strip.height).toBeCloseTo(0.45, 2);
    for (const size of [phone, wide, strip]) expect(size.width % 2 + size.height % 2).toBe(0);
  });

  it("maps overlay insets to stage units", () => {
    const { settings } = flow();
    const box = { width: 393, height: 789 };
    const stage = stageSize(settings, box);
    const viewport = stageViewport(settings, stage, box, { top: 56, right: 0, bottom: 198, left: 0 });
    expect(viewport.displayScale).toBeCloseTo(393 / stage.width, 3);
    expect(viewport.safeArea.top).toBeCloseTo(56 / viewport.displayScale, -1);
    expect(viewport.safeArea.bottom).toBeCloseTo(198 / viewport.displayScale, -1);
    expect(viewport.orientation).toBe("portrait");
    expect(viewport.responsive).toBe(true);
  });

  it("sends the stage to the sandbox and defaults to the authored canvas", () => {
    const production = flow();
    const snapshot = { clock: { time: 0, frame: 0 }, scene: null, visuals: [] } as never;
    expect(buildRenderRequest(production, snapshot)).toMatchObject({ width: 1080, height: 1350 });
    const viewport = stageViewport(production.settings, { width: 852, height: 1710 });
    expect(buildRenderRequest(production, snapshot, undefined, undefined, viewport)).toMatchObject({ width: 852, height: 1710 });
    expect(authoredViewport(production.settings).safeArea).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
  });

  it("validates the responsive setting", () => {
    expect(validateProduction(flow()).success).toBe(true);
    const inverted = flow();
    inverted.settings.responsive = { minAspect: 2, maxAspect: 1 };
    expect(validateProduction(inverted).success).toBe(false);
    const extreme = flow();
    extreme.settings.responsive = { minAspect: 0.01, maxAspect: 1 };
    expect(validateProduction(extreme).success).toBe(false);
  });

  it("keeps the fallback core composition clear of overlays on every Flow surface", () => {
    const production = flow();
    // Presets plus the smallest and squarest phones measured in docs/flow-playback/authoring.md.
    const surfaces = [...viewportPresets.filter(preset => preset.safeArea && preset.id.startsWith("phone") || preset.id.startsWith("desktop")),
      { width: 360, height: 577, safeArea: viewportPresets.find(preset => preset.id === "phone")!.safeArea }];
    for (const surface of surfaces) {
      const box = { width: surface.width!, height: surface.height! };
      const stage = stageSize(production.settings, box);
      const { safeArea } = stageViewport(production.settings, stage, box, surface.safeArea);
      const centre = stage.height / 2 + flowCoreComposition.offsetY;
      expect(stage.width).toBeGreaterThanOrEqual(flowCoreComposition.width);
      expect(centre - flowCoreComposition.height / 2).toBeGreaterThanOrEqual(safeArea.top);
      expect(centre + flowCoreComposition.height / 2).toBeLessThanOrEqual(stage.height - safeArea.bottom);
    }
  });

  it("offers measured presets whose safe areas fit their surfaces", () => {
    for (const preset of viewportPresets) if (preset.width && preset.height && preset.safeArea)
      expect(preset.safeArea.top + preset.safeArea.bottom).toBeLessThan(preset.height * 0.55);
  });
});
