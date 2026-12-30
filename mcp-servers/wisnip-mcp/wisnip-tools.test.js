// Tests for the MCP tool handlers with an in-memory fake service
// (run with: npm test in this folder). They verify the document shapes the
// handlers produce and the guards they enforce — the same persistence rules
// the real service applies, minus Supabase.

import { test } from "node:test";
import assert from "node:assert/strict";

import { createId, validateProductionDocument } from "./wisnip-core.js";
import { lintProductionCode } from "./wisnip-lint.js";
import { handlers } from "./wisnip-tools.js";

// ---------------------------------------------------------------------------
// Fake service
// ---------------------------------------------------------------------------

function createFakeService(production) {
  let doc = production ? structuredClone(production) : null;
  let version = 1;
  const resourceDocs = new Map();
  const resourceLatest = new Map();
  const saved = { productions: [], resources: [] };
  return {
    saved,
    resourceDocs,
    resourceLatest,
    get production() { return doc; },
    get currentVersion() { return version; },
    async loadWorkingProduction(id) {
      if (!doc || doc.id !== id) throw new Error(`Production ${id} not found or not editable.`);
      const issues = validateProductionDocument(doc);
      if (issues.length) throw new Error("The stored production is invalid: " + issues[0]);
      return { production: doc, version, publishedRevision: null };
    },
    async saveProduction(next, expected) {
      if (expected === 0) {
        // Creation path (studio_save with p_expected 0): a brand-new document.
        doc = next;
        version = 1;
        saved.productions.push(structuredClone(next));
        return { version, revision: null, deduplicated: false, unchanged: false };
      }
      if (expected !== version) throw new Error("Save conflict: reload production before saving");
      saved.productions.push(structuredClone(next));
      doc = next;
      version++;
      return { version, revision: null, deduplicated: false, unchanged: false };
    },
    async mutateProduction(id, mutate, options = {}) {
      const working = await this.loadWorkingProduction(id);
      const next = structuredClone(working.production);
      const problem = await mutate(next, working);
      if (typeof problem === "string") throw new Error(problem);
      const issues = validateProductionDocument(next);
      if (issues.length) throw new Error("Invalid production: " + issues.slice(0, 8).join("; "));
      if (options.lintCode) {
        const problems = lintProductionCode(next);
        if (problems.length) throw new Error("Scene code problems:\n" + problems.slice(0, 10).join("\n"));
      }
      const result = await this.saveProduction(next, version);
      return { production: next, version: result.version };
    },
    async saveResource(document, isNew) {
      saved.resources.push({ document: structuredClone(document), isNew });
      return { resourceId: document.id, revisionId: document.revisionId, deduplicated: false };
    },
    async loadResourceDocument(resourceId, revisionId) {
      const document = resourceDocs.get(`${resourceId}:${revisionId}`);
      if (!document) throw new Error(`Missing resource ${resourceId}, revision ${revisionId}.`);
      return document;
    },
    async latestResourceRevision(resourceId) {
      const row = resourceLatest.get(resourceId);
      if (!row) throw new Error(`Resource ${resourceId} not found.`);
      if (row.archived) throw new Error(`Resource ${resourceId} is archived.`);
      return row;
    },
    async listResources() { return []; },
    async listProductions() { return []; },
    async uploadAsset(bytes, filename) {
      return { type: "asset", bucket: "wisnip-stage8-media", path: "checksum.glb",
        mimeType: "model/gltf-binary", byteSize: bytes.length, checksum: "c".repeat(64) };
    },
  };
}

function testProduction() {
  return {
    format: "wisnip-production",
    version: 1,
    id: createId(),
    title: "Test",
    description: "",
    settings: { width: 1920, height: 1080, fps: 30, mode: "timeline" },
    resources: [],
    scenes: [{ id: createId(), name: "Scene 1", durationInFrames: 300, visuals: [], audio: [], subtitles: [], properties: {} }],
    properties: {},
  };
}

const RESOURCE_ID = createId();
const REVISION_ID = createId();

// ---------------------------------------------------------------------------
// wisnip_use_resource_in_scene
// ---------------------------------------------------------------------------

test("placing a GLB model adds a pinned resource and an animation-ready code layer", async () => {
  const production = testProduction();
  const service = createFakeService(production);
  service.resourceLatest.set(RESOURCE_ID, { resourceId: RESOURCE_ID, revisionId: REVISION_ID,
    name: "Anime Hero", kind: "character", mimeType: "model/gltf-binary", sourceType: "asset" });

  const result = await handlers.wisnip_use_resource_in_scene(service, {
    productionId: production.id, sceneId: production.scenes[0].id, resourceId: RESOURCE_ID,
    name: "Anime Hero", position: [1, 0, 0], scale: [2, 2, 2],
  });

  assert.equal(result.placement, "model");
  assert.equal(result.resourceAlias, "anime-hero");

  const doc = service.production;
  assert.equal(doc.resources.length, 1);
  assert.equal(doc.resources[0].id, "anime-hero");
  assert.equal(doc.resources[0].resourceId, RESOURCE_ID);
  assert.equal(doc.resources[0].revisionId, REVISION_ID);

  const layer = doc.scenes[0].visuals[0];
  assert.equal(layer.id, result.layerId);
  assert.equal(layer.name, "Anime Hero");
  // GLB assets are not component references: the layer must carry code, not resourceRefId.
  assert.equal(layer.resourceRefId, undefined);
  assert.equal(layer.code.language, "jsx");
  assert.match(layer.code.source, /instantiateModel\("anime-hero"\)/);
  assert.match(layer.code.source, /group\.position\.set\(1, 0, 0\);/);
  assert.match(layer.code.source, /group\.scale\.set\(2, 2, 2\);/);
  assert.match(layer.code.source, /sampleAnimation/);
  assert.deepEqual(validateProductionDocument(doc), []);
  assert.deepEqual(lintProductionCode(doc), []);
});

test("placing a GLB model twice reuses the same resource pin", async () => {
  const production = testProduction();
  production.scenes.push({ id: createId(), name: "Scene 2", durationInFrames: 120, visuals: [], audio: [], subtitles: [], properties: {} });
  const service = createFakeService(production);
  service.resourceLatest.set(RESOURCE_ID, { resourceId: RESOURCE_ID, revisionId: REVISION_ID,
    name: "Hero", kind: "character", mimeType: "model/gltf-binary", sourceType: "asset" });

  const first = await handlers.wisnip_use_resource_in_scene(service, {
    productionId: production.id, sceneId: "Scene 1", resourceId: RESOURCE_ID });
  const second = await handlers.wisnip_use_resource_in_scene(service, {
    productionId: production.id, sceneId: "Scene 2", resourceId: RESOURCE_ID });

  assert.equal(service.production.resources.length, 1);
  assert.equal(first.resourceAlias, second.resourceAlias);
  assert.notEqual(first.layerId, second.layerId);
});

test("placing a native character adds a resourceRefId layer with live defaults", async () => {
  const production = testProduction();
  const service = createFakeService(production);
  service.resourceLatest.set(RESOURCE_ID, { resourceId: RESOURCE_ID, revisionId: REVISION_ID,
    name: "Mirei", kind: "character", mimeType: null, sourceType: "data" });
  service.resourceDocs.set(`${RESOURCE_ID}:${REVISION_ID}`, {
    format: "wisnip-resource", version: 1, id: RESOURCE_ID, revisionId: REVISION_ID,
    name: "Mirei", description: "", kind: "character", target: "visual",
    source: { type: "data", data: { format: "wisnip-character", version: 1 } },
    parameters: [], dependencies: [], tags: [], metadata: {}, createdAt: new Date().toISOString(),
  });

  const result = await handlers.wisnip_use_resource_in_scene(service, {
    productionId: production.id, sceneId: production.scenes[0].id, resourceId: RESOURCE_ID,
    position: [0.5, 0, 0],
  });

  assert.equal(result.placement, "character");
  const layer = service.production.scenes[0].visuals[0];
  assert.equal(layer.resourceRefId, service.production.resources[0].id);
  // The character is alive without code: idle base, camera gaze, full shot, studio light.
  assert.equal(layer.properties.performance.base, "idle");
  assert.deepEqual(layer.properties.performance.gaze, [{ time: 0, target: "camera" }]);
  assert.deepEqual(layer.properties.performance.origin, { position: [0.5, 0, 0], yaw: 0 });
  assert.deepEqual(layer.properties.camera, [{ time: 0, shot: "full" }]);
  assert.equal(layer.properties.lighting, "studio");
  assert.equal(layer.code, undefined);
  assert.deepEqual(validateProductionDocument(service.production), []);
});

test("placing a non-placeable resource fails with guidance", async () => {
  const production = testProduction();
  const service = createFakeService(production);
  service.resourceLatest.set(RESOURCE_ID, { resourceId: RESOURCE_ID, revisionId: REVISION_ID,
    name: "Poster", kind: "image", mimeType: "image/png", sourceType: "asset" });
  await assert.rejects(
    handlers.wisnip_use_resource_in_scene(service, {
      productionId: production.id, sceneId: production.scenes[0].id, resourceId: RESOURCE_ID }),
    /Only GLB models/i);

  service.resourceLatest.set(RESOURCE_ID, { resourceId: RESOURCE_ID, revisionId: REVISION_ID,
    name: "Walk", kind: "animation", mimeType: null, sourceType: "data" });
  service.resourceDocs.set(`${RESOURCE_ID}:${REVISION_ID}`, { source: { type: "data", data: { format: "wisnip-animation" } } });
  await assert.rejects(
    handlers.wisnip_use_resource_in_scene(service, {
      productionId: production.id, sceneId: production.scenes[0].id, resourceId: RESOURCE_ID }),
    /not a wisnip-character/i);
});

// ---------------------------------------------------------------------------
// Code tools
// ---------------------------------------------------------------------------

const GOOD_LAYER_CODE = `
import React, { useRef, useLayoutEffect } from "react";
import * as THREE from "three";

export default function HeroScene({ frame, fps, width, height }) {
  const container = useRef(null);
  const world = useRef(null);
  const time = frame / fps;
  useLayoutEffect(() => {
    const host = container.current;
    if (!host) return undefined;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#12151c");
    const camera = new THREE.PerspectiveCamera(38, width / height, 0.1, 100);
    camera.position.set(0, 1.5, 4.5);
    camera.lookAt(0, 1, 0);
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setSize(width, height);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    host.appendChild(renderer.domElement);
    scene.add(new THREE.HemisphereLight("#c7dcff", "#303040", 2));
    const mesh = new THREE.Mesh(new THREE.CapsuleGeometry(0.3, 1, 4, 12), new THREE.MeshStandardMaterial({ color: "#ffd166" }));
    mesh.position.y = 1;
    scene.add(mesh);
    world.current = { scene, camera, renderer, mesh };
    return () => {
      mesh.geometry.dispose();
      mesh.material.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
      world.current = null;
      return undefined;
    };
  }, [width, height]);
  useLayoutEffect(() => {
    const w = world.current;
    if (!w) return;
    w.mesh.rotation.y = Math.sin(time) * 0.6;
    w.renderer.render(w.scene, w.camera);
  }, [frame, fps, width, height]);
  return <div style={{ position: "absolute", inset: 0 }} ref={container} />;
}
`;

test("set_scene_code saves linted code and reports the version", async () => {
  const production = testProduction();
  const service = createFakeService(production);
  const result = await handlers.wisnip_set_scene_code(service, {
    productionId: production.id, sceneId: production.scenes[0].id, source: GOOD_LAYER_CODE,
  });
  assert.equal(result.sceneName, "Scene 1");
  assert.equal(result.bytes, GOOD_LAYER_CODE.length);
  assert.ok(result.version >= 2);
  assert.equal(service.production.scenes[0].code.source, GOOD_LAYER_CODE);
});

test("set_scene_code rejects invented three.js classes and does not save", async () => {
  const production = testProduction();
  const service = createFakeService(production);
  const bad = GOOD_LAYER_CODE.replace("THREE.CapsuleGeometry", "THREE.CapsuleGeometryy");
  await assert.rejects(handlers.wisnip_set_scene_code(service, {
    productionId: production.id, sceneId: production.scenes[0].id, source: bad,
  }), /CapsuleGeometryy/);
  assert.equal(service.production.scenes[0].code, undefined);
  assert.equal(service.saved.productions.length, 0);
});

test("set_layer_code updates a generated model layer", async () => {
  const production = testProduction();
  const service = createFakeService(production);
  service.resourceLatest.set(RESOURCE_ID, { resourceId: RESOURCE_ID, revisionId: REVISION_ID,
    name: "Hero", kind: "character", mimeType: "model/gltf-binary", sourceType: "asset" });
  const placed = await handlers.wisnip_use_resource_in_scene(service, {
    productionId: production.id, sceneId: production.scenes[0].id, resourceId: RESOURCE_ID });

  const result = await handlers.wisnip_set_layer_code(service, {
    productionId: production.id, sceneId: production.scenes[0].id, layerId: placed.layerId,
    source: GOOD_LAYER_CODE,
  });
  assert.equal(result.layerName, "Hero");
  assert.equal(service.production.scenes[0].visuals[0].code.source, GOOD_LAYER_CODE);
});

test("code tools validate their arguments", async () => {
  const production = testProduction();
  const service = createFakeService(production);
  await assert.rejects(handlers.wisnip_set_scene_code(service, {
    productionId: production.id, sceneId: production.scenes[0].id }), /Missing required argument: source/);
  await assert.rejects(handlers.wisnip_set_scene_code(service, {
    productionId: production.id, sceneId: production.scenes[0].id, source: "x", language: "brainfuck" }),
  /language must be one of/);
  await assert.rejects(handlers.wisnip_set_layer_code(service, {
    productionId: production.id, sceneId: production.scenes[0].id, layerId: "nope", source: GOOD_LAYER_CODE }),
  /not found/);
});

test("set_layer_properties replaces properties (Studio semantics)", async () => {
  const production = testProduction();
  production.scenes[0].visuals.push({ id: createId(), name: "Char", enabled: true, startFrame: 0, durationInFrames: 300,
    properties: { old: true }, children: [] });
  const service = createFakeService(production);
  const scene = production.scenes[0];
  const layerId = scene.visuals[0].id;

  const result = await handlers.wisnip_set_layer_properties(service, {
    productionId: production.id, sceneId: scene.id, layerId,
    properties: { performance: { base: "wave" }, lighting: "sunset" },
  });
  const layer = service.production.scenes[0].visuals[0];
  assert.deepEqual(layer.properties, { performance: { base: "wave" }, lighting: "sunset" });
  assert.ok(result.version >= 2);

  await assert.rejects(handlers.wisnip_set_layer_properties(service, {
    productionId: production.id, sceneId: scene.id, layerId, properties: "no" }), /JSON object/);
});

// ---------------------------------------------------------------------------
// Guide and structure tools
// ---------------------------------------------------------------------------

test("get_authoring_guide serves every topic", async () => {
  const all = await handlers.wisnip_get_authoring_guide({}, {});
  assert.equal(all.topic, "all");
  assert.match(all.guide, /Scene code contract/);
  assert.match(all.guide, /instantiateModel/);
  assert.match(all.guide, /performance/);
  for (const topic of all.topics) {
    const result = await handlers.wisnip_get_authoring_guide({}, { topic });
    assert.ok(result.guide.length > 200, `${topic} guide is too short`);
  }
  const unknown = await handlers.wisnip_get_authoring_guide({}, { topic: "nonsense" });
  assert.match(unknown.guide, /Unknown topic/);
});

test("add_scene appends and narration clips land in the scene", async () => {
  const production = testProduction();
  const service = createFakeService(production);
  const added = await handlers.wisnip_add_scene(service, {
    productionId: production.id, name: "Second", durationSeconds: 5 });
  assert.equal(service.production.scenes.length, 2);
  assert.equal(service.production.scenes[1].durationInFrames, 150);

  await handlers.wisnip_add_narration(service, {
    productionId: production.id, sceneId: added.sceneId, text: "Hello there", voice: "af_heart" });
  const clip = service.production.scenes[1].audio[0];
  assert.equal(clip.category, "narration");
  assert.equal(clip.source.text, "Hello there");
  assert.equal(clip.source.voice, "af_heart");
  assert.deepEqual(validateProductionDocument(service.production), []);
});

test("create_production builds a valid draft through the fake service", async () => {
  const service = createFakeService(null);
  const result = await handlers.wisnip_create_production(service, {
    title: "Anime Adventure", fps: 24, scenes: [{ name: "Opening", durationSeconds: 15 }],
  });
  assert.equal(result.title, "Anime Adventure");
  assert.equal(result.sceneCount, 1);
  assert.equal(result.version, 1);
  const saved = service.saved.productions.at(-1);
  assert.equal(saved.format, "wisnip-production");
  assert.deepEqual(validateProductionDocument(saved), []);
  assert.equal(saved.scenes[0].name, "Opening");
  assert.equal(saved.scenes[0].durationInFrames, 360); // 15 s × 24 fps
});