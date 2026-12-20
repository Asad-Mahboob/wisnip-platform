import { useLayoutEffect, useRef, useSyncExternalStore } from "react";
import * as THREE from "three";
import type { AnimationClipData } from "../../character/clips";
import type { CharacterDocument } from "../../character/definition";
import type { FaceState } from "../../character/face";
import type { Euler, Pose } from "../../character/joints";
import type { Performance } from "../../character/performance";
import type { GeometryFactory } from "./programmable";
import { CharacterInstance, type CharacterLighting } from "./instance";

// CharacterStage: the default visual for character resources and a ready-made cinematic stage
// for productions. Everything it shows is a pure function of the production time it receives,
// so seeking, pausing and replay reproduce the same frame. It renders through the sandbox's
// governed WebGLRenderer, so adaptive quality applies.

export type ShotName = "wide" | "full" | "medium" | "close" | "extreme-close";
export type CameraKey = {
  time: number;
  shot: ShotName;
  /** Which cast member to frame (0 = the main character). */
  subject?: number;
  /** Degrees around the subject relative to its facing (0 = front, 90 = its left side). */
  angle?: number;
  /** Degrees of elevation. */
  elevation?: number;
  fov?: number;
  /** Framing offset in fractions of the frame (x right, y up). */
  offset?: [number, number];
  /** Seconds to ease from the previous shot (0 = cut). */
  ease?: number;
  /** Slow push-in over the shot, as a fraction of the distance. */
  push?: number;
};

export type LightingPreset = "studio" | "soft" | "sunset" | "night" | "dramatic";
type LightingSpec = { key: string; ambient: string; rimColor: string; rim: number; keyFrom: [number, number, number]; sky: [string, string]; ground: string };
const LIGHTING: Record<LightingPreset, LightingSpec> = {
  studio: { key: "#ffffff", ambient: "#000000", rimColor: "#fff4e6", rim: 0.55, keyFrom: [-0.55, 0.75, 0.6], sky: ["#dfe8f5", "#b6c6dc"], ground: "#9fb0c4" },
  soft: { key: "#fffaf2", ambient: "#101018", rimColor: "#ffffff", rim: 0.3, keyFrom: [-0.2, 0.5, 1], sky: ["#f4efe6", "#dcd2c4"], ground: "#c8bba9" },
  sunset: { key: "#ffd9b0", ambient: "#1d1030", rimColor: "#ffb070", rim: 1.25, keyFrom: [0.85, 0.35, -0.35], sky: ["#ffb98a", "#6d5a9c"], ground: "#5b4a6e" },
  night: { key: "#bccbff", ambient: "#0a1020", rimColor: "#7fd8ff", rim: 1.1, keyFrom: [-0.6, 0.6, 0.2], sky: ["#1b2547", "#0b1022"], ground: "#18203a" },
  dramatic: { key: "#ffffff", ambient: "#000000", rimColor: "#ffe2c0", rim: 1.4, keyFrom: [0.9, 0.5, 0.1], sky: ["#3a3f4f", "#15171f"], ground: "#262a35" },
};

export type CastMember = { performance?: Performance; position?: Euler; yaw?: number; scale?: number; parameters?: Record<string, unknown> };

export type StageProperties = {
  performance?: Performance;
  /** Additional instances of the same character, each with its own performance and restyling. */
  cast?: CastMember[];
  camera?: CameraKey[];
  lighting?: LightingPreset;
  background?: [string, string];
  ground?: boolean;
  /** Workspace inspection overrides (the resource workspace drives these). */
  inspect?: {
    yaw?: number; pitch?: number; distance?: number; target?: "full" | "upper" | "face"; orthographic?: boolean;
    grid?: boolean; skeleton?: boolean; wireframe?: boolean; outlines?: boolean;
    expression?: string | null; face?: FaceState | null; pose?: Pose["joints"] | null; preset?: string | null;
    gaze?: "camera" | Euler | null; lighting?: CharacterLighting | null;
    quality?: "low" | "medium" | "high";
    /** Changing this value resets the interactive orbit. */
    reset?: number;
  };
};

type StageProps = {
  width: number; height: number; time: number; properties?: Record<string, unknown>; parameters?: Record<string, unknown>;
  quality?: { level: string } | null;
};

const smooth = (x: number) => { const t = Math.max(0, Math.min(1, x)); return t * t * (3 - 2 * t); };
const SHOT_HEIGHT: Record<ShotName, number> = { wide: 3.2, full: 1.22, medium: 0.62, close: 0.36, "extreme-close": 0.2 };

/** Camera placement for a shot of `subject`; deterministic given the subject's pose. */
export function frameShot(subject: CharacterInstance, key: CameraKey, aspect: number, time: number) {
  const anchors = subject.framing(time);
  const height = anchors.height;
  const head = anchors.head;
  const base = anchors.base;
  const fov = key.fov ?? (key.shot === "close" || key.shot === "extreme-close" ? 24 : 30);
  const frame = SHOT_HEIGHT[key.shot] * (key.shot === "wide" || key.shot === "full" ? height : height / 1.6);
  const target = key.shot === "wide" || key.shot === "full" ? base.clone().setY(base.y + height * 0.5)
    : key.shot === "medium" ? head.clone().setY(head.y - frame * 0.32)
    : key.shot === "close" ? head.clone().setY(head.y - frame * 0.12) : head.clone();
  const vertical = (fov * Math.PI) / 180;
  const fit = Math.max(frame, (frame * 0.75) / Math.max(0.3, aspect));
  const distance = (fit / 2) / Math.tan(vertical / 2) * 1.05;
  const yaw = anchors.yaw + ((key.angle ?? 0) * Math.PI) / 180;
  const elevation = ((key.elevation ?? (key.shot === "wide" ? 8 : 3)) * Math.PI) / 180;
  const position = new THREE.Vector3(Math.sin(yaw) * Math.cos(elevation), Math.sin(elevation), Math.cos(yaw) * Math.cos(elevation))
    .multiplyScalar(distance).add(target);
  // Offset the subject within the frame (rule of thirds) by moving the look target.
  const right = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
  const [ox, oy] = key.offset ?? [0, 0];
  const lookAt = target.clone().addScaledVector(right, -ox * fit * aspect).add(new THREE.Vector3(0, -oy * fit, 0));
  return { position, lookAt, fov };
}

function resolveCamera(keys: CameraKey[], time: number, cast: CharacterInstance[], aspect: number) {
  const sorted = [...keys].sort((a, b) => a.time - b.time);
  let index = 0;
  while (index + 1 < sorted.length && sorted[index + 1].time <= time) index++;
  const key = sorted[index];
  const subject = cast[Math.min(cast.length - 1, Math.max(0, key.subject ?? 0))];
  const shot = frameShot(subject, key, aspect, time);
  const elapsed = Math.max(0, time - key.time);
  if (key.push) {
    const next = sorted[index + 1]?.time ?? key.time + 6;
    const progress = smooth(elapsed / Math.max(0.1, next - key.time));
    shot.position.lerp(shot.lookAt, key.push * progress);
  }
  const ease = key.ease ?? 0;
  if (ease > 0 && index > 0 && elapsed < ease) {
    const previous = sorted[index - 1];
    const from = frameShot(cast[Math.min(cast.length - 1, Math.max(0, previous.subject ?? 0))], previous, aspect, time);
    const mix = smooth(elapsed / ease);
    shot.position.copy(from.position.lerp(shot.position, mix));
    shot.lookAt.copy(from.lookAt.lerp(shot.lookAt, mix));
    shot.fov = from.fov + (shot.fov - from.fov) * mix;
  }
  return shot;
}

function gradientBackground(top: string, bottom: string) {
  const material = new THREE.ShaderMaterial({
    uniforms: { uTop: { value: new THREE.Color(top) }, uBottom: { value: new THREE.Color(bottom) } },
    vertexShader: "varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); gl_Position.z = gl_Position.w; }",
    fragmentShader: "uniform vec3 uTop; uniform vec3 uBottom; varying vec3 vDir; void main(){ gl_FragColor = vec4(mix(uBottom, uTop, smoothstep(-0.15, 0.6, vDir.y)), 1.0);\n#include <colorspace_fragment>\n}",
    side: THREE.BackSide, depthWrite: false,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(40, 24, 12), material);
  mesh.renderOrder = -10;
  mesh.frustumCulled = false;
  return mesh;
}

function contactShadow() {
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }",
    fragmentShader: "varying vec2 vUv; void main(){ float d = length(vUv - 0.5) * 2.0; gl_FragColor = vec4(0.05, 0.04, 0.08, 0.32 * (1.0 - smoothstep(0.2, 1.0, d))); }",
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 0.9).rotateX(-Math.PI / 2), material);
  mesh.position.y = 0.002;
  return mesh;
}

type World = {
  renderer: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.PerspectiveCamera; ortho: THREE.OrthographicCamera;
  cast: CharacterInstance[]; shadows: THREE.Mesh[]; background: THREE.Mesh; ground: THREE.Mesh; grid: THREE.GridHelper | null;
  lights?: { key: THREE.DirectionalLight; ambient: THREE.AmbientLight };
  skeleton: THREE.SkeletonHelper | null; orbit: { yaw: number; pitch: number; zoom: number; pan: THREE.Vector2 }; resetKey?: number;
};

function disposeObject(object: THREE.Object3D) {
  object.traverse((child) => {
    const mesh = child as THREE.Mesh;
    mesh.geometry?.dispose();
    const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(material)) material.forEach((item) => item.dispose()); else material?.dispose();
  });
}

type LiveInput = { inspect?: StageProperties["inspect"]; performance?: Performance | null; lighting?: LightingPreset };
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

/**
 * Workspace state sent by the host (`wisnip:resource-input`). Only plain records of the expected
 * shape are accepted; anything else is ignored, so a stale or foreign message cannot break a frame.
 */
export function readLiveInput(value: unknown = (globalThis as { wisnipResourceInput?: unknown }).wisnipResourceInput): LiveInput {
  if (!isRecord(value)) return {};
  const input: LiveInput = {};
  if (isRecord(value.inspect)) input.inspect = value.inspect as StageProperties["inspect"];
  if (value.performance === null || isRecord(value.performance)) input.performance = value.performance as Performance | null;
  if (typeof value.lighting === "string" && Object.hasOwn(LIGHTING, value.lighting)) input.lighting = value.lighting as LightingPreset;
  return input;
}

/** Binds a character document (and its clips) into a stage component: the default export of character resources. */
export function bindStage(document: CharacterDocument | unknown, clips: Record<string, AnimationClipData> = {}, geometry?: GeometryFactory) {
  function BoundCharacterStage(props: StageProps) {
    return <CharacterStage {...props} document={document} clips={clips} geometry={geometry} />;
  }
  return BoundCharacterStage;
}

function subscribeDetail(refresh: () => void) {
  window.addEventListener("wisnip:resource-input", refresh);
  return () => window.removeEventListener("wisnip:resource-input", refresh);
}
const noDetail = () => undefined;
const noSubscription = () => noDetail;
function inspectionDetail() {
  const value = readLiveInput().inspect?.quality;
  return value === "low" || value === "medium" || value === "high" ? value : undefined;
}

export function CharacterStage({ width, height, time, properties = {}, parameters, quality, document, clips, geometry }: StageProps & {
  document: CharacterDocument | unknown; geometry?: GeometryFactory; clips?: Record<string, AnimationClipData>;
}) {
  const host = useRef<HTMLDivElement>(null);
  const world = useRef<World | null>(null);
  const authored = properties as StageProperties;
  // Live workspace input refines the authored inspection state (only when the stage inspects).
  const live = authored.inspect ? readLiveInput() : {};
  const props: StageProperties = authored.inspect ? {
    ...authored,
    ...(live.lighting ? { lighting: live.lighting } : {}),
    ...("performance" in live ? { performance: live.performance ?? undefined } : {}),
    inspect: { ...authored.inspect, ...live.inspect },
  } : authored;
  const castKey = JSON.stringify((props.cast ?? []).map((member) => member.parameters ?? null));
  // An explicit workspace LOD wins; otherwise follow the runtime's adaptive quality level.
  const inspection = useRef<Pick<World, "orbit" | "resetKey"> | null>(null);
  const detail = useSyncExternalStore(authored.inspect ? subscribeDetail : noSubscription,
    authored.inspect ? inspectionDetail : noDetail, noDetail);
  const requested = detail ?? authored.inspect?.quality ?? quality?.level;
  const level = requested === "low" ? "low" : requested === "medium" ? "medium" : "high";
  const parameterKey = JSON.stringify(parameters ?? {});
  const interactive = !!props.inspect;

  useLayoutEffect(() => {
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.setSize(width, height);
    renderer.domElement.style.display = "block";
    host.current!.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(30, width / height, 0.03, 120);
    const ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 100);
    const lights = geometry ? { key: new THREE.DirectionalLight(0xffffff, 2), ambient: new THREE.AmbientLight(0xffffff, 1.5) } : undefined;
    if (lights) scene.add(lights.key, lights.ambient);
    const cast: CharacterInstance[] = [];
    try {
      for (const [seed, member] of [undefined, ...(props.cast ?? [])].entries()) {
        cast.push(new CharacterInstance(document, { parameters: { ...parameters, ...member?.parameters },
          quality: level, geometry, clips, seed }));
      }
    } catch (error) {
      for (const actor of cast) actor.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      throw error;
    }
    const shadows = cast.map(() => contactShadow());
    for (const [index, character] of cast.entries()) { scene.add(character.root, shadows[index]); character.setCamera(camera); }
    const background = gradientBackground("#dfe8f5", "#b6c6dc");
    const ground = new THREE.Mesh(new THREE.CircleGeometry(14, 64).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: "#9fb0c4" }));
    scene.add(background, ground);
    world.current = { renderer, lights, scene, camera, ortho, cast, shadows, background, ground, grid: null, skeleton: null,
      resetKey: inspection.current?.resetKey, orbit: inspection.current?.orbit ?? { yaw: 0, pitch: 0, zoom: 1, pan: new THREE.Vector2() } };

    // Workspace inspection: drag to orbit, shift-drag to pan, wheel to zoom. View-only state.
    let drag: { x: number; y: number; pan: boolean } | null = null;
    const redraw = () => window.dispatchEvent(new Event("wisnip-character-redraw"));
    const down = (event: PointerEvent) => { drag = { x: event.clientX, y: event.clientY, pan: event.shiftKey || event.button === 1 }; renderer.domElement.setPointerCapture(event.pointerId); };
    const move = (event: PointerEvent) => {
      const w = world.current;
      if (!drag || !w) return;
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      drag.x = event.clientX; drag.y = event.clientY;
      if (drag.pan) w.orbit.pan.add(new THREE.Vector2(-dx, dy).multiplyScalar(0.002 / w.orbit.zoom));
      else { w.orbit.yaw -= dx * 0.4; w.orbit.pitch = Math.max(-80, Math.min(80, w.orbit.pitch + dy * 0.3)); }
      redraw();
    };
    const up = () => { drag = null; };
    const wheel = (event: WheelEvent) => {
      const w = world.current;
      if (!w) return;
      event.preventDefault();
      w.orbit.zoom = Math.max(0.3, Math.min(8, w.orbit.zoom * Math.exp(-event.deltaY * 0.001)));
      redraw();
    };
    if (interactive) {
      renderer.domElement.style.touchAction = "none";
      renderer.domElement.addEventListener("pointerdown", down);
      renderer.domElement.addEventListener("pointermove", move);
      renderer.domElement.addEventListener("pointerup", up);
      renderer.domElement.addEventListener("wheel", wheel, { passive: false });
    }
    return () => {
      renderer.domElement.removeEventListener("pointerdown", down);
      renderer.domElement.removeEventListener("pointermove", move);
      renderer.domElement.removeEventListener("pointerup", up);
      renderer.domElement.removeEventListener("wheel", wheel);
      for (const character of cast) character.dispose();
      for (const object of [...shadows, background, ground]) disposeObject(object);
      const w = world.current;
      if (interactive && w) inspection.current = { orbit: w.orbit, resetKey: w.resetKey };
      if (w?.grid) disposeObject(w.grid);
      w?.skeleton?.dispose();
      scene.clear();
      renderer.dispose();
      renderer.domElement.remove();
      world.current = null;
    };
  }, [width, height, document, clips, geometry, castKey, level, parameterKey, interactive]);

  useLayoutEffect(() => {
    const w = world.current;
    if (!w) return;
    const draw = () => {
      const drawStart = performance.now();
      const current = readLiveInput();
      const props: StageProperties = authored.inspect ? {
        ...authored, ...(current.lighting ? { lighting: current.lighting } : {}),
        ...("performance" in current ? { performance: current.performance ?? undefined } : {}),
        inspect: { ...authored.inspect, ...current.inspect },
      } : authored;
      const inspect = props.inspect;
      const lighting = LIGHTING[props.lighting ?? "studio"] ?? LIGHTING.studio;
      const [top, bottom] = props.background ?? lighting.sky;
      const backgroundMaterial = w.background.material as THREE.ShaderMaterial;
      backgroundMaterial.uniforms.uTop.value.set(top);
      backgroundMaterial.uniforms.uBottom.value.set(bottom);
      (w.ground.material as THREE.MeshBasicMaterial).color.set(lighting.ground);
      w.ground.visible = props.ground !== false && !inspect?.grid;

      const cast = props.cast ?? [];
      for (const [index, character] of w.cast.entries()) {
        const member = index === 0 ? { performance: props.performance } : cast[index - 1];
        character.setPerformance(member?.performance ?? (inspect ? null : { base: "idle" }));
        if (index > 0) character.setTransform({ position: member.position ?? [index * 0.9, 0, 0], rotation: [0, member.yaw ?? 0, 0], scale: member.scale ?? 1 });
        if (index === 0 && inspect) {
          character.setExpression(inspect.expression ?? null);
          character.setFaceChannels(inspect.face ?? null);
          character.setPose(inspect.pose ?? null);
          character.setGaze(inspect.gaze ?? null);
          character.setDebug({ wireframe: !!inspect.wireframe, outlines: inspect.outlines !== false });
          if (inspect.preset) character.applyRenderPreset(inspect.preset as never);
        }
      }

      // Camera: authored shots, or the inspection orbit.
      const aspect = width / height;
      let cameraObject: THREE.Camera = w.camera;
      const main = w.cast[0];
      if (inspect) {
        if (inspect.reset !== undefined && inspect.reset !== w.resetKey) {
          w.resetKey = inspect.reset;
          w.orbit = { yaw: 0, pitch: 0, zoom: 1, pan: new THREE.Vector2() };
        }
        const target = inspect.target ?? "full";
        const head = main.framing(time).head;
        const center = target === "face" ? head : target === "upper" ? head.clone().setY(head.y - 0.22) : new THREE.Vector3(0, main.document.body.height * 0.5, 0);
        const span = target === "face" ? (main.document.geometry?.head ? main.headRadius * 3.2 : 0.32) : target === "upper" ? 0.75 : main.document.body.height * 1.2;
        const yaw = ((inspect.yaw ?? 0) + w.orbit.yaw) * Math.PI / 180;
        const pitch = ((inspect.pitch ?? 4) + w.orbit.pitch) * Math.PI / 180;
        const zoom = (inspect.distance ?? 1) * w.orbit.zoom;
        center.x += w.orbit.pan.x * span; center.y += w.orbit.pan.y * span;
        const distance = (span / 2) / Math.tan((15 * Math.PI) / 180) / zoom;
        const position = new THREE.Vector3(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)).multiplyScalar(distance).add(center);
        if (inspect.orthographic) {
          const half = span / 2 / zoom;
          Object.assign(w.ortho, { left: -half * aspect, right: half * aspect, top: half, bottom: -half });
          w.ortho.updateProjectionMatrix();
          w.ortho.position.copy(position);
          w.ortho.lookAt(center);
          cameraObject = w.ortho;
        } else {
          w.camera.fov = 30; w.camera.aspect = aspect; w.camera.updateProjectionMatrix();
          w.camera.position.copy(position);
          w.camera.lookAt(center);
        }
        if (inspect.grid && !w.grid) { w.grid = new THREE.GridHelper(4, 40, 0x556070, 0x8898aa); w.scene.add(w.grid); }
        if (w.grid) w.grid.visible = !!inspect.grid;
        if (inspect.skeleton && !w.skeleton) { w.skeleton = new THREE.SkeletonHelper(main.root); w.scene.add(w.skeleton); }
        if (w.skeleton) w.skeleton.visible = !!inspect.skeleton;
      } else {
        const keys = props.camera?.length ? props.camera : [{ time: 0, shot: "full" as const }];
        const shot = resolveCamera(keys, time, w.cast, aspect);
        w.camera.fov = shot.fov; w.camera.aspect = aspect; w.camera.updateProjectionMatrix();
        w.camera.position.copy(shot.position);
        w.camera.lookAt(shot.lookAt);
      }
      w.camera.updateMatrixWorld();
      // Shot-relative key light: the preset's key direction is expressed in camera space.
      const keyFrom = new THREE.Vector3(...lighting.keyFrom).normalize().applyQuaternion(cameraObject.quaternion);
      if (w.lights) {
        w.lights.key.position.copy(keyFrom);
        w.lights.key.color.set(lighting.key);
        w.lights.ambient.color.set(lighting.ambient);
      }
      for (const [index, character] of w.cast.entries()) {
        character.setLighting({ direction: keyFrom.toArray() as Euler, key: lighting.key, ambient: lighting.ambient, rimColor: lighting.rimColor, rim: lighting.rim });
        if (index === 0 && inspect?.lighting) character.setLighting(inspect.lighting);
        // One evaluation per frame, after the camera is placed (gaze-at-camera uses this frame's camera).
        character.update(time);
        const hips = character.getJointWorldPosition("hips");
        w.shadows[index].position.set(hips.x, character.root.position.y + 0.002, hips.z);
        w.shadows[index].scale.setScalar(character.root.scale.x);
      }
      const renderStart = performance.now();
      w.renderer.render(w.scene, cameraObject);
      if (inspect) {
        // Workspace diagnostics (measured in this sandbox), via the resource authoring channel.
        const info = w.renderer.info.render;
        window.parent.postMessage({ type: "wisnip:resource-authoring", action: "character-diagnostics",
          diagnostics: { ...main.diagnostics(), renderedTriangles: info.triangles, renderedCalls: info.calls,
            updateMs: Math.round((renderStart - drawStart) * 100) / 100, renderMs: Math.round((performance.now() - renderStart) * 100) / 100,
            programs: w.renderer.info.programs?.length ?? 0, geometries: w.renderer.info.memory.geometries },
          capabilities: main.capabilities(), dialogue: main.state?.dialogue ?? null, time }, "*");
      }
    };
    draw();
    if (!interactive) return;
    window.addEventListener("wisnip-character-redraw", draw);
    window.addEventListener("wisnip:resource-input", draw);
    return () => {
      window.removeEventListener("wisnip-character-redraw", draw);
      window.removeEventListener("wisnip:resource-input", draw);
    };
  });

  return <div ref={host} style={{ width, height, position: "relative", overflow: "hidden" }} />;
}
