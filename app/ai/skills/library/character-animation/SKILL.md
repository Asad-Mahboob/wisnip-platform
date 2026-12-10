---
name: character-animation
description: "Constructing, rigging and animating characters in Wisnip: procedural characters from primitives and curves with hierarchical joints, prepared GLB models via @wisnip/models (bones, poses, animation clips driven deterministically by time), expressive animation principles, lip and gesture timing with narration, and keeping characters consistent across scenes and episodes as reusable resources. Use when a production needs a character, mascot, creature, guide or anthropomorphic element."
compatibility: three 0.187 in the Wisnip sandbox; @wisnip/models for prepared GLB resources
metadata:
  version: "1.0.0"
  stages: "creative,resources,program,correct"
  triggers: "character,mascot,creature,rig,bone,skeleton,pose,walk,gesture,face,expression,anime,guide,narrator character,model,glb"
  depends: "threejs-runtime,cinematic-storytelling"
---

# Characters: construction, rigging and animation

## Two routes
1. **Prepared model resource (GLB).** Attach a `model` resource to the production; in code `import { instantiateModel, hasModel } from "@wisnip/models"` and call `instantiateModel(alias)` once at construction. It returns `{ root, nodes, bones, animations, mixer, getBone(name), setBoneRotation(name, x, y, z), resetPose() }`. Add `root` to your scene. Drive clips deterministically: at construction `mixer.clipAction(animations[0]).play()`, then per frame `mixer.setTime(time)` (never `mixer.update(delta)` accumulated across frames), or set bone rotations from `time`. Check `hasModel(alias)` and render a graceful placeholder if the model is not prepared.
2. **Procedural character (code resource).** Build a hierarchy of `Group` joints (hips → spine → chest → neck → head; shoulders → upper arm → forearm → hand; thighs → shins → feet). Parts are capsules, spheres, lathe and tube geometry; faces are `CanvasTexture` decals or simple meshes for eyes/brows/mouth. Animate joint rotations as pure functions of `time`.

## Make it reusable
Package a character as a `character` code resource exporting `create(THREE, options)` → `{ object, pose(name, weight), update(time, controls), dispose() }` and a default export. Scenes import it by alias so every scene and episode shares the same proportions, palette and silhouette. Record its continuity notes (colours, proportions, personality, signature gestures) in the resource description.

## Animation principles
Squash and stretch on contact, anticipation before major moves, follow-through on hair/cloth/tails (lagged secondary rotation), overlapping action between joints, arcs rather than straight lines, ease in/out, holds with subtle breathing (≈ 0.25 Hz chest scale ±1.5 %) and blinks (every 3–5 s, 4–6 frames). Staging: a readable silhouette against the background.

## Style
Cel shading: `MeshToonMaterial` with a 3–4 step gradient map, inverted-hull outlines (back faces, `MeshBasicMaterial`, scale 1.02–1.04), rim light for separation. Anime-inspired expression: large readable eyes, simplified mouth shapes, impact and speed-line effects in 2D overlays. Original designs only.

## Sync with narration
Gesture on stressed words; mouth openness can follow an envelope derived from the narration's timing (no audio analysis is available at render time — derive from word timings or cue boundaries).

## Consistency checks
Render the character at the first frame of each scene it appears in and compare silhouettes, colours and scale side by side (contact sheet).
