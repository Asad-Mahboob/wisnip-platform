import * as THREE from "three";
import type { CharacterDocument } from "../../character/definition";
import { buildProceduralCharacter, LODS, REGIONS, type Lod, type Region, type RigDefinition } from "./procedural";

// Geometry is a function of shape-affecting fields only (proportions, hair and outfit styles,
// level of detail), not of colours, so every instance of a character — and recoloured
// variants of it — share one set of GPU buffers. Entries are reference counted and freed when
// the last instance is disposed.

export type SharedGeometry = {
  key: string;
  rig: RigDefinition;
  regions: Map<Region, THREE.BufferGeometry>;
  outline: THREE.BufferGeometry;
  triangles: number;
  vertices: number;
  buildMs: number;
  references: number;
};

const cache = new Map<string, SharedGeometry>();

export function geometryKey(document: CharacterDocument, lod: keyof typeof LODS): string {
  const { hair, outfit, face, body } = document;
  return JSON.stringify([lod, body, face.shape, hair.style, hair.bangs, hair.length, hair.volume,
    outfit.top.style, outfit.bottom.style, outfit.accessories.map((item) => item.type)]);
}

function mergeOutline(regions: Map<Region, THREE.BufferGeometry>): THREE.BufferGeometry {
  let vertices = 0, indices = 0;
  for (const geometry of regions.values()) { vertices += geometry.attributes.position.count; indices += geometry.index!.count; }
  const position = new Float32Array(vertices * 3), normal = new Float32Array(vertices * 3);
  const skinIndex = new Uint16Array(vertices * 4), skinWeight = new Float32Array(vertices * 4), region = new Float32Array(vertices);
  const index = new Uint32Array(indices);
  let v = 0, i = 0;
  for (const [name, geometry] of regions) {
    const count = geometry.attributes.position.count;
    position.set(geometry.attributes.position.array as Float32Array, v * 3);
    normal.set(geometry.attributes.normal.array as Float32Array, v * 3);
    skinIndex.set(geometry.attributes.skinIndex.array as Uint16Array, v * 4);
    skinWeight.set(geometry.attributes.skinWeight.array as Float32Array, v * 4);
    region.fill(REGIONS.indexOf(name), v, v + count);
    const source = geometry.index!.array;
    for (let k = 0; k < source.length; k++) index[i + k] = source[k] + v;
    v += count; i += source.length;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(position, 3));
  geometry.setAttribute("normal", new THREE.BufferAttribute(normal, 3));
  geometry.setAttribute("skinIndex", new THREE.BufferAttribute(skinIndex, 4));
  geometry.setAttribute("skinWeight", new THREE.BufferAttribute(skinWeight, 4));
  geometry.setAttribute("region", new THREE.BufferAttribute(region, 1));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  geometry.computeBoundingSphere();
  return geometry;
}

export function acquireGeometry(document: CharacterDocument, lodName: keyof typeof LODS): SharedGeometry {
  const key = geometryKey(document, lodName);
  const existing = cache.get(key);
  if (existing) { existing.references++; return existing; }
  const started = performance.now();
  const lod: Lod = LODS[lodName];
  const built = buildProceduralCharacter(document, lod);
  const regions = new Map<Region, THREE.BufferGeometry>();
  let triangles = 0, vertices = 0;
  for (const [name, builder] of built.regions) {
    if (!builder.indices.length) continue;
    const geometry = builder.build();
    regions.set(name, geometry);
    triangles += builder.indices.length / 3;
    vertices += builder.vertexCount;
  }
  const entry: SharedGeometry = { key, rig: built.rig, regions, outline: mergeOutline(regions), triangles, vertices,
    buildMs: performance.now() - started, references: 1 };
  cache.set(key, entry);
  return entry;
}

export function releaseGeometry(entry: SharedGeometry) {
  entry.references--;
  if (entry.references > 0) return;
  for (const geometry of entry.regions.values()) geometry.dispose();
  entry.outline.dispose();
  cache.delete(entry.key);
}

export function geometryCacheDiagnostics() {
  return { entries: cache.size, references: [...cache.values()].reduce((sum, entry) => sum + entry.references, 0) };
}
