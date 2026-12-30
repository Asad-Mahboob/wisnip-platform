// Authoring guidance served to AI clients over MCP (wisnip_get_authoring_guide).
// Condensed from the application's own scene-code contract and skill library
// (app/ai/tools/scene-code.server.ts, app/ai/skills/library/threejs-runtime,
// .../character-animation) and the visual runtime sources, so external AIs
// write the same code the Unified AI would.

const CONTRACT = `Scene code contract (Wisnip Visual Runtime):
- One ES module whose default export is a React component. Props: { frame, time, globalFrame, globalTime, fps, width, height,
  durationInFrames, playing, properties, parameters, quality, children }. Destructure every prop you use; undeclared names crash the scene.
- Allowed imports only: react, react/jsx-runtime, react/jsx-dev-runtime, three, @wisnip/assets, @wisnip/authoring, @wisnip/models,
  @wisnip/interaction, @wisnip/characters, and the resource aliases pinned by the production (import <alias> from "@wisnip/resource/<alias>").
  No three/addons (no EffectComposer, GLTFLoader, FontLoader/TextGeometry, RoomEnvironment), no network, workers or eval.
- @wisnip/characters: programmable anime characters (see the "characters" guide topic). @wisnip/models: prepared GLB resources (see "glb-models").
- @wisnip/interaction (Interactive Timelines only, mode "hybrid"): const ix = useInteraction(); ix.state, ix.checkpoint, ix.region,
  ix.canSet(key), ix.set({ key: value }), ix.submit(), ix.playSound(id). Writes are validated by the host.
- Timeline scenes are pure functions of frame/time (deterministic export): no Date.now, performance.now, THREE.Clock,
  requestAnimationFrame loops, setInterval/setTimeout or unseeded randomness. Use a seeded PRNG (e.g. mulberry32 with a fixed seed).
- three.js objects are built imperatively in effects (renderer created once per size, rendered in an effect keyed on the frame,
  disposed on cleanup); never as React elements.
- Adaptive quality: read \`quality\` (may be undefined: default to full detail). \`quality.level\` is "low"|"medium"|"high"|"ultra";
  \`quality.renderScale\`, \`quality.particleScale\`, \`quality.shadowMapSize\` scale the work you do. A layer whose properties include
  importance: "decorative" is omitted by the runtime when its budget is 0.
- Size is not limited by policy: write the code the idea needs, split reusable parts into resource modules.`;

const LIFECYCLE = `Renderer lifecycle (the pattern that works):
1. useLayoutEffect(..., [width, height]): create new THREE.WebGLRenderer({ antialias: true, alpha: false }),
   set size and renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1)), append renderer.domElement to a ref'd container,
   build the scene graph ONCE, store everything in a ref. Cleanup: dispose geometries, materials, textures, then renderer.dispose(),
   renderer.forceContextLoss() and remove the canvas.
2. useLayoutEffect(..., [frame, width, height]): update objects from time, then renderer.render(scene, camera).
   Never create renderers, geometries or materials in this effect.
3. Render the container as <div ref={host} style={{ position: "absolute", inset: 0 }} /> and overlays as siblings.
Recreating the renderer every frame leaks WebGL contexts (~16 kept by browsers) and produces black frames.

Avoiding black or empty frames:
- renderer.outputColorSpace = THREE.SRGBColorSpace; THREE.ACESFilmicToneMapping with toneMappingExposure ≈ 1.
- Physically based lights (r155+): PointLight/SpotLight intensity is candela with decay = 2 — small scenes need 20–200, not 1.
  Always add an AmbientLight or HemisphereLight fill. MeshBasicMaterial ignores lights.
- Camera: PerspectiveCamera(fov, width / height, near, far) with near ≥ 0.05; call lookAt(...) and updateProjectionMatrix()
  after changing aspect/fov; place the camera outside the subject.
- Give the scene a background (scene.background = new THREE.Color(...)) or backdrop mesh.
- Verify framing at the scene's first, middle and last frames.

Budgets at quality "high": ≤ 200k triangles, ≤ 50k particles (× quality.particleScale), ≤ 8 draw-call-heavy materials,
≤ 3 shadow-casting lights. Geometry detail follows screen size, not ambition.`;

const API_NOTES = `three.js r187 in the sandbox — APIs that exist and common mistakes:
- Geometry is BufferGeometry only (BoxGeometry, SphereGeometry, CapsuleGeometry, IcosahedronGeometry, TorusKnotGeometry,
  LatheGeometry, TubeGeometry, ExtrudeGeometry, ShapeGeometry). There is no THREE.Geometry and no .vertices/.faces.
- Per-vertex data: geometry.setAttribute("position", new THREE.BufferAttribute(Float32Array, 3)); after edits set
  attribute.needsUpdate = true.
- Many copies: new THREE.InstancedMesh(geometry, material, count); mesh.setMatrixAt(i, matrix) (+ setColorAt), then
  mesh.instanceMatrix.needsUpdate = true. Reuse one Object3D/Matrix4 dummy.
- Points: THREE.Points with PointsMaterial({ size, sizeAttenuation: true }) or a ShaderMaterial (there is no PointsBasicMaterial).
- Cel shading: MeshToonMaterial with a gradientMap (small DataTexture, NearestFilter) + inverted-hull outline.
- Text in 3D: draw onto a CanvasTexture or use DOM/SVG overlays; there is no TextGeometry/FontLoader.
- Object3D.add takes three.js objects only — never React elements.
- JSX style must be an object: style={{ opacity: 0.15 }}, never style="opacity: 0.15".
- Everything the linter rejects (invented THREE classes, wrong methods, wall-clock time, timers, network, eval, disallowed
  imports, missing default export) fails the save with a message — fix and re-save.`;

const GLB_MODELS = `Prepared GLB models (Blender → Wisnip):
Pipeline: export a GLB from Blender (version 2, self-contained, NO Draco/meshopt compression and NO KTX2/basis textures —
those extensions are rejected; ≤ 64 MiB) → wisnip_upload_resource(kind "character"|"model"|"environment") →
wisnip_use_resource_in_scene(productionId, sceneId, resourceId). For a GLB the tool pins the resource and adds a layer whose
generated code instantiates it — the character is visible immediately and ready to animate.

Animation control from scene/layer code:
- const model = instantiateModel("<alias>") — or import <alias> from "@wisnip/resource/<alias>" and call <alias>.instantiate().
  "<alias>" is the production resource reference id returned by wisnip_use_resource_in_scene (resourceAlias).
- ModelInstance: { root, nodes (node path "0/1" → Object3D), bones (bone name → THREE.Bone), animations (THREE.AnimationClip[]),
  mixer, getBone(name), setBoneRotation(name, x, y, z), resetPose(), sampleAnimation(name, time, loop = true), dispose() }.
- sampleAnimation("<clip name>", time) plays a clip baked into the GLB (Blender actions exported as animation clips);
  loop=true wraps with modulo — deterministic for seeking and export. List the clips: model.animations.map((c) => c.name).
- resetPose() returns to the bind pose; setBoneRotation/getBone allow procedural posing between samples.
- Multiple instances of one resource are fine (shared parsed model, independent skeletons); dispose() each in cleanup.
- Per-node tweaks (hide/recolor/reposition a part): wisnip_set_resource_model_overrides with node paths like "0", "0/1".
- Example per-frame choreography:
    model.sampleAnimation("Walk", time);            // baked clip
    model.root.position.set(Math.sin(time * 0.5), 0, 0);   // root motion
    model.setBoneRotation("Head", 0, Math.sin(time * 2) * 0.2, 0); // procedural pose
- Build the model inside the size-keyed effect, add model.root to your scene, render in the frame-keyed effect,
  dispose in cleanup. Never call instantiateModel during render.`;

const CHARACTERS = `Programmable anime characters (native wisnip-character resources):
Placement: wisnip_use_resource_in_scene pins the character and adds a layer with resourceRefId plus default properties
(idle performance, gaze at camera, full shot, studio lighting) — the character breathes, blinks and looks alive WITHOUT code.

Direct a character through layer properties (no code needed) — wisnip_set_layer_properties with:
{
  "performance": {
    "origin": { "position": [0, 0, 0], "yaw": 0 },
    "base": "idle",
    "layers": [ { "clip": "walk", "start": 0, "end": 3, "fadeIn": 0.2, "fadeOut": 0.4, "mask": "full", "rootMotion": true } ],
    "expressions": [ { "time": 0, "expression": "neutral" }, { "time": 3.4, "expression": "happy", "blend": 0.4 } ],
    "gaze": [ { "time": 0, "target": "forward" }, { "time": 3.4, "target": "camera", "blend": 0.3 } ],
    "dialogue": [ { "start": 3.6, "duration": 2.2, "text": "Hello there!" } ],
    "blink": { "seed": 3 }
  },
  "camera": [ { "time": 0, "shot": "wide", "angle": 15, "push": 0.15 }, { "time": 3.2, "shot": "medium", "angle": -10, "ease": 0.8 } ],
  "lighting": "studio"
}
- Layer fields: clip, start, end?, speed, offset, weight, fadeIn, fadeOut, mask, additive, rootMotion (default true).
  Root motion accumulates from origin and persists after the layer ends. Masks: full, upper, lower, head, arms, legs.
- Procedural clips: idle, walk (~1.1 m/s root motion), run, turn-left, turn-right, turn-around, wave, nod, shake-head,
  point, shrug, hand-on-chest (IK), think (IK), bow.
- Expressions: neutral, happy, joy, sad, surprised, angry, thinking, shy, determined (+ character-specific).
- Gaze targets: "camera", "forward" or world point [x, y, z]; also "path": [{ time, position, yaw }]. setCamera is required
  for camera gaze when writing code.
- Shots: sizes wide, full, medium, close, extreme-close; fields subject (cast index), angle (degrees), elevation, fov,
  offset [x, y] (frame fractions), ease (seconds; 0 = cut), push (slow push-in fraction).
- Lighting presets: studio, soft, sunset, night, dramatic; optional background [top, bottom] colours; ground: false hides the floor.
- Face channels: blinkLeft, blinkRight, eyeWide, eyeSquint, eyeHappy, browUp, browDown, browInnerUp, browAngry, smile,
  frown, mouthOpen, mouthWide, mouthRound, mouthPout, blush, gazeX, gazeY (0–1; gaze −1–1).
- Joints (Euler XYZ degrees, bind-relative, clamped): hips, spine, chest, neck, head, left/right Shoulder, UpperArm,
  LowerArm, Hand, UpperLeg, LowerLeg, Foot. Character faces +Z, its left is +X.
- Dialogue lip sync: without authored "visemes" the mouth is ESTIMATED by distributing text over the line duration —
  not phoneme-aligned. Visemes: aa, ih, ou, ee, oh, nn. Kokoro narration has no phoneme timestamps; align dialogue
  start/duration with the measured narration timing.
- cast: [ { "position": [1, 0, 0], "yaw": -20, "parameters": { "hairColor": "#c9a36a" }, "performance": { "base": "idle" } } ]
  restyles/directs additional instances of the same character resource.

Code-driven staging (multiple characters, interaction, props, IK) — import * as hero from "@wisnip/resource/<alias>"
gives { default: Stage, Stage, document, clips, create(options) }:
- const instance = create({ parameters, quality, clips, seed }); add instance.root to your three.js scene.
- Per frame, after posing the camera: instance.update(time). Then render.
- Instance methods: setTransform({position, rotation (degrees), scale}) · setPerformance(perf | null) ·
  sampleAnimation(clip, time, {weight, mask, additive, rootMotion}) · blendAnimations(from, to, mix, mask) ·
  setPose(joints | null, {weight, additive, mask}) · setExpression(name | channels | null, weight) ·
  setFaceChannels(channels | null) · setAutoBlink(enabled) · sampleDialogue(lines, time) · setGaze(point | "camera" | null) ·
  setCamera(camera) · reach("leftHand"|"rightHand"|"leftFoot"|"rightFoot", point | null, weight) ·
  attach(object3D, pointName) · applyRenderPreset(name | partial) · setLighting({direction, key, ambient, rimColor, rim}) ·
  getBone(joint) · getJointWorldPosition(joint) · getHeadCenter() · framing(time) · dispose().
- Other exports: CharacterStage (React component), bindStage(document, clips), frameShot, samplePerformance,
  performanceDuration, sampleClip, clipInfo, PROCEDURAL_CLIPS, EXPRESSIONS, FACE_CHANNELS, VISEMES, estimateVisemes,
  sampleDialogue, JOINTS, JOINT_LIMITS, blendPoses, clampPose, RENDER_PRESETS.
- Very high arm raises (> ~110°) stretch shoulder skinning; keep waves around 90–105°.

Animation principles: anticipation before big moves; overlapping action (upper-body gesture layered over a walk with a
mask); idle breathing and blinks run automatically; gesture on stressed words; turn gaze to camera when addressing the
viewer; readable silhouettes (three-quarter for dialogue, profile for walking, cut on action).`;

const WORKFLOW = `Authoring workflow over MCP:
1. wisnip_upload_resource — GLB/asset or (in Studio) character documents. Keep the returned resourceId.
2. wisnip_create_production — title, fps, size, optional scene list. Keep productionId.
3. wisnip_add_scene — append scenes (durationSeconds).
4. wisnip_use_resource_in_scene — place a GLB or character: for GLBs it generates an animation-ready code layer
   (resourceAlias is the import/instantiate name); for characters it adds a live idle/gaze layer.
5. Choreography: wisnip_set_layer_code / wisnip_set_scene_code (jsx; linted before save) or
   wisnip_set_layer_properties (character performance/camera/lighting without code).
   Read this guide ("glb-models", "characters") before writing code.
6. wisnip_add_narration — narration clip (text/voice/language/timing); the audio is prepared in Studio.
7. wisnip_get_production — verify the structure; wisnip_list_resources / wisnip_list_productions to browse.
8. The human finishes in Studio: prepare narration audio, review rendered frames, save a version, publish.

Rules every code save is checked against (errors come back with the failed save — fix and retry):
- Default-exported React component; allowed imports only (sandbox modules + production resource aliases).
- Deterministic: motion derives from frame/time props only; no wall-clock, timers, rAF loops, network or eval.
- Real three.js r187 classes and methods only (invented ones like THREE.PointsBasicMaterial are rejected).
- Renderer built once per size; render per frame; dispose in cleanup.
- Character animation: prefer performance properties for single-character scenes; code for multi-character staging.
- Keep every frame's subject visible: check framing at the first, middle and last frames.`;

export const GUIDE_TOPICS = {
  contract: () => `${CONTRACT}\n\n${LIFECYCLE}\n\n${API_NOTES}`,
  "glb-models": () => GLB_MODELS,
  characters: () => CHARACTERS,
  authoring: () => WORKFLOW,
  all: () => `${CONTRACT}\n\n${LIFECYCLE}\n\n${API_NOTES}\n\n${GLB_MODELS}\n\n${CHARACTERS}\n\n${WORKFLOW}`,
};

export const GUIDE_TOPIC_NAMES = Object.keys(GUIDE_TOPICS);

/** Returns the guide text for a topic ("all" concatenates everything). */
export function getAuthoringGuide(topic = "all") {
  const key = topic === "all" || GUIDE_TOPICS[topic] ? topic : null;
  if (!key)
    return `Unknown topic "${topic}". Available: ${GUIDE_TOPIC_NAMES.join(", ")}.`;
  return GUIDE_TOPICS[key]();
}