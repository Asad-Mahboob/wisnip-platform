// Wisnip MCP tool definitions and handlers. Dependency-free apart from the
// core/lint/guide modules, so the handlers can be unit-tested with a fake
// service. The server module wires these into the MCP protocol.
//
// Handlers receive (service, args). The service implements:
//   mutateProduction(id, mutate, options?)  loadWorkingProduction(id)
//   saveProduction(doc, expected, label?)   saveResource(doc, isNew)
//   loadResourceDocument(resourceId, revisionId)
//   latestResourceRevision(resourceId)      listResources(kind?)
//   listProductions({query, archived})      uploadAsset(bytes, filename)

import { statSync, readFileSync } from "node:fs";
import { basename } from "node:path";

import {
  CODE_LANGUAGES,
  DEFAULT_NARRATION_VOICE,
  MAX_ASSET_BYTES,
  NARRATION_LANGUAGES,
  NARRATION_VOICES,
  RESOURCE_KINDS,
  buildModelLayerCode,
  buildNarrationClip,
  buildProductionDocument,
  buildResourceDocument,
  buildScene,
  buildVisualElement,
  createId,
  uniqueAlias,
  validateModelOverrides,
  validateProductionDocument,
  validateResourceDocument,
  voiceLanguage,
} from "./wisnip-core.js";
import { MAX_SCENE_CODE } from "./wisnip-lint.js";
import { GUIDE_TOPIC_NAMES, getAuthoringGuide } from "./wisnip-guide.js";

const uuid = (value) => typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

const vector3 = (value) => Array.isArray(value) && value.length === 3 &&
  value.every((item) => typeof item === "number" && Number.isFinite(item));

function requireArgs(args, ...names) {
  for (const name of names)
    if (args[name] === undefined || args[name] === null || args[name] === "")
      throw new Error(`Missing required argument: ${name}`);
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function findScene(production, idOrName) {
  const scene = production.scenes.find((item) => item.id === idOrName || item.name === idOrName);
  if (!scene)
    throw new Error(`Scene "${idOrName}" does not exist. Scenes: ${
      production.scenes.map((item, index) => `${index + 1}. ${item.name} (${item.id})`).join(", ")}`);
  return scene;
}

function findLayer(elements, id) {
  for (const element of elements) {
    if (element.id === id) return element;
    const nested = findLayer(element.children, id);
    if (nested) return nested;
  }
  return null;
}

function summarizeProduction(production, version) {
  return {
    id: production.id, title: production.title, description: production.description, version,
    settings: production.settings,
    resources: production.resources.map((ref) => ({ alias: ref.id, resourceId: ref.resourceId, revisionId: ref.revisionId })),
    scenes: production.scenes.map((scene, index) => ({
      index, id: scene.id, name: scene.name, durationInFrames: scene.durationInFrames,
      codeBytes: scene.code?.source.length ?? 0,
      visuals: scene.visuals.map((visual) => ({ id: visual.id, name: visual.name,
        resourceRefId: visual.resourceRefId ?? null, codeBytes: visual.code?.source.length ?? 0,
        children: visual.children.length })),
      audio: scene.audio.map((clip) => ({ id: clip.id, name: clip.name, category: clip.category,
        source: clip.source.type, startFrame: clip.startFrame, durationInFrames: clip.durationInFrames })),
      subtitles: scene.subtitles.map((track) => ({ language: track.language, cues: track.cues.length })),
    })),
  };
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

export async function uploadResource(service, args) {
  requireArgs(args, "filePath", "kind");
  const { filePath, kind, name, description, tags } = args;
  if (!RESOURCE_KINDS.includes(kind))
    throw new Error(`kind must be one of: ${RESOURCE_KINDS.join(", ")}.`);
  let stat;
  try {
    stat = statSync(filePath);
  } catch {
    throw new Error(`File not found: ${filePath}`);
  }
  if (!stat.isFile()) throw new Error(`Not a file: ${filePath}`);
  if (stat.size > MAX_ASSET_BYTES)
    throw new Error(`File exceeds the ${MAX_ASSET_BYTES / (1024 * 1024)} MiB storage limit.`);
  const bytes = readFileSync(filePath);
  const source = await service.uploadAsset(bytes, filePath);
  const document = buildResourceDocument({
    name: (name?.trim() || basename(filePath)).slice(0, 200),
    kind,
    description: (description ?? "").slice(0, 4000),
    tags: (tags ?? []).slice(0, 32).map((tag) => String(tag).slice(0, 60)),
    source,
  });
  const issues = validateResourceDocument(document);
  if (issues.length) throw new Error(`Invalid resource: ${issues.slice(0, 6).join("; ")}`);
  const saved = await service.saveResource(document, true);
  return {
    resourceId: saved.resourceId, revisionId: saved.revisionId, deduplicated: saved.deduplicated,
    name: document.name, kind: document.kind, path: source.path, mimeType: source.mimeType,
    byteSize: source.byteSize, checksum: source.checksum,
  };
}

export async function listResources(service, args) {
  const resources = await service.listResources(args.kind ?? null);
  return { count: resources.length, resources };
}

export async function createProduction(service, args) {
  requireArgs(args, "title");
  const title = String(args.title).trim();
  if (!title || title.length > 180) throw new Error("title must be 1-180 characters.");
  const description = String(args.description ?? "").slice(0, 4000);
  const fps = args.fps ?? 30;
  const width = args.width ?? 1920;
  const height = args.height ?? 1080;
  const mode = args.mode ?? "timeline";
  if (!Number.isInteger(fps) || fps < 1 || fps > 120) throw new Error("fps must be an integer between 1 and 120.");
  if (!Number.isInteger(width) || width < 64 || width > 4096) throw new Error("width must be an integer between 64 and 4096.");
  if (!Number.isInteger(height) || height < 64 || height > 4096) throw new Error("height must be an integer between 64 and 4096.");
  if (!["timeline", "interactive", "hybrid"].includes(mode)) throw new Error("mode must be timeline, interactive or hybrid.");
  let scenes = null;
  if (args.scenes !== undefined) {
    if (!Array.isArray(args.scenes) || args.scenes.length === 0 || args.scenes.length > 200)
      throw new Error("scenes must be a non-empty array of at most 200 scenes.");
    scenes = args.scenes.map((spec, index) => {
      const name = String(spec?.name ?? "").trim();
      if (!name || name.length > 120) throw new Error(`scenes.${index}.name must be 1-120 characters.`);
      const seconds = spec?.durationSeconds ?? 10;
      if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0 || seconds > 1800)
        throw new Error(`scenes.${index}.durationSeconds must be between 0 and 1800 seconds.`);
      return buildScene(name, Math.max(1, Math.round(seconds * fps)));
    });
  }
  const document = buildProductionDocument({ title, description, fps, width, height, mode, scenes });
  const issues = validateProductionDocument(document);
  if (issues.length) throw new Error(`Invalid production: ${issues.slice(0, 6).join("; ")}`);
  const saved = await service.saveProduction(document, 0);
  return { productionId: document.id, title: document.title, version: saved.version,
    sceneCount: document.scenes.length, fps, width, height, mode };
}

export async function listProductions(service, args) {
  const rows = await service.listProductions({
    query: args.query ? String(args.query).slice(0, 160) : null,
    archived: args.archived === true,
  });
  return {
    count: rows?.length ?? 0,
    productions: (rows ?? []).map((row) => ({
      id: row.id, title: row.title, description: row.description, version: Number(row.version),
      mode: row.settings?.mode ?? null, sceneCount: Number(row.scene_count), frames: Number(row.frames),
      updatedAt: row.updated_at, archivedAt: row.archived_at,
      published: !!row.published_revision_id,
    })),
  };
}

export async function getProduction(service, args) {
  requireArgs(args, "productionId");
  if (!uuid(args.productionId)) throw new Error("productionId must be a UUID.");
  const working = await service.loadWorkingProduction(args.productionId);
  return summarizeProduction(working.production, working.version);
}

export async function addScene(service, args) {
  requireArgs(args, "productionId", "name");
  if (!uuid(args.productionId)) throw new Error("productionId must be a UUID.");
  const name = String(args.name).trim();
  if (!name || name.length > 120) throw new Error("name must be 1-120 characters.");
  const seconds = args.durationSeconds ?? 10;
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0 || seconds > 1800)
    throw new Error("durationSeconds must be between 0 and 1800 seconds.");
  let sceneId = null;
  const { version } = await service.mutateProduction(args.productionId, (production) => {
    const scene = buildScene(name, Math.max(1, Math.round(seconds * production.settings.fps)));
    sceneId = scene.id;
    production.scenes.push(scene);
  });
  return { productionId: args.productionId, sceneId, name, durationSeconds: seconds, version };
}

/**
 * Places a resource in a scene. GLB models get a generated, animation-ready
 * code layer (they are not component references — the layer's code calls
 * instantiateModel(alias)); native wisnip-character resources get a
 * resourceRefId layer with Studio's live idle/gaze/camera/lighting defaults.
 */
export async function useResourceInScene(service, args) {
  requireArgs(args, "productionId", "sceneId", "resourceId");
  if (!uuid(args.productionId)) throw new Error("productionId must be a UUID.");
  if (!uuid(args.resourceId)) throw new Error("resourceId must be a UUID.");
  for (const [field, value] of [["position", args.position], ["rotation", args.rotation], ["scale", args.scale]])
    if (value !== undefined && !vector3(value)) throw new Error(`${field} must be an array of three numbers.`);
  const latest = await service.latestResourceRevision(args.resourceId);

  // Decide the placement mode from the resource's source.
  let mode;
  if (latest.sourceType === "asset" && latest.mimeType === "model/gltf-binary") mode = "model";
  else if (latest.sourceType === "data") {
    const document = await service.loadResourceDocument(latest.resourceId, latest.revisionId);
    if (document?.source?.data?.format === "wisnip-character") mode = "character";
    else throw new Error(`Resource "${latest.name}" is a data resource (${latest.kind}) but not a wisnip-character. ` +
      "Only GLB models and native character resources can be placed as layers; use scene code or Studio for other resources.");
  } else {
    throw new Error(`Resource "${latest.name}" has source type "${latest.sourceType}"` +
      `${latest.mimeType ? ` (${latest.mimeType})` : ""}. Only GLB models (model/gltf-binary) and wisnip-character ` +
      "data resources can be placed as layers; use scene code (wisnip_set_scene_code) or Studio for other resources.");
  }

  let layerId = null;
  let alias = null;
  const { version } = await service.mutateProduction(args.productionId, (production) => {
    const scene = findScene(production, args.sceneId);
    // Reuse an existing pin of the same revision, otherwise add one with a readable alias.
    let reference = production.resources.find((item) => item.resourceId === latest.resourceId &&
      item.revisionId === latest.revisionId);
    if (!reference) {
      reference = {
        id: uniqueAlias(args.name?.trim() || latest.name || "resource", production.resources.map((item) => item.id)),
        resourceId: latest.resourceId, revisionId: latest.revisionId, parameters: {},
      };
      production.resources.push(reference);
    }
    alias = reference.id;
    const layerName = (args.name?.trim() || latest.name || "Resource").slice(0, 120);
    if (mode === "model") {
      // GLB assets are not component references: the layer carries generated code.
      const layer = buildVisualElement({
        name: layerName,
        durationInFrames: Math.max(1, scene.durationInFrames),
        properties: {},
      });
      layer.code = { language: "jsx", source: buildModelLayerCode(alias, {
        position: args.position, rotation: args.rotation, scale: args.scale,
      }) };
      layerId = layer.id;
      scene.visuals.push(layer);
    } else {
      // Native character: resourceRefId layer directed through properties.
      const properties = {
        performance: { base: "idle", gaze: [{ time: 0, target: "camera" }] },
        camera: [{ time: 0, shot: "full" }],
        lighting: "studio",
      };
      if (args.position) properties.performance.origin = { position: args.position, yaw: 0 };
      else if (args.rotation) properties.performance.origin = { position: [0, 0, 0], yaw: Math.round(args.rotation[1] * 180 / Math.PI) };
      const layer = buildVisualElement({
        name: layerName,
        durationInFrames: Math.max(1, scene.durationInFrames),
        resourceRefId: reference.id,
        properties,
      });
      layerId = layer.id;
      scene.visuals.push(layer);
    }
  });
  return { productionId: args.productionId, sceneId: args.sceneId, layerId, resourceAlias: alias,
    resourceId: latest.resourceId, revisionId: latest.revisionId, placement: mode, version,
    note: mode === "model"
      ? "The layer carries generated animation-ready code (instantiateModel + sampleAnimation hooks). Choreograph it with wisnip_set_layer_code; read the glb-models authoring guide."
      : "The character layer is live (idle, blink, camera gaze) through its properties. Direct it with wisnip_set_layer_properties or wisnip_set_layer_code; read the characters authoring guide." };
}

export async function setResourceModelOverrides(service, args) {
  requireArgs(args, "resourceId", "overrides");
  if (!uuid(args.resourceId)) throw new Error("resourceId must be a UUID.");
  const issues = validateModelOverrides(args.overrides);
  if (issues.length) throw new Error(`Invalid overrides: ${issues.slice(0, 8).join("; ")}`);
  const latest = await service.latestResourceRevision(args.resourceId);
  const document = await service.loadResourceDocument(latest.resourceId, latest.revisionId);
  const resourceIssues = validateResourceDocument(document);
  if (resourceIssues.length)
    throw new Error(`The stored resource is invalid: ${resourceIssues.slice(0, 6).join("; ")}`);
  if (document.source?.type !== "asset" || document.source.mimeType !== "model/gltf-binary")
    throw new Error("Node overrides require a GLB asset resource.");
  const next = {
    ...structuredClone(document),
    revisionId: createId(),
    modelOverrides: args.overrides,
    createdAt: new Date().toISOString(),
  };
  const nextIssues = validateResourceDocument(next);
  if (nextIssues.length) throw new Error(`Invalid resource: ${nextIssues.slice(0, 6).join("; ")}`);
  const saved = await service.saveResource(next, false);
  return { resourceId: saved.resourceId, revisionId: saved.revisionId, deduplicated: saved.deduplicated,
    overrideCount: Object.keys(args.overrides).length };
}

export async function addNarration(service, args) {
  requireArgs(args, "productionId", "sceneId", "text");
  if (!uuid(args.productionId)) throw new Error("productionId must be a UUID.");
  const text = String(args.text).trim();
  if (!text || text.length > 20_000) throw new Error("text must be 1-20000 characters.");
  const voice = args.voice ?? DEFAULT_NARRATION_VOICE;
  if (!NARRATION_VOICES.includes(voice))
    throw new Error(`voice must be one of the supported Kokoro voices (e.g. ${DEFAULT_NARRATION_VOICE}, af_heart).`);
  const language = args.language ?? voiceLanguage(voice) ?? "en";
  if (!NARRATION_LANGUAGES.includes(language)) throw new Error("language must be en or hi.");
  if (voiceLanguage(voice) !== language)
    throw new Error(`Voice ${voice} belongs to language ${voiceLanguage(voice)}, not ${language}.`);
  const speed = args.speed ?? 1;
  if (typeof speed !== "number" || !Number.isFinite(speed) || speed < 0.25 || speed > 4)
    throw new Error("speed must be between 0.25 and 4.");
  let clipId = null;
  const { version } = await service.mutateProduction(args.productionId, (production) => {
    const scene = findScene(production, args.sceneId);
    const startFrame = args.startFrame ?? 0;
    if (!Number.isInteger(startFrame) || startFrame < 0 || startFrame >= scene.durationInFrames)
      return `startFrame must be an integer within the scene (0-${scene.durationInFrames - 1}).`;
    const durationInFrames = args.durationSeconds !== undefined
      ? Math.max(1, Math.round(args.durationSeconds * production.settings.fps))
      : scene.durationInFrames - startFrame;
    const clip = buildNarrationClip({
      text, voice, language, startFrame,
      durationInFrames: Math.min(durationInFrames, scene.durationInFrames - startFrame),
      speed: speed === 1 ? undefined : speed,
    });
    clipId = clip.id;
    scene.audio.push(clip);
  });
  return { productionId: args.productionId, sceneId: args.sceneId, clipId, voice, language, version,
    note: "The narration audio is synthesized when the clip is prepared in Studio or by the app's AI pipeline." };
}

function codeModuleArgs(args) {
  requireArgs(args, "productionId", "source");
  const language = args.language ?? "jsx";
  if (!CODE_LANGUAGES.includes(language))
    throw new Error(`language must be one of: ${CODE_LANGUAGES.join(", ")}.`);
  if (typeof args.source !== "string" || !args.source.trim())
    throw new Error("source must be a non-empty code string.");
  if (args.source.length > MAX_SCENE_CODE)
    throw new Error(`source exceeds ${MAX_SCENE_CODE / 1000} KB; move reusable parts into resource modules.`);
  return { language, source: args.source };
}

export async function setSceneCode(service, args) {
  requireArgs(args, "productionId", "sceneId");
  if (!uuid(args.productionId)) throw new Error("productionId must be a UUID.");
  const { language, source } = codeModuleArgs(args);
  let sceneName = null;
  const { version } = await service.mutateProduction(args.productionId, (production) => {
    const scene = findScene(production, args.sceneId);
    sceneName = scene.name;
    scene.code = { language, source };
  }, { lintCode: true });
  return { productionId: args.productionId, sceneId: args.sceneId, sceneName, language,
    bytes: source.length, version,
    note: "Saved to the working draft after passing the static checks. Render in Studio to verify framing." };
}

export async function setLayerCode(service, args) {
  requireArgs(args, "productionId", "sceneId", "layerId");
  if (!uuid(args.productionId)) throw new Error("productionId must be a UUID.");
  const { language, source } = codeModuleArgs(args);
  let layerName = null;
  const { version } = await service.mutateProduction(args.productionId, (production) => {
    const scene = findScene(production, args.sceneId);
    const layer = findLayer(scene.visuals, args.layerId);
    if (!layer) return `Layer ${args.layerId} not found. Layers: ${
      scene.visuals.map((item) => `${item.name} (${item.id})`).join(", ") || "(none)"}`;
    layerName = layer.name;
    layer.code = { language, source };
  }, { lintCode: true });
  return { productionId: args.productionId, sceneId: args.sceneId, layerId: args.layerId, layerName,
    language, bytes: source.length, version,
    note: "Saved to the working draft after passing the static checks. Render in Studio to verify framing." };
}

export async function setLayerProperties(service, args) {
  requireArgs(args, "productionId", "sceneId", "layerId", "properties");
  if (!uuid(args.productionId)) throw new Error("productionId must be a UUID.");
  if (!isPlainObject(args.properties)) throw new Error("properties must be a JSON object.");
  const { version } = await service.mutateProduction(args.productionId, (production) => {
    const scene = findScene(production, args.sceneId);
    const layer = findLayer(scene.visuals, args.layerId);
    if (!layer) return `Layer ${args.layerId} not found. Layers: ${
      scene.visuals.map((item) => `${item.name} (${item.id})`).join(", ") || "(none)"}`;
    layer.properties = args.properties;
  });
  return { productionId: args.productionId, sceneId: args.sceneId, layerId: args.layerId, version,
    note: "Layer properties replaced (same semantics as Studio). Character direction lives in performance/camera/lighting — see the characters authoring guide." };
}

export async function getAuthoringGuideTool(service, args) {
  const topic = args.topic ?? "all";
  return { topic, topics: GUIDE_TOPIC_NAMES, guide: getAuthoringGuide(topic) };
}

export const handlers = {
  wisnip_upload_resource: uploadResource,
  wisnip_list_resources: listResources,
  wisnip_create_production: createProduction,
  wisnip_list_productions: listProductions,
  wisnip_get_production: getProduction,
  wisnip_add_scene: addScene,
  wisnip_use_resource_in_scene: useResourceInScene,
  wisnip_set_resource_model_overrides: setResourceModelOverrides,
  wisnip_add_narration: addNarration,
  wisnip_set_scene_code: setSceneCode,
  wisnip_set_layer_code: setLayerCode,
  wisnip_set_layer_properties: setLayerProperties,
  wisnip_get_authoring_guide: getAuthoringGuideTool,
};

// ---------------------------------------------------------------------------
// Tool definitions
// ---------------------------------------------------------------------------

export const tools = [
  {
    name: "wisnip_upload_resource",
    title: "Upload a Wisnip resource",
    description: "Upload a local binary asset (GLB character/model, image, audio, font, video, texture) " +
      "as a new Wisnip resource. The file is stored content-addressed (sha256) in the private media " +
      "bucket and registered through the same RPC the Studio uses. Returns the new resourceId and revisionId.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        filePath: { type: "string", description: "Absolute path to the local file (glb, png, jpg, jpeg, webp, ktx2, wav, mp3, ogg, woff2, ttf or mp4)." },
        kind: { type: "string", enum: RESOURCE_KINDS, description: "Resource kind." },
        name: { type: "string", description: "Resource name. Defaults to the file name." },
        description: { type: "string", description: "Optional description." },
        tags: { type: "array", items: { type: "string" }, description: "Optional tags." },
      },
      required: ["filePath", "kind"],
    },
  },
  {
    name: "wisnip_list_resources",
    title: "List Wisnip resources",
    description: "List resources with their latest revision (id, name, kind, target, source type, MIME type). " +
      "Requires a super-admin session. Optionally filter by kind.",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: RESOURCE_KINDS, description: "Only list resources of this kind." },
      },
    },
  },
  {
    name: "wisnip_create_production",
    title: "Create a production",
    description: "Create a new Wisnip production (working draft v1) with the given title and optional " +
      "settings. Starts with one 10-second scene, or with the provided scene list. Returns the productionId.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Production title (1-180 characters)." },
        description: { type: "string", description: "Optional description (up to 4000 characters)." },
        fps: { type: "number", description: "Frames per second (1-120, default 30)." },
        width: { type: "number", description: "Canvas width in pixels (64-4096, default 1920)." },
        height: { type: "number", description: "Canvas height in pixels (64-4096, default 1080)." },
        mode: { type: "string", enum: ["timeline", "interactive", "hybrid"], description: "Production mode (default timeline)." },
        scenes: {
          type: "array",
          description: "Optional scenes replacing the default first scene.",
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              durationSeconds: { type: "number" },
            },
            required: ["name"],
          },
        },
      },
      required: ["title"],
    },
  },
  {
    name: "wisnip_list_productions",
    title: "List productions",
    description: "List productions (id, title, mode, scene count, version, published state). " +
      "Requires a super-admin session. Supports a text query and archived productions.",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Optional text matched against title and description." },
        archived: { type: "boolean", description: "List archived productions instead (default false)." },
      },
    },
  },
  {
    name: "wisnip_get_production",
    title: "Get a production",
    description: "Load a production's working draft and return a structured summary: settings, pinned " +
      "resource references, scenes with layers (code sizes, resource refs), audio clips and subtitle tracks.",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        productionId: { type: "string", description: "Production UUID." },
      },
      required: ["productionId"],
    },
  },
  {
    name: "wisnip_add_scene",
    title: "Add a scene",
    description: "Append a scene to a production's working draft. Saves through the studio RPC with " +
      "optimistic concurrency (the save fails if the draft changed since it was loaded).",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        productionId: { type: "string", description: "Production UUID." },
        name: { type: "string", description: "Scene name (1-120 characters)." },
        durationSeconds: { type: "number", description: "Scene length in seconds (default 10, max 1800)." },
      },
      required: ["productionId", "name"],
    },
  },
  {
    name: "wisnip_use_resource_in_scene",
    title: "Place a resource in a scene",
    description: "Place a GLB model or native character resource into a scene. GLB models (Blender " +
      "characters, environments, props) get a generated animation-ready code layer — the model is " +
      "visible immediately and choreographed with wisnip_set_layer_code (sampleAnimation for baked " +
      "clips, setBoneRotation for posing). Native wisnip-character resources get a live layer " +
      "(idle, blink, camera gaze) directed through properties. Returns the layerId and the resource " +
      "alias used by the generated code.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        productionId: { type: "string", description: "Production UUID." },
        sceneId: { type: "string", description: "Scene id or name." },
        resourceId: { type: "string", description: "Resource UUID (from wisnip_upload_resource or wisnip_list_resources)." },
        name: { type: "string", description: "Layer name. Also seeds the resource alias (readable in code)." },
        position: { type: "array", items: { type: "number" }, description: "Position [x, y, z] (models: baked into the layer code; characters: performance origin)." },
        rotation: { type: "array", items: { type: "number" }, description: "Rotation [x, y, z] radians (models: layer code; characters: yaw)." },
        scale: { type: "array", items: { type: "number" }, description: "Scale [x, y, z] (models: baked into the layer code)." },
      },
      required: ["productionId", "sceneId", "resourceId"],
    },
  },
  {
    name: "wisnip_set_resource_model_overrides",
    title: "Set GLB node overrides",
    description: "Set per-node overrides (position, rotation, scale, visible, color) on a GLB resource " +
      "by saving a new resource revision. Keys are node paths like \"0\", \"0/1\", \"0/1/2\". " +
      "Overrides apply wherever the resource revision is used.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        resourceId: { type: "string", description: "Resource UUID of a GLB asset." },
        overrides: {
          type: "object",
          description: "Node path -> { position?, rotation?, scale?, visible?, color? }. Node paths look like \"0\", \"0/1\".",
          additionalProperties: {
            type: "object",
            properties: {
              position: { type: "array", items: { type: "number" } },
              rotation: { type: "array", items: { type: "number" } },
              scale: { type: "array", items: { type: "number" } },
              visible: { type: "boolean" },
              color: { type: "string", description: "Hex color, e.g. #ff0000." },
            },
          },
        },
      },
      required: ["resourceId", "overrides"],
    },
  },
  {
    name: "wisnip_add_narration",
    title: "Add a narration clip",
    description: "Add a narration audio clip to a scene. The clip stores the text, voice and language; " +
      "the audio is synthesized and prepared in Studio (or by the app's AI pipeline), which pins the " +
      "prepared resource. Voices: af_*/am_*/bf_*/bm_* (English), hf_*/hm_* (Hindi).",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        productionId: { type: "string", description: "Production UUID." },
        sceneId: { type: "string", description: "Scene id or name." },
        text: { type: "string", description: "Narration text (1-20000 characters)." },
        voice: { type: "string", enum: NARRATION_VOICES, description: `Voice id (default ${DEFAULT_NARRATION_VOICE}).` },
        language: { type: "string", enum: NARRATION_LANGUAGES, description: "Voice language (default en; must match the voice)." },
        startFrame: { type: "number", description: "Frame the narration starts at within the scene (default 0)." },
        durationSeconds: { type: "number", description: "Clip length in seconds. Defaults to the rest of the scene." },
        speed: { type: "number", description: "Speech speed 0.25-4 (default 1)." },
      },
      required: ["productionId", "sceneId", "text"],
    },
  },
  {
    name: "wisnip_set_scene_code",
    title: "Write scene code",
    description: "Set the code of a scene (default export: a React component; props frame, time, fps, " +
      "width, height, quality, properties, parameters, children). Linted with the application's static " +
      "checks before saving: allowed imports only, deterministic frame/time-derived motion, real " +
      "three.js r187 APIs, no wall-clock/timers/network. Call wisnip_get_authoring_guide first.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        productionId: { type: "string", description: "Production UUID." },
        sceneId: { type: "string", description: "Scene id or name." },
        language: { type: "string", enum: CODE_LANGUAGES, description: "Code language (default jsx)." },
        source: { type: "string", description: "The full ES module source (max 400 KB)." },
      },
      required: ["productionId", "sceneId", "source"],
    },
  },
  {
    name: "wisnip_set_layer_code",
    title: "Write layer code",
    description: "Set the code of one visual layer (e.g. the generated GLB character layer). Same " +
      "component contract and linting as scene code. Use it to choreograph placed models: " +
      "sampleAnimation for baked clips, setBoneRotation for posing, group transforms for movement.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        productionId: { type: "string", description: "Production UUID." },
        sceneId: { type: "string", description: "Scene id or name." },
        layerId: { type: "string", description: "Layer id (from wisnip_use_resource_in_scene or wisnip_get_production)." },
        language: { type: "string", enum: CODE_LANGUAGES, description: "Code language (default jsx)." },
        source: { type: "string", description: "The full ES module source (max 400 KB)." },
      },
      required: ["productionId", "sceneId", "layerId", "source"],
    },
  },
  {
    name: "wisnip_set_layer_properties",
    title: "Set layer properties",
    description: "Replace one visual layer's properties (Studio semantics). For native characters this " +
      "is the code-free direction mechanism: performance (base clip, layers, expressions, gaze, " +
      "dialogue with visemes, blink), camera shots and lighting presets. See the characters authoring guide.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        productionId: { type: "string", description: "Production UUID." },
        sceneId: { type: "string", description: "Scene id or name." },
        layerId: { type: "string", description: "Layer id." },
        properties: { type: "object", description: "The complete replacement properties object (JSON)." },
      },
      required: ["productionId", "sceneId", "layerId", "properties"],
    },
  },
  {
    name: "wisnip_get_authoring_guide",
    title: "Read the authoring guide",
    description: "The runtime API reference for writing working Wisnip code: scene-code contract and " +
      "renderer lifecycle (topic \"contract\"), GLB model animation API (\"glb-models\"), native character " +
      "performance/properties vocabulary (\"characters\"), and the end-to-end authoring workflow (\"authoring\"). " +
      "Call this before writing scene or layer code.",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        topic: { type: "string", enum: [...GUIDE_TOPIC_NAMES], description: "Guide topic (default \"all\")." },
      },
    },
  },
];