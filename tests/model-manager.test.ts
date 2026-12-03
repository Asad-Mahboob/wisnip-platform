import { describe, expect, it } from "vitest";

import * as THREE from "three";

import { ModelManager, validateGLB } from "../app/runtime/visual/model-manager";

import { createSkinnedModelFixture } from "../app/runtime/visual/model-fixture";

async function setup() {
  const manager = new ModelManager();

  await manager.register("character", createSkinnedModelFixture());

  return manager;
}

describe("GLB validation", () => {
  it("accepts a valid GLB fixture", () => {
    expect(() => validateGLB(createSkinnedModelFixture())).not.toThrow();
  });

  it("rejects truncated files", () => {
    expect(() => validateGLB(new ArrayBuffer(8))).toThrow("Invalid GLB");
  });

  it("rejects incorrect signatures", () => {
    const buffer = createSkinnedModelFixture();

    new DataView(buffer).setUint32(0, 0, true);

    expect(() => validateGLB(buffer)).toThrow("signature");
  });

  it("rejects unsupported GLB versions", () => {
    const buffer = createSkinnedModelFixture();

    new DataView(buffer).setUint32(4, 1, true);

    expect(() => validateGLB(buffer)).toThrow("version 2");
  });

  it("rejects incorrect declared lengths", () => {
    const buffer = createSkinnedModelFixture();

    new DataView(buffer).setUint32(8, 100, true);

    expect(() => validateGLB(buffer)).toThrow("declared length");
  });
});

describe("Model Manager", () => {
  it("parses and registers a real GLB", async () => {
    const manager = await setup();

    try {
      expect(manager.has("character")).toBe(true);

      expect(manager.getDiagnostics().models).toBe(1);
    } finally {
      manager.dispose();
    }
  });

  it("exposes skeletal bones", async () => {
    const manager = await setup();

    try {
      const instance = manager.instantiate("character");

      expect(instance.getBone("RootBone")).toBeInstanceOf(THREE.Bone);

      expect(instance.getBone("UpperBone")).toBeInstanceOf(THREE.Bone);
    } finally {
      manager.dispose();
    }
  });

  it("creates independent skeletons", async () => {
    const manager = await setup();

    try {
      const first = manager.instantiate("character");

      const second = manager.instantiate("character");

      expect(first.getBone("UpperBone")).not.toBe(second.getBone("UpperBone"));

      first.setBoneRotation("UpperBone", 0, 0, 0.75);

      expect(first.getBone("UpperBone").rotation.z).toBeCloseTo(0.75);

      expect(second.getBone("UpperBone").rotation.z).toBeCloseTo(0);
    } finally {
      manager.dispose();
    }
  });

  it("applies node overrides to one instance without recoloring its shared mesh", async () => {
    const manager = await setup();
    try {
      const original = manager.instantiate("character");
      const meshPath = [...original.nodes].find(([, node]) => node.name === "SkinnedBody")?.[0];
      expect(meshPath).toBeDefined();
      const styled = manager.instantiate("character", { [meshPath!]: { position: [2, 1, 0], color: "#dca422", visible: false } });
      const mesh = styled.nodes.get(meshPath!) as THREE.SkinnedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
      const unchanged = original.nodes.get(meshPath!) as typeof mesh;
      expect(mesh.position.toArray()).toEqual([2, 1, 0]);
      expect(mesh.visible).toBe(false);
      expect(unchanged.visible).toBe(true);
      expect(mesh.geometry).toBe(unchanged.geometry);
      expect(mesh.material).not.toBe(unchanged.material);
      expect(mesh.material.color.getHexString()).toBe("dca422");
      styled.resetPose();
      expect(mesh.position.toArray()).toEqual([2, 1, 0]);
    } finally {
      manager.dispose();
    }
  });

  it("shares geometry between instances", async () => {
    const manager = await setup();

    try {
      const first = manager.instantiate("character");

      const second = manager.instantiate("character");

      const meshA = first.root.getObjectByName(
        "SkinnedBody",
      ) as THREE.SkinnedMesh;

      const meshB = second.root.getObjectByName(
        "SkinnedBody",
      ) as THREE.SkinnedMesh;

      expect(meshA.isSkinnedMesh).toBe(true);

      expect(meshA.geometry).toBe(meshB.geometry);

      expect(meshA.skeleton).not.toBe(meshB.skeleton);
    } finally {
      manager.dispose();
    }
  });

  it("deforms skinned vertices", async () => {
    const manager = await setup();

    try {
      const instance = manager.instantiate("character");

      const mesh = instance.root.getObjectByName(
        "SkinnedBody",
      ) as THREE.SkinnedMesh;

      instance.root.updateMatrixWorld(true);

      const before = mesh.getVertexPosition(4, new THREE.Vector3());

      instance.setBoneRotation("UpperBone", 0, 0, Math.PI / 2);

      instance.root.updateMatrixWorld(true);

      const after = mesh.getVertexPosition(4, new THREE.Vector3());

      expect(before.distanceTo(after)).toBeGreaterThan(0.5);
    } finally {
      manager.dispose();
    }
  });

  it("restores the original pose", async () => {
    const manager = await setup();

    try {
      const instance = manager.instantiate("character");

      instance.setBoneRotation("UpperBone", 0, 0, 1);

      instance.resetPose();

      expect(instance.getBone("UpperBone").rotation.z).toBeCloseTo(0);
    } finally {
      manager.dispose();
    }
  });

  it("samples embedded animations", async () => {
    const manager = await setup();

    try {
      const instance = manager.instantiate("character");

      instance.sampleAnimation("Bend", 1);

      expect(instance.getBone("UpperBone").rotation.z).toBeCloseTo(Math.PI / 4);
    } finally {
      manager.dispose();
    }
  });

  it("supports deterministic backward seeking", async () => {
    const manager = await setup();

    try {
      const instance = manager.instantiate("character");

      instance.sampleAnimation("Bend", 1);

      instance.sampleAnimation("Bend", 0);

      expect(instance.getBone("UpperBone").rotation.z).toBeCloseTo(0);
    } finally {
      manager.dispose();
    }
  });

  it("rejects unknown bones", async () => {
    const manager = await setup();

    try {
      const instance = manager.instantiate("character");

      expect(() => instance.getBone("missing")).toThrow("Unknown bone");
    } finally {
      manager.dispose();
    }
  });

  it("deduplicates model registration", async () => {
    const manager = new ModelManager();

    try {
      const buffer = createSkinnedModelFixture();

      await Promise.all([
        manager.register("character", buffer),
        manager.register("character", buffer),
      ]);

      expect(manager.getDiagnostics().models).toBe(1);
    } finally {
      manager.dispose();
    }
  });

  it("releases individual instances", async () => {
    const manager = await setup();

    try {
      const first = manager.instantiate("character");

      const second = manager.instantiate("character");

      first.dispose();

      expect(manager.getDiagnostics().instances).toBe(1);

      expect(second.getBone("UpperBone")).toBeDefined();
    } finally {
      manager.dispose();
    }
  });

  it("releases all registered models", async () => {
    const manager = await setup();

    manager.instantiate("character");

    manager.dispose();

    expect(manager.getDiagnostics().models).toBe(0);

    expect(manager.getDiagnostics().instances).toBe(0);
  });
});
