// Unit tests for the dependency-free core (run with: npm test in this folder).
// They verify that the documents the MCP server builds pass the same structural
// rules the application enforces, and that invalid documents are rejected.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  buildNarrationClip,
  buildProductionDocument,
  buildResourceDocument,
  buildScene,
  buildVisualElement,
  defaultResourceTarget,
  detectAssetFormat,
  inspectAssetBytes,
  isAuthError,
  isMissingFunction,
  parseSessionCookieValue,
  validateModelOverrides,
  validateProductionDocument,
  validateResourceDocument,
  voiceLanguage,
} from "./wisnip-core.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Builds a byte sequence with a valid GLB header (magic, version 2, length, JSON chunk). */
function glbBytes(extra = 0) {
  const total = 20 + extra;
  const bytes = new Uint8Array(total);
  const view = new DataView(bytes.buffer);
  bytes.set([0x67, 0x6c, 0x54, 0x46], 0); // "glTF"
  view.setUint32(4, 2, true); // version 2
  view.setUint32(8, total, true); // total length
  bytes.set([0x4a, 0x53, 0x4f, 0x4e], 16); // "JSON"
  return bytes;
}

function sessionJson(overrides = {}) {
  return JSON.stringify({
    access_token: "access",
    token_type: "bearer",
    expires_in: 3600,
    expires_at: 1893456000,
    refresh_token: "refresh",
    user: { id: "11111111-2222-3333-4444-555555555555", email: "admin@example.com" },
    ...overrides,
  });
}

// ---------------------------------------------------------------------------
// Session cookie parsing
// ---------------------------------------------------------------------------

test("parseSessionCookieValue parses a plain JSON session", () => {
  const session = parseSessionCookieValue(sessionJson());
  assert.equal(session.access_token, "access");
  assert.equal(session.refresh_token, "refresh");
  assert.equal(session.user.email, "admin@example.com");
});

test("parseSessionCookieValue parses a base64-prefixed session", () => {
  const encoded = "base64-" + Buffer.from(sessionJson()).toString("base64");
  const session = parseSessionCookieValue(encoded);
  assert.equal(session.access_token, "access");
  assert.equal(session.refresh_token, "refresh");
});

test("parseSessionCookieValue parses URL-encoded JSON", () => {
  const session = parseSessionCookieValue(encodeURIComponent(sessionJson()));
  assert.equal(session.access_token, "access");
});

test("parseSessionCookieValue reassembles numeric-key chunk objects", () => {
  const text = sessionJson();
  const chunks = {};
  for (let i = 0; i < text.length; i += 50) chunks[String(i / 50)] = text.slice(i, i + 50);
  const session = parseSessionCookieValue(JSON.stringify(chunks));
  assert.equal(session.access_token, "access");
  assert.equal(session.refresh_token, "refresh");
});

test("parseSessionCookieValue reassembles array chunk fragments", () => {
  const text = sessionJson();
  const chunks = [];
  for (let i = 0; i < text.length; i += 40) chunks.push(text.slice(i, i + 40));
  const session = parseSessionCookieValue(JSON.stringify(chunks));
  assert.equal(session.access_token, "access");
});

test("parseSessionCookieValue rejects values without a usable session", () => {
  assert.equal(parseSessionCookieValue(""), null);
  assert.equal(parseSessionCookieValue("not json"), null);
  assert.equal(parseSessionCookieValue(JSON.stringify({ foo: "bar" })), null);
  assert.equal(parseSessionCookieValue(JSON.stringify({ access_token: "only-access" })), null);
  assert.equal(parseSessionCookieValue(null), null);
  assert.equal(parseSessionCookieValue(undefined), null);
});

// ---------------------------------------------------------------------------
// Asset format detection and inspection
// ---------------------------------------------------------------------------

test("detectAssetFormat maps supported extensions", () => {
  assert.equal(detectAssetFormat("hero.glb"), "glb");
  assert.equal(detectAssetFormat("C:\\assets\\HERO.GLB"), "glb");
  assert.equal(detectAssetFormat("texture.KTX2"), "ktx2");
  assert.equal(detectAssetFormat("voice.ogg"), "ogg");
});

test("detectAssetFormat rejects unsupported or missing extensions", () => {
  // gltf/hdr/exr exist in the app format table but the storage policy rejects them.
  assert.equal(detectAssetFormat("model.gltf"), null);
  assert.equal(detectAssetFormat("sky.hdr"), null);
  assert.equal(detectAssetFormat("archive.zip"), null);
  assert.equal(detectAssetFormat("noextension"), null);
  assert.equal(detectAssetFormat(".glb"), null);
});

test("inspectAssetBytes accepts a valid GLB", () => {
  assert.equal(inspectAssetBytes("glb", glbBytes()), true);
  assert.equal(inspectAssetBytes("glb", glbBytes(64)), true);
});

test("inspectAssetBytes rejects corrupted GLB headers", () => {
  const wrongMagic = glbBytes();
  wrongMagic[0] = 0x00;
  assert.equal(inspectAssetBytes("glb", wrongMagic), false);

  const wrongVersion = glbBytes();
  new DataView(wrongVersion.buffer).setUint32(4, 1, true);
  assert.equal(inspectAssetBytes("glb", wrongVersion), false);

  const wrongLength = glbBytes();
  new DataView(wrongLength.buffer).setUint32(8, 999, true);
  assert.equal(inspectAssetBytes("glb", wrongLength), false);

  assert.equal(inspectAssetBytes("glb", new Uint8Array(4)), false);
});

test("inspectAssetBytes validates other formats", () => {
  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
  assert.equal(inspectAssetBytes("png", png), true);
  assert.equal(inspectAssetBytes("png", new Uint8Array([1, 2, 3])), false);

  const wav = new Uint8Array(12);
  wav.set([0x52, 0x49, 0x46, 0x46], 0); // "RIFF"
  wav.set([0x57, 0x41, 0x56, 0x45], 8); // "WAVE"
  assert.equal(inspectAssetBytes("wav", wav), true);

  const ogg = new Uint8Array(8);
  ogg.set([0x4f, 0x67, 0x67, 0x53], 0); // "OggS"
  assert.equal(inspectAssetBytes("ogg", ogg), true);

  assert.equal(inspectAssetBytes("unknown-format", new Uint8Array(8)), false);
});

// ---------------------------------------------------------------------------
// Resource documents
// ---------------------------------------------------------------------------

test("defaultResourceTarget follows the application rules", () => {
  assert.equal(defaultResourceTarget("audio"), "audio");
  assert.equal(defaultResourceTarget("module"), "shared");
  assert.equal(defaultResourceTarget("character"), "visual");
  assert.equal(defaultResourceTarget("texture"), "visual");
});

test("a built GLB resource document validates", () => {
  const document = buildResourceDocument({
    name: "Anime Hero",
    kind: "character",
    description: "Main character",
    tags: ["anime", "hero"],
    source: { type: "asset", bucket: "wisnip-stage8-media", path: "a".repeat(64) + ".glb",
      mimeType: "model/gltf-binary", byteSize: 1234, checksum: "a".repeat(64) },
  });
  assert.deepEqual(validateResourceDocument(document), []);
  assert.equal(document.target, "visual");
  assert.equal(document.format, "wisnip-resource");
});

test("resource validation rejects wrong kinds and targets", () => {
  const base = buildResourceDocument({
    name: "Sound", kind: "audio",
    source: { type: "asset", bucket: "b", path: "x.wav", mimeType: "audio/wav", byteSize: 10, checksum: null },
  });
  assert.equal(validateResourceDocument(base).length, 0);

  base.target = "visual"; // audio resources cannot be visual-only
  assert.ok(validateResourceDocument(base).some((issue) => issue.includes("audio resources cannot")));

  base.kind = "not-a-kind";
  assert.ok(validateResourceDocument(base).length > 0);
});

test("resource validation rejects model overrides on non-GLB resources", () => {
  const document = buildResourceDocument({
    name: "Poster", kind: "image",
    source: { type: "asset", bucket: "b", path: "x.png", mimeType: "image/png", byteSize: 10, checksum: null },
  });
  document.modelOverrides = { "0": { visible: false } };
  assert.ok(validateResourceDocument(document).some((issue) => issue.includes("GLB asset")));
});

test("resource validation rejects self-dependencies and bad aliases", () => {
  const document = buildResourceDocument({
    name: "Mod", kind: "module",
    source: { type: "code", code: { language: "javascript", source: "export default {}" }, entryPoint: "main" },
  });
  document.dependencies = [{ resourceId: document.id, revisionId: document.revisionId, alias: "self" }];
  assert.ok(validateResourceDocument(document).some((issue) => issue.includes("cannot depend on itself")));

  document.dependencies = [{ resourceId: "other", revisionId: "rev", alias: "not-valid" }];
  assert.ok(validateResourceDocument(document).some((issue) => issue.includes("alias")));
});

// ---------------------------------------------------------------------------
// Model overrides
// ---------------------------------------------------------------------------

test("validateModelOverrides accepts well-formed overrides", () => {
  assert.deepEqual(validateModelOverrides({
    "0": { position: [1, 2, 3], rotation: [0, 0, 0], scale: [1, 1, 1], visible: true, color: "#ff0000" },
    "0/1/2": { visible: false },
  }), []);
});

test("validateModelOverrides rejects bad node paths, colors and vectors", () => {
  assert.ok(validateModelOverrides({ "1": { visible: true } }).length > 0);
  assert.ok(validateModelOverrides({ "0/1": { color: "red" } }).some((issue) => issue.includes("hex color")));
  assert.ok(validateModelOverrides({ "0": { position: [1, 2] } }).some((issue) => issue.includes("vector")));
  assert.ok(validateModelOverrides({ "0": { unknownField: true } }).length > 0);
  assert.ok(validateModelOverrides("nope").length > 0);
});

// ---------------------------------------------------------------------------
// Production documents
// ---------------------------------------------------------------------------

test("a built production document validates", () => {
  const document = buildProductionDocument({ title: "Anime Adventure" });
  assert.deepEqual(validateProductionDocument(document), []);
  assert.equal(document.scenes.length, 1);
  assert.equal(document.scenes[0].durationInFrames, 300);
  assert.equal(document.settings.mode, "timeline");
});

test("a production with explicit scenes validates", () => {
  const document = buildProductionDocument({
    title: "Short", fps: 24,
    scenes: [buildScene("Intro", 48), buildScene("Outro", 24)],
  });
  assert.deepEqual(validateProductionDocument(document), []);
  assert.equal(document.scenes.length, 2);
});

test("production validation rejects unknown fields", () => {
  const document = buildProductionDocument({ title: "X" });
  document.extra = true;
  assert.ok(validateProductionDocument(document).some((issue) => issue.includes("unknown field")));
});

test("production validation rejects missing scene properties and bad modes", () => {
  const document = buildProductionDocument({ title: "X" });
  delete document.scenes[0].properties;
  assert.ok(validateProductionDocument(document).some((issue) => issue.includes("missing required field")));

  const badMode = buildProductionDocument({ title: "X" });
  badMode.settings.mode = "cinematic";
  assert.ok(validateProductionDocument(badMode).some((issue) => issue.includes("mode")));
});

test("production validation rejects duplicate ids", () => {
  const document = buildProductionDocument({
    title: "X", scenes: [buildScene("A", 60), buildScene("B", 60)],
  });
  document.scenes[1].id = document.scenes[0].id;
  assert.ok(validateProductionDocument(document).some((issue) => issue.includes("Duplicate ID")));
});

test("production validation rejects unknown resource references and timing overruns", () => {
  const document = buildProductionDocument({ title: "X" });
  const scene = document.scenes[0];
  scene.visuals.push(buildVisualElement({ name: "Ghost", durationInFrames: 100, resourceRefId: "missing-alias" }));
  assert.ok(validateProductionDocument(document).some((issue) => issue.includes("unknown resource reference")));

  const overrun = buildProductionDocument({ title: "Y" });
  overrun.scenes[0].visuals.push(buildVisualElement({ name: "Long", durationInFrames: 999 }));
  assert.ok(validateProductionDocument(overrun).some((issue) => issue.includes("beyond its parent duration")));
});

test("production validation rejects fps outside 1-240", () => {
  const document = buildProductionDocument({ title: "X" });
  document.settings.fps = 241;
  assert.ok(validateProductionDocument(document).length > 0);
  document.settings.fps = 0;
  assert.ok(validateProductionDocument(document).length > 0);
});

test("production validation checks narration clips", () => {
  const document = buildProductionDocument({ title: "X" });
  const scene = document.scenes[0];
  scene.audio.push(buildNarrationClip({ text: "Hello", durationInFrames: 100 }));
  assert.deepEqual(validateProductionDocument(document), []);

  scene.audio[0].source.preparedResourceRefId = "unknown";
  assert.ok(validateProductionDocument(document).some((issue) => issue.includes("preparedResourceRefId")));

  scene.audio[0].source.preparedResourceRefId = undefined;
  scene.audio[0].fadeInFrames = 80;
  scene.audio[0].fadeOutFrames = 80;
  assert.ok(validateProductionDocument(document).some((issue) => issue.includes("fades exceed")));
});

test("production validation checks subtitle cues", () => {
  const document = buildProductionDocument({ title: "X" });
  const scene = document.scenes[0];
  scene.subtitles.push({
    id: "track-1", language: "en", label: "English", style: {},
    cues: [{ id: "cue-1", text: "Hello world", startFrame: 0, durationInFrames: 50 }],
  });
  assert.deepEqual(validateProductionDocument(document), []);

  scene.subtitles[0].cues[0].durationInFrames = 9999;
  assert.ok(validateProductionDocument(document).some((issue) => issue.includes("beyond the end of the scene")));
});

// ---------------------------------------------------------------------------
// Builders
// ---------------------------------------------------------------------------

test("buildNarrationClip produces the application's clip shape", () => {
  const clip = buildNarrationClip({ text: "Once upon a time", voice: "af_heart", durationInFrames: 120 });
  assert.equal(clip.category, "narration");
  assert.equal(clip.source.type, "narration");
  assert.equal(clip.source.text, "Once upon a time");
  assert.equal(clip.source.voice, "af_heart");
  assert.equal(clip.volume, 1);
  assert.equal(clip.loop, false);
  assert.deepEqual(clip.properties, {}); // speed omitted at 1
});

test("buildNarrationClip keeps an explicit speed", () => {
  const clip = buildNarrationClip({ text: "Fast", durationInFrames: 60, speed: 1.25 });
  assert.equal(clip.properties.speed, 1.25);
});

test("buildVisualElement attaches the resource reference only when given", () => {
  const plain = buildVisualElement({ name: "Plain", durationInFrames: 30 });
  assert.equal("resourceRefId" in plain, false);
  const pinned = buildVisualElement({ name: "Pinned", durationInFrames: 30, resourceRefId: "alias-1" });
  assert.equal(pinned.resourceRefId, "alias-1");
  assert.equal(pinned.enabled, true);
});

// ---------------------------------------------------------------------------
// Voice mapping and error classification
// ---------------------------------------------------------------------------

test("voiceLanguage maps voice prefixes to languages", () => {
  assert.equal(voiceLanguage("af_heart"), "en");
  assert.equal(voiceLanguage("am_onyx"), "en");
  assert.equal(voiceLanguage("bf_lily"), "en");
  assert.equal(voiceLanguage("bm_george"), "en");
  assert.equal(voiceLanguage("hf_alpha"), "hi");
  assert.equal(voiceLanguage("hm_omega"), "hi");
  assert.equal(voiceLanguage("xx_unknown"), null);
});

test("isAuthError recognises expired-session failures", () => {
  assert.equal(isAuthError({ status: 401 }), true);
  assert.equal(isAuthError({ statusCode: "401" }), true);
  assert.equal(isAuthError({ code: "PGRST301" }), true);
  assert.equal(isAuthError({ name: "AuthSessionMissingError" }), true);
  assert.equal(isAuthError({ message: "JWT expired" }), true);
  assert.equal(isAuthError({ message: "invalid claims" }), true);
  assert.equal(isAuthError(null), false);
  assert.equal(isAuthError({ message: "duplicate key value violates unique constraint" }), false);
  assert.equal(isAuthError({ code: "23505", message: "insert failed" }), false);
});

test("isMissingFunction recognises absent RPCs", () => {
  assert.equal(isMissingFunction({ code: "PGRST202" }), true);
  assert.equal(isMissingFunction({ code: "42883" }), true);
  assert.equal(isMissingFunction({ code: "42501" }), false);
  assert.equal(isMissingFunction(null), false);
});