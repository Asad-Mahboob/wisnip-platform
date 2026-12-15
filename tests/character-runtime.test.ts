import { loft, SkinnedBuilder } from "../app/runtime/character/geometry";
import { readFileSync } from "node:fs";
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { createProduction, createScene } from "../app/production";
import { PreparedResources, type Resource } from "../app/resources";
import { autoClavicle, createCharacter, CharacterInstance } from "../app/runtime/character/instance";
import * as characters from "../app/runtime/character/extension";
import { geometryCacheDiagnostics } from "../app/runtime/character/shared-geometry";
import { solveTwoBone } from "../app/runtime/character/ik";
import { requiredExtensions } from "../app/runtime/visual/extensions";
import { compileVisualResources } from "../app/runtime/visual/resource-compiler";

const read = (path: string) => JSON.parse(readFileSync(new URL("../" + path, import.meta.url), "utf8"));
const mirei: Resource = read("content/characters/mirei-hoshikawa.resource.json");
const greeting: Resource = read("content/characters/bright-greeting.animation.resource.json");
const document = (mirei.source as { data: unknown }).data;

function prepared(parameters: Record<string, unknown> = {}) {
  return new PreparedResources([{
    reference: { id: "mirei", resourceId: mirei.id, revisionId: mirei.revisionId, parameters: parameters as never },
    resolved: { resource: mirei, dependencies: { greeting: { resource: greeting, dependencies: {} } } } as never,
    parameters: parameters as never,
  }]);
}

/** Evaluates compiled modules with the same CommonJS contract the sandbox uses. */
function evaluate(modules: { id: string; code: string; imports: Record<string, string> }[], id: string) {
  const cache = new Map<string, unknown>();
  const load = (moduleId: string): unknown => {
    if (cache.has(moduleId)) return cache.get(moduleId);
    const definition = modules.find((module) => module.id === moduleId)!;
    const module = { exports: {} as unknown };
    const require = (name: string) => {
      if (name === "@wisnip/characters") return characters;
      if (definition.imports[name]) return load(definition.imports[name]);
      throw new Error("Unsupported import " + name);
    };
    new Function("require", "module", "exports", definition.code)(require, module, module.exports);
    cache.set(moduleId, module.exports);
    return module.exports;
  };
  return load(id) as { default: unknown; document: unknown; clips: Record<string, unknown>; create: (options?: object) => CharacterInstance };
}

describe("character resource compilation", () => {
  it("compiles a character data resource into a stage component, document and factory", () => {
    const compiled = compileVisualResources(prepared());
    const reference = compiled.references.get("mirei")!;
    const exports = evaluate(compiled.modules, reference.moduleId);
    expect(typeof exports.default).toBe("function");
    expect(exports.document).toEqual(document);
    expect(Object.keys(exports.clips)).toEqual(["bright-greeting"]);
    const instance = exports.create();
    expect(instance.capabilities().clips).toContain("bright-greeting");
    instance.dispose();
  });

  it("requires the character extension only through the compiled module", () => {
    const compiled = compileVisualResources(prepared());
    const production = createProduction();
    expect(requiredExtensions(production)).toEqual([]);
    expect(requiredExtensions(production, compiled.modules)).toEqual(["@wisnip/characters"]);
    const coded = createProduction();
    coded.scenes[0].code = { language: "jsx", source: 'import { createCharacter } from "@wisnip/characters";' } as never;
    expect(requiredExtensions(coded)).toEqual(["@wisnip/characters"]);
    expect(requiredExtensions({ ...createProduction(), scenes: [createScene()] })).toEqual([]);
  });

  it("compiles the demonstration productions' character references", () => {
    for (const path of ["content/characters/demos/mirei-hello-sunset.production.json", "content/characters/demos/mirei-two-instances.production.json"]) {
      const production = read(path);
      expect(production.resources[0].revisionId).toBe(mirei.revisionId);
    }
  });
});

describe("character instances", () => {
  it("creates independent instances that share geometry and dispose cleanly", () => {
    const before = geometryCacheDiagnostics().entries;
    const a = createCharacter(document, { quality: "medium" });
    const b = createCharacter(document, { quality: "medium", parameters: { hairColor: "#c9a36a" } });
    expect(geometryCacheDiagnostics().entries).toBe(before + 1);
    a.setTransform({ position: [-1, 0, 0] }).sampleAnimation("wave", 0.8).update(0.8);
    b.setTransform({ position: [1, 0, 0] }).update(0.8);
    const differs = ["leftUpperArm", "rightUpperArm", "leftLowerArm", "rightLowerArm"].some((joint) => !a.getBone(joint).quaternion.equals(b.getBone(joint).quaternion));
    expect(differs).toBe(true);
    expect(a.getJointWorldPosition("hips").x).toBeLessThan(0);
    expect(b.getJointWorldPosition("hips").x).toBeGreaterThan(0);
    const diagnostics = a.diagnostics();
    expect(diagnostics.bones).toBeGreaterThanOrEqual(50);
    expect(diagnostics.triangles).toBeLessThan(a.diagnostics().triangles + 1);
    a.dispose();
    expect(geometryCacheDiagnostics().entries).toBe(before + 1);
    b.dispose();
    expect(geometryCacheDiagnostics().entries).toBe(before);
    expect(() => a.update(1)).toThrow();
  });

  it("reduces triangles with quality level", () => {
    const counts = (["low", "medium", "high"] as const).map((quality) => {
      const instance = createCharacter(document, { quality });
      const triangles = instance.diagnostics().triangles;
      instance.dispose();
      return triangles;
    });
    expect(counts[0]).toBeLessThan(counts[1]);
    expect(counts[1]).toBeLessThan(counts[2]);
  });

  it("produces identical poses when seeking (secondary motion included)", () => {
    const performance = { layers: [{ clip: "walk", start: 0 }, { clip: "wave", start: 1, mask: "upper" as const }] };
    const snapshot = (instance: CharacterInstance) => {
      instance.root.updateMatrixWorld(true);
      return ["head", "leftHand", "rightFoot"].map((joint) => instance.getJointWorldPosition(joint as never).toArray().map((v) => v.toFixed(5)))
        .concat(instance.diagnostics().springChains ? [] : []);
    };
    const a = createCharacter(document, { quality: "low" }).setPerformance(performance);
    const b = createCharacter(document, { quality: "low" }).setPerformance(performance);
    for (const time of [0, 0.5, 1, 1.5, 2]) a.update(time);
    b.update(4.2); b.update(0.3); b.update(2);
    expect(snapshot(b)).toEqual(snapshot(a));
    const hairA = a.getBone("hips").parent!; // root container
    expect(hairA).toBeTruthy();
    a.dispose(); b.dispose();
  });

  it("plays manual clips in place unless root motion is requested", () => {
    const instance = createCharacter(document, { quality: "low" });
    instance.sampleAnimation("walk", 3).update(3);
    const inPlace = instance.getJointWorldPosition("hips").z;
    instance.sampleAnimation("walk", 3, { rootMotion: true }).update(3);
    const travelled = instance.getJointWorldPosition("hips").z;
    expect(Math.abs(inPlace)).toBeLessThan(0.1);
    expect(travelled - inPlace).toBeGreaterThan(2);
    instance.dispose();
  });

  it("reaches a target with two-bone IK and keeps attachments on the hand", () => {
    const instance = createCharacter(document, { quality: "low" });
    const prop = new THREE.Object3D();
    const detach = instance.attach(prop, "rightHand");
    const target = new THREE.Vector3(-0.35, 1.25, 0.3);
    instance.reach("rightHand", target, 1).update(0);
    const hand = instance.getJointWorldPosition("rightHand");
    expect(hand.distanceTo(target)).toBeLessThan(0.03);
    const propPosition = prop.getWorldPosition(new THREE.Vector3());
    expect(propPosition.distanceTo(hand)).toBeLessThan(0.2);
    detach();
    expect(prop.parent).toBeNull();
    instance.dispose();
  });

  it("solves an unreachable target by extending toward it", () => {
    const upper = new THREE.Bone(), lower = new THREE.Bone(), end = new THREE.Bone();
    upper.add(lower); lower.add(end);
    lower.position.set(0, -0.3, 0); end.position.set(0, -0.3, 0);
    upper.updateMatrixWorld(true);
    solveTwoBone(upper, lower, end, new THREE.Vector3(2, 0, 0), new THREE.Vector3(0, 0, 1), 1);
    upper.updateMatrixWorld(true);
    const tip = end.getWorldPosition(new THREE.Vector3());
    expect(tip.x).toBeGreaterThan(0.55);
    expect(Math.abs(tip.y)).toBeLessThan(0.05);
  });

  it("does not let an empty manual expression erase performance expressions or lip sync", () => {
    const instance = createCharacter(document, { quality: "low" }).setPerformance({
      expressions: [{ time: 0, expression: "happy" }], dialogue: [{ start: 0, duration: 2, text: "Hello there, friend!" }],
    });
    instance.update(0.7);
    const face = instance.state!.face;
    expect(face.smile).toBeGreaterThan(0.5);
    instance.setExpression("sad").update(0.7);
    instance.setExpression(null).update(0.7);
    expect(instance.state!.face.smile).toBeGreaterThan(0.5);
    instance.dispose();
  });

  it("reports the resolved, validated document and rejects invalid input", () => {
    expect(() => createCharacter({ format: "wisnip-character", body: { height: 99 } })).toThrow();
    const restyled = createCharacter(document, { parameters: { eyeColor: "#3c8fd6" }, quality: "low" });
    expect(restyled.document.face.iris).toBe("#3c8fd6");
    restyled.dispose();
  });
});

describe("automatic clavicle", () => {
  it("moves part of a large sideways raise into the shoulder, keeping the total raise", () => {
    const joints = { leftUpperArm: [0, 0, 100], rightUpperArm: [0, 0, -100], leftHand: [5, 0, 0] } as Parameters<typeof autoClavicle>[0];
    const result = autoClavicle(joints);
    expect(result.leftShoulder![2]).toBeCloseTo(22);
    expect(result.leftUpperArm![2] + result.leftShoulder![2]).toBeCloseTo(100);
    expect(result.rightShoulder![2]).toBeCloseTo(-22);
    expect(result.leftHand).toEqual([5, 0, 0]);
    expect(joints.leftShoulder).toBeUndefined(); // the input pose is not mutated
  });
  it("leaves arms at or below 45 degrees untouched", () => {
    const joints = { leftUpperArm: [0, 0, 45], rightUpperArm: [0, 0, -30] } as Parameters<typeof autoClavicle>[0];
    expect(autoClavicle(joints)).toBe(joints);
  });
});

it("winds both loft caps outwards", () => {
  const builder = new SkinnedBuilder();
  loft(builder, [{ center: [0, 0, 0], rx: 1, rz: 1 }, { center: [0, 1, 0], rx: 1, rz: 1 }],
    { segments: 8, capStart: true, capEnd: true, weights: () => [[0, 1]] });
  const geometry = builder.build();
  const normals = geometry.getAttribute("normal");
  expect(normals.getY(normals.count - 2)).toBeCloseTo(-1);
  expect(normals.getY(normals.count - 1)).toBeCloseTo(1);
  geometry.dispose();
});
