---
name: production-debugging
description: "Diagnosing and repairing broken Wisnip productions with targeted fixes: reading render-worker errors, attributing them to a scene, layer or resource, the catalogue of failures seen in real runs (undefined props, black frames, GLSL errors, React elements in three.js, renderer recreation, context loss, NaN, missing aliases) and how to fix each without rewriting working code. Use whenever a render reports errors, frames look blank or wrong, or validation fails."
compatibility: Wisnip Visual Runtime and render worker diagnostics
metadata:
  version: "1.1.0"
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

## Read the runtime evidence before guessing
`render_production_frames` reports, per flagged frame, a **diagnosis level** measured in the browser (draw calls, canvases, shader logs):
| Level | Meaning | Look at |
|---|---|---|
| `not-drawn` | A WebGL canvas exists but **0 draw calls** happened on that frame | The render call: is `renderer.render` reached on this frame (effect deps include `frame`, refs set, no early return)? For a one-frame still it must run on the first commit |
| `drawn-invisible` | Draw calls happened, the image is still black/empty | Camera framing (frustum, `lookAt`, near/far, aspect), lights for lit materials, exposure/colour space, culled back faces, zero scale, fog |
| `shader-failed` | The GPU compile/link log reported an error | The quoted log line; see *glsl-shaders* |
| `visible` | Something was drawn | Says nothing about correctness or beauty — look at the image |
Quality levels are different claims: **valid** (passes checks) → **compiled** → **executed** (no runtime errors) → **visible** (drawn, not black) → **correct** (shows what was asked) → **artistic** (composed, lit, intentional). Never report a higher level than the evidence shows.

## Bad repair vs good repair (from a real black-frame failure)
- Bad: reading a truncated copy of the code, concluding "the camera is wrong", announcing "I'll fix it" and ending without a tool call; or regenerating the whole scene and calling it repaired without rendering.
- Good: `read_source` (all pages, until `hasMore` is false) → form one hypothesis from the diagnosis (e.g. `drawn-invisible` + `MeshStandardMaterial` + no lights) → `patch_source` the exact lines with the returned `hash` → `render_production_frames` for that frame → compare the stats before and after → state the measured result.

## Repair loop
1. Inspect: `outline_source` / `read_source` (paged, line-numbered — never conclude from a partial or truncated listing), `search_source` for an identifier, plus the render errors, diagnosis and frames for that scene only.
2. Patch the exact lines with `patch_source` (`oldText`/`newText` or a line range, with `expectedHash`); it validates the result and keeps a checkpoint revision you can return to with `diff_source` / `restore_revision`. Use `update_layer` for one layer or fix the resource once.
3. Re-render only the affected frames (`render_production_frames` with those frame numbers) and inspect them visually and by their stats.
4. If worse, restore the previous code. A repair is only "done" when the re-render shows it.
If the same symptom survives two targeted fixes, stop patching: redesign the scene with a simpler, robust approach (different technique if needed), or report the evidence honestly.
