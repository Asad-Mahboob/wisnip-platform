---
name: production-debugging
description: "Diagnosing and repairing broken Wisnip productions with targeted fixes: reading render-worker errors, attributing them to a scene, layer or resource, the catalogue of failures seen in real runs (undefined props, black frames, GLSL errors, React elements in three.js, renderer recreation, context loss, NaN, missing aliases) and how to fix each without rewriting working code. Use whenever a render reports errors, frames look blank or wrong, or validation fails."
compatibility: Wisnip Visual Runtime and render worker diagnostics
metadata:
  version: "1.0.0"
  stages: "correct,program,evaluate,chat"
  triggers: "error,bug,broken,black,blank,empty,crash,undefined,not defined,fix,repair,debug,failed,exception,shader error,context lost,nan,regression"
  depends: "threejs-runtime"
---

# Production debugging and targeted repair

## Principles
- **Evidence first.** Collect the exact error text, the scene/layer, and rendered frames before changing anything.
- **Smallest change.** Fix the failing lines; keep everything that works. Never replace a scene wholesale to fix one error.
- **Compare against the last verified revision.** A fix that breaks another scene or lowers the evaluated quality is a regression — keep the better version.
- **A clean compile is not success.** Verify by rendering and looking at frames.

## Failure catalogue (from live runs)
| Symptom | Cause | Fix |
|---|---|---|
| `X is not defined` | Prop or helper used but not declared/destructured | Destructure from props (`function Scene({ time, width })`) or define the helper |
| `Cannot read properties of undefined (reading 'value')` | Uniform name mismatch or state ref used before construction | Guard `if (!state.current) return;`; match uniform names exactly |
| Black frame, no error | No lights for `MeshStandardMaterial`; light intensity too low for physical units; camera inside/behind object; nothing rendered on that frame; shader compile failed silently | Add hemisphere fill + key light with adequate intensity; `lookAt` the subject; render in the `[frame]` effect |
| Black frame + `Shader Error` | GLSL int/float mix, hex literal, redeclared built-in | See *glsl-shaders* |
| `Objects are not valid as a React child` / `object.add is not a function` | Passing three.js objects to JSX, or React elements to `Object3D.add` | Keep three.js imperative inside effects; JSX only for DOM/SVG |
| Frames identical across time | Animation reads a value not derived from `time`/`frame`, or effect deps omit `time` | Drive from props; include `time` in deps |
| Slow frames, timeouts, `WebGL context lost` | Renderer/geometry created per frame; huge geometry; leaked contexts | Create once per size; dispose in cleanup; reduce counts with `quality.particleScale` |
| `Unsupported runtime import` / `Import "x" is not available` | Addon or package import, or alias not attached | Use allowed modules; attach the resource and import by alias |
| Different image when seeking back | Accumulated state across frames, rAF loops, unseeded random | Recompute the frame from `time`; seed randomness at construction |
| Text overlapping subtitles | Layout ignores the bottom 18 % | Move text up; size from `height` |
| `NaN` positions → invisible objects | Division by zero (`time / 0`), `normalize` of zero vector, `Math.sqrt(negative)` | Clamp inputs; guard divisions |

## Attribution
Runtime errors name identifiers; search scene and resource code for them. Errors raised while the first frame of a scene renders belong to that scene. A failing resource breaks every scene importing it — fix the resource once.

## Repair loop
1. Inspect: `get_scene_details`, the render errors and frames for that scene only.
2. Patch the exact lines (`update_scene` with the full corrected module, or `update_layer` for one layer) — or fix the resource once.
3. Re-render only the affected scene's frames (`render_production_frames` with those frame numbers) and inspect them visually.
4. If worse, restore the previous code. Record a checkpoint when verified.
Stop after two failed attempts on the same symptom and report the evidence instead of looping.
