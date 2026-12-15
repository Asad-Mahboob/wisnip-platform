---
name: threejs-runtime
description: "Programming Three.js (r187) scenes for the Wisnip Visual Runtime sandbox: the exact module and prop contract, allowed imports, renderer lifecycle (create once, render per frame, dispose), deterministic animation, cameras and lights that avoid black frames, instancing, materials and the APIs that do and do not exist. Use whenever scene or resource code uses three."
compatibility: three 0.187 inside the Wisnip sandbox (React 19, no addons except OrbitControls/TransformControls)
metadata:
  version: "1.1.0"
  stages: "program,correct,resources"
  triggers: "three,3d,webgl,still,single frame,illustration,landscape,moon,night,mesh,camera,light,geometry,material,instanced,particles,renderer,scene,orbit,environment,macro,microscopic,crystal,molecule,lattice"
  depends: "studio-production-schema"
---

# Three.js in the Wisnip Visual Runtime

## Module contract (enforced)
- One ES module; the **default export is a React component**. Language `jsx` (or `tsx`).
- Props (destructure every one you use — an undeclared name crashes the scene):
  `frame, time, globalFrame, globalTime, fps, width, height, durationInFrames, playing, properties, parameters, quality, children`.
  `quality = { level: "low"|"medium"|"high"|"ultra", renderScale, particleScale, shadowMapSize, effects }`.
- Allowed imports only: `react`, `react/jsx-runtime`, `three`, `@wisnip/assets` (`getAssetUrl`), `@wisnip/authoring` (`OrbitControls`, `TransformControls`), `@wisnip/models` (`instantiateModel`, `hasModel`, `getModelDiagnostics`), `@wisnip/characters` (programmable anime characters, loaded on demand; see the character-animation skill) and the production's resource aliases.
- **Not available:** `three/addons/*` (no `EffectComposer`, `GLTFLoader`, `FontLoader`/`TextGeometry`, `RoomEnvironment`), `fetch`, workers, `eval`/`new Function`, `Date.now`, `performance.now`, external URLs (CSP allows only `data:`/`blob:` images and fonts). Use DOM/SVG overlays for text, `@wisnip/models` for prepared GLB resources, and `getAssetUrl(alias)` for prepared image assets.
- **Deterministic:** every visual state is a pure function of `frame`/`time`. No `requestAnimationFrame` loops, `setInterval`, `THREE.Clock`, CSS animations or unseeded `Math.random` in timeline scenes. Use a seeded PRNG (see reference).

## Renderer lifecycle (the pattern that works)
1. `useLayoutEffect(..., [width, height])`: create `new THREE.WebGLRenderer({ antialias: true, alpha: false })`, set size and pixel ratio, append `renderer.domElement` to a ref'd container, build the scene graph **once**, store everything in a ref. Cleanup: dispose geometries, materials, textures, then `renderer.dispose()` and remove the canvas.
2. `useLayoutEffect(..., [frame, width, height])`: update objects from `time`, then `renderer.render(scene, camera)`. Never create renderers, geometries or materials here.
3. Render the container as `<div ref={host} style={{ position: "absolute", inset: 0 }} />` and overlays as siblings.

Recreating the renderer on every frame (e.g. effect depending on `time`) leaks WebGL contexts and produces black frames: browsers keep ~16 contexts. Keep construction keyed only on size.

The sandbox's `WebGLRenderer` is governed: `setPixelRatio` is scaled by adaptive quality, antialiasing is dropped on low quality, and `dispose()` also releases the context. Call `renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1))`. Pass `{ wisnipQuality: false }` only when exact output matters more than adaptivity.

## Avoiding black or empty frames
- Set `renderer.outputColorSpace = THREE.SRGBColorSpace`; use `THREE.ACESFilmicToneMapping` with `toneMappingExposure` ≈ 1.
- Physically based lights (r155+): `PointLight`/`SpotLight` intensity is in candela with `decay = 2` — small scenes need intensities of 20–200, not 1. Always add an `AmbientLight` or `HemisphereLight` fill. `MeshBasicMaterial` ignores lights.
- Camera: `PerspectiveCamera(fov, width / height, near, far)` with `near` ≥ 0.05 and a sensible `far`; call `camera.lookAt(...)` and `camera.updateProjectionMatrix()` after changing aspect or fov. Place the camera outside the subject.
- Give the scene a background (`scene.background = new THREE.Color(...)`) or a backdrop mesh, so emptiness is visible as a choice, not an error.
- Every frame you capture must show the subject: verify framing at the scene's first, middle and last frames.

## Single still images (one-frame productions)
A still has exactly one frame (`durationInFrames = 1`, frame 0). The picture must be complete on the **first commit**:
- Render in a `useLayoutEffect` keyed on `[frame, width, height]` that runs after the construction effect (declare it second); no reliance on time advancing, no fade-in from black, no `time > 0` guards.
- Prefer `MeshBasicMaterial`/emissive surfaces and gradient backdrops for luminous or atmospheric subjects (sky, Moon, mist, silhouettes): they cannot go black for lack of light. Use lit materials only where light shapes form, and then light them deliberately.
- Night is **dark, not black**: keep the darkest large areas around luminance 10–30 / 255, give the focal element (Moon, window, figure) the highest contrast, and separate depth layers with value (atmospheric perspective: farther = lighter and bluer).
- Compose before coding: horizon on a third, one clear focal point, foreground/midground/background layers, and edges of every layer beyond the frustum (no floating fragments at the frame edge).
- Soft atmosphere comes from alpha **gradients** (canvas-texture mist, sprite halos), not flat translucent rectangles, which leave hard bands.
`references/still-moonlit-landscape.jsx` is a verified example (renders visibly on frame 0 in the export renderer with 13 draw calls); learn the structure, do not copy the picture.

Bad (renders black, real failure pattern): lit `MeshStandardMaterial` terrain with no lights or a 1-candela point light, camera at the origin inside a sky sphere, render effect keyed only on `[time]` with an early return when `time === 0`.

## APIs that exist (r187) and common mistakes
- Geometry is `BufferGeometry` only (`BoxGeometry`, `SphereGeometry`, `CapsuleGeometry`, `IcosahedronGeometry`, `TorusKnotGeometry`, `LatheGeometry`, `TubeGeometry`, `ExtrudeGeometry`, `ShapeGeometry`). There is no `THREE.Geometry` and no `.vertices`/`.faces`.
- Per-vertex data: `geometry.setAttribute("position", new THREE.BufferAttribute(Float32Array, 3))`; after edits set `attribute.needsUpdate = true`.
- Many copies: `new THREE.InstancedMesh(geometry, material, count)`; set each with `mesh.setMatrixAt(i, matrix)` (and `setColorAt`), then `mesh.instanceMatrix.needsUpdate = true`. Reuse one `Object3D`/`Matrix4` dummy.
- Points: `THREE.Points` with `PointsMaterial({ size, sizeAttenuation: true })` or a `ShaderMaterial`.
- Cel shading: `MeshToonMaterial` with a `gradientMap` (a small `DataTexture` with `NearestFilter`), plus an inverted-hull outline (back-face `MeshBasicMaterial`, slightly scaled).
- Text in 3D: draw onto a `CanvasTexture` (create the canvas with `document.createElement("canvas")`) or use DOM overlays; there is no `TextGeometry`.
- Colours: `new THREE.Color("#ffd166")`; `material.color.set(...)`. Materials with `transparent: true` need sensible `depthWrite`.
- `Object3D.add` takes three.js objects only — never React elements. React renders the DOM container; three.js objects are built imperatively.
- Shadows: `renderer.shadowMap.enabled = true`, `light.castShadow`, `mesh.castShadow/receiveShadow`; size from `quality.shadowMapSize`.
- Post-processing without addons: render to a `WebGLRenderTarget` and composite with a full-screen `ShaderMaterial` quad (see *glsl-shaders*).

## Scale and budget
Prefer fewer, meaningful objects. Typical budgets at quality `high`: ≤ 200k triangles, ≤ 50k particles (multiply by `quality.particleScale`), ≤ 8 draw-call-heavy materials, ≤ 3 shadow-casting lights. Geometry detail should follow screen size, not ambition.

## Resource modules
Reusable resources export named factories (e.g. `export function create(THREE, options)` returning an `Object3D` with `update(time)`), and a default export. Scenes import them by alias: `import rig from "salt-crystal"`. Read a resource's API with `get_resource` before using it — never guess its exports.

See `references/scene-template.jsx` for a complete verified animated scene, `references/still-moonlit-landscape.jsx` for a verified still, and `references/seeded-random.js` for deterministic randomness.
