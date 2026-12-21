import * as THREE from "three";
import type { CharacterDocument } from "../../character/definition";
import { FACE_CHANNELS, type FaceState } from "../../character/face";
import { JOINT_PARENT, JOINTS } from "../../character/joints";
import { jointPositions, type RigDefinition } from "./procedural";
import type { CharacterQuality } from "./instance";

export function nativeRig(document: CharacterDocument): RigDefinition {
  const { joints, headCenter, headRadius } = jointPositions(document);
  Object.assign(joints, document.geometry?.joints);
  for (const name of JOINTS) {
    const parent = JOINT_PARENT[name];
    if (parent && joints[name].every((v, i) => Math.abs(v - joints[parent][i]) < 1e-6))
      throw new Error("Zero-length bind segment at " + name);
  }
  const rig: RigDefinition = {
    bones: JOINTS.map(name => ({ name, parent: JOINT_PARENT[name], position: joints[name] })),
    index: new Map(JOINTS.map((name, i) => [name, i])), chains: [], joints,
    head: document.geometry?.head ?? { center: headCenter, radius: headRadius }, height: document.body.height,
  };
  for (const { name, kind, parent, points } of document.geometry?.chains ?? []) {
    const names = points.map((_, i) => name + ":" + i);
    points.forEach((position, i) => {
      rig.index.set(names[i], rig.bones.length);
      rig.bones.push({ name: names[i], parent: i ? names[i-1] : parent, position });
    });
    rig.chains.push({ name, kind, parent, bones: names.slice(0,-1), end: names[names.length-1], colliders: [] });
  }
  return rig;
}

type Disposable = { dispose(): void };
type Frame = { time: number; face: FaceState };
export type GeometryFactory = (api: {
  document: CharacterDocument; parameters: Record<string, unknown>; quality: CharacterQuality;
  index(name: string): number;
  position(name: string): THREE.Vector3;
  add(object: THREE.Object3D, joint?: string): void;
  own<T extends Disposable>(resource: T): T;
}) => void | { update?(frame: Frame): void };

function validateSkin(g: THREE.BufferGeometry, count: number) {
  const { position, skinIndex, skinWeight } = g.attributes;
  if (!position || !skinIndex || !skinWeight || skinIndex.itemSize !== 4 || skinWeight.itemSize !== 4 ||
    position.count !== skinIndex.count || position.count !== skinWeight.count)
    throw new Error("Provide four skin indices and weights per vertex.");
  for (let i = 0; i < position.count; i++) {
    let sum = 0;
    for (let j = 0; j < 4; j++) {
      const index = skinIndex.getComponent(i, j), weight = skinWeight.getComponent(i, j);
      if (!Number.isInteger(index) || index < 0 || index >= count || !Number.isFinite(weight) || weight < 0)
        throw new Error("Invalid skin assignment at vertex " + i);
      sum += weight;
    }
    if (Math.abs(sum - 1) > 0.001) throw new Error("Skin weights must sum to one at vertex " + i);
  }
}

// The module has already been loaded through the visual sandbox's pinned dependency map.
// No source evaluation or clock lives in the character runtime.
export function buildGeometry(factory: GeometryFactory, document: CharacterDocument, parameters: Record<string, unknown>,
  quality: CharacterQuality, rig: RigDefinition, skeleton: THREE.Skeleton, body: THREE.Group) {
  const start = performance.now();
  const owned = new Set<Disposable>(), materials = new Set<THREE.Material>(), textures = new Set<THREE.Texture>();
  const morphs: ((face: FaceState) => void)[] = [];
  let triangles = 0, vertices = 0, drawCalls = 0;
  const own = <T extends Disposable>(resource: T) => { owned.add(resource); return resource; };
  const index = (name: string) => {
    const i = rig.index.get(name);
    if (i === undefined) throw new Error("Unknown rig bone " + name);
    return i;
  };
  const texture = (value: unknown) => {
    if (value instanceof THREE.Texture) textures.add(own(value));
    else if (Array.isArray(value)) for (const item of value) if (item instanceof THREE.Texture) textures.add(own(item));
  };
  const add = (object: THREE.Object3D, joint?: string) => {
    if (!object?.isObject3D || object.parent) throw new Error("Add an unattached Three.js object.");
    object.traverse(node => {
      const mesh = node as THREE.Mesh;
      if (!mesh.geometry) return;
      const g = own(mesh.geometry);
      const list = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const material of list) {
        if (materials.has(material)) continue;
        materials.add(own(material));
        Object.values(material).forEach(texture);
        if (material instanceof THREE.ShaderMaterial) Object.values(material.uniforms).forEach(u => texture(u.value));
      }
      if (mesh instanceof THREE.InstancedMesh) own(mesh);
      if (mesh instanceof THREE.SkinnedMesh) {
        if (joint || mesh !== object) throw new Error("Add skinned meshes directly in character bind space.");
        validateSkin(g, rig.bones.length);
        mesh.bind(skeleton, new THREE.Matrix4());
        mesh.frustumCulled = false;
      }
      const influences = mesh.morphTargetInfluences;
      if (influences) for (const channel of FACE_CHANNELS) {
        const slot = mesh.morphTargetDictionary?.[channel];
        if (slot !== undefined) morphs.push(face => { influences[slot] = face[channel] ?? 0; });
      }
      vertices += g.attributes.position?.count ?? 0;
      if (mesh.isMesh) triangles += (g.index?.count ?? g.attributes.position?.count ?? 0) / 3 *
        (mesh instanceof THREE.InstancedMesh ? mesh.count : 1);
      drawCalls += Array.isArray(mesh.material) ? g.groups.length : 1;
    });
    (joint ? skeleton.bones[index(joint)] : body).add(object);
  };
  const dispose = () => {
    for (const item of owned) {
      try { item.dispose(); } catch (error) { console.error("Geometry cleanup failed", error); }
    }
    owned.clear();
  };
  try {
    const result = factory({ document: structuredClone(document), parameters: structuredClone(parameters), quality,
      index, position: name => new THREE.Vector3(...rig.bones[index(name)].position), add, own });
    if (result && (typeof result !== "object" || "then" in result || (result.update && typeof result.update !== "function")))
      throw new Error("Geometry modules must build synchronously and may return { update }.");
    if (!drawCalls) throw new Error("Geometry factory added no renderable objects.");
    return {
      dispose, materials, triangles, vertices, drawCalls, textures: textures.size, buildMs: performance.now() - start,
      update(time: number, face: FaceState) {
        for (const apply of morphs) apply(face);
        result?.update?.({ time, face });
      },
    };
  } catch (error) { dispose(); throw error; }
}
