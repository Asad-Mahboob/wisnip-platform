---
name: performance-optimization
description: "Keeping Wisnip productions smooth on phones and fast to export: adaptive quality props, draw-call and triangle budgets, instancing, texture and render-target sizes, disposal, avoiding per-frame allocation, shader cost on SwiftShader export, and measuring render time. Use when productions are heavy, export is slow, frames time out, or quality must adapt."
compatibility: Wisnip Visual Runtime adaptive quality (low/medium/high/ultra) and the render worker
metadata:
  version: "1.0.0"
  stages: "program,correct,evaluate"
  triggers: "performance,slow,fps,lag,heavy,optimize,memory,leak,dispose,mobile,export speed,timeout,particles,instancing,draw call"
  depends: "threejs-runtime"
---

# Performance optimization

## Use the quality prop
`quality.level` (`low|medium|high|ultra`), `quality.particleScale`, `quality.shadowMapSize`, `quality.effects`, `quality.renderScale`. Scale particle counts and shader steps from these, but **build** geometry at construction (keyed on size and level), never per frame. The sandbox already scales renderer pixel ratio.

## Importance: reduce decoration before information
`quality.detail` gives a budget per importance class: `essential` (always 1: the scientific content, labels, data), `primary` (the main artistic elements; 0.75 on `low`) and `decorative` (optional effects: 1 on high/ultra, 0.5 on medium, 0 on low). Scale decorative particle counts, glow passes and background motion by `quality.detail?.decorative ?? 1` and skip them at 0. Give a purely decorative layer `properties.importance = "decorative"` and the runtime omits it when the budget is 0; layers without the property are treated as primary and never omitted. Never lower legibility, labels or the composition the narration refers to.

## Budgets (per scene, quality high)
- Draw calls ≤ 150; use `InstancedMesh` for repeated objects and merge static geometry.
- Triangles ≤ 200k on screen; sphere segments 16–32 are enough below 10 % of screen height.
- Textures ≤ 2048²; render targets at ≤ display resolution; one shadow map ≤ `quality.shadowMapSize`.
- Fragment shaders: no more than one full-screen ray-march pass; ≤ 64 steps.

## Per-frame rules
- No allocation in the frame effect: reuse `Vector3`, `Matrix4`, `Object3D`, `Color` instances.
- Update only what changes; set `needsUpdate` only on changed attributes.
- Avoid `scene.traverse` per frame on large graphs; keep references.

## Lifecycle and memory
Dispose geometries, materials, textures and render targets in cleanup; call `renderer.dispose()`. A scene that recreates its renderer on each render leaks GPU contexts and eventually loses rendering entirely.
While a player is inactive (an off-focus Flow card, a hidden or covered player), the runtime defers `requestAnimationFrame` callbacks and resumes them when the player is active again. Drive animation from the `frame` prop; a self-driven loop must not assume it runs continuously or use wall-clock time to catch up.

## Export
Export renders each frame deterministically in headless Chromium (SwiftShader, CPU). Heavy shaders that are fine on a GPU can take seconds per frame there. Measure with the render tool's `averageFrameMs`; anything above ~1500 ms per frame at 640 px will make long exports slow — reduce shader steps or resolution-dependent work for the `ultra` export path only if the visual result is equivalent.

## Measuring
Use `render_production_frames` metrics (`openMs`, `averageFrameMs`) before and after changes. Report measured numbers; never claim real-time performance without measurement.

## Shader preparation and diagnostics
- Literal GLSL in raw-WebGL scene/layer code is compiled in the background
  (KHR_parallel_shader_compile) before its scene plays; playback waits with
  the previous frame on screen instead of freezing mid-scene.
- The Performance Inspector reports measured GPU frame time (timer queries,
  where supported), frame-interval percentiles, draw calls, shader preparation
  and an estimated presentation delay. If GPU time dominates the budget, reduce
  per-pixel shader work; quality reductions are not applied when rendering is
  already within budget.

## Scene boundaries and preparation (runtime behaviour)
- Each scene mounts behind the outgoing scene, which stays visible (frozen at
  its last frame) until the incoming scene has drawn: no black or white gap,
  and no authored fade is needed to hide loading. Authored transitions are for
  storytelling, not for concealing preparation.
- A layer that appears or ends within a scene mounts or unmounts on its own;
  the scene's other layers keep their canvases and GPU resources. Keep
  persistent renderers in the scene component, not in short-lived layers.
- Upcoming scenes' literal shaders are compiled in timeline order while the
  current scene plays (and while paused in Studio). Preparation time is
  bounded by the scenes before it: a scene whose shader takes longer to
  compile than the preceding scenes last will still wait at its boundary.
- Create GPU resources once at mount (inside `useEffect` with stable
  dependencies), draw each frame from a separate effect, and release them in
  cleanup. Compute static artwork once into a texture or an offscreen canvas.
- Draw the first frame inside the mount effect (not only on the next
  animation frame) so the scene is presentable as soon as it is mounted.

## Engine-managed resolution for raw WebGL and Canvas 2D (opt-in)
three.js renderers follow adaptive quality automatically. A raw WebGL or 2D
canvas keeps the drawing-buffer size it sets itself, unless it opts in with
the `resolution` prop (`{ scale, width, height }`): it equals the authored
size at fixed high quality, and under automatic quality follows the displayed
size and load (for example 0.75 when a 640×800 production is shown at 480×600).
```jsx
export default function Scene({ frame, width, height, resolution }) {
  const w = resolution?.width ?? width, h = resolution?.height ?? height;
  // ...create the context once; size-dependent state belongs in the draw effect.
  useLayoutEffect(() => {
    gl.viewport(0, 0, w, h);
    gl.uniform2f(resLocation, w, h);            // shader coordinates stay correct
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }, [frame, w, h]);
  return <canvas ref={ref} width={w} height={h} style={{ width: "100%", height: "100%", display: "block" }} />;
}
```
For Canvas 2D keep authored coordinates with
`ctx.setTransform(resolution.scale, 0, 0, resolution.scale, 0, 0)` before drawing.
Changing the canvas size clears it, so always draw in the same effect that
depends on `w` and `h`. Never hard-code the viewport or resolution uniform.
