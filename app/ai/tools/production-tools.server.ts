// Production, scene, narration, subtitle and score tools over the shared production service.
import { linkCreatedProduction } from "./project-tools.server";
import { z } from "zod";
import { createAudio, createId, createScene, createProduction, validateProduction, type Production, type ProductionScene } from "../../production";
import { loadWorkingProduction, publishProductionRevision, saveProduction, verifyProductionResources } from "../../production/service.server";
import { isVoiceCompatible, DEFAULT_VOICES } from "../../runtime/audio/narration/voices";
import { defineTool, type ToolContext } from "./registry";
import { codeForModel } from "./studio-tools.server";
import { checkSceneCode, lintSceneRuntime, MAX_SCENE_CODE } from "./scene-code.server";
import { publicBriefInput } from "../pipeline/production-graph.server";
import { exportImages, imageExportSchema, saveImageResource } from "../../export/image-export.server";
import { collectRenderResources } from "../../export/render-resources.server";
import { renderingAvailable } from "../render/frames.server";

const uuid = z.uuid();
const code = z.strictObject({ language: z.enum(["javascript", "jsx", "typescript", "tsx"]).default("jsx"), source: z.string().min(1).max(MAX_SCENE_CODE) });
const sceneInput = z.strictObject({
  name: z.string().trim().min(1).max(120),
  durationInFrames: z.int().min(1).max(30 * 60 * 60),
  code: code.optional(),
  properties: z.record(z.string(), z.any()).optional(),
});

export function summarizeProduction(production: Production, version?: number) {
  return {
    id: production.id, title: production.title, description: production.description, version,
    settings: production.settings,
    resources: production.resources.map((ref) => ({ alias: ref.id, resourceId: ref.resourceId, revisionId: ref.revisionId })),
    scenes: production.scenes.map((scene) => ({
      id: scene.id, name: scene.name, durationInFrames: scene.durationInFrames, codeBytes: scene.code?.source.length ?? 0,
      visuals: scene.visuals.length, audio: scene.audio.map((clip) => ({ id: clip.id, name: clip.name, category: clip.category,
        source: clip.source.type, startFrame: clip.startFrame, durationInFrames: clip.durationInFrames,
        ...(clip.source.type === "narration" ? { text: clip.source.text.length > 240 ? clip.source.text.slice(0, 240) + "…" : clip.source.text,
          prepared: !!clip.source.preparedResourceRefId } : {}) })),
      subtitles: scene.subtitles.map((track) => ({ language: track.language, cues: track.cues.length })),
    })),
  };
}

/** Static and runtime-lint problems in every scene and layer module, attributed by scene and layer. */
export function codeIssues(production: Production): string[] {
  const aliases = production.resources.map((ref) => ref.id);
  const mode = production.settings.mode;
  const check = (label: string, module: { language: "javascript" | "jsx" | "typescript" | "tsx"; source: string }) => {
    const result = checkSceneCode(module, aliases);
    const errors = result.ok ? lintSceneRuntime(module.source, mode) : result.errors;
    return errors.map((error) => `${label}: ${error}`);
  };
  return production.scenes.flatMap((scene, index) => {
    const label = `Scene ${index + 1} "${scene.name}"`;
    const layers = (elements: ProductionScene["visuals"], path: string): string[] => elements.flatMap((element) =>
      [...(element.code ? check(`${path} › layer "${element.name}" (${element.id})`, element.code) : []), ...layers(element.children, `${path} › "${element.name}"`)]);
    return [...(scene.code ? check(label, scene.code) : []), ...layers(scene.visuals, label)];
  }).concat(interactionCodeIssues(production));
}

/**
 * Interactive Timeline consistency between code and definition: keys written with set({...}) must be
 * declared viewer-writable variables (the host would reject the writes at runtime).
 */
function interactionCodeIssues(production: Production): string[] {
  const definition = production.interaction;
  if (!definition) return [];
  const writable = new Set(definition.variables.filter((v) => v.viewer).map((v) => v.key));
  const declared = new Set(definition.variables.map((v) => v.key));
  const problems = new Set<string>();
  const modules = production.scenes.flatMap((scene) => [scene.code?.source ?? "", ...scene.visuals.flatMap(function all(v): string[] { return [v.code?.source ?? "", ...v.children.flatMap(all)]; })]);
  for (const source of modules) {
    if (!/@wisnip\/interaction/.test(source)) continue;
    // Observed live: ix.set("key", value) and ix.submit("checkpoint-id") silently do nothing, leaving a checkpoint unsatisfiable.
    const handles = [...source.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:useInteraction|getInteraction)\(/g)].map((m) => m[1]);
    for (const handle of handles)
      for (const [call] of source.matchAll(new RegExp(`(?<![\\w$.])${handle.replace(/\$/g, "\\$")}\\.(?:set|submit)\\(\\s*["'\`][^)]{0,60}\\)`, "g")))
        problems.add(`Interaction: ${call.slice(0, 70)} uses the wrong signature. Use ix.set({ key: value }) and ix.submit() or ix.submit({ values: { key: value } }).`);
    for (const [, body] of source.matchAll(/\.(?:set|submit)\(\s*\{([^}]*)\}/g))
      for (const [, key] of body.matchAll(/(?:^|,)\s*["']?([A-Za-z_][\w-]*)["']?\s*:/g)) {
        if (!declared.has(key)) problems.add(`Interaction: code writes "${key}", which is not a declared variable (declare it in the interaction definition).`);
        else if (!writable.has(key)) problems.add(`Interaction: code writes "${key}", which is not viewer-writable (set viewer: true, or set it from a checkpoint outcome).`);
      }
  }
  // A region (or a checkpoint's requirement) gives the viewer keys to change: the scene must offer a control that writes them.
  const sceneSource = new Map(production.scenes.map((scene) => [scene.id, [scene.code?.source ?? "", ...scene.visuals.flatMap(function all(v): string[] { return [v.code?.source ?? "", ...v.children.flatMap(all)]; })].join("\n")]));
  const writes = (source: string, key: string) => new RegExp(`\\.(?:set|submit)\\([^)]*\\b${key}\\b`, "s").test(source) || new RegExp(`\\.(?:set|submit)\\(\\s*\\{\\s*\\[`).test(source);
  for (const region of definition.regions) {
    const source = sceneSource.get(region.sceneId) ?? "";
    const missing = region.keys.filter((key) => !writes(source, key));
    if (missing.length) problems.add(`Interaction: region "${region.label}" lets the viewer change ${missing.join(", ")} in scene ${production.scenes.find((s) => s.id === region.sceneId)?.name ?? region.sceneId}, ` +
      "but that scene's code never writes it (ix.set/ix.submit): the viewer has no control there. Add a control or remove the region.");
  }
  return [...problems];
}

/** Loads, mutates, validates and saves the working draft. The pre-change draft is kept once per job. */
export async function mutateProduction(ctx: ToolContext, id: string, mutate: (production: Production) => void | string) {
  const working = await loadWorkingProduction(ctx.db, id);
  if (!working) throw new Error("Production not found or not editable.");
  const before = `before:${id}`;
  if (!ctx.dryRun && !(await ctx.store.getArtifact(ctx.jobId, "production-draft", before)))
    await ctx.store.putArtifact(ctx.jobId, "production-draft", before, { production: working.production, version: working.version });
  const next = structuredClone(working.production);
  const problem = mutate(next);
  if (typeof problem === "string") throw new Error(problem);
  const parsed = validateProduction(next);
  if (!parsed.success) throw new Error("Invalid production: " + parsed.issues.slice(0, 6).map((i) => `${i.path} ${i.message}`).join("; "));
  const issues = codeIssues(parsed.production);
  if (issues.length) throw new Error("Scene code problems:\n" + issues.slice(0, 10).join("\n"));
  await verifyProductionResources(ctx.db, parsed.production, ctx.signal);
  if (ctx.dryRun) {
    // A proposal preview: everything above has validated the change; nothing is saved.
    ctx.dryRun.push({ productionId: id, before: working.production, after: parsed.production });
    return { production: parsed.production, version: working.version };
  }
  const saved = await saveProduction(ctx.db, parsed.production, working.version);
  ctx.emit({ type: "artifact", kind: "production", name: parsed.production.title, summary: `Draft v${saved.version}` });
  return { production: parsed.production, version: saved.version };
}

function findScene(production: Production, sceneId: string): ProductionScene {
  const scene = production.scenes.find((item) => item.id === sceneId);
  if (!scene) throw new Error(`Scene ${sceneId} does not exist. Scenes: ${production.scenes.map((s) => `${s.id} (${s.name})`).join(", ")}`);
  return scene;
}

export function buildProduction(input: { title: string; description: string; mode: Production["settings"]["mode"];
  width?: number; height?: number; fps?: number; scenes: z.infer<typeof sceneInput>[] }): Production {
  const production = createProduction(input.title, { mode: input.mode, width: input.width ?? 1920, height: input.height ?? 1080, fps: input.fps ?? 30 });
  production.description = input.description;
  production.scenes = input.scenes.map((spec) => {
    const scene = createScene(spec.name, spec.durationInFrames);
    if (spec.code) scene.code = { language: spec.code.language, source: spec.code.source };
    scene.properties = spec.properties ?? {};
    return scene;
  });
  return production;
}

export const productionTools = [
  defineTool({
    name: "list_productions", risk: "read", capability: "ai.use",
    description: "List productions (title, mode, scene count, published state). Supports a text query.",
    input: z.strictObject({ query: z.string().max(160).optional(), archived: z.boolean().optional(), offset: z.int().min(0).max(10_000).optional() }),
    async run(input, ctx) {
      const { data, error } = await ctx.db.rpc("admin_production_list", { p_archived: input.archived ?? false, p_mode: "", p_query: input.query ?? "", p_offset: input.offset ?? 0 });
      if (error) throw new Error(error.message);
      const rows = (data ?? []) as { id: string; title: string; version: number; updated_at: string; published_revision_id: string | null;
        settings: { mode?: string } | null; scene_count: number; total: number }[];
      return { ok: true, summary: `${rows[0]?.total ?? 0} production(s).`, data: rows.map((row) => ({ id: row.id, title: row.title,
        mode: row.settings?.mode, scenes: Number(row.scene_count), version: row.version, published: !!row.published_revision_id, updatedAt: row.updated_at })) };
    },
  }),
  defineTool({
    name: "get_production", risk: "read", capability: "ai.use",
    description: "Read a production's working draft (persisted database state): settings, resources and scenes with narration text and clip timing. " +
      "For one scene in full use get_scene_details; for narration timing use inspect_narration.",
    input: z.strictObject({ id: uuid, sceneId: z.string().max(100).optional() }),
    async run(input, ctx) {
      const working = await loadWorkingProduction(ctx.db, input.id);
      if (!working) return { ok: false, summary: "Production not found." };
      const scene = input.sceneId ? findScene(working.production, input.sceneId) : null;
      return { ok: true, summary: `"${working.production.title}" v${working.version}, ${working.production.scenes.length} scene(s).`,
        data: { ...summarizeProduction(working.production, working.version), publishedRevision: working.publishedRevision,
          revisions: working.versions.slice(-10), ...(scene ? { sceneCode: codeForModel(scene.code), sceneProperties: scene.properties } : {}) } };
    },
  }),
  defineTool({
    name: "create_production", risk: "draft", capability: "ai.use",
    description: "Create a new production draft (Unified Studio contract) with scenes and optional scene code.",
    input: z.strictObject({
      title: z.string().trim().min(1).max(180), description: z.string().max(4000).default(""),
      mode: z.enum(["timeline", "interactive", "hybrid"]).default("timeline"),
      width: z.int().min(64).max(4096).optional(), height: z.int().min(64).max(4096).optional(), fps: z.int().min(1).max(120).optional(),
      scenes: z.array(sceneInput).min(1).max(40),
    }),
    async run(input, ctx) {
      const production = buildProduction(input);
      const issues = codeIssues(production);
      if (issues.length) return { ok: false, summary: "Scene code problems:\n" + issues.join("\n") };
      const saved = await saveProduction(ctx.db, production, 0);
      ctx.emit({ type: "artifact", kind: "production", name: production.title, summary: "Created" });
      await linkCreatedProduction(ctx, production);
      return { ok: true, summary: `Created "${production.title}" (${production.id}).`,
        data: { id: production.id, version: saved.version, studio: "/admin/studio?id=" + production.id, scenes: production.scenes.map((s) => ({ id: s.id, name: s.name })) } };
    },
  }),
  defineTool({
    name: "add_scene", risk: "draft", capability: "ai.use",
    description: "Add a scene to a production draft, optionally at a position.",
    input: z.strictObject({ productionId: uuid, scene: sceneInput, position: z.int().min(0).optional() }),
    async run(input, ctx) {
      const scene = createScene(input.scene.name, input.scene.durationInFrames);
      if (input.scene.code) scene.code = input.scene.code;
      scene.properties = input.scene.properties ?? {};
      const { version } = await mutateProduction(ctx, input.productionId, (p) => {
        p.scenes.splice(Math.min(input.position ?? p.scenes.length, p.scenes.length), 0, scene);
      });
      return { ok: true, summary: `Added scene "${scene.name}" (${scene.id}); draft v${version}.`, data: { sceneId: scene.id, version } };
    },
  }),
  defineTool({
    name: "update_scene", risk: "draft", capability: "ai.use",
    description: "Update a scene's name, duration, code or properties in a production draft.",
    input: z.strictObject({ productionId: uuid, sceneId: z.string().max(100), name: z.string().trim().min(1).max(120).optional(),
      durationInFrames: z.int().min(1).max(30 * 60 * 60).optional(), code: code.optional(), properties: z.record(z.string(), z.any()).optional() }),
    async run(input, ctx) {
      const { version } = await mutateProduction(ctx, input.productionId, (p) => {
        const scene = findScene(p, input.sceneId);
        if (input.name) scene.name = input.name;
        if (input.durationInFrames) scene.durationInFrames = input.durationInFrames;
        if (input.code) scene.code = { language: input.code.language, source: input.code.source };
        if (input.properties) scene.properties = input.properties;
      });
      return { ok: true, summary: `Updated scene ${input.sceneId}; draft v${version}.`, data: { version } };
    },
  }),
  defineTool({
    name: "remove_scene", risk: "destructive", capability: "ai.use",
    description: "Remove a scene from a production draft.",
    input: z.strictObject({ productionId: uuid, sceneId: z.string().max(100) }),
    async preview(input, ctx) {
      const working = await loadWorkingProduction(ctx.db, input.productionId);
      const scene = working && findScene(working.production, input.sceneId);
      return { production: working?.production.title, removes: scene ? { id: scene.id, name: scene.name, durationInFrames: scene.durationInFrames } : null,
        note: "The working draft changes. Saved revisions are unaffected." };
    },
    async run(input, ctx) {
      const { version } = await mutateProduction(ctx, input.productionId, (p) => {
        if (p.scenes.length === 1) return "A production needs at least one scene.";
        p.scenes = p.scenes.filter((scene) => scene.id !== input.sceneId);
      });
      return { ok: true, summary: `Removed scene; draft v${version}.` };
    },
  }),
  defineTool({
    name: "set_scene_narration", risk: "draft", capability: "ai.use",
    description: "Replace a scene's narration clip with new text. Narration audio is prepared in Unified Studio before publishing.",
    input: z.strictObject({ productionId: uuid, sceneId: z.string().max(100), text: z.string().trim().min(1).max(8000),
      language: z.enum(["en", "hi"]).default("en"), voice: z.string().max(40).optional(), startFrame: z.int().min(0).optional(),
      durationInFrames: z.int().min(1).optional() }),
    async run(input, ctx) {
      const voice = input.voice ?? DEFAULT_VOICES[input.language];
      if (!isVoiceCompatible(voice, input.language)) return { ok: false, summary: `Voice ${voice} does not support ${input.language}.` };
      const { version } = await mutateProduction(ctx, input.productionId, (p) => {
        const scene = findScene(p, input.sceneId);
        const start = input.startFrame ?? 0;
        const clip = createAudio({ type: "narration", text: input.text, language: input.language, voice }, "Narration", "narration",
          Math.min(input.durationInFrames ?? scene.durationInFrames - start, scene.durationInFrames - start));
        clip.startFrame = start;
        scene.audio = [...scene.audio.filter((item) => item.category !== "narration"), clip];
      });
      return { ok: true, summary: `Narration set; draft v${version}. Prepare narration audio in Studio before publishing.` };
    },
  }),
  defineTool({
    name: "set_scene_subtitles", risk: "draft", capability: "ai.use",
    description: "Replace a scene's subtitle track for a language with timed cues.",
    input: z.strictObject({ productionId: uuid, sceneId: z.string().max(100), language: z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/),
      label: z.string().max(60).optional(),
      cues: z.array(z.strictObject({ text: z.string().trim().min(1).max(500), startFrame: z.int().min(0), durationInFrames: z.int().min(1) })).min(1).max(400) }),
    async run(input, ctx) {
      const { version } = await mutateProduction(ctx, input.productionId, (p) => {
        const scene = findScene(p, input.sceneId);
        const existing = scene.subtitles.find((track) => track.language === input.language);
        const track = { id: existing?.id ?? createId(), language: input.language, label: input.label ?? existing?.label ?? input.language.toUpperCase(),
          style: existing?.style ?? {}, cues: input.cues.map((cue) => ({ id: createId(), ...cue,
            durationInFrames: Math.max(1, Math.min(cue.durationInFrames, scene.durationInFrames - cue.startFrame)) }))
            .filter((cue) => cue.startFrame < scene.durationInFrames) };
        scene.subtitles = [...scene.subtitles.filter((item) => item.language !== input.language), track];
      });
      return { ok: true, summary: `${input.cues.length} subtitle cue(s) set; draft v${version}.` };
    },
  }),
  defineTool({
    name: "set_scene_score", risk: "draft", capability: "ai.use",
    description: "Set an original procedural score for a scene as timed notes (seconds relative to the clip start).",
    input: z.strictObject({ productionId: uuid, sceneId: z.string().max(100), name: z.string().max(80).default("Score"),
      volume: z.number().min(0).max(1).default(0.35),
      notes: z.array(z.strictObject({ startTime: z.number().min(0), frequency: z.number().min(20).max(8000), duration: z.number().min(0.02).max(30),
        waveform: z.enum(["sine", "square", "sawtooth", "triangle"]).optional(), volume: z.number().min(0).max(1).optional(), pan: z.number().min(-1).max(1).optional(),
        envelope: z.strictObject({ attack: z.number().min(0).max(10).optional(), decay: z.number().min(0).max(10).optional(),
          sustain: z.number().min(0).max(1).optional(), release: z.number().min(0).max(10).optional() }).optional() })).min(1).max(4000) }),
    async run(input, ctx) {
      const { version } = await mutateProduction(ctx, input.productionId, (p) => {
        const scene = findScene(p, input.sceneId);
        const clip = createAudio({ type: "code", code: { language: "javascript", source: JSON.stringify({ notes: input.notes, volume: 0.8 }) } },
          input.name, "score", scene.durationInFrames);
        clip.volume = input.volume;
        clip.fadeOutFrames = Math.min(p.settings.fps, scene.durationInFrames);
        scene.audio = [...scene.audio.filter((item) => item.category !== "score"), clip];
      });
      return { ok: true, summary: `Score with ${input.notes.length} note(s) set; draft v${version}.` };
    },
  }),
  defineTool({
    name: "save_production_checkpoint", risk: "draft", capability: "ai.use",
    description: "Record an explicit checkpoint revision of the current draft for review. Identical content reuses the previous revision.",
    input: z.strictObject({ productionId: uuid, label: z.string().trim().min(1).max(200), description: z.string().max(2000).default("") }),
    async run(input, ctx) {
      const working = await loadWorkingProduction(ctx.db, input.productionId);
      if (!working) return { ok: false, summary: "Production not found." };
      const saved = await saveProduction(ctx.db, working.production, working.version, { label: input.label, kind: "ai", description: input.description });
      return { ok: true, summary: saved.deduplicated ? "The draft is identical to the latest revision; reused it." : `Checkpoint ${saved.revision} recorded.`,
        data: { revision: saved.revision, deduplicated: saved.deduplicated } };
    },
  }),
  defineTool({
    name: "publish_production_revision", risk: "sensitive", capability: "content.publish", scope: "publication",
    description: "Publish a saved production revision so Flows and Journeys can reference it.",
    input: z.strictObject({ productionId: uuid, revisionId: uuid }),
    async preview(input, ctx) {
      const { data } = await ctx.db.from("productions").select("title,published_revision_id").eq("id", input.productionId).maybeSingle();
      const { data: revision } = await ctx.db.from("production_revisions").select("label,version,created_at").eq("id", input.revisionId).eq("production_id", input.productionId).maybeSingle();
      return { production: data?.title, currentlyPublished: data?.published_revision_id ?? null, publishes: revision };
    },
    async run(input, ctx) {
      await publishProductionRevision(ctx.db, input.productionId, input.revisionId);
      return { ok: true, summary: "Revision published." };
    },
  }),
  defineTool({
    name: "archive_production", risk: "destructive", capability: "ai.use",
    description: "Archive (reversibly remove) a production. Referenced productions are protected by the database.",
    input: z.strictObject({ productionId: uuid }),
    async preview(input, ctx) {
      const { data } = await ctx.db.from("productions").select("title,published_revision_id").eq("id", input.productionId).maybeSingle();
      return { archives: data?.title ?? input.productionId, published: !!data?.published_revision_id, reversible: true };
    },
    async run(input, ctx) {
      const { error } = await ctx.db.from("productions").update({ archived_at: new Date().toISOString() }).eq("id", input.productionId).is("archived_at", null);
      if (error) throw new Error(error.message);
      return { ok: true, summary: "Production archived." };
    },
  }),
  defineTool({
    name: "start_production_pipeline", risk: "draft", capability: "ai.agent",
    description: "Start the AI production pipeline as a background job: requirements contract, research and fact verification, creative concepts, " +
      "storyboard, art direction, resource reuse, Library entries, scene programming, narration/subtitles/score only when wanted, multi-frame render, " +
      "four-dimension evaluation and correction. Produces a Studio draft and, for Flows, unpublished Flow (Summary + Exploration) and Library drafts. " +
      "Pass the administrator's words verbatim in request; set the optional fields ONLY when the administrator stated them (unset fields are derived from the request).",
    input: z.strictObject({
      ...publicBriefInput,
      request: z.string().trim().min(10).max(8000).describe("The full creative and educational brief in the administrator's words."),
    }),
    async run(input, ctx) {
      if (!ctx.startJob) return { ok: false, summary: "Background jobs are not available here." };
      const title = input.request.slice(0, 80);
      const job = await ctx.startJob({ kind: "production", title, input: { ...input, conversationId: undefined } });
      ctx.emit({ type: "artifact", kind: "job", name: title, summary: job.id });
      return { ok: true, summary: `Started production job ${job.id}. Progress is visible in the AI panel; the result is a draft for review.`,
        data: { jobId: job.id } };
    },
  }),
  defineTool({
    name: "export_production_images", risk: "draft", capability: "ai.agent",
    description: "Export still images of a production's working draft through the same export pipeline as Studio's Export → Images: a frame, a range, " +
      "an evenly spaced sequence, a contact sheet or interactive states, as PNG/JPEG/WebP (SVG only for pure vector frames), at a chosen scale, with " +
      "transparent or coloured backgrounds. The raster images are saved as draft asset Resources in the Resource Library (never published); returns their ids. " +
      "Use render_production_frames to look at frames; use this only when the user wants image files.",
    input: z.strictObject({ productionId: uuid, options: imageExportSchema, name: z.string().trim().min(1).max(100).optional() }),
    async run(input, ctx) {
      if (!renderingAvailable()) return { ok: false, summary: "No render worker is configured (set WISNIP_EXPORT_CHROMIUM)." };
      if (input.options.format === "svg") return { ok: false, summary: "SVG files cannot be stored as asset resources; ask the user to export SVG from Studio, or choose PNG/WebP." };
      const working = await loadWorkingProduction(ctx.db, input.productionId);
      if (!working) return { ok: false, summary: "Production not found." };
      const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(10 * 60_000)]);
      const { resources, signedAssets } = await collectRenderResources(ctx.db, working.production, signal);
      const result = await exportImages(working.production, input.options, resources, signedAssets, signal);
      const files = result.files.slice(0, 24);
      const saved = [];
      for (const file of files) {
        const revision = await saveImageResource(ctx.db, file, `${input.name ?? working.production.title} — ${file.name.replace(/\.[a-z]+$/, "")}`,
          { exportedFrom: input.productionId, productionVersion: working.version });
        saved.push({ name: file.name, resourceId: revision.resourceId, revisionId: revision.revisionId });
      }
      ctx.emit({ type: "artifact", kind: "resource", name: `${saved.length} exported image(s)`, summary: saved.map((s) => s.resourceId).join(", ").slice(0, 300) });
      return { ok: saved.length > 0, summary: `Saved ${saved.length} image(s) to the Resource Library as draft resources` +
          (result.files.length > files.length ? ` (first 24 of ${result.files.length})` : "") + `. ${result.metrics.totalMs} ms total.` +
          (result.errors.length ? "\nErrors: " + result.errors.join("; ") : ""),
        data: { saved, errors: result.errors, metrics: result.metrics } };
    },
  }),
  defineTool({
    name: "render_production_frames", risk: "read", capability: "ai.use",
    description: "Render frames of a production's working draft in the isolated headless renderer (the same path as export and playback) and LOOK at them: " +
      "the images are shown to you after the tool result, with objective measurements (blank, near-empty, dark, washed-out) per frame, runtime errors and timing. " +
      "Plans: representative (default), scenes (perScene frames in each scene), transitions (cuts between scenes), sequence (consecutive frames). " +
      "Viewport desktop/mobile, light/dark colour scheme, burned-in subtitles, and interaction steps for interactive productions are supported.",
    input: z.strictObject({
      productionId: uuid, frames: z.array(z.int().min(0)).max(24).optional(),
      plan: z.enum(["representative", "scenes", "transitions", "sequence"]).optional(), sceneIds: z.array(z.string().max(100)).max(40).optional(),
      perScene: z.int().min(1).max(6).optional(), sequence: z.strictObject({ start: z.int().min(0).optional(), count: z.int().min(1).max(24).optional(), step: z.int().min(1).max(300).optional() }).optional(),
      viewport: z.enum(["desktop", "mobile"]).optional(), width: z.int().min(160).max(1920).optional(),
      colorScheme: z.enum(["light", "dark"]).optional(), subtitles: z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/).optional(),
      actions: z.array(z.discriminatedUnion("type", [
        z.strictObject({ type: z.literal("click"), selector: z.string().max(200) }),
        z.strictObject({ type: z.literal("fill"), selector: z.string().max(200), value: z.string().max(200) }),
        z.strictObject({ type: z.literal("press"), selector: z.string().max(200), key: z.string().max(40) }),
        z.strictObject({ type: z.literal("wait"), ms: z.int().min(0).max(5000) })])).max(20).optional(),
      contactSheet: z.boolean().optional(),
    }),
    async run(input, ctx) {
      if (!ctx.render) return { ok: false, summary: "No render worker is configured (set WISNIP_EXPORT_CHROMIUM)." };
      const result = await ctx.render({ ...input, signal: ctx.signal, analyze: true, maxFrames: 24,
        contactSheet: input.contactSheet ?? ((input.frames?.length ?? 0) > 6 || input.plan === "scenes" || input.plan === "sequence") });
      ctx.emit({ type: "frames", images: result.frames.map((f) => ({ frame: f.frame, dataUrl: f.dataUrl })) });
      const flagged = result.frames.filter((f) => f.stats && f.stats.verdict !== "ok");
      const label = (f: (typeof result.frames)[number]) => `global frame ${f.frame}` + (f.scene ? ` = scene ${f.scene.index + 1} "${f.scene.name}" frame ${f.scene.frame}` : "");
      // Individual frames when few; a contact sheet plus the flagged frames when many (bounded context).
      const images = result.contactSheet && result.frames.length > 6
        ? [{ label: "Contact sheet of every captured frame", dataUrl: result.contactSheet }, ...flagged.slice(0, 4).map((f) => ({ label: label(f) + " (flagged)", dataUrl: f.dataUrl }))]
        : result.frames.slice(0, 8).map((f) => ({ label: label(f), dataUrl: f.dataUrl }));
      const summary = [
        result.errors.length ? "Runtime errors:\n" + result.errors.join("\n") : `Rendered ${result.frames.length} frame(s) with no runtime errors.`,
        flagged.length ? `Objective checks flagged ${flagged.length} frame(s): ` + flagged.map((f) => `${label(f)} is ${f.stats!.verdict}`).join("; ") + "." : "",
        ...flagged.slice(0, 3).filter((f) => f.diagnosis).map((f) => `Diagnosis for ${label(f)}: ${f.diagnosis!.summary}` +
          (f.diagnosis!.checks.length ? "\n  Check: " + f.diagnosis!.checks.join("\n  Check: ") : "")),
        ...result.frames.filter((f) => f.diagnosis?.level === "shader-failed").slice(0, 2).map((f) => `${label(f)}: ${f.diagnosis!.summary} ${f.diagnosis!.checks.join(" ")}`),
        result.metrics.cached ? "These frames were reused from the observation cache (the draft and the request are unchanged since they were rendered)." : "",
        "No errors is not proof the frames look right: inspect the images.",
      ].filter(Boolean).join("\n");
      return { ok: result.errors.length === 0 && !flagged.some((f) => f.stats!.verdict === "blank"), summary, images,
        data: { frames: result.frames.map((f) => ({ frame: f.frame, scene: f.scene, stats: f.stats, drawCalls: f.runtime?.drawCalls,
          canvases: f.runtime?.canvases, level: f.diagnosis?.level })), errors: result.errors, metrics: result.metrics } };
    },
  }),
];
