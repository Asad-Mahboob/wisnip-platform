import { readReport } from "../app/components/admin/character-workspace";
import { readFileSync } from "node:fs";
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { sanitizeContext } from "../app/ai/context";
import { createScene } from "../app/production";
import { shouldRevalidate } from "../app/routes/admin/resources";
import { createCharacter } from "../app/runtime/character/instance";
import { readLiveInput } from "../app/runtime/character/stage";
import { insertLibraryResource } from "../app/studio/resource-commands";

const document = JSON.parse(readFileSync(new URL("../content/characters/mirei-hoshikawa.resource.json", import.meta.url), "utf8")).source.data;

describe("live workspace input", () => {
  it("accepts only plain records of the expected shape", () => {
    expect(readLiveInput(null)).toEqual({});
    expect(readLiveInput("x")).toEqual({});
    expect(readLiveInput({ inspect: [1], performance: 3, lighting: "disco" })).toEqual({});
    expect(readLiveInput({ inspect: { yaw: 90 }, performance: null, lighting: "sunset" }))
      .toEqual({ inspect: { yaw: 90 }, performance: null, lighting: "sunset" });
  });
});

describe("resource workspace URL and assistant context", () => {
  const args = (current: string, next: string, formMethod?: string) => ({
    currentUrl: new URL("https://x" + current), nextUrl: new URL("https://x" + next), formMethod, defaultShouldRevalidate: true,
  }) as never;
  it("does not reload the library when only the open resource changes", () => {
    expect(shouldRevalidate(args("/admin/resources", "/admin/resources?resource=a&revision=b"))).toBe(false);
    expect(shouldRevalidate(args("/admin/resources?resource=a", "/admin/resources?resource=c"))).toBe(false);
    expect(shouldRevalidate(args("/admin/resources", "/admin/resources?resource=a", "POST"))).toBe(true);
    expect(shouldRevalidate(args("/admin/resources", "/admin/studio"))).toBe(true);
  });
  it("keeps the resource and revision in the assistant's page path", () => {
    const id = "6f1c2a8e-5b7d-4e19-9c3a-2d8f4b6a1e01", revision = "6f1c2a8e-5b7d-4e19-9c3a-2d8f4b6a1e02";
    const context = sanitizeContext({ path: `/admin/resources?resource=${id}&revision=${revision}&token=secret`,
      entity: { type: "resource", id }, selection: [{ type: "resource-revision", id: revision }] });
    expect(context?.path).toBe(`/admin/resources?resource=${id}&revision=${revision}`);
    expect(context?.entity).toMatchObject({ type: "resource", id });
    expect(context?.selection).toEqual([{ type: "resource-revision", id: revision, label: undefined }]);
  });
});

describe("Studio insertion", () => {
  it("adds a character data resource as a directed visual", () => {
    const scene = createScene("Scene", 300);
    const { visual } = insertLibraryResource(scene, { id: "c", revisionId: "r", name: "Mirei", kind: "character", sourceType: "data",
      target: "visual", parameters: [], createdAt: "", mimeType: null }, "visual");
    expect(visual?.properties).toMatchObject({ performance: { base: "idle" }, camera: [{ time: 0, shot: "full" }], lighting: "studio" });
  });
});

describe("deterministic gaze and framing", () => {
  it("frames from placement without posing, and gaze at the camera is history-independent", () => {
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(1.2, 1.4, 3);
    camera.updateMatrixWorld();
    const performance = { layers: [{ clip: "walk", start: 0 }], gaze: [{ time: 0, target: "camera" as const }] };
    const a = createCharacter(document, { quality: "low" }).setPerformance(performance).setCamera(camera);
    const b = createCharacter(document, { quality: "low" }).setPerformance(performance).setCamera(camera);
    const framing = a.framing(1.5);
    expect(framing.head.y).toBeGreaterThan(1.2);
    expect(framing.base.z).toBeGreaterThan(1);
    for (const t of [0, 0.5, 1, 1.5]) a.update(t);
    b.update(3.1); b.update(1.5);
    expect(a.getBone("head").quaternion.angleTo(b.getBone("head").quaternion)).toBeLessThan(1e-6);
    a.dispose(); b.dispose();
  });
});

it("rejects incomplete sandbox metrics before rendering the inspector", () => {
  expect(readReport({ action: "character-diagnostics", diagnostics: {} })).toBeNull();
});
