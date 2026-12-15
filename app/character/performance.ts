import { clipInfo, sampleClip, type AnimationClipData, type ClipSample, type Reach } from "./clips";
import { applyMouth, blinkAt, EXPRESSIONS, mixFace, type FaceState, type MouthShape, type Viseme } from "./face";
import { blendPoses, clampPose, maskJoints, type Euler, type JointMask } from "./joints";
import { sampleDialogue, type DialogueLine, type VisemeTrack } from "./visemes";

// A performance is a character's choreography on the production clock: clip layers with
// crossfades, expression keys, gaze keys, dialogue lines and optional placement keys.
// `samplePerformance(performance, time)` is a pure function, so the production runtime can
// seek, pause, change speed and replay without the character keeping hidden state.

export type PerformanceLayer = {
  clip: string;
  start: number;
  /** Exclusive end in seconds. Defaults to the clip's end for one-shot clips; loops run until the next layer replaces them. */
  end?: number;
  speed?: number;
  /** Seconds into the clip at `start`. */
  offset?: number;
  weight?: number;
  fadeIn?: number;
  fadeOut?: number;
  mask?: JointMask;
  /** Added to the pose beneath instead of replacing it. */
  additive?: boolean;
  /** Root motion contributes to placement (default true for walk/run style loops). */
  rootMotion?: boolean;
};

export type GazeTarget = Euler | "camera" | "forward";
export type ExpressionKey = { time: number; expression?: string; weights?: FaceState; weight?: number; blend?: number };
export type GazeKey = { time: number; target: GazeTarget; blend?: number };
export type PlacementKey = { time: number; position: Euler; yaw?: number };

export type Performance = {
  /** Clip under all layers (default "idle"). */
  base?: string;
  layers?: PerformanceLayer[];
  expressions?: ExpressionKey[];
  gaze?: GazeKey[];
  dialogue?: DialogueLine[];
  /** Explicit placement; when present it replaces accumulated root motion. */
  path?: PlacementKey[];
  /** Starting placement before root motion. */
  origin?: { position?: Euler; yaw?: number };
  blink?: { rate?: number; seed?: number; enabled?: boolean };
};

export type PerformanceSample = {
  pose: ClipSample;
  face: FaceState;
  visemes: Partial<Record<Viseme, number>>;
  dialogue: { text: string; source: VisemeTrack["source"] } | null;
  gaze: { from: GazeTarget; to: GazeTarget; mix: number } | null;
  /** Placement of the character root in its parent's space. */
  position: Euler;
  yaw: number;
  reach?: Reach;
};

export type SampleOptions = {
  clips?: Record<string, AnimationClipData>;
  expressions?: Record<string, FaceState>;
  mouthShapes?: Record<Viseme, MouthShape>;
};

const smooth = (x: number) => { const t = Math.max(0, Math.min(1, x)); return t * t * (3 - 2 * t); };
/** ∫₀ᵘ smoothstep = u³ − u⁴/2. */
const smoothIntegral = (u: number) => { const t = Math.max(0, Math.min(1, u)); return t * t * t - (t * t * t * t) / 2; };

type ResolvedLayer = PerformanceLayer & { end: number; speed: number; offset: number; fadeIn: number; fadeOut: number; loop: boolean };

function resolveLayers(performance: Performance, clips: Record<string, AnimationClipData>): ResolvedLayer[] {
  const layers = [...(performance.layers ?? [])].sort((a, b) => a.start - b.start);
  return layers.map((layer, index) => {
    const info = clipInfo(layer.clip, clips);
    if (!info) throw new Error(`Unknown animation clip "${layer.clip}".`);
    const speed = layer.speed ?? 1;
    const offset = layer.offset ?? 0;
    // A loop without an end runs until the next full-body layer starts (crossfading into it).
    const nextFull = layers.slice(index + 1).find((next) => !next.additive && (next.mask ?? "full") === (layer.mask ?? "full"));
    const end = layer.end ?? (info.loop ? (nextFull ? nextFull.start + (nextFull.fadeIn ?? 0.3) : Infinity)
      : layer.start + Math.max(0, info.duration - offset) / Math.max(1e-3, speed));
    return { ...layer, end, speed, offset, fadeIn: layer.fadeIn ?? 0.3, fadeOut: layer.fadeOut ?? 0.3, loop: info.loop };
  });
}

/** Envelope weight of a layer at `time`: fades in after `start`, fades out before `end`. */
function layerWeight(layer: ResolvedLayer, time: number): number {
  if (time < layer.start || time >= layer.end) return 0;
  const fadeIn = layer.fadeIn > 0 ? smooth((time - layer.start) / layer.fadeIn) : 1;
  const fadeOut = layer.fadeOut > 0 && Number.isFinite(layer.end) ? smooth((layer.end - time) / layer.fadeOut) : 1;
  return Math.min(fadeIn, fadeOut) * (layer.weight ?? 1);
}

/** Weighted elapsed time of a layer (∫ weight dt), so root motion slows with its crossfade instead of sliding. */
function weightedElapsed(layer: ResolvedLayer, time: number): number {
  const t = Math.min(time, layer.end) - layer.start;
  if (t <= 0) return 0;
  const total = Number.isFinite(layer.end) ? layer.end - layer.start : Infinity;
  const fadeIn = Math.min(layer.fadeIn, total / 2), fadeOut = Math.min(layer.fadeOut, total / 2);
  let elapsed = 0;
  // Fade-in ramp.
  elapsed += fadeIn > 0 ? fadeIn * smoothIntegral(Math.min(t, fadeIn) / fadeIn) : 0;
  // Plateau.
  const plateauEnd = Number.isFinite(total) ? total - fadeOut : Infinity;
  if (t > fadeIn) elapsed += Math.min(t, plateauEnd) - fadeIn;
  // Fade-out ramp (mirror of the fade-in integral).
  if (fadeOut > 0 && t > plateauEnd) {
    const u = (t - plateauEnd) / fadeOut;
    // ∫₀ᵘ smoothstep(1 − s) ds = S(1) − S(1 − u), with S(1) = ½.
    elapsed += fadeOut * (0.5 - smoothIntegral(1 - Math.min(1, u)));
  }
  return elapsed * (layer.weight ?? 1);
}

function rotateYaw([x, y, z]: Euler, degrees: number): Euler {
  const r = (degrees * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  return [x * c + z * s, y, -x * s + z * c];
}

function expressionState(name: string | undefined, weights: FaceState | undefined, library: Record<string, FaceState>): FaceState {
  const preset = name ? library[name] ?? EXPRESSIONS[name] : undefined;
  if (name && !preset) throw new Error(`Unknown expression "${name}".`);
  return { ...(preset ?? {}), ...(weights ?? {}) };
}

export function sampleExpressions(keys: readonly ExpressionKey[], time: number, library: Record<string, FaceState> = {}): FaceState {
  const sorted = [...keys].sort((a, b) => a.time - b.time);
  let state: FaceState = {};
  for (let index = 0; index < sorted.length && sorted[index].time <= time; index++) {
    const key = sorted[index];
    const until = Math.min(time, sorted[index + 1]?.time ?? Infinity);
    const blend = key.blend ?? 0.35;
    const progress = blend > 0 ? smooth((until - key.time) / blend) : 1;
    const target = expressionState(key.expression, key.weights, library);
    state = mixFace(state, target, progress * (key.weight ?? 1));
  }
  return state;
}

function samplePlacement(path: readonly PlacementKey[], time: number): { position: Euler; yaw: number } {
  const keys = [...path].sort((a, b) => a.time - b.time);
  if (time <= keys[0].time) return { position: keys[0].position, yaw: keys[0].yaw ?? 0 };
  const last = keys[keys.length - 1];
  if (time >= last.time) return { position: last.position, yaw: last.yaw ?? 0 };
  let index = 0;
  while (keys[index + 1].time <= time) index++;
  const a = keys[index], b = keys[index + 1];
  const u = smooth((time - a.time) / Math.max(1e-6, b.time - a.time));
  return {
    position: [0, 1, 2].map((axis) => a.position[axis] + (b.position[axis] - a.position[axis]) * u) as Euler,
    yaw: (a.yaw ?? 0) + ((b.yaw ?? 0) - (a.yaw ?? 0)) * u,
  };
}

export function samplePerformance(performance: Performance, time: number, options: SampleOptions = {}): PerformanceSample {
  if (!Number.isFinite(time)) throw new Error("Invalid performance time.");
  const clips = options.clips ?? {};
  const layers = resolveLayers(performance, clips);
  const base = sampleClip(performance.base ?? "idle", Math.max(0, time), clips);
  let pose: ClipSample = { joints: base.joints, root: [base.root?.[0] ?? 0, base.root?.[1] ?? 0, 0] };
  let face: FaceState = base.face ?? {};
  let reach: Reach | undefined = base.reach;

  let position: Euler = [...(performance.origin?.position ?? [0, 0, 0])] as Euler;
  let yaw = performance.origin?.yaw ?? 0;
  const transient: Euler = [0, 0, 0];

  for (const layer of layers) {
    if (time < layer.start) continue;
    const weight = layerWeight(layer, time);
    const local = layer.offset + (Math.min(time, layer.end) - layer.start) * layer.speed;
    const sample = sampleClip(layer.clip, local, clips);
    const persistent = layer.rootMotion ?? true;
    if (persistent && (sample.root || sample.rootYaw !== undefined)) {
      // Root motion persists after the layer ends; loops integrate weight so crossfades do not slide.
      const effective = layer.loop ? layer.offset + weightedElapsed(layer, time) * layer.speed : local;
      const moved = sampleClip(layer.clip, effective, clips);
      const start = sampleClip(layer.clip, layer.offset, clips);
      const delta: Euler = [(moved.root?.[0] ?? 0) - (start.root?.[0] ?? 0), 0, (moved.root?.[2] ?? 0) - (start.root?.[2] ?? 0)];
      const [dx, , dz] = rotateYaw(delta, yaw);
      position = [position[0] + dx, position[1], position[2] + dz];
      yaw += (moved.rootYaw ?? 0) - (start.rootYaw ?? 0);
    }
    if (weight <= 0) continue;
    if (sample.root) transient[1] += (sample.root[1] - (pose.root?.[1] ?? 0)) * weight;
    pose = { ...blendPoses(pose, { joints: sample.joints }, weight, maskJoints(layer.mask ?? "full"), layer.additive), reach: pose.reach };
    if (sample.face) face = mixFace(face, sample.face, weight);
    if (sample.reach) {
      reach = { ...reach };
      for (const [hand, target] of Object.entries(sample.reach) as [keyof Reach, NonNullable<Reach[keyof Reach]>][])
        reach[hand] = { ...target, weight: target.weight * weight };
    }
  }

  if (performance.path?.length) {
    const placement = samplePlacement(performance.path, time);
    position = placement.position;
    yaw = placement.yaw;
  }

  face = mixFace(face, sampleExpressions(performance.expressions ?? [], time, options.expressions), 1);
  const dialogue = sampleDialogue(performance.dialogue ?? [], time);
  face = applyMouth(face, dialogue.visemes, options.mouthShapes);
  if (dialogue.line) {
    // Speech carries a little head movement; a pure function of time.
    const talk = Math.sin(time * 5.3) * 1.6 + Math.sin(time * 2.1) * 1.2;
    pose = blendPoses(pose, { joints: { head: [talk, talk * 0.6, 0] } }, 1, undefined, true);
  }
  if (performance.blink?.enabled !== false) {
    const blink = blinkAt(time, performance.blink?.seed ?? 0, performance.blink?.rate ?? 1);
    if (blink > 0) face = { ...face, blinkLeft: Math.max(face.blinkLeft ?? 0, blink), blinkRight: Math.max(face.blinkRight ?? 0, blink) };
  }

  const gazeKeys = [...(performance.gaze ?? [])].sort((a, b) => a.time - b.time);
  let gaze: PerformanceSample["gaze"] = null;
  for (let index = 0; index < gazeKeys.length && gazeKeys[index].time <= time; index++) {
    const key = gazeKeys[index];
    gaze = { from: gazeKeys[index - 1]?.target ?? "forward", to: key.target, mix: smooth((time - key.time) / (key.blend ?? 0.4)) };
  }

  const clamped = clampPose({ joints: pose.joints });
  return {
    pose: { joints: clamped.joints, root: [pose.root?.[0] ?? 0, (pose.root?.[1] ?? 0) + transient[1], 0], reach },
    face, visemes: dialogue.visemes,
    dialogue: dialogue.line ? { text: dialogue.line.text, source: dialogue.source! } : null,
    gaze, position, yaw, reach,
  };
}

/** Last moment anything in the performance changes (useful for timeline lengths). */
export function performanceDuration(performance: Performance, clips: Record<string, AnimationClipData> = {}): number {
  let end = 0;
  for (const layer of resolveLayers(performance, clips)) end = Math.max(end, Number.isFinite(layer.end) ? layer.end : layer.start);
  for (const key of performance.expressions ?? []) end = Math.max(end, key.time + (key.blend ?? 0.35));
  for (const key of performance.gaze ?? []) end = Math.max(end, key.time + (key.blend ?? 0.4));
  for (const line of performance.dialogue ?? []) end = Math.max(end, line.start + line.duration);
  for (const key of performance.path ?? []) end = Math.max(end, key.time);
  return end;
}
