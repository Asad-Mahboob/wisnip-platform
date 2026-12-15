// Generates the reference character, its reusable animation resource and the two demonstration
// productions under content/characters. Run: node scripts/verify/character/make-content.mjs
import { writeFileSync } from "node:fs";

const ids = {
  character: "6f1c2a8e-5b7d-4e19-9c3a-2d8f4b6a1e01", characterRevision: "6f1c2a8e-5b7d-4e19-9c3a-2d8f4b6a1e02",
  animation: "8a4e6c1b-3f2d-4a7b-8e5c-9d1f2a3b4c01", animationRevision: "8a4e6c1b-3f2d-4a7b-8e5c-9d1f2a3b4c02",
  demo: "3c9e1f5a-7b2d-4c8e-a1f3-5d7b9e2c4a01", portability: "4d2f6a8c-1e3b-4f5d-9a7c-2b4e6f8a1c01",
};
const createdAt = "2026-12-15T00:00:00.000Z";

const animation = {
  format: "wisnip-resource", version: 1, id: ids.animation, revisionId: ids.animationRevision,
  name: "Bright greeting (hop and wave)", description: "A small anticipatory dip, a hop onto the toes and a two-handed wave. Authored keyframes; reusable by any humanoid Wisnip character.",
  kind: "animation", target: "visual",
  source: { type: "data", data: { format: "wisnip-animation", version: 1, clip: {
    name: "bright-greeting", duration: 2.2, loop: false, interpolation: "smooth",
    tracks: {
      spine: [[0, 0, 0, 0], [0.25, 8, 0, 0], [0.55, -4, 0, 0], [1.6, -2, 0, 0], [2.2, 0, 0, 0]],
      chest: [[0, 0, 0, 0], [0.25, 6, 0, 0], [0.55, -6, 0, 0], [1.6, -3, 0, 0], [2.2, 0, 0, 0]],
      head: [[0, 0, 0, 0], [0.25, 6, 0, 0], [0.6, -6, 0, 6], [1.2, -4, 0, -5], [1.8, -2, 0, 4], [2.2, 0, 0, 0]],
      leftUpperArm: [[0, -4, 0, 2], [0.3, 8, 0, 10], [0.6, -35, 0, 95], [1.0, -35, 0, 105], [1.4, -35, 0, 95], [1.8, -35, 0, 102], [2.2, -4, 0, 2]],
      leftLowerArm: [[0, -14, 0, 0], [0.6, -75, 0, 0], [1.8, -75, 0, 0], [2.2, -14, 0, 0]],
      leftHand: [[0, 0, 0, 0], [0.8, 0, 0, -25], [1.0, 0, 0, 20], [1.2, 0, 0, -25], [1.4, 0, 0, 20], [1.6, 0, 0, -20], [2.2, 0, 0, 0]],
      rightUpperArm: [[0, -4, 0, -2], [0.3, 8, 0, -10], [0.6, -35, 0, -95], [1.0, -35, 0, -105], [1.4, -35, 0, -95], [1.8, -35, 0, -102], [2.2, -4, 0, -2]],
      rightLowerArm: [[0, -14, 0, 0], [0.6, -75, 0, 0], [1.8, -75, 0, 0], [2.2, -14, 0, 0]],
      rightHand: [[0, 0, 0, 0], [0.8, 0, 0, 25], [1.0, 0, 0, -20], [1.2, 0, 0, 25], [1.4, 0, 0, -20], [1.6, 0, 0, 20], [2.2, 0, 0, 0]],
      leftUpperLeg: [[0, 0, 0, 0], [0.25, -16, 0, 0], [0.55, 4, 0, 0], [0.8, 0, 0, 0]],
      rightUpperLeg: [[0, 0, 0, 0], [0.25, -16, 0, 0], [0.55, 4, 0, 0], [0.8, 0, 0, 0]],
      leftLowerLeg: [[0, 2, 0, 0], [0.25, 32, 0, 0], [0.55, 0, 0, 0], [0.8, 2, 0, 0]],
      rightLowerLeg: [[0, 2, 0, 0], [0.25, 32, 0, 0], [0.55, 0, 0, 0], [0.8, 2, 0, 0]],
      leftFoot: [[0, 0, 0, 0], [0.25, -14, 0, 0], [0.5, 22, 0, 0], [0.8, 0, 0, 0]],
      rightFoot: [[0, 0, 0, 0], [0.25, -14, 0, 0], [0.5, 22, 0, 0], [0.8, 0, 0, 0]],
    },
    root: [[0, 0, 0, 0], [0.25, 0, -0.05, 0], [0.5, 0, 0.05, 0], [0.75, 0, 0, 0], [2.2, 0, 0, 0]],
    face: { smile: [[0, 0], [0.5, 1], [2.2, 0.8]], eyeHappy: [[0, 0], [0.45, 0], [0.6, 1], [1.4, 1], [1.6, 0]], browUp: [[0, 0], [0.5, 0.6], [2.2, 0.3]] },
  } } },
  parameters: [], dependencies: [], tags: ["character", "gesture", "greeting", "keyframed"],
  metadata: { category: "animations", provenance: "Authored in Wisnip as keyframe data (this repository)." }, createdAt,
};

const character = {
  format: "wisnip-resource", version: 1, id: ids.character, revisionId: ids.characterRevision,
  name: "Mirei Hoshikawa", kind: "character", target: "visual",
  description: "Original reference character for Wisnip's programmable anime pipeline: a curious, warm science-club student who guides viewers through questions. Fully procedural (no external meshes or textures).",
  source: { type: "data", data: {
    format: "wisnip-character", version: 1,
    notes: "Continuity: long indigo hair with a crimson ribbon at the back left, side locks framing the face, split fringe. Warm amber eyes. White blouse-jacket with a crimson bow, navy pleated skirt, charcoal tights, cocoa ankle shoes. Personality: curious, encouraging, a little shy when complimented. Signature gestures: two-handed greeting wave, hand to chin when thinking.",
    body: { height: 1.58, headScale: 1.06, shoulders: 0.96, hips: 1.0, waist: 0.95, chest: 0.95, limbs: 0.95, legLength: 1.04, armLength: 1.0 },
    skin: { color: "#fde6d8", shadow: "#eab0a2" },
    face: { shape: "soft", eyeSize: 1.08, eyeSpacing: 0.98, eyeHeight: -0.1, eyeTilt: 0.1, iris: "#e39a3b", irisDark: "#6b2e14", pupil: 0.45,
      highlight: 1, lash: "#2b1a22", brow: "#3a2b45", browThickness: 0.9, mouthSize: 1, blush: "#ff8f8f" },
    hair: { style: "long", bangs: "split", color: "#2f2a52", shadow: "#1b1736", highlight: "#8c84cc", length: 1.05, volume: 1.05 },
    outfit: {
      top: { style: "jacket", color: "#f6f4ef", shadow: "#bdb6cc", accent: "#c8324a" },
      bottom: { style: "skirt", color: "#283a66", shadow: "#18223f" },
      legs: { color: "#2c2832", shadow: "#18151c" },
      shoes: { color: "#6a4232", shadow: "#3b231a" },
      accessories: [{ type: "ribbon", color: "#c8324a" }, { type: "hairclip", color: "#f2c14e" }],
    },
    rendering: { preset: "soft", bands: 2, softness: 0.08, shadowStrength: 0.7, rim: 0.55, rimColor: "#fff3e6", outline: 0.0035, outlineColor: "#2a1f2b", hairShine: 0.75, lightDirection: [-0.45, 0.8, 0.6] },
    secondary: { enabled: true, hairStiffness: 0.5, clothStiffness: 0.62, damping: 0.45, gravity: 1, wind: [0, 0, 0] },
    expressions: {
      curious: { browUp: 0.45, browInnerUp: 0.25, eyeWide: 0.3, smile: 0.25, gazeY: 0.1 },
      proud: { smile: 0.7, eyeSquint: 0.35, browDown: 0.1, blush: 0.2 },
    },
    mouthShapes: {},
    clips: {
      "look-around": { name: "look-around", duration: 3, loop: false, interpolation: "smooth", tracks: {
        head: [[0, 0, 0, 0], [0.6, 2, 35, 3], [1.4, 2, 35, 3], [2.1, -4, -30, -2], [2.7, -4, -30, -2], [3, 0, 0, 0]],
        chest: [[0, 0, 0, 0], [0.6, 0, 10, 0], [1.4, 0, 10, 0], [2.1, 0, -8, 0], [3, 0, 0, 0]] } },
    },
    attachments: {
      rightHand: { joint: "rightHand", offset: [0, -0.08, 0.02], rotation: [0, 0, 0] },
      leftHand: { joint: "leftHand", offset: [0, -0.08, 0.02], rotation: [0, 0, 0] },
      head: { joint: "head", offset: [0, 0.22, 0], rotation: [0, 0, 0] },
      back: { joint: "chest", offset: [0, 0.05, -0.12], rotation: [0, 0, 0] },
    },
    rig: { source: "procedural" },
    bindings: { hairColor: "hair.color", hairHighlight: "hair.highlight", eyeColor: "face.iris", jacketColor: "outfit.top.color", skirtColor: "outfit.bottom.color", accentColor: "outfit.top.accent" },
  } },
  parameters: [
    { name: "hairColor", label: "Hair colour", description: "Base hair colour.", type: "color", defaultValue: "#2f2a52", required: false, constraints: {} },
    { name: "hairHighlight", label: "Hair highlight", description: "Angel-ring highlight colour.", type: "color", defaultValue: "#8c84cc", required: false, constraints: {} },
    { name: "eyeColor", label: "Eye colour", description: "Iris colour.", type: "color", defaultValue: "#e39a3b", required: false, constraints: {} },
    { name: "jacketColor", label: "Jacket colour", description: "Outer top colour.", type: "color", defaultValue: "#f6f4ef", required: false, constraints: {} },
    { name: "skirtColor", label: "Skirt colour", description: "Skirt colour.", type: "color", defaultValue: "#283a66", required: false, constraints: {} },
    { name: "accentColor", label: "Accent colour", description: "Bow and ribbon colour.", type: "color", defaultValue: "#c8324a", required: false, constraints: {} },
  ],
  dependencies: [{ resourceId: ids.animation, revisionId: ids.animationRevision, alias: "greeting" }],
  tags: ["character", "anime", "reference", "procedural", "guide"],
  metadata: { category: "characters", provenance: "All geometry, shading and animation generated procedurally by Wisnip code in this repository (app/runtime/character). No external meshes, textures or motion data." },
  createdAt,
};

const ref = { id: "mirei", resourceId: ids.character, revisionId: ids.characterRevision, parameters: {} };
const scene = (id, name, seconds, properties) => ({ id, name, durationInFrames: Math.round(seconds * 30),
  visuals: [{ id: id + "-character", name: "Mirei", enabled: true, startFrame: 0, durationInFrames: Math.round(seconds * 30), resourceRefId: "mirei", properties, children: [] }],
  audio: [], subtitles: [], properties: {} });
const lines = {
  hello: { start: 1.6, duration: 2.6, text: "Oh! Hello there, I didn't see you come in." },
  question: { start: 0.9, duration: 3.3, text: "Have you ever wondered why the sky turns orange at sunset?" },
  answer: { start: 5.9, duration: 2.1, text: "Let's find out together!" },
};
const subtitle = (sceneId, line, fps = 30) => ({ id: sceneId + "-" + line.start, text: line.text, startFrame: Math.round(line.start * fps), durationInFrames: Math.round(line.duration * fps) });

const demo = {
  format: "wisnip-production", version: 1, id: ids.demo, title: "Mirei: Hello, Sunset (character demonstration)",
  description: "A 24-second programmable cinematic with Wisnip's reference anime character: a full-body walk-in and turn, a medium greeting, dialogue, and a sunset close-up with a change of expression. Everything is production JSON driving the character resource; no prerecorded video.",
  settings: { width: 1280, height: 720, fps: 30, mode: "timeline" },
  resources: [ref],
  scenes: [
    scene("arrival", "Arrival", 7, {
      lighting: "studio",
      performance: {
        origin: { position: [0.9, 0, -3.2], yaw: -18 },
        layers: [
          { clip: "walk", start: 0, end: 3.5, fadeIn: 0.2, fadeOut: 0.45 },
          { clip: "turn-left", start: 3.9, fadeIn: 0.2, fadeOut: 0.25 },
          { clip: "look-around", start: 4.6, mask: "upper", fadeIn: 0.3, fadeOut: 0.4 },
        ],
        expressions: [{ time: 0, expression: "neutral" }, { time: 4.6, expression: "curious", blend: 0.5 }],
        gaze: [{ time: 0, target: "forward" }],
        blink: { seed: 3 },
      },
      camera: [{ time: 0, shot: "wide", angle: 14, elevation: 6, push: 0.18 }, { time: 3.6, shot: "full", angle: 70, ease: 1.2 }],
    }),
    scene("greeting", "Greeting", 7, {
      lighting: "soft",
      performance: {
        origin: { position: [0, 0, 0], yaw: 0 },
        layers: [{ clip: "bright-greeting", start: 0.2, fadeIn: 0.15, fadeOut: 0.4 }, { clip: "hand-on-chest", start: 4.4, fadeIn: 0.4 }],
        expressions: [{ time: 0, expression: "surprised", blend: 0.2 }, { time: 0.6, expression: "happy", blend: 0.4 }, { time: 4.4, expression: "proud", blend: 0.6 }],
        gaze: [{ time: 0, target: "camera", blend: 0.3 }],
        dialogue: [lines.hello],
        blink: { seed: 5 },
      },
      camera: [{ time: 0, shot: "full", angle: -12, elevation: 4 }, { time: 2.4, shot: "medium", angle: -12, offset: [-0.12, 0], ease: 0.8, push: 0.12 }],
    }),
    scene("sunset", "Sunset question", 10, {
      lighting: "sunset",
      performance: {
        origin: { position: [0, 0, 0], yaw: 20 },
        layers: [{ clip: "think", start: 0.3, end: 4.6, fadeIn: 0.6, fadeOut: 0.6 }, { clip: "nod", start: 5.3 }],
        expressions: [{ time: 0, expression: "curious" }, { time: 2.2, expression: "thinking", blend: 0.6 }, { time: 4.8, expression: "surprised", blend: 0.25 }, { time: 5.8, expression: "joy", blend: 0.5 }],
        gaze: [{ time: 0, target: "camera" }, { time: 2.2, target: [1.5, 2.6, 1.2], blend: 0.6 }, { time: 4.8, target: "camera", blend: 0.3 }],
        dialogue: [lines.question, lines.answer],
        blink: { seed: 9 },
      },
      camera: [{ time: 0, shot: "close", angle: 18, offset: [0.1, 0] }, { time: 4.8, shot: "close", angle: 6, offset: [0, 0.04], ease: 0.9, push: 0.1 }],
    }),
  ],
  properties: { demonstration: "resource-character-workspace" },
};
demo.scenes[1].subtitles = [{ id: "greeting-dialogue-en", language: "en", label: "English", cues: [subtitle("greeting", lines.hello)], style: {} }];
demo.scenes[2].subtitles = [{ id: "sunset-dialogue-en", language: "en", label: "English", cues: [subtitle("sunset", lines.question), subtitle("sunset", lines.answer)], style: {} }];

// Second production: the same character revision through the programmable API in authored scene code.
const portability = {
  format: "wisnip-production", version: 1, id: ids.portability, title: "Mirei: two instances (resource portability test)",
  description: "Reuses the same Mirei character revision in authored scene code: two independent instances (one restyled through resource parameters) with different animation blends, expressions, gaze, IK reach, an attached prop and different render presets.",
  settings: { width: 1280, height: 720, fps: 30, mode: "timeline" },
  resources: [ref, { id: "mireiAlt", resourceId: ids.character, revisionId: ids.characterRevision, parameters: { hairColor: "#c9a36a", hairHighlight: "#fff0c2", eyeColor: "#3c8fd6", jacketColor: "#2f3a4f", skirtColor: "#7b2e3d" } }],
  scenes: [{
    id: "duet", name: "Two instances", durationInFrames: 240, visuals: [], audio: [], subtitles: [], properties: {},
    code: { language: "jsx", source: `import { useLayoutEffect, useRef } from "react";
import * as THREE from "three";
import { createCharacter, estimateVisemes } from "@wisnip/characters";
import * as mirei from "@wisnip/resource/mirei";
import * as variant from "@wisnip/resource/mireiAlt";

// Two instances of one character revision, controlled imperatively from production time.
export default function Duet({ width, height, time, quality, parameters }) {
  const host = useRef(null);
  const world = useRef(null);
  useLayoutEffect(() => {
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setSize(width, height);
    host.current.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#e8edf6");
    const camera = new THREE.PerspectiveCamera(30, width / height, 0.05, 50);
    camera.position.set(0, 1.25, 4.1);
    camera.lookAt(0, 0.95, 0);
    const a = mirei.create({ quality });
    // The variant reference carries restyling parameters; pass them through.
    const b = createCharacter(variant.document, { quality, clips: variant.clips, parameters: { hairColor: "#c9a36a", hairHighlight: "#fff0c2", eyeColor: "#3c8fd6", jacketColor: "#2f3a4f", skirtColor: "#7b2e3d" }, seed: 7 });
    a.setTransform({ position: [-0.55, 0, 0], rotation: [0, 18, 0] }).setCamera(camera);
    b.setTransform({ position: [0.6, 0, 0.1], rotation: [0, -22, 0] }).setCamera(camera).applyRenderPreset("crisp");
    const orb = new THREE.Mesh(new THREE.IcosahedronGeometry(0.06, 2), new THREE.MeshBasicMaterial({ color: "#ffd36b" }));
    const detach = b.attach(orb, "rightHand");
    const ground = new THREE.Mesh(new THREE.CircleGeometry(3, 48).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: "#c6cfdd" }));
    scene.add(a.root, b.root, ground);
    world.current = { renderer, scene, camera, a, b, orb };
    return () => { detach(); orb.geometry.dispose(); orb.material.dispose(); ground.geometry.dispose(); ground.material.dispose();
      a.dispose(); b.dispose(); renderer.dispose(); renderer.domElement.remove(); world.current = null; };
  }, [width, height, quality?.level]);
  useLayoutEffect(() => {
    const w = world.current;
    if (!w) return;
    const line = { start: 2, duration: 3, text: "Same character, two independent instances." };
    // Instance A: idle crossfading into the reusable greeting resource clip, happy, looking at B.
    const mix = Math.min(1, Math.max(0, (time - 1) / 0.6));
    w.a.blendAnimations({ clip: "idle", time }, { clip: "bright-greeting", time: Math.max(0, time - 1) }, time < 3.2 ? mix : Math.max(0, 1 - (time - 3.2) / 0.6));
    w.a.setExpression(time < 1 ? "neutral" : "happy").setGaze(w.b.getHeadCenter());
    w.a.sampleDialogue([line], time);
    // Instance B: walk in place on the lower body, holding the orb up with two-bone IK, looking at the camera.
    w.b.sampleAnimation("idle", time).sampleAnimation("walk", time, { mask: "lower", weight: 0.5 });
    w.b.setExpression(time > 4 ? "surprised" : "curious").setGaze("camera");
    const reach = new THREE.Vector3(0.95, 1.25 + 0.05 * Math.sin(time * 2), 0.45);
    w.b.reach("rightHand", reach, Math.min(1, time / 1.2));
    w.a.update(time);
    w.b.update(time);
    w.renderer.render(w.scene, w.camera);
  });
  return <div ref={host} style={{ width, height }} />;
}
` },
  }],
  properties: { demonstration: "resource-character-workspace" },
};

const write = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + "\n");
write("content/characters/mirei-hoshikawa.resource.json", character);
write("content/characters/bright-greeting.animation.resource.json", animation);
write("content/characters/demos/mirei-hello-sunset.production.json", demo);
write("content/characters/demos/mirei-two-instances.production.json", portability);
console.log("written");
