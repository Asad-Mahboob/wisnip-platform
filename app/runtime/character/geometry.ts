import * as THREE from "three";

// Skinned procedural geometry: lofted surfaces (sweeps of shaped cross-sections along a
// path) with per-vertex bone weights. Characters are built from these smooth, continuous
// surfaces, not from primitive boxes and spheres.

export type V3 = [number, number, number];
export type Weight = [bone: number, weight: number];
export type WeightFn = (point: V3) => Weight[];

export class SkinnedBuilder {
  positions: number[] = [];
  normals: number[] = [];
  uvs: number[] = [];
  skinIndex: number[] = [];
  skinWeight: number[] = [];
  indices: number[] = [];

  get vertexCount() { return this.positions.length / 3; }

  vertex(point: V3, uv: [number, number], weights: Weight[], normal: V3 = [0, 1, 0]): number {
    const sorted = weights.filter(([, w]) => w > 1e-4).sort((a, b) => b[1] - a[1]).slice(0, 4);
    const total = sorted.reduce((sum, [, w]) => sum + w, 0) || 1;
    this.positions.push(...point);
    this.normals.push(...normal);
    this.uvs.push(...uv);
    for (let i = 0; i < 4; i++) {
      this.skinIndex.push(sorted[i]?.[0] ?? 0);
      this.skinWeight.push(sorted[i] ? sorted[i][1] / total : 0);
    }
    return this.vertexCount - 1;
  }

  triangle(a: number, b: number, c: number) { this.indices.push(a, b, c); }

  append(other: SkinnedBuilder) {
    const offset = this.vertexCount;
    this.positions.push(...other.positions);
    this.normals.push(...other.normals);
    this.uvs.push(...other.uvs);
    this.skinIndex.push(...other.skinIndex);
    this.skinWeight.push(...other.skinWeight);
    for (const index of other.indices) this.indices.push(index + offset);
  }

  build(computeNormals = true): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(this.positions, 3));
    geometry.setAttribute("normal", new THREE.Float32BufferAttribute(this.normals, 3));
    geometry.setAttribute("uv", new THREE.Float32BufferAttribute(this.uvs, 2));
    geometry.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(this.skinIndex, 4));
    geometry.setAttribute("skinWeight", new THREE.Float32BufferAttribute(this.skinWeight, 4));
    geometry.setIndex(this.indices);
    if (computeNormals) geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
    return geometry;
  }
}

export type Ring = {
  center: V3;
  /** Radius along the ring's side axis and its front axis. */
  rx: number;
  rz: number;
  /** Radius multiplier by angle (0 = side axis, π/2 = front axis); shapes pleats, lens strands, jaw lines. */
  shape?: (theta: number) => number;
  /** Offset of the cross-section along the front axis (e.g. a chest sitting forward of the spine). */
  shift?: number;
  /** Per-ring side axis (hair clumps lie flat against the scalp, so their side axis turns along the path). */
  side?: V3;
  /** Explicit uv.y for this ring. */
  v?: number;
};

export type LoftOptions = {
  segments: number;
  weights: WeightFn;
  /** Preferred direction of the ring's side axis (default +X). */
  side?: V3;
  /** Direction treated as "front" for `rz` (default: the side axis crossed with the path). */
  capStart?: boolean;
  capEnd?: boolean;
  /** Close the cap to a point offset along the path instead of a flat disc. */
  capDepth?: number;
  /** Flip the winding (lofts whose path runs downward). */
  flip?: boolean;
  uv?: (ring: number, around: number) => [number, number];
};

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V3): V3 => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
export const vec = { sub, add, mul, dot, cross, norm, lerp: (a: V3, b: V3, t: number): V3 => add(a, mul(sub(b, a), t)) };

/** Sweeps rings along their centres. Outward-facing winding is enforced, so callers need not care about path direction. */
export function loft(builder: SkinnedBuilder, rings: Ring[], options: LoftOptions) {
  const { segments } = options;
  const start = builder.vertexCount;
  const local = new SkinnedBuilder();
  const frames = rings.map((ring, index) => {
    const prev = rings[Math.max(0, index - 1)].center, next = rings[Math.min(rings.length - 1, index + 1)].center;
    const tangent = norm(sub(next, prev));
    let side: V3 = ring.side ?? options.side ?? [1, 0, 0];
    if (Math.abs(dot(side, tangent)) > 0.95) side = Math.abs(tangent[1]) < 0.9 ? [0, 1, 0] : [0, 0, 1];
    const a = norm(sub(side, mul(tangent, dot(side, tangent))));
    const b = norm(cross(a, tangent));
    return { tangent, a, b };
  });
  for (const [r, ring] of rings.entries()) {
    const { a, b } = frames[r];
    const center = add(ring.center, mul(b, ring.shift ?? 0));
    for (let s = 0; s < segments; s++) {
      const theta = (s / segments) * Math.PI * 2;
      const k = ring.shape?.(theta) ?? 1;
      const point = add(center, add(mul(a, Math.cos(theta) * ring.rx * k), mul(b, Math.sin(theta) * ring.rz * k)));
      const uv = options.uv?.(r, s) ?? [s / segments, ring.v ?? r / Math.max(1, rings.length - 1)];
      local.vertex(point, uv, options.weights(point));
    }
  }
  for (let r = 0; r + 1 < rings.length; r++) {
    for (let s = 0; s < segments; s++) {
      const i0 = r * segments + s, i1 = r * segments + ((s + 1) % segments);
      const j0 = i0 + segments, j1 = i1 + segments;
      local.triangle(i0, j0, i1);
      local.triangle(i1, j0, j1);
    }
  }
  const cap = (ringIndex: number, end: boolean) => {
    const ring = rings[ringIndex];
    const { tangent, b } = frames[ringIndex];
    const center = add(add(ring.center, mul(b, ring.shift ?? 0)), mul(tangent, (end ? 1 : -1) * (options.capDepth ?? 0)));
    const c = local.vertex(center, [0.5, end ? 1 : 0], options.weights(center));
    const base = ringIndex * segments;
    for (let s = 0; s < segments; s++) {
      const i0 = base + s, i1 = base + ((s + 1) % segments);
      // Reverse the shared edge relative to the side triangle.
      if (!end) local.triangle(i0, i1, c); else local.triangle(i1, i0, c);
    }
  };
  if (options.capStart) cap(0, false);
  if (options.capEnd) cap(rings.length - 1, true);

  // Enforce outward winding: an area-weighted vote of every side triangle's normal against its
  // radial direction. (A single triangle is unreliable: next to a flaring ring, as at a rounded
  // shoulder, its normal runs along the path and the sign of the test is arbitrary.)
  if (rings.length > 1) {
    const p = (i: number): V3 => [local.positions[i * 3], local.positions[i * 3 + 1], local.positions[i * 3 + 2]];
    let vote = 0;
    const sideTriangles = (rings.length - 1) * segments * 2;
    for (let t = 0; t < sideTriangles; t++) {
      const i0 = local.indices[t * 3], j0 = local.indices[t * 3 + 1], i1 = local.indices[t * 3 + 2];
      const n = cross(sub(p(j0), p(i0)), sub(p(i1), p(i0)));
      const ring = Math.floor(i0 / segments);
      vote += dot(n, sub(p(i0), add(rings[ring].center, mul(frames[ring].b, rings[ring].shift ?? 0))));
    }
    const inward = vote < 0;
    if (inward !== !!options.flip) {
      for (let i = 0; i < local.indices.length; i += 3) {
        const t = local.indices[i + 1]; local.indices[i + 1] = local.indices[i + 2]; local.indices[i + 2] = t;
      }
    }
  }
  builder.append(local);
  return start;
}

/** Weights along a chain of joints: one bone per segment, blended across joints for smooth bends. */
export function chainWeights(joints: { bone: number; position: V3 }[], blend = 0.22): WeightFn {
  return (point) => {
    if (joints.length === 1) return [[joints[0].bone, 1]];
    let best = { segment: 0, f: 0, distance: Infinity };
    for (let k = 0; k + 1 < joints.length; k++) {
      const a = joints[k].position, b = joints[k + 1].position;
      const ab = sub(b, a);
      const f = Math.max(0, Math.min(1, dot(sub(point, a), ab) / Math.max(1e-9, dot(ab, ab))));
      const closest = add(a, mul(ab, f));
      const distance = Math.hypot(...sub(point, closest));
      if (distance < best.distance - 1e-9) best = { segment: k, f, distance };
    }
    const { segment, f } = best;
    const last = joints.length - 2;
    // Beyond the final joint the end bone owns the vertex.
    if (segment === last && f >= 1) return [[joints[last + 1].bone, 1]];
    const weights: Weight[] = [[joints[segment].bone, 1]];
    if (f < blend && segment > 0) {
      const w = 0.5 * (1 - f / blend);
      weights[0][1] = 1 - w;
      weights.push([joints[segment - 1].bone, w]);
    } else if (f > 1 - blend) {
      const w = 0.5 * ((f - (1 - blend)) / blend);
      weights[0][1] = 1 - w;
      weights.push([joints[segment + 1].bone, w]);
    }
    return weights;
  };
}

export const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Deterministic pseudo-random in [0, 1). */
export function random(seed: number) {
  const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}
