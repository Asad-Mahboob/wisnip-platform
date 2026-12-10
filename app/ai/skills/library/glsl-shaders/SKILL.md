---
name: glsl-shaders
description: "Writing and debugging GLSL for three.js ShaderMaterial/RawShaderMaterial in the Wisnip sandbox (WebGL2, GLSL ES 3.0 via three): syntax rules that break compilation, uniforms driven by time, full-screen effects, noise, ray marching budgets and how to diagnose shader errors. Use whenever code contains GLSL, ShaderMaterial, fragment or vertex shaders."
compatibility: three 0.187 ShaderMaterial on WebGL2 (also runs on SwiftShader in the render worker)
metadata:
  version: "1.0.0"
  stages: "program,correct,resources"
  triggers: "shader,glsl,fragment,vertex,uniform,shadermaterial,raymarch,noise,post,bloom,volumetric,atmosphere,glow,caustic,water,plasma"
  depends: "threejs-runtime"
---

# GLSL in Wisnip scenes

## Compilation rules (most common failures)
1. **Floats need a decimal point.** `1.0`, `255.0`, `0.5`. `vec3(1, 0, 0)` is legal, but `x * 2` where `x` is `float` is an error — write `x * 2.0`. `int` and `float` never mix implicitly (`float(i)`).
2. **No hex or `0x` literals, no `#rrggbb`.** Colours are `vec3(1.0, 0.82, 0.4)` or a `uniform vec3 uColor` fed by `new THREE.Color(...)`.
3. `ShaderMaterial` prepends three's built-ins: do **not** redeclare `projectionMatrix`, `modelViewMatrix`, `position`, `uv`, `normal`, `cameraPosition`. With `RawShaderMaterial` you must declare everything, including `precision highp float;`.
4. Fragment output: with `ShaderMaterial` write `gl_FragColor` (three maps it for WebGL2). Do not mix `out vec4` with `gl_FragColor`.
5. Loops need constant bounds: `for (int i = 0; i < 64; i++)`; break early with `if (...) break;`.
6. Every `varying` written in the vertex shader must be declared identically in the fragment shader.
7. Functions must be declared before use; no recursion; no implicit returns.
8. Template literals: GLSL lives in JS backtick strings — never interpolate JS numbers that may print as integers (`${n}` → write `${n.toFixed(1)}`).

## Driving shaders deterministically
```js
const material = new THREE.ShaderMaterial({
  uniforms: { uTime: { value: 0 }, uResolution: { value: new THREE.Vector2(width, height) }, uColor: { value: new THREE.Color("#5ee7ff") } },
  vertexShader, fragmentShader, transparent: false,
});
// per frame (in the [frame] layout effect):
material.uniforms.uTime.value = time;
```
Never read wall-clock time in JS or GLSL.

## Full-screen effects
A full-screen pass is a `PlaneGeometry(2, 2)` with a vertex shader `gl_Position = vec4(position.xy, 0.0, 1.0);` and an `OrthographicCamera(-1, 1, 1, -1, 0, 1)`. For post effects render the 3D scene to a `WebGLRenderTarget(width * dpr, height * dpr)` and sample it (`uniform sampler2D tScene`) in the composite pass. Dispose render targets in cleanup.

## Budgets
Shaders also run in the render worker on SwiftShader (CPU). Ray marching: ≤ 64 steps on `high`, ≤ 32 on `medium`/`low` (choose from `quality.level`), early exit on hit/miss, no nested loops over 16. Noise: 4–5 fbm octaves maximum. Prefer analytic shapes and baked textures to per-pixel marching when the result is equivalent.

## Diagnosing a failure
- A compile error prints `THREE.WebGLProgram: Shader Error … ERROR: 0:LINE: message` in the console and the mesh renders nothing (often a **black frame**). The line number counts three's injected prefix; search the message (e.g. `'*' : wrong operand types`) rather than trusting the line.
- `wrong operand types` → int/float mix. `undeclared identifier` → missing uniform/varying/function. `syntax error` near a number → hex literal or a missing `.0`.
- Black output with no error → uniforms never updated, alpha 0, NaN from `normalize(vec3(0.0))` or `pow(negative, x)`, or the camera does not see the quad.
- Fix the smallest region; keep working shaders unchanged.

See `references/fullscreen-template.jsx` for a verified full-screen shader scene.

## Compile and GPU cost (measured)

On integrated GPUs (ANGLE/Direct3D) a full-screen fragment shader is compiled
synchronously the first time it is used: 15–40 s for a 7–13 KB shader with
many unrolled loops. The runtime now prepares literal shader sources in the
background before a scene plays, but cost still scales with shader size.
- Keep each scene's shader to that scene's own phases. Do not carry every
  earlier scene's code forward with zero weights: the compiler still compiles
  it and the GPU still evaluates it. Measured: a star-only shader with identical
  output compiled 6× faster and rendered 7.7× faster (7 ms against 56 ms per
  frame at 640×800) than the cumulative shader.
- Branch around phases whose weight is 0 (`if (w > 0.0) { ... }`) rather than
  multiplying their result by 0.
- Write shader sources as plain string or template literals (no `${}`
  interpolation) so the runtime can find and prepare them ahead of playback.
