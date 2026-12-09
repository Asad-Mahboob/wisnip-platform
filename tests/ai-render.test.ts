import { existsSync } from "node:fs";
import { expect, it } from "vitest";
import { representativeFrames } from "../app/ai/render/frames.server";
import { captureFrames } from "../app/export/render.server";
import { createProduction, createScene } from "../app/production";

if (!process.env.WISNIP_EXPORT_CHROMIUM && existsSync(".env")) process.loadEnvFile(".env");
const configured = !!process.env.WISNIP_EXPORT_CHROMIUM && existsSync("public/runtime/export-renderer.js");

it("selects representative frames inside every scene", () => {
  const production = createProduction("Frames", { fps: 30 });
  production.scenes = [createScene("A", 100), createScene("B", 50)];
  expect(representativeFrames(production)).toEqual([20, 60, 110, 130]);
  production.scenes = Array.from({ length: 20 }, (_, i) => createScene("S" + i, 30));
  const frames = representativeFrames(production, 8);
  expect(frames).toHaveLength(8);
  expect(new Set(frames).size).toBe(8);
});

it.runIf(configured)("captures deterministic frames and reports runtime errors from the sandbox", async () => {
  const production = createProduction("Render check", { width: 320, height: 180, fps: 30 });
  const svg = createScene("SVG", 30);
  svg.code = { language: "jsx", source: `import React from "react";
    export default ({ frame }) => <svg width="100%" height="100%" viewBox="0 0 320 180">
      <rect width="320" height="180" fill="#102040"/><circle cx={20 + frame * 9} cy="90" r="24" fill="#ffd000"/></svg>;` };
  const three = createScene("Three", 30);
  three.code = { language: "jsx", source: `import React, { useLayoutEffect, useRef } from "react";
    import * as THREE from "three";
    export default function Scene({ frame, width, height }) {
      const host = useRef(null), world = useRef(null);
      useLayoutEffect(() => {
        const renderer = new THREE.WebGLRenderer(); renderer.setSize(width, height);
        host.current.appendChild(renderer.domElement);
        const scene = new THREE.Scene(); scene.background = new THREE.Color("#001018");
        const camera = new THREE.PerspectiveCamera(50, width / height, 0.1, 50); camera.position.z = 4;
        const mesh = new THREE.Mesh(new THREE.TorusKnotGeometry(1, 0.3, 64, 8), new THREE.MeshNormalMaterial());
        scene.add(mesh); world.current = { renderer, scene, camera, mesh };
        return () => { renderer.dispose(); renderer.domElement.remove(); };
      }, [width, height]);
      useLayoutEffect(() => { const w = world.current; w.mesh.rotation.y = frame * 0.2; w.renderer.render(w.scene, w.camera); }, [frame]);
      return <div ref={host} style={{ width: "100%", height: "100%" }} />;
    }` };
  production.scenes = [svg, three];
  const signal = AbortSignal.timeout(120_000);
  const good = await captureFrames(production, [5, 25, 45], { width: 320, height: 180 }, [], {}, signal);
  expect(good.errors).toEqual([]);
  expect(good.frames.map((f) => f.frame)).toEqual([5, 25, 45]);
  for (const frame of good.frames) expect(frame.image.subarray(0, 2).toString("hex")).toBe("ffd8");
  expect(good.frames[0].image.equals(good.frames[1].image)).toBe(false);
  expect(good.metrics.totalMs).toBeGreaterThan(0);

  const broken = createProduction("Broken", { width: 320, height: 180, fps: 30 });
  broken.scenes[0].durationInFrames = 30;
  broken.scenes[0].code = { language: "jsx", source: `export default function Scene() { throw new Error("shader exploded"); }` };
  const failed = await captureFrames(broken, [10], { width: 320, height: 180 }, [], {}, signal, { frameTimeoutMs: 8000 });
  expect(failed.errors.join("\n")).toMatch(/shader exploded|Visual rendering failed|timed out/);
}, 180_000);
