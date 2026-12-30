// Dependency-free core for the Wisnip MCP server: document builders, validators and
// asset inspection mirrored from the application so drafts saved over MCP are
// indistinguishable from Studio-authored ones.
//
// Mirrors:
//   app/production/create.ts        (createProduction / createScene / createVisual / createAudio)
//   app/production/validation.ts    (validateProduction)
//   app/production/types.ts         (Production, ProductionScene, VisualElement, AudioElement)
//   app/resources/create.ts         (createResource, getDefaultTarget)
//   app/resources/types.ts          (RESOURCE_KINDS, Resource)
//   app/resources/validation.ts     (validateResource)
//   app/resources/model-overrides.ts(modelOverridesSchema)
//   app/resources/asset-formats.ts + binary-validation.ts (asset inspection)
//   app/resources/media.server.ts   (MEDIA_BUCKET)
//
// This module intentionally imports nothing so the unit tests run without
// Supabase or MCP SDK installs.

export const RESOURCE_KINDS = [
  "character",
  "animation",
  "environment",
  "object",
  "model",
  "material",
  "shader",
  "texture",
  "image",
  "audio",
  "font",
  "module",
];

export const RESOURCE_TARGETS = ["visual", "audio", "shared"];

export const AUDIO_CATEGORIES = ["narration", "dialogue", "score", "soundtrack", "effect", "ambience"];

export const PRODUCTION_MODES = ["timeline", "interactive", "hybrid"];

export const CODE_LANGUAGES = ["javascript", "typescript", "jsx", "tsx"];

/** Private, content-addressed media bucket (app/resources/media.server.ts). */
export const MEDIA_BUCKET = "wisnip-stage8-media";

/** The bucket storage policy caps objects at 64 MiB. */
export const MAX_ASSET_BYTES = 64 * 1024 * 1024;

/**
 * Extensions the private media bucket insert policy accepts
 * (^[a-f0-9]{64}\.(glb|png|jpg|jpeg|webp|ktx2|wav|mp3|ogg|woff2|ttf|mp4)$).
 * Note: gltf/hdr/exr exist in the app format table but the storage policy
 * rejects them, so uploads through MCP are limited to these.
 */
export const ASSET_FORMATS = {
  glb: "model/gltf-binary",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  ktx2: "image/ktx2",
  wav: "audio/wav",
  mp3: "audio/mpeg",
  ogg: "audio/ogg",
  woff2: "font/woff2",
  ttf: "font/ttf",
  mp4: "video/mp4",
};

/** Kokoro narration voices accepted by the app (app/runtime/audio/narration/voices.ts). */
export const NARRATION_VOICES = [
  // American English — female
  "af_alloy", "af_aoede", "af_bella", "af_heart", "af_jessica", "af_kore", "af_nicole",
  "af_nova", "af_river", "af_sarah", "af_sky",
  // American English — male
  "am_adam", "am_echo", "am_eric", "am_fenrir", "am_liam", "am_michael", "am_onyx", "am_puck", "am_santa",
  // British English — female
  "bf_alice", "bf_emma", "bf_isabella", "bf_lily",
  // British English — male
  "bm_daniel", "bm_fable", "bm_george", "bm_lewis",
  // Hindi — female / male (experimental)
  "hf_alpha", "hf_beta", "hm_omega", "hm_psi",
];

export const DEFAULT_NARRATION_VOICE = "am_onyx";

export const NARRATION_LANGUAGES = ["en", "hi"];

/** Voice ids starting with these prefixes belong to the given language. */
const VOICE_LANGUAGE_PREFIXES = { en: ["af", "am", "bf", "bm"], hi: ["hf", "hm"] };

export function voiceLanguage(voice) {
  const prefix = String(voice).split("_")[0];
  for (const [language, prefixes] of Object.entries(VOICE_LANGUAGE_PREFIXES))
    if (prefixes.includes(prefix)) return language;
  return null;
}

// ---------------------------------------------------------------------------
// Small shared helpers
// ---------------------------------------------------------------------------

export function createId() {
  return globalThis.crypto.randomUUID();
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isJson(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJson);
  if (isPlainObject(value)) return Object.entries(value).every(([key, item]) => typeof key === "string" && isJson(item));
  return false;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const NODE_PATH_PATTERN = /^0(?:\/[0-9]+)*$/;
const DEPENDENCY_ALIAS_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const PARAMETER_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}:\d{2}(\.\d+)?([Zz]|[+-]\d{2}:\d{2})$/;

function isFrame(value) {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isDuration(value) {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}

/** Strict key check: reports unknown and missing fields; true when no unknown field is present. */
function expectKeys(value, allowed, required, path, issues) {
  if (!isPlainObject(value)) {
    issues.push(`${path}: expected an object`);
    return false;
  }
  let known = true;
  for (const key of Object.keys(value))
    if (!allowed.includes(key)) { issues.push(`${path}.${key}: unknown field`); known = false; }
  for (const key of required)
    if (!(key in value)) issues.push(`${path}.${key}: missing required field`);
  return known;
}

function expectString(value, path, issues, { min = 0 } = {}) {
  if (typeof value !== "string") { issues.push(`${path}: expected a string`); return false; }
  if (value.length < min) { issues.push(`${path}: must not be empty`); return false; }
  return true;
}

function expectEnum(value, allowed, path, issues) {
  if (!allowed.includes(value)) { issues.push(`${path}: must be one of ${allowed.join(", ")}`); return false; }
  return true;
}

function expectJsonObject(value, path, issues) {
  if (!isPlainObject(value) || !isJson(value)) { issues.push(`${path}: expected a JSON object`); return false; }
  return true;
}

// ---------------------------------------------------------------------------
// Asset inspection (mirrors app/resources/asset-formats.ts + binary-validation.ts)
// ---------------------------------------------------------------------------

export function detectAssetFormat(filename) {
  const name = String(filename).split(/[?#]/)[0].split("/").pop() ?? "";
  const index = name.lastIndexOf(".");
  if (index <= 0) return null;
  const extension = name.slice(index + 1).toLowerCase();
  return Object.prototype.hasOwnProperty.call(ASSET_FORMATS, extension) ? extension : null;
}

/** Header sniffing so a mislabeled file never reaches storage (mirrors inspectBinaryAsset). */
export function inspectAssetBytes(format, bytes) {
  const starts = (...pattern) => pattern.every((value, index) => bytes[index] === value);
  const at = (offset, value) =>
    [...value].every((character, index) => bytes[offset + index] === character.charCodeAt(0));
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  switch (format) {
    case "glb":
      return bytes.length >= 20 && at(0, "glTF") && header.getUint32(4, true) === 2 &&
        header.getUint32(8, true) === bytes.length && at(16, "JSON");
    case "png":
      return starts(137, 80, 78, 71, 13, 10, 26, 10) && at(12, "IHDR");
    case "jpg":
    case "jpeg":
      return starts(255, 216, 255) && bytes.at(-2) === 255 && bytes.at(-1) === 217;
    case "webp":
      return at(0, "RIFF") && at(8, "WEBP");
    case "ktx2":
      return starts(171, 75, 84, 88, 32, 50, 48, 187, 13, 10, 26, 10);
    case "wav":
      return at(0, "RIFF") && at(8, "WAVE");
    case "mp3":
      return at(0, "ID3") || (bytes[0] === 255 && (bytes[1] & 224) === 224);
    case "ogg":
      return at(0, "OggS") && bytes[4] === 0;
    case "woff2":
      return at(0, "wOF2");
    case "ttf":
      return starts(0, 1, 0, 0);
    case "mp4":
      return bytes.length >= 16 && at(4, "ftyp") && header.getUint32(0) <= bytes.length;
    default:
      return false;
  }
}

// ---------------------------------------------------------------------------
// Document builders (mirror app/production/create.ts and app/resources/create.ts)
// ---------------------------------------------------------------------------

export function defaultResourceTarget(kind) {
  if (kind === "audio") return "audio";
  if (kind === "module") return "shared";
  return "visual";
}

export function buildScene(name, durationInFrames) {
  return {
    id: createId(),
    name,
    durationInFrames,
    visuals: [],
    audio: [],
    subtitles: [],
    properties: {},
  };
}

export function buildProductionDocument({
  title,
  description = "",
  fps = 30,
  width = 1920,
  height = 1080,
  mode = "timeline",
  scenes = null,
} = {}) {
  const settings = { width, height, fps, mode };
  return {
    format: "wisnip-production",
    version: 1,
    id: createId(),
    title,
    description,
    settings,
    resources: [],
    scenes: scenes ?? [buildScene("Scene 1", fps * 10)],
    properties: {},
  };
}

export function buildVisualElement({ name, durationInFrames, resourceRefId, properties = {} }) {
  return {
    id: createId(),
    name,
    enabled: true,
    startFrame: 0,
    durationInFrames,
    ...(resourceRefId ? { resourceRefId } : {}),
    properties,
    children: [],
  };
}

/** A readable, import-safe alias for a production resource pin. */
export function uniqueAlias(name, taken = []) {
  const used = new Set(taken);
  const base = String(name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "resource";
  let alias = base;
  for (let n = 2; used.has(alias); n++) alias = `${base}-${n}`;
  return alias;
}

/**
 * Generated layer code for a pinned GLB model: builds a lit scene once per size,
 * instantiates the model by alias and renders per frame. Mirrors the visual
 * runtime's verified model-test pattern (app/runtime/visual/model-test.ts) so
 * the character is visible immediately and ready to choreograph.
 */
export function buildModelLayerCode(alias, { position, rotation, scale } = {}) {
  const transform = [
    position || rotation || scale
      ? `    group.position.set(${position ? position.join(", ") : "0, 0, 0"});` +
        (rotation ? `\n    group.rotation.set(${rotation.join(", ")});` : "") +
        (scale ? `\n    group.scale.set(${scale.join(", ")});` : "")
      : null,
  ].filter(Boolean).join("\n");
  return `// Generated by the Wisnip MCP server — an animation-ready GLB layer.
// Play baked clips:     model.sampleAnimation("<clip name>", time)  (list them: model.animations.map((c) => c.name))
// Pose procedurally:    model.setBoneRotation("<Bone>", x, y, z)
// Move the whole model: group.position / group.rotation / group.scale
import React, { useRef, useLayoutEffect } from "react";
import * as THREE from "three";
import { instantiateModel } from "@wisnip/models";

export default function ModelLayer({ frame, fps, width, height, quality }) {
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
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.setSize(width, height);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    host.appendChild(renderer.domElement);
    scene.add(new THREE.HemisphereLight("#c7dcff", "#303040", 2));
    const key = new THREE.DirectionalLight("#ffffff", 3);
    key.position.set(4, 6, 5);
    scene.add(key);
    const model = instantiateModel(${JSON.stringify(alias)});
    const group = new THREE.Group();
    group.add(model.root);
${transform}
    scene.add(group);
    world.current = { scene, camera, renderer, model, group, renderScale: 1 };
    return () => {
      model.dispose();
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
    const scale = quality?.renderScale ?? 1;
    if (w.renderScale !== scale) {
      w.renderer.setPixelRatio(scale);
      w.renderScale = scale;
    }
    // Choreograph the character here, for example:
    // w.model.sampleAnimation("Walk", time);
    // w.group.position.set(Math.sin(time * 0.5) * 0.6, 0, 0);
    // w.model.setBoneRotation("Head", 0, Math.sin(time * 2) * 0.15, 0);
    w.scene.updateMatrixWorld(true);
    w.renderer.render(w.scene, w.camera);
  }, [frame, fps, width, height, quality?.renderScale]);

  return <div style={{ position: "absolute", inset: 0 }} ref={container} />;
}
`;
}

export function buildNarrationClip({
  text,
  voice = DEFAULT_NARRATION_VOICE,
  language = "en",
  name = "Narration",
  startFrame = 0,
  durationInFrames,
  speed,
}) {
  const properties = {};
  if (typeof speed === "number") properties.speed = speed;
  return {
    id: createId(),
    name,
    enabled: true,
    category: "narration",
    source: { type: "narration", text, language, voice },
    startFrame,
    durationInFrames,
    offsetInSeconds: 0,
    volume: 1,
    pan: 0,
    fadeInFrames: 0,
    fadeOutFrames: 0,
    loop: false,
    properties,
  };
}

export function buildResourceDocument({ name, kind, description = "", tags = [], source }) {
  return {
    format: "wisnip-resource",
    version: 1,
    id: createId(),
    revisionId: createId(),
    name,
    description,
    kind,
    target: defaultResourceTarget(kind),
    source,
    parameters: [],
    dependencies: [],
    tags,
    metadata: {},
    createdAt: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Production validation (mirrors app/production/validation.ts)
// ---------------------------------------------------------------------------

function validateCodeModule(value, path, issues) {
  if (value === undefined) return;
  const keysOk = expectKeys(value, ["language", "source", "compiled"], ["language", "source"], path, issues);
  if (!keysOk) return;
  expectEnum(value.language, CODE_LANGUAGES, `${path}.language`, issues);
  expectString(value.source, `${path}.source`, issues, { min: 1 });
  if (value.compiled !== undefined) {
    const compiledOk = expectKeys(value.compiled, ["hash", "code"], ["hash", "code"], `${path}.compiled`, issues);
    if (compiledOk) {
      if (typeof value.compiled.hash !== "string" || value.compiled.hash.length > 64)
        issues.push(`${path}.compiled.hash: expected a string of at most 64 characters`);
      if (typeof value.compiled.code !== "string") issues.push(`${path}.compiled.code: expected a string`);
    }
  }
}

function validateVisual(value, path, issues, context) {
  const keysOk = expectKeys(value,
    ["id", "name", "enabled", "startFrame", "durationInFrames", "code", "resourceRefId", "properties", "children"],
    ["id", "name", "enabled", "startFrame", "durationInFrames", "properties", "children"], path, issues);
  if (!keysOk) return;
  if (typeof value.id !== "string" || !value.id) issues.push(`${path}.id: expected a non-empty string`);
  else context.ids.add(value.id, `${path}.id`);
  expectString(value.name, `${path}.name`, issues);
  if (typeof value.enabled !== "boolean") issues.push(`${path}.enabled: expected a boolean`);
  if (!isFrame(value.startFrame)) issues.push(`${path}.startFrame: expected a non-negative integer`);
  if (!isDuration(value.durationInFrames)) issues.push(`${path}.durationInFrames: expected a positive integer`);
  validateCodeModule(value.code, `${path}.code`, issues);
  if (value.resourceRefId !== undefined) {
    if (typeof value.resourceRefId !== "string" || !value.resourceRefId)
      issues.push(`${path}.resourceRefId: expected a non-empty string`);
    else if (!context.resourceIds.has(value.resourceRefId))
      issues.push(`${path}.resourceRefId: unknown resource reference: ${value.resourceRefId}`);
  }
  expectJsonObject(value.properties, `${path}.properties`, issues);
  if (!Array.isArray(value.children)) { issues.push(`${path}.children: expected an array`); return; }
  value.children.forEach((child, index) =>
    validateVisual(child, `${path}.children.${index}`, issues, context));
  if (isFrame(value.startFrame) && isDuration(value.durationInFrames) &&
      value.startFrame + value.durationInFrames > context.duration)
    issues.push(`${path}: element extends beyond its parent duration`);
}

function validateAudioSource(value, path, issues, context) {
  if (!isPlainObject(value)) { issues.push(`${path}: expected an object`); return; }
  if (value.type === "resource") {
    expectKeys(value, ["type", "resourceRefId"], ["type", "resourceRefId"], path, issues);
    if (typeof value.resourceRefId !== "string" || !context.resourceIds.has(value.resourceRefId))
      issues.push(`${path}.resourceRefId: unknown resource reference`);
  } else if (value.type === "narration") {
    expectKeys(value, ["type", "text", "language", "voice", "preparedResourceRefId", "preparedKey"],
      ["type", "text", "language", "voice"], path, issues);
    expectString(value.text, `${path}.text`, issues, { min: 1 });
    expectString(value.language, `${path}.language`, issues, { min: 1 });
    expectString(value.voice, `${path}.voice`, issues, { min: 1 });
    if (value.preparedResourceRefId !== undefined &&
        (typeof value.preparedResourceRefId !== "string" || !context.resourceIds.has(value.preparedResourceRefId)))
      issues.push(`${path}.preparedResourceRefId: unknown resource reference`);
    if (value.preparedKey !== undefined &&
        (typeof value.preparedKey !== "string" || !SHA256_PATTERN.test(value.preparedKey)))
      issues.push(`${path}.preparedKey: expected a 64-character hex digest`);
  } else if (value.type === "code") {
    expectKeys(value, ["type", "code"], ["type", "code"], path, issues);
    validateCodeModule(value.code, `${path}.code`, issues);
  } else {
    issues.push(`${path}.type: must be one of resource, narration, code`);
  }
}

function validateAudio(value, path, issues, context) {
  const keysOk = expectKeys(value,
    ["id", "name", "enabled", "category", "source", "startFrame", "durationInFrames",
      "offsetInSeconds", "volume", "pan", "fadeInFrames", "fadeOutFrames", "loop", "properties"],
    ["id", "name", "enabled", "category", "source", "startFrame", "durationInFrames",
      "offsetInSeconds", "volume", "pan", "fadeInFrames", "fadeOutFrames", "loop", "properties"],
    path, issues);
  if (!keysOk) return;
  if (typeof value.id !== "string" || !value.id) issues.push(`${path}.id: expected a non-empty string`);
  else context.ids.add(value.id, `${path}.id`);
  expectString(value.name, `${path}.name`, issues);
  if (typeof value.enabled !== "boolean") issues.push(`${path}.enabled: expected a boolean`);
  expectEnum(value.category, AUDIO_CATEGORIES, `${path}.category`, issues);
  validateAudioSource(value.source, `${path}.source`, issues, context);
  if (!isFrame(value.startFrame)) issues.push(`${path}.startFrame: expected a non-negative integer`);
  if (!isDuration(value.durationInFrames)) issues.push(`${path}.durationInFrames: expected a positive integer`);
  if (typeof value.offsetInSeconds !== "number" || !(value.offsetInSeconds >= 0))
    issues.push(`${path}.offsetInSeconds: expected a non-negative number`);
  if (typeof value.volume !== "number" || !(value.volume >= 0))
    issues.push(`${path}.volume: expected a non-negative number`);
  if (typeof value.pan !== "number" || value.pan < -1 || value.pan > 1)
    issues.push(`${path}.pan: expected a number between -1 and 1`);
  if (!isFrame(value.fadeInFrames)) issues.push(`${path}.fadeInFrames: expected a non-negative integer`);
  if (!isFrame(value.fadeOutFrames)) issues.push(`${path}.fadeOutFrames: expected a non-negative integer`);
  if (typeof value.loop !== "boolean") issues.push(`${path}.loop: expected a boolean`);
  expectJsonObject(value.properties, `${path}.properties`, issues);
  if (isFrame(value.startFrame) && isDuration(value.durationInFrames)) {
    if (value.startFrame + value.durationInFrames > context.duration)
      issues.push(`${path}: element extends beyond its parent duration`);
    if (isFrame(value.fadeInFrames) && isFrame(value.fadeOutFrames) &&
        value.fadeInFrames + value.fadeOutFrames > value.durationInFrames)
      issues.push(`${path}: audio fades exceed its duration`);
  }
}

function validateSubtitleTrack(value, path, issues, context) {
  const keysOk = expectKeys(value, ["id", "language", "label", "cues", "style"],
    ["id", "language", "label", "cues", "style"], path, issues);
  if (!keysOk) return;
  if (typeof value.id !== "string" || !value.id) issues.push(`${path}.id: expected a non-empty string`);
  else context.ids.add(value.id, `${path}.id`);
  expectString(value.language, `${path}.language`, issues, { min: 1 });
  expectString(value.label, `${path}.label`, issues);
  expectJsonObject(value.style, `${path}.style`, issues);
  if (!Array.isArray(value.cues)) { issues.push(`${path}.cues: expected an array`); return; }
  value.cues.forEach((cue, index) => {
    const cuePath = `${path}.cues.${index}`;
    const cueKeysOk = expectKeys(cue, ["id", "text", "libraryReferences", "startFrame", "durationInFrames"],
      ["id", "text", "startFrame", "durationInFrames"], cuePath, issues);
    if (!cueKeysOk) return;
    if (typeof cue.id !== "string" || !cue.id) issues.push(`${cuePath}.id: expected a non-empty string`);
    else context.ids.add(cue.id, `${cuePath}.id`);
    expectString(cue.text, `${cuePath}.text`, issues);
    if (!isFrame(cue.startFrame)) issues.push(`${cuePath}.startFrame: expected a non-negative integer`);
    if (!isDuration(cue.durationInFrames)) issues.push(`${cuePath}.durationInFrames: expected a positive integer`);
    if (cue.libraryReferences !== undefined) {
      if (!Array.isArray(cue.libraryReferences) || cue.libraryReferences.length > 24) {
        issues.push(`${cuePath}.libraryReferences: expected an array of at most 24 references`);
        return;
      }
      let end = 0;
      cue.libraryReferences.forEach((reference, referenceIndex) => {
        const referencePath = `${cuePath}.libraryReferences.${referenceIndex}`;
        const referenceOk = expectKeys(reference, ["entryId", "start", "end"], ["entryId", "start", "end"], referencePath, issues);
        if (!referenceOk) return;
        if (typeof reference.entryId !== "string" || !UUID_PATTERN.test(reference.entryId))
          issues.push(`${referencePath}.entryId: expected a UUID`);
        if (!isFrame(reference.start)) issues.push(`${referencePath}.start: expected a non-negative integer`);
        if (!isDuration(reference.end)) issues.push(`${referencePath}.end: expected a positive integer`);
        if (isFrame(reference.start) && isDuration(reference.end) && typeof cue.text === "string") {
          if (reference.start < end || reference.end <= reference.start || reference.end > cue.text.length ||
              !cue.text.slice(reference.start, reference.end).trim())
            issues.push(`${referencePath}: use ordered, non-overlapping ranges within the subtitle text`);
          end = reference.end;
        }
      });
    }
    if (isFrame(cue.startFrame) && isDuration(cue.durationInFrames) &&
        cue.startFrame + cue.durationInFrames > context.duration)
      issues.push(`${cuePath}: cue extends beyond the end of the scene`);
  });
}

function validateScene(value, path, issues, context) {
  const keysOk = expectKeys(value,
    ["id", "name", "durationInFrames", "code", "prerender", "visuals", "audio", "subtitles", "properties"],
    ["id", "name", "durationInFrames", "visuals", "audio", "subtitles", "properties"], path, issues);
  if (!keysOk) return;
  if (typeof value.id !== "string" || !value.id) issues.push(`${path}.id: expected a non-empty string`);
  else context.ids.add(value.id, `${path}.id`);
  expectString(value.name, `${path}.name`, issues);
  if (!isDuration(value.durationInFrames)) issues.push(`${path}.durationInFrames: expected a positive integer`);
  validateCodeModule(value.code, `${path}.code`, issues);
  if (value.prerender !== undefined) {
    const prerenderOk = expectKeys(value.prerender, ["resourceId", "revisionId", "fingerprint", "mode"],
      ["resourceId", "revisionId", "fingerprint", "mode"], `${path}.prerender`, issues);
    if (prerenderOk) {
      if (typeof value.prerender.resourceId !== "string" || !value.prerender.resourceId)
        issues.push(`${path}.prerender.resourceId: expected a non-empty string`);
      if (typeof value.prerender.revisionId !== "string" || !value.prerender.revisionId)
        issues.push(`${path}.prerender.revisionId: expected a non-empty string`);
      if (typeof value.prerender.fingerprint !== "string" || !SHA256_PATTERN.test(value.prerender.fingerprint))
        issues.push(`${path}.prerender.fingerprint: expected a 64-character hex digest`);
      expectEnum(value.prerender.mode, ["coded", "video"], `${path}.prerender.mode`, issues);
    }
  }
  const sceneContext = { ...context, duration: isDuration(value.durationInFrames) ? value.durationInFrames : 0 };
  if (!Array.isArray(value.visuals)) issues.push(`${path}.visuals: expected an array`);
  else value.visuals.forEach((visual, index) => validateVisual(visual, `${path}.visuals.${index}`, issues, sceneContext));
  if (!Array.isArray(value.audio)) issues.push(`${path}.audio: expected an array`);
  else value.audio.forEach((clip, index) => validateAudio(clip, `${path}.audio.${index}`, issues, sceneContext));
  if (!Array.isArray(value.subtitles)) issues.push(`${path}.subtitles: expected an array`);
  else value.subtitles.forEach((track, index) => validateSubtitleTrack(track, `${path}.subtitles.${index}`, issues, sceneContext));
  expectJsonObject(value.properties, `${path}.properties`, issues);
}

/**
 * Structural validation of a production document. Returns an array of issue
 * strings (empty when valid). Mirrors the application's zod schema closely
 * enough that anything passing here also passes validateProduction in the app.
 * The optional `interaction` definition is passed through with a shallow check;
 * the application validates it deeply when the production is opened.
 */
export function validateProductionDocument(input) {
  const issues = [];
  if (!isPlainObject(input)) return ["production: expected an object"];
  const keysOk = expectKeys(input,
    ["format", "version", "id", "title", "description", "settings", "resources", "scenes", "properties", "interaction"],
    ["format", "version", "id", "title", "description", "settings", "resources", "scenes", "properties"],
    "production", issues);
  if (!keysOk) return issues;
  if (input.format !== "wisnip-production") issues.push("production.format: must be \"wisnip-production\"");
  if (input.version !== 1) issues.push("production.version: must be 1");
  if (typeof input.id !== "string" || !input.id) issues.push("production.id: expected a non-empty string");
  const context = { ids: { seen: new Set(), add(value, path) { if (this.seen.has(value)) issues.push(`Duplicate ID: ${value} (${path})`); this.seen.add(value); } }, resourceIds: new Set() };
  context.ids.add(input.id, "production.id");
  expectString(input.title, "production.title", issues, { min: 1 });
  expectString(input.description, "production.description", issues);

  // settings
  const settings = input.settings;
  const settingsOk = expectKeys(settings, ["width", "height", "fps", "mode", "responsive"],
    ["width", "height", "fps", "mode"], "production.settings", issues);
  if (settingsOk) {
    if (!Number.isInteger(settings.width) || settings.width <= 0) issues.push("production.settings.width: expected a positive integer");
    if (!Number.isInteger(settings.height) || settings.height <= 0) issues.push("production.settings.height: expected a positive integer");
    if (!Number.isInteger(settings.fps) || settings.fps <= 0 || settings.fps > 240)
      issues.push("production.settings.fps: expected an integer between 1 and 240");
    expectEnum(settings.mode, PRODUCTION_MODES, "production.settings.mode", issues);
    if (settings.responsive !== undefined) {
      const responsiveOk = expectKeys(settings.responsive, ["minAspect", "maxAspect"], ["minAspect", "maxAspect"],
        "production.settings.responsive", issues);
      if (responsiveOk) {
        const { minAspect, maxAspect } = settings.responsive;
        if (typeof minAspect !== "number" || minAspect < 0.2 || minAspect > 5)
          issues.push("production.settings.responsive.minAspect: expected a number between 0.2 and 5");
        if (typeof maxAspect !== "number" || maxAspect < 0.2 || maxAspect > 5)
          issues.push("production.settings.responsive.maxAspect: expected a number between 0.2 and 5");
        if (typeof minAspect === "number" && typeof maxAspect === "number" && minAspect > maxAspect)
          issues.push("production.settings.responsive: minAspect must not exceed maxAspect");
      }
    }
  }

  // resources (pinned references)
  if (!Array.isArray(input.resources)) issues.push("production.resources: expected an array");
  else input.resources.forEach((reference, index) => {
    const path = `production.resources.${index}`;
    const referenceOk = expectKeys(reference, ["id", "resourceId", "revisionId", "parameters"],
      ["id", "resourceId", "revisionId", "parameters"], path, issues);
    if (!referenceOk) return;
    if (typeof reference.id !== "string" || !reference.id) issues.push(`${path}.id: expected a non-empty string`);
    else { context.ids.add(reference.id, `${path}.id`); context.resourceIds.add(reference.id); }
    if (typeof reference.resourceId !== "string" || !reference.resourceId)
      issues.push(`${path}.resourceId: expected a non-empty string`);
    if (typeof reference.revisionId !== "string" || !reference.revisionId)
      issues.push(`${path}.revisionId: expected a non-empty string`);
    expectJsonObject(reference.parameters, `${path}.parameters`, issues);
  });

  // scenes
  if (!Array.isArray(input.scenes) || input.scenes.length === 0) issues.push("production.scenes: expected a non-empty array");
  else input.scenes.forEach((scene, index) => validateScene(scene, `production.scenes.${index}`, issues, context));

  expectJsonObject(input.properties, "production.properties", issues);
  if (input.interaction !== undefined && !isPlainObject(input.interaction))
    issues.push("production.interaction: expected an object");

  if (Array.isArray(input.scenes)) {
    const totalFrames = input.scenes.reduce((sum, scene) =>
      sum + (isDuration(scene?.durationInFrames) ? scene.durationInFrames : 0), 0);
    if (!Number.isSafeInteger(totalFrames)) issues.push("production.scenes: production duration exceeds safe integer range");
  }
  return issues;
}

// ---------------------------------------------------------------------------
// Resource validation (mirrors app/resources/validation.ts)
// ---------------------------------------------------------------------------

function validateModelOverride(value, path, issues) {
  const ok = expectKeys(value, ["position", "rotation", "scale", "visible", "color"], [], path, issues);
  if (!ok) return;
  const vector = (field) => {
    if (value[field] === undefined) return;
    if (!Array.isArray(value[field]) || value[field].length !== 3 ||
        !value[field].every((item) => typeof item === "number" && Number.isFinite(item)))
      issues.push(`${path}.${field}: expected a numeric vector of three components`);
  };
  vector("position");
  vector("rotation");
  vector("scale");
  if (value.visible !== undefined && typeof value.visible !== "boolean")
    issues.push(`${path}.visible: expected a boolean`);
  if (value.color !== undefined && (typeof value.color !== "string" || !/^#[0-9a-f]{6}$/i.test(value.color)))
    issues.push(`${path}.color: expected a hex color like #rrggbb`);
}

/** Validates the modelOverrides record (mirrors modelOverridesSchema). */
export function validateModelOverrides(overrides) {
  const issues = [];
  if (!isPlainObject(overrides)) return ["overrides: expected an object keyed by node path"];
  const keys = Object.keys(overrides);
  if (keys.length > 1000) issues.push("overrides: too many model overrides (limit 1000)");
  for (const [key, value] of Object.entries(overrides)) {
    if (typeof key !== "string" || key.length > 200 || !NODE_PATH_PATTERN.test(key)) {
      issues.push(`overrides.${key}: node paths look like "0", "0/1", "0/1/2"`);
      continue;
    }
    validateModelOverride(value, `overrides.${key}`, issues);
  }
  return issues;
}

function validateResourceParameter(value, path, issues) {
  const ok = expectKeys(value, ["name", "label", "description", "type", "defaultValue", "required", "constraints"],
    ["name", "label", "description", "type", "defaultValue", "required", "constraints"], path, issues);
  if (!ok) return;
  if (typeof value.name !== "string" || !PARAMETER_NAME_PATTERN.test(value.name))
    issues.push(`${path}.name: expected an identifier`);
  if (typeof value.label !== "string" || !value.label) issues.push(`${path}.label: expected a non-empty string`);
  if (typeof value.description !== "string") issues.push(`${path}.description: expected a string`);
  const types = ["number", "boolean", "string", "color", "vector2", "vector3", "json"];
  expectEnum(value.type, types, `${path}.type`, issues);
  if (typeof value.required !== "boolean") issues.push(`${path}.required: expected a boolean`);
  expectJsonObject(value.constraints, `${path}.constraints`, issues);
  if (!isJson(value.defaultValue)) { issues.push(`${path}.defaultValue: expected a JSON value`); return; }
  const matches = (() => {
    switch (value.type) {
      case "number": return typeof value.defaultValue === "number" && Number.isFinite(value.defaultValue);
      case "boolean": return typeof value.defaultValue === "boolean";
      case "string": return typeof value.defaultValue === "string";
      case "color": return typeof value.defaultValue === "string" && /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(value.defaultValue);
      case "vector2": case "vector3": {
        const size = value.type === "vector2" ? 2 : 3;
        return Array.isArray(value.defaultValue) && value.defaultValue.length === size &&
          value.defaultValue.every((item) => typeof item === "number" && Number.isFinite(item));
      }
      case "json": return true;
      default: return false;
    }
  })();
  if (!matches) issues.push(`${path}.defaultValue: does not match parameter type`);
}

/**
 * Structural validation of a resource document. Returns an array of issue
 * strings (empty when valid). The optional `authoring` field is passed through
 * with a shallow check; the application validates it deeply on load.
 */
export function validateResourceDocument(input) {
  const issues = [];
  if (!isPlainObject(input)) return ["resource: expected an object"];
  const keysOk = expectKeys(input,
    ["format", "version", "id", "revisionId", "name", "description", "kind", "target", "source",
      "parameters", "dependencies", "tags", "metadata", "authoring", "modelOverrides", "createdAt"],
    ["format", "version", "id", "revisionId", "name", "description", "kind", "target", "source",
      "parameters", "dependencies", "tags", "metadata", "createdAt"],
    "resource", issues);
  if (!keysOk) return issues;
  if (input.format !== "wisnip-resource") issues.push("resource.format: must be \"wisnip-resource\"");
  if (input.version !== 1) issues.push("resource.version: must be 1");
  if (typeof input.id !== "string" || !input.id) issues.push("resource.id: expected a non-empty string");
  if (typeof input.revisionId !== "string" || !input.revisionId) issues.push("resource.revisionId: expected a non-empty string");
  if (typeof input.name !== "string" || !input.name.trim()) issues.push("resource.name: expected a non-empty string");
  if (typeof input.description !== "string") issues.push("resource.description: expected a string");
  expectEnum(input.kind, RESOURCE_KINDS, "resource.kind", issues);
  expectEnum(input.target, RESOURCE_TARGETS, "resource.target", issues);

  // source
  const source = input.source;
  if (!isPlainObject(source)) issues.push("resource.source: expected an object");
  else if (source.type === "code") {
    expectKeys(source, ["type", "code", "entryPoint"], ["type", "code", "entryPoint"], "resource.source", issues);
    validateCodeModule(source.code, "resource.source.code", issues);
    if (typeof source.entryPoint !== "string" || !source.entryPoint)
      issues.push("resource.source.entryPoint: expected a non-empty string");
  } else if (source.type === "asset") {
    const assetOk = expectKeys(source, ["type", "bucket", "path", "mimeType", "byteSize", "checksum"],
      ["type", "bucket", "path", "mimeType", "byteSize", "checksum"], "resource.source", issues);
    if (assetOk) {
      if (typeof source.bucket !== "string" || !source.bucket) issues.push("resource.source.bucket: expected a non-empty string");
      if (typeof source.path !== "string" || !source.path || source.path.startsWith("/") ||
          source.path.includes("\\") || /[\x00-\x1f\x7f]|%(?:00|2e|2f|5c)/i.test(source.path) ||
          source.path.split("/").some((part) => part === "" || part === "." || part === ".."))
        issues.push("resource.source.path: invalid asset path");
      if (typeof source.mimeType !== "string" || !source.mimeType) issues.push("resource.source.mimeType: expected a non-empty string");
      if (!Number.isInteger(source.byteSize) || source.byteSize < 0) issues.push("resource.source.byteSize: expected a non-negative integer");
      if (!(source.checksum === null || (typeof source.checksum === "string" && /^[a-fA-F0-9]{64}$/.test(source.checksum))))
        issues.push("resource.source.checksum: expected a 64-character hex digest or null");
    }
  } else if (source.type === "data") {
    expectKeys(source, ["type", "data"], ["type", "data"], "resource.source", issues);
    expectJsonObject(source.data, "resource.source.data", issues);
  } else {
    issues.push("resource.source.type: must be one of code, asset, data");
  }

  // parameters
  if (!Array.isArray(input.parameters)) issues.push("resource.parameters: expected an array");
  else {
    const names = new Set();
    input.parameters.forEach((parameter, index) => {
      validateResourceParameter(parameter, `resource.parameters.${index}`, issues);
      if (parameter && typeof parameter.name === "string") {
        if (names.has(parameter.name)) issues.push(`resource.parameters.${index}.name: duplicate parameter name`);
        names.add(parameter.name);
      }
    });
  }

  // dependencies
  if (!Array.isArray(input.dependencies)) issues.push("resource.dependencies: expected an array");
  else {
    const aliases = new Set();
    input.dependencies.forEach((dependency, index) => {
      const path = `resource.dependencies.${index}`;
      const ok = expectKeys(dependency, ["resourceId", "revisionId", "alias"], ["resourceId", "revisionId", "alias"], path, issues);
      if (!ok) return;
      if (typeof dependency.resourceId !== "string" || !dependency.resourceId)
        issues.push(`${path}.resourceId: expected a non-empty string`);
      if (typeof dependency.revisionId !== "string" || !dependency.revisionId)
        issues.push(`${path}.revisionId: expected a non-empty string`);
      if (typeof dependency.alias !== "string" || !DEPENDENCY_ALIAS_PATTERN.test(dependency.alias))
        issues.push(`${path}.alias: expected an identifier`);
      else {
        if (aliases.has(dependency.alias)) issues.push(`${path}.alias: duplicate dependency alias`);
        aliases.add(dependency.alias);
      }
      if (dependency.resourceId === input.id && dependency.revisionId === input.revisionId)
        issues.push(`${path}: a resource cannot depend on itself`);
    });
  }

  if (!Array.isArray(input.tags) || !input.tags.every((tag) => typeof tag === "string"))
    issues.push("resource.tags: expected an array of strings");
  expectJsonObject(input.metadata, "resource.metadata", issues);
  if (input.authoring !== undefined && !isPlainObject(input.authoring))
    issues.push("resource.authoring: expected an object");
  if (input.modelOverrides !== undefined)
    issues.push(...validateModelOverrides(input.modelOverrides).map((issue) => issue.replace("overrides", "resource.modelOverrides")));
  if (typeof input.createdAt !== "string" || !ISO_DATE_PATTERN.test(input.createdAt))
    issues.push("resource.createdAt: expected an ISO 8601 datetime");

  // Cross-field rules (mirror the zod superRefine).
  if (input.authoring !== undefined && (input.target === "audio" || source?.type !== "data"))
    issues.push("resource.authoring: structured components require a visual or shared data resource");
  if (input.modelOverrides !== undefined &&
      (source?.type !== "asset" || source?.mimeType !== "model/gltf-binary"))
    issues.push("resource.modelOverrides: node overrides require a GLB asset");
  if (input.kind === "audio" && input.target === "visual")
    issues.push("resource.target: audio resources cannot have a visual-only target");
  return issues;
}

// ---------------------------------------------------------------------------
// Supabase session cookie parsing
// ---------------------------------------------------------------------------

function coerceSessionValue(value, depth = 0) {
  if (depth > 5 || value == null) return null;
  if (isPlainObject(value)) {
    if (typeof value.access_token === "string" && typeof value.refresh_token === "string") return value;
    const keys = Object.keys(value);
    if (keys.length && keys.every((key) => /^\d+$/.test(key))) {
      // Chunked session: {"0": "...", "1": "..."} — join in index order.
      const joined = keys.sort((a, b) => Number(a) - Number(b)).map((key) => value[key]).join("");
      return coerceSessionValue(joined, depth + 1);
    }
    if (value.currentSession && typeof value.currentSession === "object")
      return coerceSessionValue(value.currentSession, depth + 1);
    return null;
  }
  if (Array.isArray(value)) {
    // Chunked session stored as an array of string fragments.
    if (value.every((item) => typeof item === "string"))
      return coerceSessionValue(value.join(""), depth + 1);
    return null;
  }
  if (typeof value !== "string") return null;
  let text = value.trim();
  if (text.startsWith("base64-")) {
    try {
      text = Buffer.from(text.slice(7), "base64").toString("utf8");
    } catch {
      return null;
    }
  }
  try {
    return coerceSessionValue(JSON.parse(text), depth + 1);
  } catch {
    try {
      return coerceSessionValue(JSON.parse(decodeURIComponent(text)), depth + 1);
    } catch {
      return null;
    }
  }
}

/**
 * Parses the value of the Supabase auth cookie (`sb-<ref>-auth-token`, possibly
 * chunked or base64-encoded) into a session object. Returns null when the value
 * does not contain a usable session.
 */
export function parseSessionCookieValue(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  return coerceSessionValue(raw.trim());
}

// ---------------------------------------------------------------------------
// Error classification
// ---------------------------------------------------------------------------

/** True when a Supabase/PostgREST/Storage error means the access token expired or the session is gone. */
export function isAuthError(error) {
  if (!error) return false;
  if (error.status === 401 || error.statusCode === 401 || error.statusCode === "401" || error.code === "PGRST301") return true;
  const name = String(error.name ?? "");
  if (name === "AuthSessionMissingError" || name === "AuthInvalidCredentialsError" || name === "AuthApiError") return true;
  const message = String(error.message ?? error.error_description ?? error.msg ?? "");
  return /jwt expired|auth session missing|invalid claim|expired token|invalid refresh token|session from user id .* not found|unauthorized|invalid claims/i.test(message);
}

/** True when a PostgREST error means the RPC does not exist on this database yet. */
export function isMissingFunction(error) {
  return !!error && (error.code === "PGRST202" || error.code === "42883");
}