---
name: character-animation
description: "Programmable anime characters in Wisnip: character resources (format wisnip-character) rendered by @wisnip/characters with semantic joints, IK, clips, layered performances, expressions, gaze, dialogue with authored or estimated visemes, cel shading and deterministic secondary motion; reusable animation resources; directing a character through visual properties or scene code; prepared GLB models via @wisnip/models; continuity across productions. Use when a production needs a character, mascot, guide, presenter or anthropomorphic element."
compatibility: three 0.187 in the Wisnip sandbox; @wisnip/characters (loaded on demand); @wisnip/models for prepared GLB resources
metadata:
  version: "2.0.0"
  stages: "creative,resources,program,correct"
  triggers: "character,mascot,creature,rig,bone,skeleton,pose,walk,gesture,face,expression,anime,guide,narrator character,presenter,lip sync,viseme,model,glb"
  depends: "threejs-runtime,cinematic-storytelling"
---

# Programmable anime characters

Wisnip has a character runtime, `@wisnip/characters`. Prefer it to hand-built primitive figures. It is downloaded only by productions that use it, so a character costs nothing elsewhere.

## 1. Find or create the character resource
- `search_resources` with kind `character`, then `get_resource` (character and animation documents are returned whole). Reuse an existing character before creating one; keep its continuity notes (`document.notes`).
- To create one, use `create_character_resource` with `kind: "character"` and a document whose `format` is `"wisnip-character"`. For the selected resource, read the resource and revision IDs from page context and fetch that exact pair with `get_resource`. To revise it, pass both `resourceId` and `baseRevisionId` with the complete edited document. Omitted description, tags and parameter declarations carry forward. Explicit arrays replace those fields. Keep production references pinned unless the user asks to update them. The document is validated, and errors come back with paths. Supply all sections including version 1, mouthShapes and the maps below. Notes and the geometry backend are optional. Empty maps are valid. Start from this complete example and customise it.

```json
{
  "format": "wisnip-character",
  "version": 1,
  "body": {
    "height": 1.58,
    "headScale": 1.06,
    "shoulders": 0.96,
    "hips": 1,
    "waist": 0.95,
    "chest": 0.95,
    "limbs": 0.95,
    "legLength": 1.04,
    "armLength": 1
  },
  "skin": {
    "color": "#fde6d8",
    "shadow": "#eab0a2"
  },
  "face": {
    "shape": "soft",
    "eyeSize": 1.08,
    "eyeSpacing": 0.98,
    "eyeHeight": -0.1,
    "eyeTilt": 0.1,
    "iris": "#e39a3b",
    "irisDark": "#6b2e14",
    "pupil": 0.45,
    "highlight": 1,
    "lash": "#2b1a22",
    "brow": "#3a2b45",
    "browThickness": 0.9,
    "mouthSize": 1,
    "blush": "#ff8f8f"
  },
  "hair": {
    "style": "long",
    "bangs": "split",
    "color": "#2f2a52",
    "shadow": "#1b1736",
    "highlight": "#8c84cc",
    "length": 1.05,
    "volume": 1.05
  },
  "outfit": {
    "top": {
      "style": "jacket",
      "color": "#f6f4ef",
      "shadow": "#bdb6cc",
      "accent": "#c8324a"
    },
    "bottom": {
      "style": "skirt",
      "color": "#283a66",
      "shadow": "#18223f"
    },
    "legs": {
      "color": "#2c2832",
      "shadow": "#18151c"
    },
    "shoes": {
      "color": "#6a4232",
      "shadow": "#3b231a"
    },
    "accessories": [
      {
        "type": "ribbon",
        "color": "#c8324a"
      },
      {
        "type": "hairclip",
        "color": "#f2c14e"
      }
    ]
  },
  "rendering": {
    "preset": "soft",
    "bands": 2,
    "softness": 0.08,
    "shadowStrength": 0.7,
    "rim": 0.55,
    "rimColor": "#fff3e6",
    "outline": 0.0035,
    "outlineColor": "#2a1f2b",
    "hairShine": 0.75,
    "lightDirection": [
      -0.45,
      0.8,
      0.6
    ]
  },
  "secondary": {
    "enabled": true,
    "hairStiffness": 0.5,
    "clothStiffness": 0.62,
    "damping": 0.45,
    "gravity": 1,
    "wind": [
      0,
      0,
      0
    ]
  },
  "expressions": {},
  "mouthShapes": {},
  "clips": {},
  "attachments": {},
  "rig": {
    "source": "procedural"
  },
  "bindings": {}
}
```

Fields
  - `body` { height 1.1–2.3 m, headScale 0.7–1.5, shoulders, hips, waist (0.7–1.4), chest 0.6–1.5, limbs 0.7–1.4, legLength 0.8–1.25, armLength 0.85–1.2 }
  - `skin` { color, shadow }
  - `face` { shape soft|sharp|round, eyeSize 0.6–1.6, eyeSpacing 0.7–1.3, eyeHeight −1–1, eyeTilt −1–1, iris, irisDark, pupil 0.2–1, highlight 0–1, lash, brow, browThickness 0.4–2, mouthSize 0.5–1.6, blush }
  - `hair` { style long|bob|ponytail|short, bangs straight|split|side, color, shadow, highlight, length 0.5–1.6, volume 0.7–1.4 }
  - `outfit` { top {style jacket|blouse|hoodie, color, shadow, accent}, bottom {style skirt|shorts|trousers, color, shadow}, legs, shoes, accessories [{type ribbon|scarf|hairclip, color}] }
  - `rendering` { preset soft|crisp|flat|dramatic, bands 2–4, softness, shadowStrength, rim, rimColor, outline 0–0.02, outlineColor, hairShine, lightDirection }
  - `secondary` { enabled, hairStiffness, clothStiffness, damping, gravity, wind }
  - `expressions` { name: face channels }, `clips` { name: clip }, `attachments` { name: { joint, offset, rotation } }
  - `rig` must be `{ "source": "procedural" }`. GLB rigs are refused until their backend exists.
  - `bindings` { parameterName: "hair.color" }, plus matching resource `parameters` (color/number), so each production reference can restyle the character.
  - Colours are `#rrggbb`. Designs must be original.
- Animation resources use `kind: "animation"` and `{ format: "wisnip-animation", version: 1, clip }`. When a character resource depends on an animation resource, its clip is available to that character by the clip's `name`.

### Optional programmable surfaces

For an original sculpt, use the same native character document and animation API. Keep `rig.source` set to `procedural`. Build a separate pinned **geometry module** only when custom modelling is wanted.

1. Use `create_code_resource` with kind `module`, language `javascript`, entry point `default`. Import Three from `three`. The synchronous default export receives one object with `document` (resolved bindings), `parameters`, `quality` (low, medium, high), `index(name)`, `position(name)`, `add(object, joint?)` and `own(disposable)`. Build fresh assets per instance. Use `own` for extra textures, targets or cleanup callbacks wrapped as objects with a dispose method.
2. Use `create_character_resource` with the complete character document plus `geometry: {dependency: "sculpt"}` inside the document. Pass `dependencies: [{alias:"sculpt",resourceId,revisionId}]` on the tool input, retaining any animation dependencies. Use the IDs returned by step 1. Pin a new module revision to change the art. Attach the character revision in Studio.
3. Use metres, Y up, +Z forward and +X character left. Position returns a fresh absolute bind-space Vector3. Add rigid pieces in joint-local space with `add(group,"head")`, or submit an identity-transform SkinnedMesh with `add(mesh)` in absolute bind space. Supply four skinIndex and skinWeight values per vertex using index(name), valid even for unused slots, nonnegative weights summing to one. The instance binds its own skeleton. For custom shaders implement Three's skinning and morph chunks. Optional geometry.joints overrides individual absolute bind pivots by joint name. geometry.head takes center [x,y,z] and radius for framing. geometry.chains takes up to 24 objects with unique name, kind hair or cloth, parent joint, and 2–9 absolute points. Weight segments by "name:0", "name:1", etc. The last point is the tail.
4. Name morph position attributes after the face channels below before constructing meshes. Their influences update automatically. Optionally return `{update({time,face}){...}}` for shader uniforms, eyes, viseme-driven mouth controls and other details. Assign absolute values every frame. Missing channels mean zero. Use the bound Stage or the character resource's create export to resolve geometry. Keep the native controller in charge of time, pose, IK and attachments.

```js
import * as T from "three";
export default function sculpt({add, document, quality}) {
  const shape = new T.IcosahedronGeometry(.11, quality === "low" ? 1 : 3);
  const mask = new T.Mesh(shape, new T.MeshStandardMaterial({color:document.skin.color}));
  mask.position.y = .09;
  add(mask, "head");
  return {update({face}) { mask.scale.y = 1 + .1 * (face.mouthOpen ?? 0); }};
}
```

## 2. Clip, pose and face vocabulary (exact names)
- **Joints:**
  - torso and head: hips, spine, chest, neck, head;
  - arms: left/right Shoulder, UpperArm, LowerArm, Hand (`leftUpperArm`…);
  - legs: left/right UpperLeg, LowerLeg, Foot.
  - Angles are Euler XYZ in degrees, relative to the bind pose, and clamped to joint limits. The character faces +Z and its left is +X.
  - Spine/chest +X bends forward. Upper arm or thigh −X swings forward. Knee +X. Elbow −X. Left arm +Z raises it sideways; the right arm uses −Z.
- **Procedural clips:**
  - locomotion: idle, walk (≈1.1 m/s root motion), run;
  - turns: turn-left, turn-right, turn-around;
  - gestures: wave, nod, shake-head, point, shrug, hand-on-chest (IK), think (IK), bow.
- **Clip data:**
  - `{ name, duration, loop, interpolation smooth|linear|step, tracks: { joint: [[t, x, y, z], …] }, root?: [[t, x, y, z]…], rootYaw?: [[t, deg]…], face?: { channel: [[t, v]…] } }`;
  - keys are sorted by time.
- **Masks:** full, upper, lower, head, arms, legs.
- **Face channels:**
  - eyes: blinkLeft, blinkRight, eyeWide, eyeSquint, eyeHappy;
  - brows: browUp, browDown, browInnerUp, browAngry;
  - mouth: smile, frown, mouthOpen, mouthWide, mouthRound, mouthPout;
  - other: blush, gazeX, gazeY.
  - Values run 0–1 (gaze −1–1).
- **Expressions:** neutral, happy, joy, sad, surprised, angry, thinking, shy, determined, plus the character's own.
- **Visemes:** aa, ih, ou, ee, oh, nn.

## 3. Directing a character without code (preferred for most scenes)
Attach the resource (`attach_resource`), then add a visual with `resourceRefId` set to that alias. Studio's "Add visual" does the same. The resource's default export is a stage component, and the visual's `properties` direct it:
```json
{
  "performance": {
    "origin": { "position": [0, 0, 0], "yaw": 0 },
    "base": "idle",
    "layers": [{ "clip": "walk", "start": 0, "end": 3, "fadeIn": 0.2, "fadeOut": 0.4 },
               { "clip": "wave", "start": 3.4, "mask": "upper", "fadeIn": 0.3 }],
    "expressions": [{ "time": 0, "expression": "neutral" }, { "time": 3.4, "expression": "happy", "blend": 0.4 }],
    "gaze": [{ "time": 0, "target": "forward" }, { "time": 3.4, "target": "camera", "blend": 0.3 }],
    "dialogue": [{ "start": 3.6, "duration": 2.2, "text": "Hello there!" }],
    "blink": { "seed": 3 }
  },
  "camera": [{ "time": 0, "shot": "wide", "angle": 15, "push": 0.15 }, { "time": 3.2, "shot": "medium", "angle": -10, "ease": 0.8 }],
  "lighting": "studio",
  "cast": [{ "position": [1, 0, 0], "yaw": -20, "parameters": { "hairColor": "#c9a36a" }, "performance": { "base": "idle" } }]
}
```
- **Layer fields:** clip, start, end?, speed, offset, weight, fadeIn, fadeOut, mask, additive, rootMotion (default true).
  - Root motion accumulates from the `origin` and persists after the layer ends.
- **Gaze targets:** "camera", "forward" or a world point [x, y, z]. Also available: `path` [{ time, position, yaw }].
- **Shots:**
  - sizes: wide, full, medium, close, extreme-close;
  - key fields: subject (cast index), angle (degrees around the subject), elevation, fov, offset [x, y] (frame fractions), ease (seconds; 0 = cut), push (slow push-in fraction).
- **Lighting presets:** studio, soft, sunset, night, dramatic. Optional `background` [top, bottom] colours; `ground: false` hides the floor.
- **Lip sync:**
  - With no `visemes`, mouth shapes are *estimated* by distributing the text over the line's duration. This is not phoneme-aligned. Say so if asked, and never call it phoneme lip sync.
  - For accurate sync, author `visemes: [{ time, viseme, weight? }]` (times relative to the line).
  - Kokoro narration has no phoneme timestamps. Align each line's `start`/`duration` with the measured narration timing.
- Everything is a pure function of scene time. Seeking and export reproduce each frame exactly, secondary motion included.

## 4. Scene-code API (`import … from "@wisnip/characters"`)
For custom staging, multiple characters with interaction, props or IK.

The resource import `import * as mirei from "<alias>"` gives `{ default: Stage, Stage, document, clips, create(options) }`. Resource parameters are applied when you pass them in `create({ parameters })`.

**Construction:** `createCharacter(document, { parameters?, quality?: "low"|"medium"|"high", clips?, seed? })` returns an instance. Add `instance.root` to your scene.

Instance methods (chainable unless noted):

| Group | Methods |
| --- | --- |
| Placement and timeline | `setTransform({ position?, rotation?: [x,y,z] degrees, scale? })` · `setPerformance(performance \| null)` (same schema as section 3) |
| Imperative animation, per frame (pending until the next `update`) | `sampleAnimation(clip, time, { weight?, mask?, additive?, rootMotion? })` (in place unless `rootMotion: true`) · `blendAnimations({clip, time}, {clip, time}, mix, mask?)` · `setPose(joints \| null, { weight?, additive?, mask? })` |
| Face | `setExpression(name \| channels \| null, weight?)` · `setFaceChannels(channels \| null)` · `setAutoBlink(enabled)` · `sampleDialogue(lines, time)` |
| Gaze | `setGaze(point \| "camera" \| null)` · `setCamera(camera)` (required for "camera" gaze) |
| IK and attachments | `reach("leftHand" \| "rightHand" \| "leftFoot" \| "rightFoot", point \| null, weight?)` (two-bone IK with joint limits) · `attach(object3D, pointName)` (returns a function that detaches the object) (points from `document.attachments`, e.g. rightHand, leftHand, head, back) |
| Rendering | `applyRenderPreset(name \| partial rendering)` · `setLighting({ direction?, key?, ambient?, rimColor?, rim? })` · `setDebug({ wireframe?, outlines? })` |
| Queries | `getBone(joint)` · `getJointWorldPosition(joint)` · `getHeadCenter()` · `framing(time)` → { base, head, yaw, height } (use it to frame cameras *before* `update`) · `headRadius` · `state` (last performance sample: dialogue text and viseme source) · `capabilities()` · `diagnostics()` |
| Lifecycle | `update(time)` once per frame, after posing the camera · `dispose()` (shared geometry is freed with its last instance) |

Other exports:
- `CharacterStage` (props: width, height, time, properties, quality, document, clips), `bindStage(document, clips)`, `frameShot`;
- `samplePerformance`, `performanceDuration`, `sampleClip`, `clipInfo`, `PROCEDURAL_CLIPS`;
- `EXPRESSIONS`, `FACE_CHANNELS`, `VISEMES`, `estimateVisemes`, `sampleDialogue`;
- `JOINTS`, `JOINT_LIMITS`, `blendPoses`, `clampPose`, `RENDER_PRESETS`, `createCharacterDocument`, `characterCapabilities`, `geometryCacheDiagnostics`.

Rules:
- Build the renderer and instances in a layout effect keyed on size and `quality?.level`, and dispose them in its cleanup.
- Each frame: pose cameras, call `update(time)`, then render.
- Do not use THREE.Clock, Date.now, requestAnimationFrame or accumulated deltas.

## 5. Quality, cost and limits (state these honestly)
- **Cost:**
  - About 18k triangles at high LOD, 11k medium, 6.6k low. Outline: about 10 draw calls per character, 59 bones, 15 spring chains.
  - Default procedural instances of the same shape and LOD share geometry. Programmable instances own separate assets. Measure each sculpt.
  - Preserve the High sculpt. Vary segment counts at lower levels, then check silhouettes, facial controls and joint seams. Batch opaque pieces only when they share material, bind space and compatible attributes. Keep animated and morphing parts independent. Compare repeated warm runs at fixed resolution in different LOD orders. Report draw calls, triangle counts, frame intervals and GPU timer distributions where available. Lower tessellation alone does not guarantee shorter frame times.
  - `quality.level` from the runtime selects the LOD automatically.
- **Default procedural faces** use shaders and simple hands. Programmable modules can supply textured faces, custom topology, hands and clothing. Independent finger joints are unavailable.
- **Raised arms:** very high arm raises (> ~110°) stretch the shoulder skinning. Keep waves around 90–105°.
- **No GLB rigs yet:** model-rigged characters (GLB with a bone map) are not supported. For a prepared GLB, use `@wisnip/models`: `instantiateModel(alias)` returns `{ root, bones, animations, mixer, getBone, setBoneRotation, resetPose }`. Drive it with `mixer.setTime(time)`.
- **Check your work:** render frames with `render_production_frames` and inspect the face, hands, hair and silhouette at each shot size before calling a character scene finished.

## 6. Animation principles
- Anticipation before big moves. A small dip before a hop is exactly what the `bright-greeting` resource does.
- Overlapping action: layer an upper-body gesture over a walk with a mask.
- Holds: idle breathing and blinks run automatically.
- Gesture on stressed words, and turn the gaze to the camera when addressing the viewer.
- Readable silhouettes: three-quarter angles for dialogue, profile for walking, and cut on action.

## 7. Continuity across productions
- Reference the same resource revision in every production. Restyle only through parameters (bound properties); never fork the document for a costume change.
- Record personality, palette and signature gestures in `document.notes`.
- Compare first frames across scenes in a contact sheet.
