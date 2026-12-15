// Browser benchmark body for scripts/bench/character-render.mjs. Measures the character runtime
// in a real WebGL context: creation, first frame (includes shader compile), steady frames and disposal.
import * as THREE from "three";
import { createCharacter, type CharacterInstance } from "../../app/runtime/character/instance";
import { createCharacterDocument } from "../../app/character/definition";

type Options = { document?: unknown; instances: number; quality: "high" | "medium" | "low"; frames: number; width: number; height: number };
declare global { interface Window { runBench(options: Options): Promise<unknown>; benchReady: boolean } }

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(1);
document.body.appendChild(renderer.domElement);
const gl = renderer.getContext();
const pixel = new Uint8Array(4);
/** Waits for the GPU (here SwiftShader, on the CPU) to finish the frame so timings include it. */
const finish = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);

function stats(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  return { median: +at(0.5).toFixed(2), p95: +at(0.95).toFixed(2), max: +sorted[sorted.length - 1].toFixed(2) };
}

window.runBench = async (options) => {
  renderer.setSize(options.width, options.height);
  const before = { geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures, programs: renderer.info.programs?.length ?? 0 };
  const scene = new THREE.Scene();
  scene.background = new THREE.Color("#cfd9e6");
  const camera = new THREE.PerspectiveCamera(30, options.width / options.height, 0.05, 50);
  camera.position.set(0, 1.1, 5.5);
  camera.lookAt(0, 0.85, 0);

  const createStarted = performance.now();
  const characters: CharacterInstance[] = [];
  for (let i = 0; i < options.instances; i++) {
    const character = createCharacter(options.document ?? createCharacterDocument(), { quality: options.quality });
    character.root.position.x = (i - (options.instances - 1) / 2) * 0.8;
    character.setCamera(camera);
    character.setPerformance({ base: i % 2 ? "walk" : "idle", gaze: [{ time: 0, target: "camera" }] } as never);
    scene.add(character.root);
    characters.push(character);
  }
  const createMs = performance.now() - createStarted;

  const firstStarted = performance.now();
  for (const character of characters) character.update(0);
  renderer.render(scene, camera);
  finish();
  const firstFrameMs = performance.now() - firstStarted;

  // Wall time includes blocking readback. Missed budgets are a proxy for dropped frames.
  const update: number[] = [];
  const render: number[] = [];
  const frame: number[] = [];
  for (let i = 1; i <= options.frames; i++) {
    const time = i / 30;
    const a = performance.now();
    for (const character of characters) character.update(time);
    const b = performance.now();
    renderer.render(scene, camera);
    finish();
    const c = performance.now();
    update.push(b - a);
    render.push(c - b);
    frame.push(c - a);
  }
  const triangles = renderer.info.render.triangles;
  const calls = renderer.info.render.calls;
  const loaded = { geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures, programs: renderer.info.programs?.length ?? 0 };

  const disposeStarted = performance.now();
  for (const character of characters) { scene.remove(character.root); character.dispose(); }
  renderer.renderLists.dispose();
  const disposeMs = performance.now() - disposeStarted;
  const after = { geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures, programs: renderer.info.programs?.length ?? 0 };

  return {
    createMs: +createMs.toFixed(1), firstFrameMs: +firstFrameMs.toFixed(1), disposeMs: +disposeMs.toFixed(1),
    update: stats(update), render: stats(render), frame: stats(frame),
    firstVisualMs: +(createMs + firstFrameMs).toFixed(1),
    advancingMs: +(createMs + firstFrameMs + frame[0]).toFixed(1),
    over33ms: frame.filter((ms) => ms > 1000 / 30).length,
    frames: frame.length,
    fps: +(1000 * frame.length / frame.reduce((a, b) => a + b, 0)).toFixed(1), triangles, calls, memory: { before, loaded, after },
  };
};
window.benchReady = true;
