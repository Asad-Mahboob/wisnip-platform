import { describe, expect, it } from "vitest";
import { imageExportSchema, MAX_EXPORT_FRAMES, planImageExport } from "../app/export/image-export.server";
import { compactDiff, lineDiff } from "../app/lib/diff";
import { createProduction, createScene } from "../app/production";
import { wisnipTools } from "../app/ai/tools/index.server";

function production(seconds = [4, 6], size = { width: 1920, height: 1080 }) {
  const p = createProduction("Ionic bonding", { fps: 30, ...size });
  p.scenes = seconds.map((s, i) => createScene("S" + (i + 1), s * 30));
  return p;
}
const opts = (value: Record<string, unknown>) => imageExportSchema.parse(value);

describe("image export planning", () => {
  it("plans a single frame at native resolution, clamped to the production", () => {
    const plan = planImageExport(production(), opts({ kind: "frame", frame: 10_000 }));
    expect(plan.frames).toEqual([299]);
    expect(plan.output).toEqual({ width: 1920, height: 1080 });
    expect(plan.deviceScaleFactor).toBe(1);
  });

  it("reaches high resolutions with the device pixel ratio and caps the long edge at 4096", () => {
    const double = planImageExport(production(), opts({ kind: "frame", scale: 2 }));
    expect(double.viewport).toEqual({ width: 1920, height: 1080 });
    expect(double.output.width).toBe(3840);
    const huge = planImageExport(production(), opts({ kind: "frame", scale: 4 }));
    expect(Math.max(huge.output.width, huge.output.height)).toBeLessThanOrEqual(4096);
    const small = planImageExport(production(), opts({ kind: "frame", scale: 0.5 }));
    expect(small.output).toEqual({ width: 960, height: 540 });
  });

  it("exports a single-frame still without any video duration", () => {
    const still = production();
    still.scenes = [still.scenes[0]];
    still.scenes[0].durationInFrames = 1;
    for (const kind of ["frame", "range", "sequence", "contact-sheet", "states"] as const)
      expect(planImageExport(still, opts({ kind, frame: 50, count: 9 })).frames).toEqual([0]);
    expect(planImageExport(still, opts({ kind: "frame", format: "png", transparent: true })).total).toBe(1);
  });

  it("plans ranges, sequences and contact sheets", () => {
    expect(planImageExport(production(), opts({ kind: "range", start: 0, end: 120, every: 30 })).frames).toEqual([0, 30, 60, 90]);
    const sequence = planImageExport(production(), opts({ kind: "sequence", count: 5 })).frames;
    expect(sequence).toHaveLength(5);
    expect(sequence[0]).toBe(0);
    expect(sequence.at(-1)).toBe(299);
    expect(planImageExport(production(), opts({ kind: "contact-sheet", start: 120, end: 300, count: 4 })).frames).toEqual([120, 180, 239, 299]);
  });

  it("refuses impossible requests", () => {
    expect(() => planImageExport(production(), opts({ kind: "frame", format: "jpeg", transparent: true }))).toThrow(/transparency/);
    expect(() => planImageExport(production(), opts({ kind: "contact-sheet", format: "svg" }))).toThrow(/raster/);
    expect(() => planImageExport(production([60]), opts({ kind: "range", every: 1 }))).toThrow(new RegExp(String(MAX_EXPORT_FRAMES)));
    expect(() => planImageExport(production(), opts({ kind: "range", start: 100, end: 50 }))).toThrow(/end after/);
    expect(imageExportSchema.safeParse({ kind: "frame", background: "red" }).success).toBe(false);
  });

  it("exposes AI image export only as an agent-mode draft tool", () => {
    const tool = wisnipTools().get("export_production_images");
    expect(tool?.risk).toBe("draft");
    expect(tool?.capability).toBe("ai.agent");
  });
});

describe("line diff", () => {
  it("marks additions and removals and collapses unchanged runs", () => {
    const before = Array.from({ length: 20 }, (_, i) => "line " + i).join("\n");
    const after = before.replace("line 10", "line ten").concat("\nline 20");
    const diff = lineDiff(before, after);
    expect(diff.filter((d) => d.kind === "remove").map((d) => d.text)).toEqual(["line 10"]);
    expect(diff.filter((d) => d.kind === "add").map((d) => d.text)).toEqual(["line ten", "line 20"]);
    const compact = compactDiff(diff, 2);
    expect(compact[0]).toEqual({ kind: "skip", count: 8 });
    expect(compact.length).toBeLessThan(diff.length);
  });
});

// Live: drives the real headless renderer when WISNIP_EXPORT_CHROMIUM is configured (no network, no database).
import { existsSync } from "node:fs";
import { exportImages } from "../app/export/image-export.server";
import { decodePng } from "../app/export/image-analysis.server";
if (!process.env.WISNIP_EXPORT_CHROMIUM && existsSync(".env")) process.loadEnvFile(".env");
const rendering = !!process.env.WISNIP_EXPORT_CHROMIUM && existsSync("public/runtime/export-renderer.js");

describe.runIf(rendering)("image export (live renderer)", () => {
  function vector() {
    const p = createProduction("Vector check", { width: 320, height: 180, fps: 30 });
    const scene = createScene("SVG", 30);
    scene.code = { language: "jsx", source: `import React from "react";
      export default ({ frame }) => <svg width="100%" height="100%" viewBox="0 0 320 180">
        <circle cx={40 + frame * 5} cy="90" r="30" fill="#e03030"/><text x="10" y="20" fill="#222">Na+</text></svg>;` };
    p.scenes = [scene];
    return p;
  }
  const never = new AbortController().signal;

  it("exports transparent PNG at 2x, SVG for vector frames and a ZIP for sequences", async () => {
    const png = await exportImages(vector(), opts({ kind: "frame", frame: 10, scale: 2, transparent: true }), [], {}, never);
    expect(png.errors).toEqual([]);
    const image = decodePng(png.files[0].data);
    expect([image.width, image.height]).toEqual([640, 360]);
    expect(image.channels).toBe(4);
    expect(image.pixels[3]).toBe(0); // top-left corner is transparent

    const svg = await exportImages(vector(), opts({ kind: "frame", frame: 10, format: "svg" }), [], {}, never);
    const markup = svg.files[0].data.toString("utf8");
    expect(svg.files[0].mimeType).toBe("image/svg+xml");
    expect(markup).toContain("<circle");
    expect(markup).not.toMatch(/<script|onload=/i);

    const sequence = await exportImages(vector(), opts({ kind: "sequence", count: 3, format: "webp", background: "#f4efe6" }), [], {}, never);
    expect(sequence.files.map((f) => f.mimeType)).toEqual(["image/webp", "image/webp", "image/webp"]);
    expect(sequence.archive?.data.subarray(0, 2).toString()).toBe("PK");
  }, 180_000);

  it("exports a one-frame three.js still as high-resolution PNG, JPEG and WebP", async () => {
    const { builtinSkills } = await import("../app/ai/skills/catalog");
    const { analyzeImage } = await import("../app/export/image-analysis.server");
    const still = createProduction("Moonlit still", { width: 960, height: 540, fps: 30 });
    still.scenes[0].durationInFrames = 1;
    still.scenes[0].code = { language: "jsx", source: builtinSkills().get("threejs-runtime")!.files["references/still-moonlit-landscape.jsx"] };
    const png = await exportImages(still, opts({ kind: "frame", frame: 0, scale: 2 }), [], {}, never);
    expect(png.errors).toEqual([]);
    const image = decodePng(png.files[0].data);
    expect([image.width, image.height]).toEqual([1920, 1080]);
    expect(analyzeImage(image).verdict).toBe("ok");
    for (const format of ["jpeg", "webp"] as const) {
      const file = (await exportImages(still, opts({ kind: "frame", frame: 0, format }), [], {}, never)).files[0];
      expect(file.mimeType).toBe("image/" + format);
      expect(file.data.length).toBeGreaterThan(5_000);
    }
  }, 240_000);

  it("refuses SVG for raster content instead of wrapping a bitmap", async () => {
    const p = vector();
    p.scenes[0].code = { language: "jsx", source: `import React, { useLayoutEffect, useRef } from "react";
      export default ({ frame }) => { const c = useRef(null);
        useLayoutEffect(() => { const g = c.current.getContext("2d"); g.fillStyle = "#0a0"; g.fillRect(0, 0, 100 + frame, 50); }, [frame]);
        return <canvas ref={c} width="320" height="180" />; };` };
    await expect(exportImages(p, opts({ kind: "frame", format: "svg" }), [], {}, never)).rejects.toThrow(/pure vector|raster/);
  }, 120_000);
});
