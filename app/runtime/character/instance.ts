import * as THREE from "three";
import { sampleClip, type AnimationClipData, type ClipSample, type Reach } from "../../character/clips";
import { characterCapabilities, RENDER_PRESETS, resolveCharacterDocument, type CharacterCapabilities, type CharacterDocument, type RenderPresetName } from "../../character/definition";
import { applyMouth, blinkAt, DEFAULT_MOUTH_SHAPES, EXPRESSIONS, mixFace, overlayFace, type FaceState, type Viseme } from "../../character/face";
import { blendPoses, clampPose, JOINTS, maskJoints, type Euler, type Joint, type JointMask, type Pose } from "../../character/joints";
import { samplePerformance, type GazeTarget, type Performance, type PerformanceSample } from "../../character/performance";
import { sampleDialogue, type DialogueLine } from "../../character/visemes";
import { solveTwoBone } from "./ik";
import { createLighting, faceMaterial, hairMaterial, outlineMaterial, toonMaterial, updateLighting, type FaceUniforms, type LightingUniforms } from "./materials";
import { buildGeometry, nativeRig, type GeometryFactory } from "./programmable";
import { REGIONS, type Region, type RigDefinition } from "./procedural";
import { SecondaryMotion, WINDOW_STEPS } from "./secondary";
import { acquireGeometry, releaseGeometry, type SharedGeometry } from "./shared-geometry";

export type CharacterQuality = "low" | "medium" | "high";
export type CharacterOptions = {
  geometry?: GeometryFactory;
  /** Resource parameter values applied through the document's `bindings`. */
  parameters?: Record<string, unknown>;
  /** Level of detail, or a Wisnip quality profile (`context.quality`). Defaults to "high". */
  quality?: CharacterQuality | { level: string } | null;
  /** Reusable clips from `animation` resources, by name. */
  clips?: Record<string, AnimationClipData>;
  /** Deterministic variation seed (blink timing). */
  seed?: number;
};

export type Vector3Like = THREE.Vector3 | Euler;
const toVector = (value: Vector3Like, out = new THREE.Vector3()) => Array.isArray(value) ? out.fromArray(value) : out.copy(value);
const DEG = Math.PI / 180;

function lodFor(quality: CharacterOptions["quality"]): CharacterQuality {
  const level = typeof quality === "string" ? quality : quality?.level;
  if (level === "low") return "low";
  if (level === "medium") return "medium";
  return "high";
}

const OUTLINE_WIDTH: Record<Region, number> = { face: 0.75, skin: 0.5, hair: 1, top: 1, bottom: 1, legs: 0.9, shoes: 1, accent: 0.6, accessory: 0.8 };
const LIGHTING_KEYS = ["direction", "key", "ambient", "rimColor", "rim"] as const;

export type CharacterLighting = { direction?: Euler; key?: string; ambient?: string; rimColor?: string; rim?: number };

/**
 * One character instance. Every instance owns its skeleton, pose, expression, materials and
 * animation state; instances of the same character share geometry buffers and shader programs.
 *
 * Time comes only from `update(time)`: the character has no clock of its own.
 */
export class CharacterInstance {
  /** Add this to a scene. Author transforms (setTransform) apply here. */
  readonly root = new THREE.Group();
  readonly document: CharacterDocument;
  readonly quality: CharacterQuality;
  /** Performance placement (root motion) is applied to this inner group. */
  private readonly body = new THREE.Group();
  private readonly bones = new Map<string, THREE.Bone>();
  private readonly bindPositions = new Map<string, THREE.Vector3>();
  private readonly skeleton: THREE.Skeleton;
  private readonly rig: RigDefinition;
  private readonly geometry?: SharedGeometry;
  private readonly custom?: ReturnType<typeof buildGeometry>;
  private readonly meshes = new Map<Region, THREE.SkinnedMesh>();
  private readonly outline?: THREE.SkinnedMesh;
  private readonly materials: THREE.ShaderMaterial[] = [];
  private readonly lighting: LightingUniforms;
  private readonly face: FaceUniforms;
  private readonly secondary: SecondaryMotion;
  private readonly clips: Record<string, AnimationClipData>;
  private readonly seed: number;
  private performance: Performance | null = null;
  private manualPose: { pose: Pose; weight: number; additive: boolean; mask: JointMask } | null = null;
  private pendingLayers: { sample: ClipSample; weight: number; mask: JointMask; additive: boolean }[] = [];
  private expression: FaceState = {};
  private expressionSet = false;
  private faceOverride: FaceState | null = null;
  private pendingVisemes: Partial<Record<Viseme, number>> | null = null;
  private gazeTarget: GazeTarget | THREE.Vector3 | null = null;
  private camera: THREE.Camera | null = null;
  private manualReach: Partial<Record<"leftHand" | "rightHand" | "leftFoot" | "rightFoot", { target: THREE.Vector3; weight: number }>> = {};
  private attachments = new Set<THREE.Object3D>();
  private autoBlink = true;
  private disposed = false;
  private lastSample: PerformanceSample | null = null;
  private sampleCache: { performance: Performance; time: number; sample: PerformanceSample } | null = null;
  private lastUpdateMs = 0;
  private renderSettings: CharacterDocument["rendering"];

  constructor(input: CharacterDocument | unknown, options: CharacterOptions = {}) {
    this.document = resolveCharacterDocument(input, options.parameters ?? {});
    if (this.document.rig.source !== "procedural")
      throw new Error("This character uses an imported model rig; create it with createModelCharacter().");
    this.quality = lodFor(options.quality);
    this.clips = { ...this.document.clips, ...(options.clips ?? {}) };
    this.seed = options.seed ?? 0;
    this.renderSettings = { ...this.document.rendering };
    if (this.document.geometry && typeof options.geometry !== "function")
      throw new Error("Missing geometry module. Use the character resource's create or Stage export.");
    if (!this.document.geometry) this.geometry = acquireGeometry(this.document, this.quality);
    const rig = this.rig = this.geometry?.rig ?? nativeRig(this.document);

    // Skeleton (bind frames aligned with the character axes, identity rest rotations).
    const boneList: THREE.Bone[] = [];
    for (const definition of rig.bones) {
      const bone = new THREE.Bone();
      bone.name = definition.name;
      this.bones.set(definition.name, bone);
      this.bindPositions.set(definition.name, new THREE.Vector3(...definition.position));
      boneList.push(bone);
    }
    for (const definition of rig.bones) {
      const bone = this.bones.get(definition.name)!;
      const parentPosition = definition.parent ? this.bindPositions.get(definition.parent)! : new THREE.Vector3();
      bone.position.copy(this.bindPositions.get(definition.name)!).sub(parentPosition);
      (definition.parent ? this.bones.get(definition.parent)! : this.body).add(bone);
    }
    this.root.add(this.body);
    this.root.name = "Character";
    this.root.updateMatrixWorld(true);
    this.skeleton = new THREE.Skeleton(boneList);

    // Materials (per instance, so instances can differ in colour, expression and render preset).
    const d = this.document;
    this.lighting = createLighting({ ...d.rendering });
    this.face = {
      uHead: { value: new THREE.Vector4(...rig.head.center, rig.head.radius) },
      uEyes: { value: new THREE.Vector4() }, uEyes2: { value: new THREE.Vector4(0, 0, 0, d.face.highlight) },
      uBrows: { value: new THREE.Vector4() }, uMouth: { value: new THREE.Vector4() },
      uMouth2: { value: new THREE.Vector4(0, 0, 0, d.face.mouthSize) },
      uShape: { value: new THREE.Vector4(d.face.eyeSize, d.face.eyeSpacing, d.face.eyeHeight, d.face.eyeTilt) },
      uShape2: { value: new THREE.Vector4(d.face.pupil, d.face.browThickness, 0, 0) },
      uIris: { value: new THREE.Color(d.face.iris) }, uIrisDark: { value: new THREE.Color(d.face.irisDark) },
      uLash: { value: new THREE.Color(d.face.lash) }, uBrow: { value: new THREE.Color(d.face.brow) },
      uBlush: { value: new THREE.Color(d.face.blush) },
      uColor: { value: new THREE.Color(d.skin.color) }, uShadow: { value: new THREE.Color(d.skin.shadow) },
      uHairShadow: { value: new THREE.Color(d.hair.shadow) },
    };
    this.secondary = new SecondaryMotion(rig.chains, this.bones, this.bindPositions);
    if (!this.geometry) {
      try {
        this.custom = buildGeometry(options.geometry!, d, options.parameters ?? {}, this.quality, rig, this.skeleton, this.body);
      } catch (error) { this.dispose(); throw error; }
      return;
    }
    const colors: Record<Region, [string, string]> = {
      face: [d.skin.color, d.skin.shadow], skin: [d.skin.color, d.skin.shadow], hair: [d.hair.color, d.hair.shadow],
      top: [d.outfit.top.color, d.outfit.top.shadow], bottom: [d.outfit.bottom.color, d.outfit.bottom.shadow],
      legs: [d.outfit.legs.color, d.outfit.legs.shadow], shoes: [d.outfit.shoes.color, d.outfit.shoes.shadow],
      accent: [d.outfit.top.accent, d.outfit.top.shadow],
      accessory: [d.outfit.accessories[0]?.color ?? d.outfit.top.accent, d.outfit.top.shadow],
    };
    for (const [region, geometry] of this.geometry.regions) {
      const [base, shade] = colors[region];
      const material = region === "face" ? faceMaterial(this.lighting, this.face)
        : region === "hair" ? hairMaterial(base, shade, d.hair.highlight, d.rendering.hairShine, this.lighting)
        : toonMaterial(base, shade, this.lighting, region === "bottom" || region === "accessory" || region === "accent" ? THREE.DoubleSide : THREE.FrontSide);
      material.name = `character-${region}`;
      this.materials.push(material);
      const mesh = new THREE.SkinnedMesh(geometry, material);
      mesh.name = region;
      mesh.frustumCulled = false;
      mesh.bind(this.skeleton, new THREE.Matrix4());
      this.meshes.set(region, mesh);
      this.body.add(mesh);
    }
    const outlineColor = new THREE.Color(d.rendering.outlineColor);
    const tints = REGIONS.map((region) => new THREE.Color(colors[region][1]).multiplyScalar(0.42).lerp(outlineColor, 0.55));
    const outline = outlineMaterial(d.rendering.outline, tints, REGIONS.map((region) => OUTLINE_WIDTH[region]));
    outline.name = "character-outline";
    this.materials.push(outline);
    this.outline = new THREE.SkinnedMesh(this.geometry.outline, outline);
    this.outline.name = "outline";
    this.outline.frustumCulled = false;
    this.outline.bind(this.skeleton, new THREE.Matrix4());
    this.outline.visible = d.rendering.outline > 0;
    this.body.add(this.outline);
  }

  private assertAvailable() {
    if (this.disposed) throw new Error("Character instance has been disposed.");
  }

  // ---- Author controls ---------------------------------------------------------------------

  setTransform(transform: { position?: Euler; rotation?: Euler; scale?: number | Euler }) {
    this.assertAvailable();
    if (transform.position) this.root.position.fromArray(transform.position);
    if (transform.rotation) this.root.rotation.set(transform.rotation[0] * DEG, transform.rotation[1] * DEG, transform.rotation[2] * DEG);
    if (transform.scale !== undefined) typeof transform.scale === "number" ? this.root.scale.setScalar(transform.scale) : this.root.scale.fromArray(transform.scale);
    return this;
  }

  /** Follow a performance (clip layers, expressions, gaze, dialogue) sampled at each update's time. */
  setPerformance(performance: Performance | null) {
    this.assertAvailable();
    if (performance === this.performance) return this;
    if (performance) samplePerformance(performance, 0, this.sampleOptions());
    this.performance = performance;
    this.secondary.reset();
    return this;
  }

  /** Persistent procedural pose layer (degrees, bind-relative) composed over the animation. */
  setPose(joints: Pose["joints"] | null, options: { weight?: number; additive?: boolean; mask?: JointMask; root?: Euler } = {}) {
    this.assertAvailable();
    this.manualPose = joints ? { pose: { joints, root: options.root }, weight: options.weight ?? 1, additive: options.additive ?? false, mask: options.mask ?? "full" } : null;
    return this;
  }

  /**
   * Composes a clip sampled at `time` into the next update only (call every frame, e.g. for blends).
   * Clips play in place by default (vertical bob kept); `rootMotion: true` also applies the clip's
   * horizontal travel and turning relative to the character's transform.
   */
  sampleAnimation(clip: string | AnimationClipData, time: number, options: { weight?: number; mask?: JointMask; additive?: boolean; rootMotion?: boolean } = {}) {
    this.assertAvailable();
    const sample = sampleClip(clip, time, this.clips);
    if (!options.rootMotion) {
      if (sample.root) sample.root = [0, sample.root[1], 0];
      delete sample.rootYaw;
    }
    this.pendingLayers.push({ sample, weight: options.weight ?? 1, mask: options.mask ?? "full", additive: options.additive ?? false });
    return this;
  }

  /** Crossfade helper: samples `from` and `to` and blends by `mix` (0 → from, 1 → to). */
  blendAnimations(from: { clip: string | AnimationClipData; time: number }, to: { clip: string | AnimationClipData; time: number }, mix: number, mask: JointMask = "full") {
    this.sampleAnimation(from.clip, from.time, { mask });
    this.sampleAnimation(to.clip, to.time, { weight: mix, mask });
    return this;
  }

  /** A named expression (built-in or the document's), or explicit channel weights. Persistent. */
  setExpression(expression: string | FaceState | null, weight = 1) {
    this.assertAvailable();
    if (expression === null) { this.expression = {}; this.expressionSet = false; return this; }
    this.expressionSet = true;
    const state = typeof expression === "string" ? this.document.expressions[expression] ?? EXPRESSIONS[expression] : expression;
    if (!state) throw new Error(`Unknown expression "${expression}". Known: ${this.capabilities().expressions.join(", ")}.`);
    this.expression = mixFace({}, state, weight);
    return this;
  }

  /** Overrides individual facial channels after everything else (for direct control and inspection). */
  setFaceChannels(channels: FaceState | null) { this.faceOverride = channels; return this; }

  setAutoBlink(enabled: boolean) { this.autoBlink = enabled; return this; }

  /** Look at a world-space point, the camera, or straight ahead (null). Head, neck and eyes share the motion within joint limits. */
  setGaze(target: Vector3Like | "camera" | null) {
    this.assertAvailable();
    this.gazeTarget = target === null ? null : target === "camera" ? "camera" : toVector(target);
    return this;
  }

  /** The camera used for "camera" gaze targets. */
  setCamera(camera: THREE.Camera | null) { this.camera = camera; return this; }

  /** Two-bone IK: place a hand or foot at a world-space point (null releases it). */
  reach(end: "leftHand" | "rightHand" | "leftFoot" | "rightFoot", target: Vector3Like | null, weight = 1) {
    this.assertAvailable();
    if (target === null) delete this.manualReach[end];
    else this.manualReach[end] = { target: toVector(target), weight };
    return this;
  }

  /** Mouth shapes from dialogue lines at `time` for the next update; returns the sampled visemes and their source. */
  sampleDialogue(lines: DialogueLine[], time: number) {
    const sampled = sampleDialogue(lines, time);
    this.pendingVisemes = sampled.visemes;
    return sampled;
  }

  /** Attach an object to an attachment point (document `attachments`) or a joint. Returns a detach function. */
  attach(object: THREE.Object3D, point: string) {
    this.assertAvailable();
    const definition = this.document.attachments[point];
    const joint = definition?.joint ?? point;
    const bone = this.bones.get(joint);
    if (!bone) throw new Error(`Unknown attachment point "${point}". Known: ${Object.keys(this.document.attachments).join(", ")}.`);
    const anchor = new THREE.Group();
    anchor.name = `attachment:${point}`;
    const scale = this.document.body.height / 1.6;
    if (definition) {
      anchor.position.fromArray(definition.offset).multiplyScalar(scale);
      anchor.rotation.set(definition.rotation[0] * DEG, definition.rotation[1] * DEG, definition.rotation[2] * DEG);
    }
    anchor.add(object);
    bone.add(anchor);
    this.attachments.add(anchor);
    return () => { anchor.removeFromParent(); anchor.remove(object); this.attachments.delete(anchor); };
  }

  applyRenderPreset(preset: RenderPresetName | Partial<CharacterDocument["rendering"]>) {
    this.assertAvailable();
    const values = typeof preset === "string" ? { preset, ...RENDER_PRESETS[preset] } : preset;
    if (typeof preset === "string" && !RENDER_PRESETS[preset]) throw new Error(`Unknown render preset "${preset}".`);
    this.renderSettings = { ...this.renderSettings, ...values };
    updateLighting(this.lighting, this.renderSettings);
    if (!this.outline) return this;
    const outline = this.outline.material as THREE.ShaderMaterial;
    outline.uniforms.uWidth.value = this.renderSettings.outline;
    this.outline.visible = this.renderSettings.outline > 0;
    const hair = this.meshes.get("hair")?.material as THREE.ShaderMaterial | undefined;
    if (hair) hair.uniforms.uShine.value = this.renderSettings.hairShine;
    return this;
  }

  /** Art-directed shot lighting: key direction (character space), key/ambient tints and rim. */
  setLighting(lighting: CharacterLighting) {
    for (const key of Object.keys(lighting)) if (!(LIGHTING_KEYS as readonly string[]).includes(key)) throw new Error(`Unknown lighting field "${key}".`);
    if (lighting.direction) this.lighting.uLightDir.value.fromArray(lighting.direction).normalize();
    if (lighting.key) this.lighting.uKey.value.set(lighting.key);
    if (lighting.ambient) this.lighting.uAmbient.value.set(lighting.ambient);
    if (lighting.rimColor) this.lighting.uRimColor.value.set(lighting.rimColor);
    if (lighting.rim !== undefined) this.lighting.uRim.value = lighting.rim;
    return this;
  }

  setDebug(options: { wireframe?: boolean; outlines?: boolean }) {
    if (options.wireframe !== undefined) for (const material of this.materials) material.wireframe = options.wireframe;
    if (options.wireframe !== undefined && this.custom) for (const material of this.custom.materials)
      if ("wireframe" in material) material.wireframe = options.wireframe;
    if (this.outline && options.outlines !== undefined) this.outline.visible = options.outlines && this.renderSettings.outline > 0;
    return this;
  }

  // ---- Inspection ----------------------------------------------------------------------------

  getBone(joint: Joint | string): THREE.Bone {
    const bone = this.bones.get(joint);
    if (!bone) throw new Error(`Unknown bone "${joint}".`);
    return bone;
  }

  getJointWorldPosition(joint: Joint, out = new THREE.Vector3()) { return this.getBone(joint).getWorldPosition(out); }

  /** World-space centre of the head (for camera framing). */
  getHeadCenter(out = new THREE.Vector3()) {
    const head = this.getBone("head");
    return out.fromArray(this.rig.head.center).sub(this.bindPositions.get("head")!).applyMatrix4(head.matrixWorld);
  }

  private sampleAt(time: number): PerformanceSample {
    const cache = this.sampleCache;
    if (cache && cache.performance === this.performance && cache.time === time) return cache.sample;
    const sample = samplePerformance(this.performance!, time, this.sampleOptions());
    this.sampleCache = { performance: this.performance!, time, sample };
    return sample;
  }

  /**
   * World-space framing anchors at `time` from the performance placement and the rest pose,
   * without posing the skeleton. Cameras frame from these before `update`, so gaze at the camera
   * sees this frame's camera (deterministic when seeking) and shots don't jitter with head bob.
   */
  framing(time: number) {
    let position: Euler = [this.body.position.x, this.body.position.y, this.body.position.z];
    let yaw = this.body.rotation.y / DEG;
    if (this.performance) { const sample = this.sampleAt(time); position = sample.position; yaw = sample.yaw; }
    this.root.updateWorldMatrix(true, false);
    const local = new THREE.Matrix4().compose(new THREE.Vector3(...position), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw * DEG), new THREE.Vector3(1, 1, 1));
    const world = this.root.matrixWorld.clone().multiply(local);
    const facing = new THREE.Vector3(0, 0, 1).transformDirection(world);
    return {
      base: new THREE.Vector3().applyMatrix4(world),
      head: new THREE.Vector3(...this.rig.head.center).applyMatrix4(world),
      yaw: Math.atan2(facing.x, facing.z),
      height: this.document.body.height * this.root.scale.y,
    };
  }

  get headRadius() { return this.rig.head.radius * this.root.scale.x; }

  /** The most recent performance sample (dialogue text, viseme source, placement). */
  get state() { return this.lastSample; }

  capabilities(): CharacterCapabilities {
    const capabilities = characterCapabilities(this.document);
    capabilities.clips = [...new Set([...capabilities.clips, ...Object.keys(this.clips)])];
    return capabilities;
  }

  diagnostics() {
    const geometry = this.custom ?? this.geometry!;
    const references = this.geometry?.references ?? 1;
    let drawCalls = this.custom?.drawCalls ?? 0;
    for (const mesh of this.meshes.values()) if (mesh.visible) drawCalls++;
    if (this.outline?.visible) drawCalls++;
    return {
      quality: this.quality, triangles: geometry.triangles, vertices: geometry.vertices,
      outlineTriangles: this.outline?.visible ? geometry.triangles : 0,
      drawCalls, bones: this.skeleton.bones.length, materials: this.custom?.materials.size ?? this.materials.length, textures: this.custom?.textures ?? 0,
      springChains: this.secondary.count, geometryShared: references > 1, sharedReferences: references,
      geometryBuildMs: Math.round(geometry.buildMs * 10) / 10, lastUpdateMs: Math.round(this.lastUpdateMs * 100) / 100,
      secondaryMode: this.performance ? "windowed" : "stateful", windowSteps: WINDOW_STEPS,
    };
  }

  // ---- Frame composition -------------------------------------------------------------------

  private sampleOptions() {
    const shapes = { ...DEFAULT_MOUTH_SHAPES, ...this.document.mouthShapes };
    return { clips: this.clips, expressions: this.document.expressions, mouthShapes: shapes };
  }

  /** Applies a pose to the joints and the placement to the body. Spring-chain bones go to rest. */
  private applyPose(pose: Pose, position: Euler, yaw: number) {
    const joints = autoClavicle(pose.joints);
    for (const joint of JOINTS) {
      const bone = this.bones.get(joint)!;
      const rotation = joints[joint];
      if (rotation) bone.rotation.set(rotation[0] * DEG, rotation[1] * DEG, rotation[2] * DEG, "XYZ");
      else bone.quaternion.identity();
    }
    const hips = this.bones.get("hips")!;
    hips.position.copy(this.bindPositions.get("hips")!);
    if (pose.root) hips.position.add(new THREE.Vector3(...pose.root));
    this.body.position.fromArray(position);
    this.body.rotation.set(0, yaw * DEG, 0);
    this.secondary.rest();
    this.root.updateMatrixWorld(true);
  }

  private compose(time: number): { pose: Pose; face: FaceState; position: Euler; yaw: number; reach?: Reach; gaze: PerformanceSample["gaze"] } {
    let pose: Pose = { joints: {} };
    let face: FaceState = {};
    let position: Euler = [0, 0, 0], yaw = 0;
    let reach: Reach | undefined;
    let gaze: PerformanceSample["gaze"] = null;
    if (this.performance) {
      const sample = this.sampleAt(time);
      this.lastSample = sample;
      pose = sample.pose; face = sample.face; position = sample.position; yaw = sample.yaw; reach = sample.reach; gaze = sample.gaze;
    }
    for (const layer of this.pendingLayers) {
      pose = blendPoses(pose, layer.sample, layer.weight, maskJoints(layer.mask), layer.additive);
      if (layer.sample.face) face = overlayFace(face, layer.sample.face, layer.weight);
      if (layer.sample.reach) reach = { ...reach, ...layer.sample.reach };
    }
    if (this.manualPose) pose = blendPoses(pose, this.manualPose.pose, this.manualPose.weight, maskJoints(this.manualPose.mask), this.manualPose.additive);
    return { pose: clampPose(pose) as Pose & { root?: Euler }, face, position, yaw, reach, gaze };
  }

  private resolveGaze(target: GazeTarget | THREE.Vector3, out: THREE.Vector3): THREE.Vector3 | null {
    if (target === "forward") return null;
    if (target === "camera") return this.camera ? this.camera.getWorldPosition(out) : null;
    return target instanceof THREE.Vector3 ? out.copy(target) : out.fromArray(target);
  }

  /** Head/neck yaw-pitch toward the gaze point and the residual eye direction. */
  private gaze(pose: Pose, sample: PerformanceSample["gaze"]): { pose: Pose; eyes: [number, number] } {
    const head = this.getHeadCenter(new THREE.Vector3());
    const look = (target: GazeTarget | THREE.Vector3 | null): [number, number] | null => {
      if (target === null) return null;
      const point = this.resolveGaze(target, new THREE.Vector3());
      if (!point) return null;
      const local = this.body.worldToLocal(point.clone()).sub(this.body.worldToLocal(head.clone()));
      const yaw = Math.atan2(local.x, local.z) / DEG;
      const pitch = Math.atan2(-local.y, Math.hypot(local.x, local.z)) / DEG;
      return [Math.max(-120, Math.min(120, yaw)), Math.max(-60, Math.min(60, pitch))];
    };
    let angles: [number, number] | null = null;
    let weight = 1;
    if (this.gazeTarget !== null) angles = look(this.gazeTarget);
    else if (sample) {
      const from = look(sample.from) ?? [0, 0];
      const to = look(sample.to) ?? [0, 0];
      angles = [from[0] + (to[0] - from[0]) * sample.mix, from[1] + (to[1] - from[1]) * sample.mix];
      weight = sample.to === "forward" && sample.mix >= 1 ? 0 : 1;
    }
    if (!angles || weight === 0) return { pose, eyes: [0, 0] };
    // Subtract what the body already turned, then share between neck, head and eyes.
    const turned = ["spine", "chest", "neck", "head"].reduce((sum, joint) => sum + (pose.joints[joint as Joint]?.[1] ?? 0), 0);
    const yaw = angles[0] - turned;
    const headYaw = Math.max(-55, Math.min(55, yaw * 0.7));
    const headPitch = Math.max(-28, Math.min(28, angles[1] * 0.65));
    const look2 = blendPoses(pose, { joints: { neck: [headPitch * 0.35, headYaw * 0.4, 0], head: [headPitch * 0.65, headYaw * 0.6, 0] } }, weight, undefined, true);
    const eyes: [number, number] = [Math.max(-1, Math.min(1, (yaw - headYaw) / 28)), Math.max(-1, Math.min(1, -(angles[1] - headPitch) / 22))];
    return { pose: clampPose(look2), eyes };
  }

  private applyReach(reach: Reach | undefined) {
    const scale = this.document.body.height / 1.6;
    const solve = (end: "leftHand" | "rightHand" | "leftFoot" | "rightFoot", target: THREE.Vector3, weight: number) => {
      const side = end.startsWith("left") ? "left" : "right";
      const arm = end.endsWith("Hand");
      const upper = this.bones.get(side + (arm ? "UpperArm" : "UpperLeg"))!, lower = this.bones.get(side + (arm ? "LowerArm" : "LowerLeg"))!;
      const tip = this.bones.get(end)!;
      const middle = lower.getWorldPosition(new THREE.Vector3());
      const pole = this.body.localToWorld(this.body.worldToLocal(middle).add(arm
        ? new THREE.Vector3((side === "left" ? 0.25 : -0.25) * scale, -0.1 * scale, -0.35 * scale)
        : new THREE.Vector3(0, 0, 0.5 * scale)));
      solveTwoBone(upper, lower, tip, target, pole, weight);
    };
    for (const [hand, target] of Object.entries(reach ?? {}) as [keyof Reach, NonNullable<Reach[keyof Reach]>][]) {
      if (!target || target.weight <= 0) continue;
      const anchor = this.bones.get(target.joint)!;
      solve(hand, anchor.localToWorld(new THREE.Vector3(...target.offset).multiplyScalar(scale)), target.weight);
    }
    for (const [end, value] of Object.entries(this.manualReach) as [keyof CharacterInstance["manualReach"], { target: THREE.Vector3; weight: number }][])
      solve(end, value.target, value.weight);
  }

  private applyFace(state: FaceState, eyes: [number, number], time: number) {
    let face = { ...state };
    // A manual expression replaces the performance's expression (its mouth shapes still apply).
    if (this.expressionSet) {
      const speaking = this.performance && this.lastSample?.dialogue;
      const mouth = { mouthOpen: face.mouthOpen, mouthWide: face.mouthWide, mouthRound: face.mouthRound, mouthPout: face.mouthPout };
      face = mixFace(face, this.expression, 1);
      if (speaking) face = overlayFace(face, Object.fromEntries(Object.entries(mouth).filter(([, value]) => value !== undefined)), 1);
    }
    if (this.pendingVisemes) face = applyMouth(face, this.pendingVisemes, this.sampleOptions().mouthShapes);
    if (this.autoBlink && !this.performance) {
      const blink = blinkAt(time, this.seed);
      face.blinkLeft = Math.max(face.blinkLeft ?? 0, blink);
      face.blinkRight = Math.max(face.blinkRight ?? 0, blink);
    }
    if (this.faceOverride) face = { ...face, ...this.faceOverride };
    const v = (key: keyof FaceState) => face[key] ?? 0;
    this.face.uEyes.value.set(v("blinkLeft"), v("blinkRight"), v("eyeWide"), v("eyeSquint"));
    this.face.uEyes2.value.set(v("eyeHappy"), Math.max(-1, Math.min(1, v("gazeX") + eyes[0])), Math.max(-1, Math.min(1, v("gazeY") + eyes[1])), this.document.face.highlight);
    this.face.uBrows.value.set(v("browUp"), v("browDown"), v("browInnerUp"), v("browAngry"));
    this.face.uMouth.value.set(v("mouthOpen"), v("mouthWide"), v("mouthRound"), v("mouthPout"));
    this.face.uMouth2.value.set(v("smile"), v("frown"), v("blush"), this.document.face.mouthSize);
    return face;
  }

  /** Poses the character for `time` (seconds on the production clock). Deterministic for a given time and controls. */
  update(time: number) {
    this.assertAvailable();
    if (!Number.isFinite(time)) throw new Error("Invalid character time.");
    const started = performance.now();
    const settings = this.document.secondary;
    const composed = this.compose(time);
    if (settings.enabled && this.performance && this.secondary.count) {
      // Windowed: re-pose the past window from the pure performance (without IK or gaze).
      const performance = this.performance;
      const options = this.sampleOptions();
      this.secondary.updateWindowed(time, settings, (t) => {
        if (t === time) { this.applyPose(composed.pose, composed.position, composed.yaw); return; }
        const sample = samplePerformance(performance, t, options);
        this.applyPose(sample.pose, sample.position, sample.yaw);
      });
    }
    // Gaze must start from the requested frame, even without a spring simulation.
    if ((this.gazeTarget || composed.gaze) && !(settings.enabled && this.performance && this.secondary.count))
      this.applyPose(composed.pose, composed.position, composed.yaw);
    const gazed = this.gaze(composed.pose, composed.gaze);
    const chainRotations = this.secondary.count ? this.saveChainRotations() : null;
    this.applyPose(gazed.pose, composed.position, composed.yaw);
    if (chainRotations && settings.enabled && this.performance) this.restoreChainRotations(chainRotations);
    this.applyReach(composed.reach);
    if (settings.enabled && !this.performance && this.secondary.count) this.secondary.updateStateful(time, settings);
    this.root.updateMatrixWorld(true);
    const face = this.applyFace(composed.face, gazed.eyes, time);
    if (this.custom) {
      this.custom.update(time, { ...face, gazeX: this.face.uEyes2.value.y, gazeY: this.face.uEyes2.value.z });
      this.root.updateMatrixWorld(true);
    }
    this.pendingLayers = [];
    this.pendingVisemes = null;
    this.lastUpdateMs = performance.now() - started;
    return this;
  }

  private saveChainRotations() {
    const saved = new Map<THREE.Bone, THREE.Quaternion>();
    for (const chain of this.rig.chains) for (const name of chain.bones) { const bone = this.bones.get(name)!; saved.set(bone, bone.quaternion.clone()); }
    return saved;
  }

  private restoreChainRotations(saved: Map<THREE.Bone, THREE.Quaternion>) {
    for (const [bone, quaternion] of saved) bone.quaternion.copy(quaternion);
    this.root.updateMatrixWorld(true);
  }

  /** Releases GPU resources owned by this instance; shared geometry is freed with its last user. */
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.root.removeFromParent();
    for (const anchor of this.attachments) anchor.removeFromParent();
    this.attachments.clear();
    for (const material of this.materials) material.dispose();
    this.skeleton.dispose();
    this.custom?.dispose();
    if (this.geometry) releaseGeometry(this.geometry);
    this.root.clear();
    this.meshes.clear();
    this.bones.clear();
  }
}

/**
 * Automatic clavicle: past 45° of sideways raise, part of the extra raise is carried by the shoulder
 * joint, as a real shoulder girdle does. This keeps the armpit from folding when arms go overhead.
 * Pure function of the pose, so it is deterministic and applies to every clip and performance.
 */
export function autoClavicle(joints: Pose["joints"]): Pose["joints"] {
  let result = joints;
  for (const [side, sign] of [["left", 1], ["right", -1]] as const) {
    const arm = joints[`${side}UpperArm`];
    if (!arm || arm[2] * sign <= 45) continue;
    const transfer = Math.min(28, (arm[2] * sign - 45) * 0.4) * sign;
    const shoulder = joints[`${side}Shoulder`] ?? [0, 0, 0];
    if (result === joints) result = { ...joints };
    result[`${side}UpperArm`] = [arm[0], arm[1], arm[2] - transfer];
    result[`${side}Shoulder`] = [shoulder[0], shoulder[1], shoulder[2] + transfer];
  }
  return result;
}

export function createCharacter(document: CharacterDocument | unknown, options?: CharacterOptions) {
  return new CharacterInstance(document, options);
}
