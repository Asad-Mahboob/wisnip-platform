import type { ModelOverrides } from "../../resources/model-overrides";
import * as THREE from "three";

import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

import { clone as cloneSkeleton } from "three/addons/utils/SkeletonUtils.js";

import type { GLTF } from "three/addons/loaders/GLTFLoader.js";

export type ModelInstance = {
  root: THREE.Object3D;

  nodes: Map<string, THREE.Object3D>;

  bones: Map<string, THREE.Bone>;

  animations: THREE.AnimationClip[];

  mixer: THREE.AnimationMixer;

  getBone(name: string): THREE.Bone;

  setBoneRotation(name: string, x: number, y: number, z: number): void;

  resetPose(): void;

  sampleAnimation(name: string, time: number, loop?: boolean): void;

  dispose(): void;
};

type ModelEntry = {
  model: GLTF;
  instances: number;
};

function disposeModel(root: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>();

  const materials = new Set<THREE.Material>();

  const textures = new Set<THREE.Texture>();

  const skeletons = new Set<THREE.Skeleton>();

  root.traverse((object) => {
    const mesh = object as THREE.Mesh;

    if (mesh.isMesh) {
      if (mesh.geometry) {
        geometries.add(mesh.geometry);
      }

      const list = Array.isArray(mesh.material)
        ? mesh.material
        : [mesh.material];

      for (const material of list) {
        if (!material) continue;

        materials.add(material);

        for (const value of Object.values(material)) {
          if (value instanceof THREE.Texture) {
            textures.add(value);
          }
        }
      }
    }

    const skinned = object as THREE.SkinnedMesh;

    if (skinned.isSkinnedMesh) {
      skeletons.add(skinned.skeleton);
    }
  });

  for (const skeleton of skeletons) {
    skeleton.dispose();
  }

  for (const geometry of geometries) {
    geometry.dispose();
  }

  for (const material of materials) {
    material.dispose();
  }

  for (const texture of textures) {
    texture.dispose();
  }
}

export function validateGLB(buffer: ArrayBuffer): void {
  if (buffer.byteLength < 20) {
    throw new Error("Invalid GLB file.");
  }

  const view = new DataView(buffer);

  if (view.getUint32(0, true) !== 0x46546c67) {
    throw new Error("Invalid GLB signature.");
  }

  if (view.getUint32(4, true) !== 2) {
    throw new Error("Only GLB version 2 is supported.");
  }

  if (view.getUint32(8, true) !== buffer.byteLength) {
    throw new Error("Invalid GLB declared length.");
  }

  const jsonLength = view.getUint32(12, true);

  const jsonType = view.getUint32(16, true);

  if (jsonType !== 0x4e4f534a || jsonLength > buffer.byteLength - 20) {
    throw new Error("Invalid GLB JSON chunk.");
  }

  const json = JSON.parse(
    new TextDecoder().decode(new Uint8Array(buffer, 20, jsonLength)),
  );

  const resources = [...(json.buffers ?? []), ...(json.images ?? [])];

  for (const resource of resources) {
    if (typeof resource.uri === "string" && !resource.uri.startsWith("data:")) {
      throw new Error("External GLB dependencies are not supported.");
    }
  }

  const unsupported = new Set([
    "KHR_draco_mesh_compression",
    "EXT_meshopt_compression",
    "KHR_texture_basisu",
  ]);

  for (const extension of json.extensionsRequired ?? []) {
    if (unsupported.has(extension)) {
      throw new Error(`Unsupported GLB extension: ${extension}`);
    }
  }
}

export class ModelManager {
  private readonly models = new Map<string, ModelEntry>();

  private readonly pending = new Map<string, Promise<void>>();

  private readonly instances = new Set<ModelInstance>();

  private disposed = false;

  private assertAvailable(): void {
    if (this.disposed) {
      throw new Error("Model Manager has been disposed.");
    }
  }

  async register(id: string, buffer: ArrayBuffer): Promise<void> {
    this.assertAvailable();

    if (this.models.has(id)) return;

    const existing = this.pending.get(id);

    if (existing) return existing;

    validateGLB(buffer);

    const loader = new GLTFLoader();

    const task = loader
      .parseAsync(buffer, "")
      .then((model) => {
        if (this.disposed) {
          disposeModel(model.scene);

          throw new Error("Model Manager was disposed during loading.");
        }

        this.models.set(id, {
          model,
          instances: 0,
        });
      })
      .finally(() => {
        this.pending.delete(id);
      });

    this.pending.set(id, task);

    return task;
  }

  has(id: string): boolean {
    return this.models.has(id);
  }

  instantiate(id: string, overrides?: ModelOverrides): ModelInstance {
    this.assertAvailable();

    const entry = this.models.get(id);

    if (!entry) {
      throw new Error(`Model "${id}" has not been prepared.`);
    }

    const root = cloneSkeleton(entry.model.scene);

    const nodes = new Map<string, THREE.Object3D>();
    const pending = [{ path: "0", object: root }];
    while (pending.length) {
      const { path, object } = pending.pop()!;
      nodes.set(path, object);
      for (let index = object.children.length - 1; index >= 0; index--) {
        pending.push({ path: path + "/" + index, object: object.children[index] });
      }
    }
    const materials = new Set<THREE.Material>();
    for (const [path, override] of Object.entries(overrides ?? {})) {
      const object = nodes.get(path);
      if (!object) continue;
      if (override.position) object.position.fromArray(override.position);
      if (override.rotation) object.rotation.set(...override.rotation);
      if (override.scale) object.scale.fromArray(override.scale);
      if (override.visible !== undefined) object.visible = override.visible;
      if ((object as THREE.Mesh).isMesh && override.color) {
        const mesh = object as THREE.Mesh;
        const recolor = (material: THREE.Material) => {
          if (!("color" in material) || !(material.color instanceof THREE.Color)) return material;
          const clone = material.clone() as THREE.MeshStandardMaterial;
          clone.color.set(override.color!);
          materials.add(clone);
          return clone;
        };
        mesh.material = Array.isArray(mesh.material) ? mesh.material.map(recolor) : recolor(mesh.material);
      }
    }
    const mixer = new THREE.AnimationMixer(root);

    const bones = new Map<string, THREE.Bone>();

    const skeletons = new Set<THREE.Skeleton>();

    const restPose = new Map<
      THREE.Object3D,
      {
        position: THREE.Vector3;
        quaternion: THREE.Quaternion;
        scale: THREE.Vector3;
      }
    >();

    root.traverse((object) => {
      restPose.set(object, {
        position: object.position.clone(),
        quaternion: object.quaternion.clone(),
        scale: object.scale.clone(),
      });

      if ((object as THREE.Bone).isBone) {
        if (!bones.has(object.name)) {
          bones.set(object.name, object as THREE.Bone);
        }
      }

      if ((object as THREE.SkinnedMesh).isSkinnedMesh) {
        skeletons.add((object as THREE.SkinnedMesh).skeleton);
      }
    });

    const animations = entry.model.animations;

    let released = false;

    function assertInstance(): void {
      if (released) {
        throw new Error("Model instance has been disposed.");
      }
    }

    const getBone = (name: string): THREE.Bone => {
      assertInstance();

      const bone = bones.get(name);

      if (!bone) {
        throw new Error(`Unknown bone: ${name}`);
      }

      return bone;
    };

    const resetPose = () => {
      assertInstance();

      mixer.stopAllAction();

      for (const [object, pose] of restPose) {
        object.position.copy(pose.position);

        object.quaternion.copy(pose.quaternion);

        object.scale.copy(pose.scale);
      }

      root.updateMatrixWorld(true);
    };

    const instance: ModelInstance = {
      root,
      nodes,

      bones,

      animations,

      mixer,

      getBone,

      setBoneRotation(name, x, y, z) {
        if (![x, y, z].every(Number.isFinite)) {
          throw new Error("Invalid bone rotation.");
        }

        getBone(name).rotation.set(x, y, z);
      },

      resetPose,

      sampleAnimation(name, time, loop = true) {
        assertInstance();

        if (!Number.isFinite(time)) {
          throw new Error("Invalid animation time.");
        }

        const clip = animations.find((animation) => animation.name === name);

        if (!clip) {
          throw new Error(`Unknown animation: ${name}`);
        }

        resetPose();

        const action = mixer.clipAction(clip);

        action.reset();

        action.setLoop(THREE.LoopOnce, 1);

        action.clampWhenFinished = true;

        action.play();

        const duration = clip.duration;

        const sampleTime =
          loop && duration > 0
            ? ((time % duration) + duration) % duration
            : Math.min(duration, Math.max(0, time));

        mixer.setTime(sampleTime);

        root.updateMatrixWorld(true);
      },

      dispose: () => {
        if (released) return;

        released = true;

        mixer.stopAllAction();

        mixer.uncacheRoot(root);

        root.removeFromParent();

        for (const skeleton of skeletons) {
          skeleton.dispose();
        }

        for (const material of materials) material.dispose();
        materials.clear();
        nodes.clear();
        bones.clear();

        restPose.clear();

        root.clear();

        entry.instances--;

        this.instances.delete(instance);
      },
    };

    entry.instances++;

    this.instances.add(instance);

    return instance;
  }

  getDiagnostics() {
    return {
      models: this.models.size,

      pending: this.pending.size,

      instances: this.instances.size,

      animations: Array.from(this.models.values()).reduce(
        (total, entry) => total + entry.model.animations.length,
        0,
      ),
    };
  }

  dispose(): void {
    if (this.disposed) return;

    this.disposed = true;

    for (const instance of [...this.instances]) {
      instance.dispose();
    }

    for (const entry of this.models.values()) {
      disposeModel(entry.model.scene);
    }

    this.models.clear();

    this.pending.clear();
  }
}
