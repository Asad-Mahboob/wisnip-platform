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

it.runIf(configured)("renders the skill reference scenes with visible content on every captured frame, including first frames", async () => {
  const { builtinSkills } = await import("../app/ai/skills/catalog");
  const { analyzePng, pngDifference } = await import("../app/export/image-analysis.server");
  const skills = builtinSkills();
  const production = createProduction("References", { width: 480, height: 270, fps: 30 });
  const lattice = createScene("Lattice", 90);
  lattice.code = { language: "jsx", source: skills.get("threejs-runtime")!.files["references/scene-template.jsx"] };
  const field = createScene("Field", 60);
  field.code = { language: "jsx", source: skills.get("glsl-shaders")!.files["references/fullscreen-template.jsx"] };
  const empty = createScene("Empty", 30);
  empty.code = { language: "jsx", source: `export default () => <div style={{ position: "absolute", inset: 0, background: "#000" }} />;` };
  production.scenes = [lattice, field, empty];
  const signal = AbortSignal.timeout(150_000);
  // First frame of each scene (fresh mount), then later frames.
  const result = await captureFrames(production, [0, 89, 90, 140, 150], { width: 480, height: 270 }, [], {}, signal,
    { format: "png", analyze: true, contactSheet: { columns: 3, labels: ["lattice 0", "lattice 89", "field 0", "field 50", "empty"] } });
  expect(result.errors).toEqual([]);
  const verdicts = result.frames.map((f) => [f.frame, f.stats?.verdict]);
  expect(verdicts).toEqual([[0, "ok"], [89, "ok"], [90, "ok"], [140, "ok"], [150, "blank"]]);
  expect(pngDifference(result.frames[0].image, result.frames[1].image)).toBeGreaterThan(2); // the lattice actually moves
  expect(result.contactSheet?.subarray(0, 2).toString("hex")).toBe("ffd8");
  expect(analyzePng(result.frames[3].image).distinctColors).toBeGreaterThan(8);

  // An unlit physically based material renders black: compiles cleanly, shows nothing. Must be flagged.
  const unlit = createProduction("Unlit", { width: 320, height: 180, fps: 30 });
  unlit.scenes[0].durationInFrames = 30;
  unlit.scenes[0].code = { language: "jsx", source: `import React, { useLayoutEffect, useRef } from "react"; import * as THREE from "three";
    export default function S({ width, height, frame }) { const h = useRef(null);
      useLayoutEffect(() => { const r = new THREE.WebGLRenderer(); r.setSize(width, height); h.current.appendChild(r.domElement);
        const s = new THREE.Scene(); const c = new THREE.PerspectiveCamera(50, width / height, 0.1, 50); c.position.z = 4;
        s.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ color: "#ff0000" }))); r.render(s, c);
        return () => { r.dispose(); r.domElement.remove(); }; }, [width, height, frame]);
      return <div ref={h} style={{ position: "absolute", inset: 0 }} />; }` };
  const dark = await captureFrames(unlit, [10], { width: 320, height: 180 }, [], {}, signal, { format: "jpeg", analyze: true });
  expect(dark.errors).toEqual([]);
  expect(["blank", "dark"]).toContain(dark.frames[0].stats?.verdict);
  // Runtime evidence explains it: geometry WAS drawn, so the cause is lighting/camera/exposure, not a missing render call.
  const { diagnoseFrame } = await import("../app/export/frame-diagnosis");
  expect(dark.frames[0].runtime?.drawCalls).toBeGreaterThan(0);
  expect(diagnoseFrame(dark.frames[0].stats, dark.frames[0].runtime, dark.errors)?.level).toBe("drawn-invisible");

  // A single-frame still (durationInFrames = 1) must be fully visible on frame 0, the only frame it has.
  const still = createProduction("Still", { width: 640, height: 360, fps: 30 });
  still.scenes[0].durationInFrames = 1;
  still.scenes[0].code = { language: "jsx", source: skills.get("threejs-runtime")!.files["references/still-moonlit-landscape.jsx"] };
  const lunar = await captureFrames(still, [0], { width: 640, height: 360 }, [], {}, signal, { format: "png", analyze: true });
  expect(lunar.errors).toEqual([]);
  expect(lunar.frames[0].stats?.verdict).toBe("ok");
  expect(lunar.frames[0].runtime?.drawCalls).toBeGreaterThan(5);
  expect(lunar.frames[0].runtime?.shaderErrors).toEqual([]);
  if (process.env.WISNIP_KEEP_FRAMES) (await import("node:fs")).writeFileSync(process.env.WISNIP_KEEP_FRAMES + "/still-moonlit-landscape.png", lunar.frames[0].image);

  // One crashing scene must not hide the scenes after it (scenario E: a crash in scene 2 of 5 left only scene 1 captured).
  const mixed = createProduction("Mixed", { width: 320, height: 180, fps: 30 });
  const ok = (label: string) => `export default () => <div style={{ position: "absolute", inset: 0, background: "#2a6", color: "#fff" }}>${label}</div>;`;
  const [a, b, c] = ["A", "B", "C"].map((name) => createScene(name, 30));
  a.code = { language: "jsx", source: ok("A") };
  b.code = { language: "jsx", source: `import * as THREE from "three"; export default () => { new THREE.Shape().close(); return null; };` };
  c.code = { language: "jsx", source: ok("C") };
  mixed.scenes = [a, b, c];
  const partial = await captureFrames(mixed, [5, 35, 40, 65], { width: 320, height: 180 }, [], {}, signal, { format: "jpeg", analyze: true });
  expect(partial.frames.map((f) => f.frame)).toEqual([5, 65]);
  expect(partial.errors.join(" ")).toMatch(/close is not a function/);

  const webp = await captureFrames(production, [30], { width: 480, height: 270 }, [], {}, signal, { format: "webp", quality: 85 });
  expect(webp.frames[0].image.subarray(8, 12).toString("latin1")).toBe("WEBP");
}, 200_000);
