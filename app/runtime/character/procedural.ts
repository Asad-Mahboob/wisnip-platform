import type { CharacterDocument } from "../../character/document";
import { JOINT_PARENT, JOINTS, type Joint } from "../../character/joints";
import { chainWeights, loft, random, SkinnedBuilder, smoothstep, vec, type Ring, type V3, type WeightFn } from "./geometry";

// The procedural anime body: a humanoid skeleton derived from the document's proportions and
// smooth lofted surfaces skinned to it, grouped by material region. Everything here is in bind
// space (metres, Y up, facing +Z) and independent of any instance, so geometry can be shared
// by every instance of the same character revision.

export type Region = "skin" | "face" | "hair" | "top" | "bottom" | "legs" | "shoes" | "accent" | "accessory";
export const REGIONS: Region[] = ["face", "skin", "hair", "top", "bottom", "legs", "shoes", "accent", "accessory"];

export type BoneDef = { name: string; parent: string | null; position: V3 };
export type ChainDef = {
  name: string;
  kind: "hair" | "cloth";
  parent: string;
  /** Segment bones in order; `end` is the tail leaf. */
  bones: string[];
  end: string;
  /** Spheres the chain may not enter, in bind space relative to a bone (pushed out after integration). */
  colliders: { bone: string; offset: V3; radius: number }[];
};

export type RigDefinition = {
  bones: BoneDef[];
  index: Map<string, number>;
  chains: ChainDef[];
  joints: Record<Joint, V3>;
  head: { center: V3; radius: number };
  height: number;
};

export type Lod = { limb: number; head: [number, number]; clumpRing: number; clumpSteps: number; skirt: number; hairDensity: number };
export const LODS: Record<"low" | "medium" | "high", Lod> = {
  low: { limb: 8, head: [22, 30], clumpRing: 5, clumpSteps: 7, skirt: 32, hairDensity: 0.75 },
  medium: { limb: 12, head: [28, 40], clumpRing: 6, clumpSteps: 9, skirt: 40, hairDensity: 1 },
  high: { limb: 16, head: [36, 52], clumpRing: 8, clumpSteps: 13, skirt: 56, hairDensity: 1 },
};

const { add, sub, mul, norm, cross, lerp } = vec;

export function jointPositions(document: CharacterDocument): { joints: Record<Joint, V3>; u: number; headCenter: V3; headRadius: number } {
  const b = document.body;
  const u = b.height / 1.6;
  const ankleY = 0.075 * u;
  const legLength = 0.745 * u * b.legLength;
  const hipJointY = ankleY + legLength;
  const hips: V3 = [0, hipJointY + 0.04 * u, 0];
  const spine: V3 = [0, hips[1] + 0.11 * u, -0.005 * u];
  const chest: V3 = [0, spine[1] + 0.14 * u, -0.01 * u];
  const neck: V3 = [0, chest[1] + 0.2 * u, -0.005 * u];
  const head: V3 = [0, neck[1] + 0.075 * u, 0];
  const legX = 0.082 * u * b.hips;
  const arm = 0.255 * u * b.armLength, forearm = 0.225 * u * b.armLength;
  const side = (s: number) => {
    const shoulder: V3 = [s * 0.035 * u, chest[1] + 0.165 * u, -0.008 * u];
    const upperArm: V3 = [s * 0.152 * u * b.shoulders, shoulder[1] - 0.006 * u, -0.01 * u];
    const lowerArm: V3 = add(upperArm, [s * 0.032 * u, -arm, -0.012 * u]);
    const hand: V3 = add(lowerArm, [s * 0.022 * u, -forearm, 0.012 * u]);
    const upperLeg: V3 = [s * legX, hipJointY, 0];
    const lowerLeg: V3 = [s * legX * 0.92, ankleY + legLength * 0.49, 0.008 * u];
    const foot: V3 = [s * legX * 0.86, ankleY, -0.012 * u];
    return { shoulder, upperArm, lowerArm, hand, upperLeg, lowerLeg, foot };
  };
  const l = side(1), r = side(-1);
  const radius = 0.106 * u * b.headScale;
  return {
    u, headRadius: radius, headCenter: add(head, [0, radius * 0.8, 0.012 * u]),
    joints: {
      hips, spine, chest, neck, head,
      leftShoulder: l.shoulder, leftUpperArm: l.upperArm, leftLowerArm: l.lowerArm, leftHand: l.hand,
      rightShoulder: r.shoulder, rightUpperArm: r.upperArm, rightLowerArm: r.lowerArm, rightHand: r.hand,
      leftUpperLeg: l.upperLeg, leftLowerLeg: l.lowerLeg, leftFoot: l.foot,
      rightUpperLeg: r.upperLeg, rightLowerLeg: r.lowerLeg, rightFoot: r.foot,
    },
  };
}

/** Deformed unit head: cranium, tapering jaw and pointed chin, flattened face plane, cheeks. */
function headShape(dir: V3, shape: CharacterDocument["face"]["shape"]): V3 {
  let [x, y, z] = dir;
  y *= 1.07; z *= 1.05;
  const below = smoothstep(0.08, -1.0, y);
  const front = smoothstep(-0.35, 0.75, z);
  const taper = { soft: 0.5, sharp: 0.6, round: 0.32 }[shape];
  x *= 1 - below * taper * (0.35 + 0.65 * front);
  x *= 1 + 0.045 * Math.exp(-(((y + 0.3) / 0.22) ** 2)) * front;
  if (z < 0) z *= 1 - 0.3 * below;
  z += below * front * (shape === "sharp" ? 0.1 : 0.06);
  y -= below * front * 0.05;
  if (z > 0.5) z = 0.5 + (z - 0.5) * 0.55;
  return [x, y, z];
}

function sphereDir(phi: number, theta: number): V3 {
  return [Math.sin(phi) * Math.sin(theta), Math.cos(phi), Math.sin(phi) * Math.cos(theta)];
}

/** A (rows × cols) latitude-longitude sheet; `point(φ, θ)` places vertices. Winding faces outward. */
function sheet(builder: SkinnedBuilder, rows: number, cols: number, phiMax: (theta: number) => number,
  point: (phi: number, theta: number) => V3, weights: WeightFn, uv?: (phi: number, theta: number, p: V3) => [number, number], center?: V3) {
  const local = new SkinnedBuilder();
  for (let r = 0; r <= rows; r++) {
    for (let c = 0; c < cols; c++) {
      const theta = (c / cols) * Math.PI * 2;
      const phi = (r / rows) * phiMax(theta);
      const p = point(phi, theta);
      local.vertex(p, uv?.(phi, theta, p) ?? [c / cols, r / rows], weights(p));
    }
  }
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i0 = r * cols + c, i1 = r * cols + ((c + 1) % cols), j0 = i0 + cols, j1 = i1 + cols;
      local.triangle(i0, i1, j0);
      local.triangle(i1, j1, j0);
    }
  }
  if (center) {
    // Orientation check against the first non-degenerate row.
    const at = (i: number): V3 => [local.positions[i * 3], local.positions[i * 3 + 1], local.positions[i * 3 + 2]];
    const i0 = cols + 1, i1 = cols + 2, j0 = 2 * cols + 1;
    const n = cross(sub(at(i1), at(i0)), sub(at(j0), at(i0)));
    if (vec.dot(n, sub(at(i0), center)) < 0) {
      for (let i = 0; i < local.indices.length; i += 3) {
        const t = local.indices[i + 1]; local.indices[i + 1] = local.indices[i + 2]; local.indices[i + 2] = t;
      }
    }
  }
  builder.append(local);
}

export type BuiltCharacter = { rig: RigDefinition; regions: Map<Region, SkinnedBuilder> };

export function buildProceduralCharacter(document: CharacterDocument, lod: Lod): BuiltCharacter {
  const { joints, u, headCenter, headRadius: R } = jointPositions(document);
  const bones: BoneDef[] = JOINTS.map((name) => ({ name, parent: JOINT_PARENT[name], position: joints[name] }));
  const chains: ChainDef[] = [];
  const index = new Map<string, number>();
  const bone = (name: string) => {
    const found = index.get(name);
    if (found === undefined) throw new Error(`Unknown bone ${name}`);
    return found;
  };
  const addBone = (name: string, parent: string, position: V3) => { bones.push({ name, parent, position }); index.set(name, bones.length - 1); };
  bones.forEach((definition, i) => index.set(definition.name, i));
  const regions = new Map<Region, SkinnedBuilder>(REGIONS.map((region) => [region, new SkinnedBuilder()]));
  const region = (name: Region) => regions.get(name)!;
  const b = document.body;
  const S = lod.limb;
  const J = joints;
  const chain = (...names: Joint[]) => chainWeights(names.map((name) => ({ bone: bone(name), position: J[name] })));
  const only = (name: string): WeightFn => () => [[bone(name), 1]];

  // ---- Torso ---------------------------------------------------------------------------
  const torsoChain = chain("hips", "spine", "chest", "neck");
  const torsoWeights: WeightFn = (p) => {
    const weights = torsoChain(p);
    const shoulder = smoothstep(0.07 * u, 0.15 * u, Math.abs(p[0])) * smoothstep(J.chest[1] + 0.07 * u, J.chest[1] + 0.15 * u, p[1]) * 0.7;
    if (shoulder > 0) {
      for (const weight of weights) weight[1] *= 1 - shoulder;
      weights.push([bone(p[0] > 0 ? "leftShoulder" : "rightShoulder"), shoulder]);
    }
    const hipBlend = smoothstep(J.hips[1] - 0.02 * u, J.hips[1] - 0.12 * u, p[1]) * smoothstep(0.02 * u, 0.09 * u, Math.abs(p[0])) * 0.45;
    if (hipBlend > 0) {
      for (const weight of weights) weight[1] *= 1 - hipBlend;
      weights.push([bone(p[0] > 0 ? "leftUpperLeg" : "rightUpperLeg"), hipBlend]);
    }
    return weights;
  };
  const y0 = J.hips[1];
  const top = document.outfit.top.style;
  const hem = top === "blouse" ? y0 + 0.05 * u : top === "hoodie" ? y0 - 0.08 * u : y0 - 0.025 * u;
  const torsoRings = (offset: number): Ring[] => [
    { center: [0, hem, 0], rx: (0.136 * b.hips + offset) * u, rz: (0.098 + offset) * u },
    { center: [0, y0 + 0.03 * u, -0.004 * u], rx: (0.122 * (b.hips + b.waist) / 2 + offset) * u, rz: (0.086 + offset) * u },
    { center: [0, y0 + 0.1 * u, -0.006 * u], rx: (0.106 * b.waist + offset) * u, rz: (0.075 + offset) * u },
    { center: [0, y0 + 0.17 * u, -0.008 * u], rx: (0.112 * b.waist + offset) * u, rz: (0.078 + offset) * u },
    { center: [0, y0 + 0.235 * u, -0.01 * u], rx: (0.126 * (b.chest + b.shoulders) / 2 + offset) * u, rz: (0.088 * b.chest + offset) * u, shift: 0.01 * b.chest * u },
    { center: [0, y0 + 0.29 * u, -0.012 * u], rx: (0.138 * b.shoulders + offset) * u, rz: (0.09 * b.chest + offset) * u, shift: 0.008 * b.chest * u },
    { center: [0, y0 + 0.345 * u, -0.014 * u], rx: (0.136 * b.shoulders + offset) * u, rz: (0.078 + offset) * u },
    { center: [0, y0 + 0.385 * u, -0.014 * u], rx: (0.112 * b.shoulders + offset) * u, rz: (0.068 + offset) * u },
    { center: [0, y0 + 0.415 * u, -0.012 * u], rx: (0.078 + offset) * u, rz: (0.056 + offset) * u },
    { center: [0, y0 + 0.44 * u, -0.01 * u], rx: 0.052 * u, rz: 0.046 * u },
  ];
  loft(region("top"), torsoRings(top === "hoodie" ? 0.01 : 0.004), { segments: S + 4, weights: torsoWeights, capStart: true, capEnd: true, capDepth: 0.005 * u });
  // Pelvis and waistband in the bottom garment.
  loft(region("bottom"), [
    { center: [0, y0 - 0.15 * u, 0.005 * u], rx: 0.09 * u * b.hips, rz: 0.072 * u },
    { center: [0, y0 - 0.08 * u, 0], rx: 0.128 * u * b.hips, rz: 0.094 * u },
    { center: [0, y0, -0.003 * u], rx: 0.126 * u * b.hips, rz: 0.09 * u },
    { center: [0, y0 + 0.07 * u, -0.005 * u], rx: 0.11 * u * b.waist, rz: 0.079 * u },
    { center: [0, y0 + 0.12 * u, -0.006 * u], rx: 0.1 * u * b.waist, rz: 0.072 * u },
  ], { segments: S + 4, weights: torsoWeights, capStart: true, capEnd: true, capDepth: 0.03 * u });

  // ---- Neck ----------------------------------------------------------------------------
  loft(region("skin"), [
    { center: add(J.neck, [0, -0.04 * u, -0.005 * u]), rx: 0.042 * u, rz: 0.04 * u },
    { center: add(J.neck, [0, 0.03 * u, 0]), rx: 0.036 * u, rz: 0.036 * u },
    { center: add(J.head, [0, 0.03 * u, -0.006 * u]), rx: 0.035 * u, rz: 0.037 * u },
  ], { segments: S, weights: chain("chest", "neck", "head"), capStart: true, capEnd: true });

  // ---- Arms and hands ----------------------------------------------------------------------
  for (const s of [1, -1]) {
    const L = (name: string) => (s > 0 ? "left" : "right") + name as Joint;
    const ua = J[L("UpperArm")], la = J[L("LowerArm")], hd = J[L("Hand")];
    const armChain = chainWeights([L("Shoulder"), L("UpperArm"), L("LowerArm"), L("Hand")].map((name) => ({ bone: bone(name), position: J[name] })));
    const limb = b.limbs * u;
    const sleeve = top === "blouse" ? 0.003 : top === "hoodie" ? 0.008 : 0.005;
    const rings: Ring[] = [
      // The rounded cap starts inside the torso, below the slope from shoulder to neck.
      { center: add(ua, [-s * 0.016 * u, -0.012 * u, 0]), rx: (0.026 + sleeve) * limb, rz: (0.034 + sleeve) * limb },
      { center: add(ua, [-s * 0.012 * u, -0.004 * u, 0]), rx: (0.048 + sleeve) * limb, rz: (0.05 + sleeve) * limb },
      { center: lerp(ua, la, 0.3), rx: (0.044 + sleeve) * limb, rz: (0.045 + sleeve) * limb },
      { center: lerp(ua, la, 0.75), rx: (0.038 + sleeve) * limb, rz: (0.04 + sleeve) * limb },
      { center: la, rx: (0.036 + sleeve) * limb, rz: (0.037 + sleeve) * limb },
      { center: lerp(la, hd, 0.4), rx: (0.034 + sleeve) * limb, rz: (0.035 + sleeve) * limb },
      { center: lerp(la, hd, 0.86), rx: (0.03 + sleeve) * limb, rz: (0.031 + sleeve) * limb },
      { center: lerp(la, hd, 0.95), rx: (0.034 + sleeve * 2) * limb, rz: (0.036 + sleeve * 2) * limb },
      { center: lerp(la, hd, 1.0), rx: (0.031 + sleeve) * limb, rz: (0.033 + sleeve) * limb },
    ];
    loft(region("top"), rings, { segments: S, weights: armChain, capStart: true, capEnd: true, capDepth: 0.03 * u });
    // Wrist and hand in skin: palm, fingers held together, thumb.
    const down = norm(sub(hd, la));
    const handLength = 0.15 * u * b.armLength;
    const at = (t: number, forward = 0): V3 => add(add(hd, mul(down, t * handLength)), [0, 0, forward]);
    loft(region("skin"), [
      { center: at(-0.18), rx: 0.022 * limb, rz: 0.026 * limb },
      { center: at(0.05), rx: 0.019 * limb, rz: 0.03 * limb },
      { center: at(0.32, 0.002 * u), rx: 0.017 * limb, rz: 0.036 * limb },
      { center: at(0.52, 0.003 * u), rx: 0.016 * limb, rz: 0.035 * limb },
      { center: at(0.78, 0.004 * u), rx: 0.013 * limb, rz: 0.031 * limb },
      { center: at(0.92, 0.005 * u), rx: 0.011 * limb, rz: 0.026 * limb },
      // Rounded fingertips: a thin tip would be swallowed by its own outline.
      { center: at(0.99, 0.006 * u), rx: 0.008 * limb, rz: 0.018 * limb },
    ], { segments: S, weights: chainWeights([{ bone: bone(L("LowerArm")), position: la }, { bone: bone(L("Hand")), position: hd }]), side: [1, 0, 0], capStart: true, capEnd: true, capDepth: 0.012 * u });
    loft(region("skin"), [
      { center: add(at(0.12), [-s * 0.004 * u, 0, 0.02 * u]), rx: 0.011 * limb, rz: 0.011 * limb },
      { center: add(at(0.32), [-s * 0.008 * u, 0, 0.034 * u]), rx: 0.009 * limb, rz: 0.009 * limb },
      { center: add(at(0.5), [-s * 0.01 * u, 0, 0.038 * u]), rx: 0.007 * limb, rz: 0.007 * limb },
    ], { segments: Math.max(6, S - 4), weights: only(L("Hand")), capStart: true, capEnd: true, capDepth: 0.004 * u });
  }

  // ---- Legs and shoes ------------------------------------------------------------------
  const bottom = document.outfit.bottom.style;
  for (const s of [1, -1]) {
    const L = (name: string) => (s > 0 ? "left" : "right") + name as Joint;
    const ul = J[L("UpperLeg")], ll = J[L("LowerLeg")], ft = J[L("Foot")];
    const limb = b.limbs * u;
    const legChain = chainWeights([{ bone: bone("hips"), position: add(ul, [0, 0.08 * u, 0]) }, ...[L("UpperLeg"), L("LowerLeg"), L("Foot")].map((name) => ({ bone: bone(name), position: J[name] }))], 0.2);
    const legRings = (extra: number): Ring[] => [
      { center: add(ul, [s * 0.004 * u, 0.04 * u, 0]), rx: (0.08 + extra) * limb * b.hips, rz: (0.085 + extra) * limb },
      { center: lerp(ul, ll, 0.25), rx: (0.074 + extra) * limb, rz: (0.078 + extra) * limb },
      { center: lerp(ul, ll, 0.7), rx: (0.058 + extra) * limb, rz: (0.06 + extra) * limb },
      { center: ll, rx: (0.047 + extra) * limb, rz: (0.05 + extra) * limb },
      { center: add(lerp(ll, ft, 0.28), [0, 0, -0.008 * u]), rx: (0.05 + extra) * limb, rz: (0.054 + extra) * limb },
      { center: lerp(ll, ft, 0.7), rx: (0.036 + extra) * limb, rz: (0.037 + extra) * limb },
      { center: add(ft, [0, 0.01 * u, 0]), rx: (0.03 + extra) * limb, rz: (0.032 + extra) * limb },
    ];
    loft(region(bottom === "trousers" ? "bottom" : "legs"), legRings(bottom === "trousers" ? 0.012 : 0), { segments: S, weights: legChain, capStart: true, capEnd: true });
    if (bottom === "shorts") {
      loft(region("bottom"), legRings(0.012).slice(0, 2).map((ring, i) => i === 1 ? { ...ring, center: lerp(ul, ll, 0.32) } : ring),
        { segments: S, weights: legChain, capStart: true });
    }
    // Shoe: an ankle collar and a foot swept heel to toe.
    const f = (z: number, y: number): V3 => [ft[0] + s * 0.002 * u, y * u, ft[2] + z * u];
    const footWeights: WeightFn = (p) => p[1] > ft[1] + 0.03 * u ? [[bone(L("Foot")), 0.7], [bone(L("LowerLeg")), 0.3]] : [[bone(L("Foot")), 1]];
    loft(region("shoes"), [
      { center: f(-0.002, 0.04), rx: 0.04 * limb, rz: 0.044 * limb },
      { center: f(0, 0.1), rx: 0.04 * limb, rz: 0.043 * limb },
      { center: f(0.002, 0.125), rx: 0.038 * limb, rz: 0.04 * limb },
    ], { segments: S, weights: footWeights, capStart: false, capEnd: false });
    loft(region("shoes"), [
      { center: f(-0.06, 0.045), rx: 0.031 * limb, rz: 0.035 * limb },
      { center: f(-0.035, 0.05), rx: 0.038 * limb, rz: 0.046 * limb },
      { center: f(0.02, 0.045), rx: 0.042 * limb, rz: 0.044 * limb },
      { center: f(0.08, 0.032), rx: 0.044 * limb, rz: 0.031 * limb },
      { center: f(0.125, 0.025), rx: 0.037 * limb, rz: 0.023 * limb },
      { center: f(0.152, 0.02), rx: 0.022 * limb, rz: 0.016 * limb },
    ], { segments: S, weights: footWeights, capStart: true, capEnd: true, capDepth: 0.006 * u });
  }

  // ---- Skirt with spring bones ----------------------------------------------------------
  if (bottom === "skirt") {
    const count = 8;
    const waistY = y0 + 0.11 * u, hemY = y0 - 0.27 * u;
    const waist = (a: number): V3 => [Math.sin(a) * 0.105 * u * b.waist, waistY, Math.cos(a) * 0.08 * u];
    const hemPoint = (a: number): V3 => [Math.sin(a) * 0.235 * u * b.hips, hemY, Math.cos(a) * 0.215 * u];
    const skirtBones: string[] = [];
    for (let k = 0; k < count; k++) {
      const a = (k / count) * Math.PI * 2;
      const name = `skirt${k}`, end = `skirt${k}End`;
      addBone(name, "hips", lerp(waist(a), hemPoint(a), 0.18));
      addBone(end, name, hemPoint(a));
      skirtBones.push(name);
      const legSide = Math.sin(a) >= 0 ? "leftUpperLeg" : "rightUpperLeg";
      chains.push({ name, kind: "cloth", parent: "hips", bones: [name], end, colliders: [
        { bone: legSide, offset: [0, -0.12 * u, 0.004 * u], radius: 0.085 * u },
        { bone: legSide, offset: [0, -0.24 * u, 0.006 * u], radius: 0.07 * u },
      ] });
    }
    const pleat = (theta: number) => { const x = (theta / (Math.PI * 2)) * 24; return 1 + 0.035 * Math.abs(((x % 1) + 1) % 1 - 0.5) * 2; };
    const skirtWeights: WeightFn = (p) => {
      const angle = Math.atan2(p[0], p[2]);
      const k = ((angle / (Math.PI * 2)) * count + count) % count;
      const k0 = Math.floor(k) % count, k1 = (k0 + 1) % count, f = k - Math.floor(k);
      const down = smoothstep(waistY - 0.03 * u, hemY + 0.05 * u, p[1]);
      const sway = smoothstep(0, 0.65, down);
      return [[bone("hips"), 1 - sway], [bone(skirtBones[k0]), sway * (1 - f)], [bone(skirtBones[k1]), sway * f]];
    };
    const rings: Ring[] = [0, 0.15, 0.35, 0.6, 0.85, 1].map((t) => {
      const y = waistY + (hemY - waistY) * t;
      const flare = Math.sin(t * Math.PI / 2);
      return { center: [0, y, 0.004 * u], rx: (0.107 * b.waist + (0.235 * b.hips - 0.107 * b.waist) * flare) * u, rz: (0.082 + 0.133 * flare) * u,
        shape: t < 0.1 ? undefined : (theta) => 1 + (pleat(theta) - 1) * Math.min(1, t * 2) };
    });
    loft(region("bottom"), rings, { segments: lod.skirt, weights: skirtWeights });
  }

  // ---- Collar and chest ribbon -------------------------------------------------------------
  loft(region("top"), [
    { center: add(J.neck, [0, -0.05 * u, -0.004 * u]), rx: 0.065 * u, rz: 0.058 * u },
    { center: add(J.neck, [0, -0.015 * u, -0.006 * u]), rx: 0.06 * u, rz: 0.054 * u },
    { center: add(J.neck, [0, 0.008 * u, -0.01 * u]), rx: 0.05 * u, rz: 0.046 * u },
    // The lip rolls in to meet the neck, so the inside of the collar is never visible.
    { center: add(J.neck, [0, 0.006 * u, -0.008 * u]), rx: 0.04 * u, rz: 0.039 * u },
    { center: add(J.neck, [0, -0.004 * u, -0.006 * u]), rx: 0.038 * u, rz: 0.037 * u },
  ], { segments: S + 4, weights: chain("chest", "neck") });
  if (top !== "hoodie") {
    const knot = add(J.neck, [0, -0.045 * u, 0.058 * u]);
    const bow = (s: number) => [
      { center: add(knot, [s * 0.002 * u, 0, 0]), rx: 0.008 * u, rz: 0.006 * u },
      { center: add(knot, [s * 0.025 * u, 0.012 * u, -0.004 * u]), rx: 0.016 * u, rz: 0.006 * u },
      { center: add(knot, [s * 0.045 * u, 0.003 * u, -0.006 * u]), rx: 0.015 * u, rz: 0.006 * u },
      { center: add(knot, [s * 0.05 * u, -0.006 * u, -0.006 * u]), rx: 0.006 * u, rz: 0.004 * u },
    ] as Ring[];
    for (const s of [1, -1]) loft(region("accent"), bow(s), { segments: 6, weights: only("chest"), side: [0, 1, 0], capEnd: true });
    for (const s of [1, -1]) loft(region("accent"), [
      { center: add(knot, [0, -0.004 * u, 0]), rx: 0.012 * u, rz: 0.004 * u },
      { center: add(knot, [s * 0.016 * u, -0.05 * u, 0.006 * u]), rx: 0.014 * u, rz: 0.004 * u },
      { center: add(knot, [s * 0.024 * u, -0.085 * u, 0.012 * u]), rx: 0.012 * u, rz: 0.003 * u },
    ], { segments: 6, weights: only("chest"), side: [1, 0, 0], capEnd: true, capDepth: 0.004 * u });
    loft(region("accent"), [{ center: add(knot, [0, 0, -0.002 * u]), rx: 0.011 * u, rz: 0.008 * u },
      { center: add(knot, [0, 0, 0.008 * u]), rx: 0.011 * u, rz: 0.009 * u }], { segments: 8, weights: only("chest"), side: [1, 0, 0], capStart: true, capEnd: true });
  }

  // ---- Head, face, ears --------------------------------------------------------------------
  const C = headCenter;
  const shape = document.face.shape;
  const headPoint = (phi: number, theta: number, lift = 0): V3 => add(C, mul(headShape(sphereDir(phi, theta), shape), R * (1 + lift)));
  const headWeights: WeightFn = (p) => p[1] < J.head[1] + 0.035 * u && p[2] < C[2] + 0.02 * u
    ? [[bone("head"), 0.6], [bone("neck"), 0.4]] : [[bone("head"), 1]];
  sheet(region("face"), lod.head[0], lod.head[1], () => Math.PI, (phi, theta) => headPoint(phi, theta), headWeights, undefined, C);
  for (const s of [1, -1]) {
    const ear = (x: number, scale: number): Ring => ({ center: add(C, [s * x * R, -0.16 * R, -0.06 * R]), rx: 0.13 * R * scale, rz: 0.24 * R * scale });
    loft(region("skin"), [ear(0.7, 1), ear(0.88, 1), ear(0.98, 0.75)], { segments: 10, weights: only("head"), side: [0, 0, 1], capEnd: true, capDepth: 0.01 * R });
  }

  // ---- Hair ----------------------------------------------------------------------------------
  const hair = document.hair;
  const volume = hair.volume;
  const lift = 0.07 + 0.05 * (volume - 1);
  const hairlineFront = hair.bangs === "side" ? 1.0 : 0.92;
  const backReach = hair.style === "short" ? 1.95 : 2.15;
  const phiMax = (theta: number) => hairlineFront + (backReach - hairlineFront) * ((1 - Math.cos(theta)) / 2) ** 1.15;
  const polarUv = (p: V3): [number, number] => {
    const d = sub(p, C);
    const theta = Math.atan2(d[0], d[2]);
    return [(theta / (Math.PI * 2) + 1) % 1 * 3, Math.acos(Math.max(-1, Math.min(1, d[1] / Math.hypot(...d)))) / Math.PI];
  };
  sheet(region("hair"), Math.max(8, lod.head[0] - 10), lod.head[1], phiMax, (phi, theta) => headPoint(phi, theta, lift - 0.025), headWeights,
    (_phi, _theta, p) => polarUv(p), C);

  // Hair chains (spring bones) for long locks.
  const headSphere = { bone: "head", offset: sub(C, J.head), radius: R * 1.08 };
  const backSphere = { bone: "chest", offset: [0, 0.02 * u, -0.025 * u] as V3, radius: 0.12 * u };
  const shoulderSpheres = [1, -1].map((s) => ({ bone: "chest", offset: [s * 0.12 * u, 0.13 * u, -0.01 * u] as V3, radius: 0.06 * u }));
  const hairChains: { name: string; theta: number; weights: WeightFn }[] = [];
  const makeChain = (name: string, from: V3, to: V3, segments: number, theta: number) => {
    const names: string[] = [];
    let parent = "head";
    for (let i = 0; i < segments; i++) {
      const id = `${name}${i}`;
      addBone(id, parent, lerp(from, to, i / segments));
      names.push(id);
      parent = id;
    }
    addBone(`${name}End`, parent, to);
    chains.push({ name, kind: "hair", parent: "head", bones: names, end: `${name}End`, colliders: [headSphere, backSphere, ...shoulderSpheres] });
    const joints = [{ bone: bone("head"), position: lerp(from, add(from, [0, 0.06 * u, 0]), 1) },
      ...names.map((id) => ({ bone: bone(id), position: bones[bone(id)].position })), { bone: bone(`${name}End`), position: to }];
    hairChains.push({ name, theta, weights: chainWeights(joints, 0.3) });
  };

  const length = hair.length;
  const longStyle = hair.style === "long";
  const fallTo = (start: V3, theta: number, drop: number, outward: number, back: number) => {
    // Long hair spreads over the shoulders and back as it falls.
    const out: V3 = [Math.sin(theta), 0, Math.cos(theta)];
    const backness = Math.max(0, -Math.cos(theta));
    return add(start, [out[0] * outward + (start[0] - C[0]) * 0.55 * backness, -drop, out[2] * outward - back - 0.03 * u * (1 - backness)]);
  };
  if (longStyle || hair.style === "bob") {
    const drop = longStyle ? (0.3 + 0.32 * length) * u : 0.1 * u;
    for (const [name, theta] of [["hairBackL", Math.PI - 0.85], ["hairBackC", Math.PI], ["hairBackR", Math.PI + 0.85]] as const) {
      const start = headPoint(1.85, theta, lift + 0.05);
      makeChain(name, start, fallTo(start, theta, drop, longStyle ? 0.04 * u : 0.025 * u, 0.025 * u), longStyle ? 3 : 2, theta);
    }
  }
  if (longStyle || hair.style === "bob") {
    for (const [name, theta] of [["hairSideL", 1.32], ["hairSideR", -1.32]] as const) {
      const start = headPoint(1.75, theta, lift + 0.08);
      makeChain(name, start, add(start, [Math.sign(theta) * 0.01 * u, -(longStyle ? 0.17 + 0.1 * length : 0.08) * u, 0.02 * u]), 2, theta);
    }
  }
  if (hair.style === "ponytail") {
    const tie = headPoint(1.55, Math.PI, lift + 0.12);
    makeChain("ponytail", add(tie, [0, -0.02 * u, -0.03 * u]), add(tie, [0, -(0.22 + 0.25 * length) * u, -0.09 * u]), 4, Math.PI);
  }
  const nearestChain = (theta: number) => {
    let best: (typeof hairChains)[number] | undefined;
    let distance = Infinity;
    for (const candidate of hairChains) {
      const d = Math.abs(Math.atan2(Math.sin(theta - candidate.theta), Math.cos(theta - candidate.theta)));
      if (d < distance) { distance = d; best = candidate; }
    }
    return best;
  };

  /**
   * One clump: a flat, tapering lock that follows the scalp from `root` along (φ, θ) keyframes
   * and may then fall freely. Cross-sections lie against the head (side axis tangent to the scalp).
   */
  const clump = (path: V3[], width: number, thickness: number, weights: WeightFn, seed: number, curlTip = 0, long = false) => {
    const steps = lod.clumpSteps;
    const points: V3[] = [];
    for (let i = 0; i <= steps; i++) {
      const t = (i / steps) * (path.length - 1);
      const k = Math.min(path.length - 2, Math.floor(t));
      const f = t - k;
      // Quadratic smoothing through the polyline (Chaikin-like blend).
      const a = path[Math.max(0, k - 1)], p0 = path[k], p1 = path[k + 1], c = path[Math.min(path.length - 1, k + 2)];
      const m0 = mul(sub(p1, a), 0.5), m1 = mul(sub(c, p0), 0.5);
      const f2 = f * f, f3 = f2 * f;
      points.push(add(add(mul(p0, 2 * f3 - 3 * f2 + 1), mul(m0, f3 - 2 * f2 + f)), add(mul(p1, -2 * f3 + 3 * f2), mul(m1, f3 - f2))));
    }
    const rings: Ring[] = points.map((p, i) => {
      const s = i / steps;
      const tangent = norm(sub(points[Math.min(steps, i + 1)], points[Math.max(0, i - 1)]));
      const outward = norm(sub(p, C));
      const side = norm(cross(tangent, outward));
      const taper = s < 0.15 ? 0.75 + s * 1.6 : long ? (1 - s ** 2.2) * 0.98 + 0.02 : (1 - s) ** 0.85 * 1.12;
      const curl = curlTip * smoothstep(0.65, 1, s);
      return { center: add(p, mul(outward, -curl * R)), rx: Math.max(0.0008, width * taper), rz: Math.max(0.0006, thickness * (0.4 + 0.6 * taper)),
        side, shape: (theta: number) => 1 - 0.25 * Math.abs(Math.sin(theta)) };
    });
    const startIndex = region("hair").vertexCount;
    loft(region("hair"), rings, { segments: lod.clumpRing, weights, capEnd: true, capStart: true, capDepth: 0.002 });
    // Clump uv: polar head mapping for the highlight, jittered per clump.
    const builder = region("hair");
    for (let v = startIndex; v < builder.vertexCount; v++) {
      const p: V3 = [builder.positions[v * 3], builder.positions[v * 3 + 1], builder.positions[v * 3 + 2]];
      const [uu, vv] = polarUv(p);
      builder.uvs[v * 2] = uu + random(seed) * 0.3;
      builder.uvs[v * 2 + 1] = vv;
    }
  };

  const hairWeights = (theta: number): WeightFn => nearestChain(theta)?.weights ?? headWeights;
  const scalp = (phi: number, theta: number, extra = 0) => headPoint(phi, theta, lift + extra);

  // Bangs.
  const bangCount = Math.round(9 * lod.hairDensity);
  for (let i = 0; i < bangCount; i++) {
    const f = (i + 0.5) / bangCount * 2 - 1;
    let theta0 = f * 0.62;
    let thetaTip = f * 0.95;
    if (hair.bangs === "split") thetaTip += Math.sign(f) * 0.12 * (1 - Math.abs(f));
    if (hair.bangs === "side") { theta0 = f * 0.62 - 0.25; thetaTip = theta0 * 1.1 + 0.35 * (1 - f) * 0.5; }
    const lengthJitter = (i % 2 ? 0.1 : 0) + random(i * 3.1) * 0.08;
    const tipPhi = (hair.bangs === "side" ? 1.38 - 0.25 * (f + 1) / 2 : 1.33) + lengthJitter - Math.abs(f) * 0.04;
    const path: V3[] = [];
    for (let k = 0; k <= 4; k++) {
      const t = k / 4;
      const phi = 0.2 + (tipPhi - 0.2) * t;
      const theta = theta0 + (thetaTip - theta0) * t;
      path.push(scalp(phi, theta, 0.05 * (1 - t) + 0.02 + (t > 0.7 ? 0.035 * (t - 0.7) / 0.3 : 0)));
    }
    clump(path, 0.17 * R * (1 + 0.15 * random(i)), 0.045 * R, headWeights, i, 0.03);
  }

  // Crown and back clumps.
  const backCount = Math.round((longStyle ? 13 : 11) * lod.hairDensity);
  for (let i = 0; i < backCount; i++) {
    const f = (i + 0.5) / backCount;
    const theta = 1.15 + f * (Math.PI * 2 - 2.3);
    const path: V3[] = [];
    const side = Math.abs(Math.sin(theta));
    const leavePhi = hair.style === "short" ? 1.9 + 0.1 * random(i) : 1.75 + 0.3 * (1 - side);
    for (let k = 0; k <= 3; k++) path.push(scalp(0.25 + (leavePhi - 0.25) * (k / 3), theta, 0.05 + 0.02 * (k / 3)));
    const start = path[path.length - 1];
    const chainFor = nearestChain(theta);
    if (longStyle) {
      const drop = (0.3 + 0.32 * length) * u * (0.92 + 0.12 * random(i + 9));
      const tip = fallTo(start, theta, drop, 0.045 * u, 0.025 * u);
      path.push(lerp(start, tip, 0.35), lerp(start, tip, 0.7), tip);
    } else if (hair.style === "bob") {
      const tip = fallTo(start, theta, 0.11 * u, 0.03 * u, 0.0);
      path.push(lerp(start, tip, 0.5), add(tip, mul(norm(sub(C, tip)), 0.02 * u)));
    } else if (hair.style === "short") {
      path.push(add(start, [Math.sin(theta) * 0.01 * u, -0.03 * u, Math.cos(theta) * 0.01 * u]));
    } else {
      const tie = scalp(1.55, Math.PI, 0.12);
      path.splice(1, path.length - 1, lerp(path[0], tie, 0.5), tie);
    }
    clump(path, (longStyle ? 0.6 : 0.42) * R * (0.9 + 0.2 * random(i + 7)), 0.08 * R, chainFor ? chainFor.weights : headWeights, i + 40, hair.style === "bob" ? 0.04 : 0.02, longStyle);
  }
  // Under-layer: broad locks just inside the outer layer so no shirt shows between clumps.
  if (longStyle || hair.style === "bob") {
    const under = Math.round(7 * lod.hairDensity);
    for (let i = 0; i < under; i++) {
      const theta = 1.9 + ((i + 0.5) / under) * (Math.PI * 2 - 3.8);
      const start = scalp(1.8, theta, 0.0);
      const chainFor = nearestChain(theta);
      const drop = longStyle ? (0.28 + 0.3 * length) * u : 0.09 * u;
      const tip = fallTo(start, theta, drop, 0.02 * u, 0.015 * u);
      clump([scalp(1.2, theta, -0.01), start, lerp(start, tip, 0.5), tip], 0.8 * R, 0.06 * R, chainFor ? chainFor.weights : headWeights, i + 120, 0, longStyle);
    }
  }
  // Side locks framing the face.
  for (const s of [1, -1]) {
    const theta = s * 1.32;
    const chainFor = nearestChain(theta);
    for (let j = 0; j < 3; j++) {
      const th = theta - s * 0.12 * j;
      const path = [scalp(0.35, s * 0.9, 0.06), scalp(1.0, s * 1.2, 0.07), scalp(1.6 + 0.05 * j, th, 0.09)];
      const start = path[path.length - 1];
      const drop = (longStyle ? 0.17 + 0.1 * length - 0.03 * j : hair.style === "bob" ? 0.08 : 0.03) * u;
      path.push(add(start, [s * 0.004 * u, -drop * 0.55, 0.012 * u]), add(start, [s * 0.006 * u, -drop, 0.02 * u]));
      clump(path, (0.3 - 0.05 * j) * R, 0.06 * R, chainFor?.weights ?? headWeights, 80 + j + (s > 0 ? 0 : 5), 0.02);
    }
  }
  if (hair.style === "ponytail") {
    const tail = hairChains.find((candidate) => candidate.name === "ponytail")!;
    const tie = scalp(1.55, Math.PI, 0.12);
    for (let i = 0; i < Math.round(7 * lod.hairDensity); i++) {
      const a = (i / 7) * Math.PI * 2;
      const tip = add(tie, [Math.sin(a) * 0.03 * u, -(0.22 + 0.25 * length) * u * (0.85 + 0.2 * random(i + 60)), -0.09 * u + Math.cos(a) * 0.03 * u]);
      clump([add(tie, [0, 0.01 * u, 0.01 * u]), add(tie, [Math.sin(a) * 0.035 * u, -0.06 * u, -0.06 * u]), lerp(tie, tip, 0.6), tip], 0.2 * R, 0.09 * R, tail.weights, 60 + i);
    }
  }

  // ---- Accessories -------------------------------------------------------------------------
  for (const [i, accessory] of document.outfit.accessories.entries()) {
    if (accessory.type === "ribbon") {
      const knot = scalp(1.45, Math.PI * 0.86, 0.16);
      const outward = norm(sub(knot, C));
      const sideAxis = norm(cross([0, 1, 0], outward));
      const loop = (s: number): Ring[] => [0, 0.5, 1].map((t) => ({
        center: add(knot, add(mul(sideAxis, s * (0.012 + 0.06 * Math.sin(t * Math.PI * 0.9)) * u), [0, (0.03 * Math.sin(t * Math.PI) - 0.006 * t) * u, 0])),
        rx: 0.022 * u, rz: (0.03 - 0.01 * t) * u, side: [0, 1, 0],
      }));
      for (const s of [1, -1]) loft(region("accessory"), loop(s), { segments: 8, weights: only("head"), capEnd: true, capDepth: 0.003 * u });
      // Ribbon tails on their own spring chain.
      for (const s of [1, -1]) {
        const name = `ribbon${i}${s > 0 ? "L" : "R"}`;
        const from = add(knot, mul(sideAxis, s * 0.008 * u));
        const to = add(from, add(mul(sideAxis, s * 0.03 * u), [0, -0.16 * u, -0.02 * u]));
        makeChain(name, from, to, 2, Math.PI * 0.86);
        const tailWeights = hairChains[hairChains.length - 1].weights;
        loft(region("accessory"), [0, 0.5, 1].map((t) => ({ center: lerp(from, to, t), rx: (0.02 + 0.008 * t) * u, rz: 0.004 * u, side: sideAxis } as Ring)),
          { segments: 6, weights: tailWeights, capStart: true, capEnd: true });
      }
      loft(region("accessory"), [{ center: add(knot, mul(outward, -0.006 * u)), rx: 0.012 * u, rz: 0.012 * u }, { center: add(knot, mul(outward, 0.008 * u)), rx: 0.011 * u, rz: 0.011 * u }],
        { segments: 8, weights: only("head"), side: [0, 1, 0], capStart: true, capEnd: true });
    } else if (accessory.type === "hairclip") {
      const centre = scalp(0.95, 0.62, 0.09);
      for (const [dx, dy] of [[1, 1], [1, -1]]) {
        loft(region("accessory"), [{ center: add(centre, [-dx * 0.018 * u, -dy * 0.012 * u, 0]), rx: 0.0035 * u, rz: 0.003 * u },
          { center: add(centre, [dx * 0.018 * u, dy * 0.012 * u, 0]), rx: 0.0035 * u, rz: 0.003 * u }],
        { segments: 6, weights: only("head"), capStart: true, capEnd: true, side: [0, 0, 1] });
      }
    } else if (accessory.type === "scarf") {
      loft(region("accessory"), [-0.06, -0.02, 0.02].map((dy, k) => ({ center: add(J.neck, [0, dy * u, -0.004 * u]), rx: (0.068 - k * 0.006) * u, rz: (0.064 - k * 0.006) * u } as Ring)),
        { segments: S + 4, weights: chain("chest", "neck"), capStart: true, capEnd: true });
    }
  }

  return {
    rig: { bones, index, chains, joints, head: { center: C, radius: R }, height: b.height },
    regions,
  };
}


