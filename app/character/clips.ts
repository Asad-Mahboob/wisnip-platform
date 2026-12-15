import { FACE_CHANNELS, type FaceChannel, type FaceState } from "./face";
import { isJoint, type Euler, type Joint, type Pose } from "./joints";

// Reusable animation clips. Two forms share one sampling interface:
//  - data clips (keyframes, stored in character documents or `animation` resources);
//  - built-in procedural clips (idle, walk, run, turns, gestures), pure functions of time.
// Sampling is always a pure function of (clip, time): there is no internal clock, so
// seeking, pausing, replaying and changing speed reproduce identical poses.

export type Keyframe = [time: number, x: number, y: number, z: number];
export type ScalarKey = [time: number, value: number];

export type ReachTarget = { joint: Joint; offset: Euler; weight: number };
export type Reach = Partial<Record<"leftHand" | "rightHand", ReachTarget>>;

export type AnimationClipData = {
  name: string;
  duration: number;
  loop: boolean;
  /** "smooth": Catmull-Rom between keys (default); "linear"; "step". */
  interpolation?: "smooth" | "linear" | "step";
  tracks: Partial<Record<Joint, Keyframe[]>>;
  /** Root translation in metres, character space. A looping clip accumulates its per-cycle displacement (root motion). */
  root?: Keyframe[];
  rootYaw?: ScalarKey[];
  face?: Partial<Record<FaceChannel, ScalarKey[]>>;
};

export type ClipSample = Pose & { face?: FaceState; reach?: Reach };

type ProceduralClip = { name: string; duration: number; loop: boolean; description: string;
  sample(time: number): ClipSample };

const TAU = Math.PI * 2;
const smooth = (x: number) => { const t = Math.max(0, Math.min(1, x)); return t * t * (3 - 2 * t); };
/** 0→1 over `fadeIn`, 1→0 over the last `fadeOut` seconds of `duration`. */
const envelope = (t: number, duration: number, fadeIn: number, fadeOut: number) =>
  Math.min(smooth(t / fadeIn), smooth((duration - t) / fadeOut));

function idle(t: number): ClipSample {
  const breath = Math.sin(TAU * 0.24 * t);
  const sway = Math.sin(TAU * t / 6.5);
  const drift = Math.sin(TAU * t / 9.1 + 1.3);
  return {
    joints: {
      hips: [0, sway * 1.5, sway * 1.8],
      spine: [1 + breath * 0.6, -sway * 1, -sway * 1.2],
      chest: [breath * 1.4, drift * 1.2, 0],
      neck: [0, drift * 1.5, 0],
      head: [2 + drift * 1.5, drift * 3, sway * 1.5],
      leftShoulder: [0, 0, breath * 1.2],
      rightShoulder: [0, 0, -breath * 1.2],
      leftUpperArm: [-4 + breath * 1.2, 0, 2 + breath * 1.5],
      rightUpperArm: [-4 + breath * 1.2, 0, -2 - breath * 1.5],
      leftLowerArm: [-14, 0, 0], rightLowerArm: [-14, 0, 0],
      leftHand: [6, 0, 4], rightHand: [6, 0, -4],
      leftUpperLeg: [0, 0, -sway * 1.5], rightUpperLeg: [0, 0, -sway * 1.5],
      leftLowerLeg: [2 + Math.max(0, sway) * 4, 0, 0], rightLowerLeg: [2 + Math.max(0, -sway) * 4, 0, 0],
    },
    root: [sway * 0.012, -Math.abs(sway) * 0.006, 0],
  };
}

function locomotion(t: number, period: number, speed: number, intensity: number): ClipSample {
  const phase = (t / period) * TAU;
  const s = Math.sin(phase), c = Math.cos(phase);
  const thigh = 24 + intensity * 26;
  const knee = (cosine: number) => 6 + (38 + intensity * 50) * Math.max(0, cosine) ** 1.6 + intensity * 12;
  const arm = 16 + intensity * 32;
  const elbow = -16 - intensity * 70;
  return {
    joints: {
      hips: [intensity * 4, 6 * s, 3 * c],
      spine: [3 + intensity * 10, -4 * s, -2 * c],
      chest: [1 + Math.abs(Math.sin(phase)) * intensity * 2, -5 * s, 0],
      neck: [-2 - intensity * 6, 3 * s, 0],
      head: [2 - intensity * 3, 2 * s, 1.5 * c],
      leftUpperLeg: [-thigh * s, 0, -2], rightUpperLeg: [thigh * s, 0, 2],
      leftLowerLeg: [knee(c), 0, 0], rightLowerLeg: [knee(-c), 0, 0],
      leftFoot: [10 * Math.max(0, s) - 14 * Math.max(0, c) * intensity, 0, 0],
      rightFoot: [10 * Math.max(0, -s) - 14 * Math.max(0, -c) * intensity, 0, 0],
      leftUpperArm: [arm * s, 0, 6], rightUpperArm: [-arm * s, 0, -6],
      leftLowerArm: [elbow - 6 * Math.max(0, -s), 0, 0], rightLowerArm: [elbow - 6 * Math.max(0, s), 0, 0],
      leftHand: [8, 0, 3], rightHand: [8, 0, -3],
    },
    root: [0, -(0.012 + intensity * 0.03) * (1 - Math.cos(2 * phase)) / 2 + intensity * 0.02, speed * t],
  };
}

function turn(degrees: number, duration: number) {
  return (t: number): ClipSample => {
    const u = smooth(t / duration);
    const head = smooth((t + 0.18) / duration);
    const step = Math.sin(Math.min(1, t / duration) * Math.PI * 2);
    const lift = Math.max(0, step), lift2 = Math.max(0, -step);
    const dir = Math.sign(degrees);
    return {
      joints: {
        hips: [0, 0, 0],
        chest: [0, dir * 8 * Math.sin(u * Math.PI), 0],
        head: [0, (head - u) * degrees * 0.6, 0],
        leftUpperLeg: [-22 * lift, 0, 0], leftLowerLeg: [40 * lift, 0, 0],
        rightUpperLeg: [-22 * lift2, 0, 0], rightLowerLeg: [40 * lift2, 0, 0],
        leftUpperArm: [-4, 0, 6], rightUpperArm: [-4, 0, -6],
        leftLowerArm: [-16, 0, 0], rightLowerArm: [-16, 0, 0],
      },
      rootYaw: degrees * u,
      root: [0, -0.01 * Math.sin(u * Math.PI), 0],
    };
  };
}

function gesture(duration: number, fadeIn: number, fadeOut: number, body: (t: number, w: number) => ClipSample) {
  return (t: number) => body(t, envelope(t, duration, fadeIn, fadeOut));
}

const scale = (values: Euler, w: number): Euler => [values[0] * w, values[1] * w, values[2] * w];

export const PROCEDURAL_CLIPS: Record<string, ProceduralClip> = Object.freeze({
  idle: { name: "idle", duration: 13, loop: true, description: "Relaxed standing: breathing, weight shift, small head drift.", sample: idle },
  walk: { name: "walk", duration: 1.06, loop: true, description: "Walk cycle with root motion, 1.1 m/s.", sample: (t) => locomotion(t, 1.06, 1.1, 0) },
  run: { name: "run", duration: 0.7, loop: true, description: "Run cycle with root motion, 3.2 m/s.", sample: (t) => locomotion(t, 0.7, 3.2, 1) },
  "turn-left": { name: "turn-left", duration: 0.9, loop: false, description: "Turn 90° to the character's left in place.", sample: turn(90, 0.9) },
  "turn-right": { name: "turn-right", duration: 0.9, loop: false, description: "Turn 90° to the character's right in place.", sample: turn(-90, 0.9) },
  "turn-around": { name: "turn-around", duration: 1.3, loop: false, description: "Turn 180° in place.", sample: turn(180, 1.3) },
  wave: { name: "wave", duration: 2.4, loop: false, description: "Raise the right hand and wave.",
    sample: gesture(2.4, 0.4, 0.45, (t, w) => ({ joints: {
      rightUpperArm: scale([-25, -10, -128], w), rightLowerArm: [-30 * w - 14 * (1 - w), 0, 0],
      rightHand: scale([0, 0, 22 * Math.sin(TAU * 2.1 * t)], w),
      chest: scale([0, -6, 2], w), head: scale([0, -6, 5], w),
    } })) },
  nod: { name: "nod", duration: 1.1, loop: false, description: "Two small nods.",
    sample: gesture(1.1, 0.12, 0.2, (t, w) => ({ joints: { head: [14 * w * Math.max(0, Math.sin(TAU * 1.8 * t)), 0, 0], neck: [4 * w, 0, 0] } })) },
  "shake-head": { name: "shake-head", duration: 1.4, loop: false, description: "Shake the head: no.",
    sample: gesture(1.4, 0.15, 0.25, (t, w) => ({ joints: { head: [0, 18 * w * Math.sin(TAU * 2.2 * t), 0] } })) },
  point: { name: "point", duration: 2, loop: false, description: "Point forward with the right arm.",
    sample: gesture(2, 0.35, 0.4, (_t, w) => ({ joints: {
      rightUpperArm: scale([-78, -8, -12], w), rightLowerArm: [-6 * w - 14 * (1 - w), 0, 0], rightHand: scale([-6, 0, 0], w),
      chest: scale([0, -10, 0], w),
    } })) },
  shrug: { name: "shrug", duration: 1.6, loop: false, description: "Shoulders up, palms out, head tilt.",
    sample: gesture(1.6, 0.3, 0.45, (_t, w) => ({ joints: {
      leftShoulder: scale([0, 0, 14], w), rightShoulder: scale([0, 0, -14], w),
      leftUpperArm: scale([-6, 0, 22], w), rightUpperArm: scale([-6, 0, -22], w),
      leftLowerArm: [-70 * w - 14 * (1 - w), 30 * w, 0], rightLowerArm: [-70 * w - 14 * (1 - w), -30 * w, 0],
      head: scale([0, 0, 8], w),
    } })) },
  "hand-on-chest": { name: "hand-on-chest", duration: 2.4, loop: false, description: "Right hand to the chest (IK).",
    sample: gesture(2.4, 0.45, 0.5, (_t, w) => ({ joints: { head: scale([6, 0, -3], w) },
      reach: { rightHand: { joint: "chest", offset: [-0.02, 0.04, 0.16], weight: w } } })) },
  think: { name: "think", duration: 3, loop: false, description: "Hand to chin, head tilted (IK).",
    sample: gesture(3, 0.5, 0.5, (_t, w) => ({ joints: { head: scale([-4, 8, 7], w), leftUpperArm: scale([-20, 0, 6], w), leftLowerArm: [-80 * w - 14 * (1 - w), 40 * w, 0] },
      reach: { rightHand: { joint: "head", offset: [-0.01, -0.13, 0.11], weight: w } } })) },
  bow: { name: "bow", duration: 2.2, loop: false, description: "A polite bow.",
    sample: gesture(2.2, 0.5, 0.6, (_t, w) => ({ joints: { spine: scale([16, 0, 0], w), chest: scale([14, 0, 0], w), head: scale([12, 0, 0], w),
      leftUpperArm: scale([-6, 0, -4], w), rightUpperArm: scale([-6, 0, 4], w) } })) },
});

export type ClipSource = AnimationClipData | string;

export function clipInfo(clip: ClipSource, library: Record<string, AnimationClipData> = {}):
  { name: string; duration: number; loop: boolean } | null {
  if (typeof clip !== "string") return { name: clip.name, duration: clip.duration, loop: clip.loop };
  const data = library[clip];
  if (data) return { name: data.name, duration: data.duration, loop: data.loop };
  const procedural = PROCEDURAL_CLIPS[clip];
  return procedural ? { name: procedural.name, duration: procedural.duration, loop: procedural.loop } : null;
}

function findSpan<T extends number[]>(keys: T[], time: number): [T, T, T, T, number] {
  let index = 0;
  while (index + 1 < keys.length && keys[index + 1][0] <= time) index++;
  const a = keys[index], b = keys[Math.min(keys.length - 1, index + 1)];
  const before = keys[Math.max(0, index - 1)], after = keys[Math.min(keys.length - 1, index + 2)];
  const span = b[0] - a[0];
  return [before, a, b, after, span > 0 ? Math.max(0, Math.min(1, (time - a[0]) / span)) : 0];
}

function interpolate(keys: number[][], time: number, mode: AnimationClipData["interpolation"]): number[] {
  if (keys.length === 1 || time <= keys[0][0]) return keys[0].slice(1);
  if (time >= keys[keys.length - 1][0]) return keys[keys.length - 1].slice(1);
  const [p0, p1, p2, p3, u] = findSpan(keys, time);
  const out: number[] = [];
  for (let axis = 1; axis < p1.length; axis++) {
    if (mode === "step") out.push(p1[axis]);
    else if (mode === "linear") out.push(p1[axis] + (p2[axis] - p1[axis]) * u);
    else {
      // Catmull-Rom with non-uniform key spacing approximated by uniform tangents.
      const m1 = (p2[axis] - p0[axis]) / 2, m2 = (p3[axis] - p1[axis]) / 2;
      const u2 = u * u, u3 = u2 * u;
      out.push((2 * u3 - 3 * u2 + 1) * p1[axis] + (u3 - 2 * u2 + u) * m1 + (-2 * u3 + 3 * u2) * p2[axis] + (u3 - u2) * m2);
    }
  }
  return out;
}

function localTime(time: number, duration: number, loop: boolean): { local: number; cycle: number } {
  if (!(duration > 0)) return { local: 0, cycle: 0 };
  if (!loop) return { local: Math.max(0, Math.min(duration, time)), cycle: 0 };
  const cycle = Math.floor(time / duration);
  return { local: time - cycle * duration, cycle };
}

function sampleData(clip: AnimationClipData, time: number): ClipSample {
  const { local, cycle } = localTime(time, clip.duration, clip.loop);
  const joints: Pose["joints"] = {};
  for (const [name, keys] of Object.entries(clip.tracks) as [Joint, Keyframe[]][]) {
    if (keys?.length) joints[name] = interpolate(keys, local, clip.interpolation) as Euler;
  }
  const sample: ClipSample = { joints };
  if (clip.root?.length) {
    const root = interpolate(clip.root, local, clip.interpolation) as Euler;
    if (cycle !== 0) {
      const first = clip.root[0], last = clip.root[clip.root.length - 1];
      for (let axis = 0; axis < 3; axis++) root[axis] += cycle * (last[axis + 1] - first[axis + 1]);
    }
    sample.root = root;
  }
  if (clip.rootYaw?.length) {
    let yaw = interpolate(clip.rootYaw, local, clip.interpolation)[0];
    if (cycle !== 0) yaw += cycle * (clip.rootYaw[clip.rootYaw.length - 1][1] - clip.rootYaw[0][1]);
    sample.rootYaw = yaw;
  }
  if (clip.face) {
    const face: FaceState = {};
    for (const [channel, keys] of Object.entries(clip.face) as [FaceChannel, ScalarKey[]][]) {
      if (keys?.length) face[channel] = interpolate(keys, local, clip.interpolation)[0];
    }
    sample.face = face;
  }
  return sample;
}

/** Samples a clip at `time` seconds since its start. Looping procedural clips with root motion accumulate distance. */
export function sampleClip(clip: ClipSource, time: number, library: Record<string, AnimationClipData> = {}): ClipSample {
  if (!Number.isFinite(time)) throw new Error("Invalid animation time.");
  if (typeof clip !== "string") return sampleData(clip, time);
  if (library[clip]) return sampleData(library[clip], time);
  const procedural = PROCEDURAL_CLIPS[clip];
  if (!procedural) throw new Error(`Unknown animation clip "${clip}".`);
  if (procedural.loop) {
    // Procedural loops are periodic in their joints; root motion is linear in time.
    return procedural.sample(time);
  }
  return procedural.sample(Math.max(0, Math.min(procedural.duration, time)));
}

/** Structural validation for clip data that arrives from documents or authored code. */
export function clipIssues(clip: AnimationClipData, path = "clip"): string[] {
  const issues: string[] = [];
  if (!(clip.duration > 0) || clip.duration > 600) issues.push(`${path}.duration: must be between 0 and 600 seconds.`);
  const checkKeys = (keys: number[][], width: number, where: string) => {
    if (keys.length > 2000) issues.push(`${where}: at most 2000 keys.`);
    let previous = -Infinity;
    for (const [index, key] of keys.entries()) {
      if (key.length !== width || !key.every(Number.isFinite)) { issues.push(`${where}.${index}: expected ${width} finite numbers.`); continue; }
      if (key[0] < previous) issues.push(`${where}.${index}: keys must be in time order.`);
      if (key[0] < 0 || key[0] > clip.duration + 1e-6) issues.push(`${where}.${index}: time is outside the clip.`);
      previous = key[0];
    }
  };
  for (const [joint, keys] of Object.entries(clip.tracks)) {
    if (!isJoint(joint)) issues.push(`${path}.tracks.${joint}: unknown joint.`);
    else checkKeys(keys ?? [], 4, `${path}.tracks.${joint}`);
  }
  if (clip.root) checkKeys(clip.root, 4, `${path}.root`);
  if (clip.rootYaw) checkKeys(clip.rootYaw, 2, `${path}.rootYaw`);
  for (const [channel, keys] of Object.entries(clip.face ?? {})) {
    if (!(FACE_CHANNELS as readonly string[]).includes(channel)) issues.push(`${path}.face.${channel}: unknown facial channel.`);
    else checkKeys(keys ?? [], 2, `${path}.face.${channel}`);
  }
  return issues;
}
