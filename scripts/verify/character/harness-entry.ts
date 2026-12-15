// Development harness: renders the procedural character directly (outside the production runtime)
// for fast geometry and shading iteration. Production-path evidence uses render-productions.mjs.
import * as THREE from "three";
import { createCharacter } from "../../../app/runtime/character/instance";
import { createCharacterDocument } from "../../../app/character/definition";

declare global { interface Window { renderShot(options: Shot): Promise<string>; documentOverride?: unknown } }
type Shot = { width: number; height: number; yaw: number; target: "full" | "face" | "upper"; time: number; expression?: string;
  performance?: unknown; document?: unknown; wireframe?: boolean; outlines?: boolean; gaze?: [number, number, number] | "camera"; preset?: string; faceChannels?: Record<string, number> };

const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(1);
document.body.appendChild(renderer.domElement);

window.renderShot = async (shot: Shot) => {
  renderer.setSize(shot.width, shot.height);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color("#cfd9e6");
  const character = createCharacter(shot.document ?? createCharacterDocument());
  scene.add(character.root);
  const camera = new THREE.PerspectiveCamera(shot.target === "face" ? 18 : 28, shot.width / shot.height, 0.05, 50);
  character.setCamera(camera);
  if (shot.performance) character.setPerformance(shot.performance as never);
  if (shot.expression) character.setExpression(shot.expression);
  if (shot.faceChannels) character.setFaceChannels(shot.faceChannels as never);
  if (shot.gaze) character.setGaze(shot.gaze);
  if (shot.preset) character.applyRenderPreset(shot.preset as never);
  if (shot.wireframe) character.setDebug({ wireframe: true, outlines: false });
  if (shot.outlines === false) character.setDebug({ outlines: false });
  character.update(shot.time);
  const head = character.getHeadCenter();
  const target = shot.target === "face" ? head : shot.target === "upper" ? head.clone().setY(head.y - 0.22) : new THREE.Vector3(0, 0.82, 0);
  const distance = shot.target === "face" ? 0.95 : shot.target === "upper" ? 1.6 : 4.1;
  const a = shot.yaw * Math.PI / 180;
  camera.position.set(target.x + Math.sin(a) * distance, target.y + (shot.target === "full" ? 0.15 : 0.02), target.z + Math.cos(a) * distance);
  camera.lookAt(target);
  character.update(shot.time);
  const ground = new THREE.Mesh(new THREE.CircleGeometry(1.2, 48).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: "#aab8c8" }));
  scene.add(ground);
  renderer.render(scene, camera);
  const url = renderer.domElement.toDataURL("image/png");
  const diagnostics = character.diagnostics();
  character.dispose();
  (window as unknown as { lastDiagnostics: unknown }).lastDiagnostics = diagnostics;
  return url;
};
(window as unknown as { harnessReady: boolean }).harnessReady = true;
