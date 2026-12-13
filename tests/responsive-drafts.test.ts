import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { validateProduction } from "../app/production/validation";
import { compileVisual, loadVisualTranspiler } from "../app/runtime/visual/compiler";
import { beforeAll } from "vitest";
beforeAll(() => loadVisualTranspiler(), 60_000);

// The responsive draft copies must stay valid, responsive productions whose scene code compiles.
for (const file of ["nature-of-matter", "the-weight-of-the-light"]) {
  it(`${file} responsive draft is a valid responsive production`, () => {
    const production = JSON.parse(readFileSync(`content/drafts/responsive/${file}.responsive.json`, "utf8"));
    const result = validateProduction(production);
    expect(result.success, JSON.stringify(!result.success && result.issues?.slice?.(0, 3))).toBe(true);
    expect(production.settings.responsive).toEqual({ minAspect: 0.45, maxAspect: 1.8 });
    for (const scene of production.scenes) {
      expect(scene.code.compiled).toBeUndefined();
      expect(compileVisual(scene.code).success).toBe(true);
      expect(scene.code.source).toContain("viewport");
    }
  });
}
