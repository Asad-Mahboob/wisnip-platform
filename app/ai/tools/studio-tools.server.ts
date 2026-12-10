// Granular inspection and editing of productions, mirroring what an administrator can do in
// Unified Studio: scene details, layers, audio clips, narration timing, subtitles, settings, scene
// order, revisions and the Studio state (working draft, autosave, page selection). Every change
// goes through mutateProduction: validated, code-checked, resource-verified and saved as a draft.
import { z } from "zod";
import { createId, type Production, type ProductionScene, type VisualElement } from "../../production";
import { loadProductionRevision, loadWorkingProduction, saveProduction } from "../../production/service.server";
import { analyzeNarration, syncNarration, DEFAULT_RULES } from "../pipeline/narration-timing";
import { measuredNarration } from "./narration-measure.server";
import { mutateProduction } from "./production-tools.server";
import { defineTool, type ToolContext } from "./registry";

const uuid = z.uuid();
const sceneId = z.string().min(1).max(100);
const code = z.strictObject({ language: z.enum(["javascript", "jsx", "typescript", "tsx"]).default("jsx"), source: z.string().min(1).max(400_000) });

function findScene(production: Production, id: string): ProductionScene {
  const scene = production.scenes.find((item) => item.id === id || item.name === id);
  if (!scene) throw new Error(`Scene "${id}" does not exist. Scenes: ${production.scenes.map((s, i) => `${i + 1}. ${s.name} (${s.id})`).join(", ")}`);
  return scene;
}

function findLayer(elements: VisualElement[], id: string): { layer: VisualElement; parent: VisualElement[] } | null {
  for (const element of elements) {
    if (element.id === id) return { layer: element, parent: elements };
    const nested = findLayer(element.children, id);
    if (nested) return nested;
  }
  return null;
}

/** Small sources inline; large ones as a pointer to the paged source tools (never silently cut). */
export function codeForModel(code: { language: string; source: string } | undefined, include = true) {
  if (!code) return null;
  const lines = code.source.split("\n").length;
  if (include && code.source.length <= 12_000) return { language: code.language, lines, source: code.source };
  return { language: code.language, lines, bytes: code.source.length, sourceOmitted: true,
    note: `Source not included here (${lines} lines). Read it completely with read_source (paged) or outline_source/search_source.` };
}

const layerSummary = (element: VisualElement): unknown => ({ id: element.id, name: element.name, enabled: element.enabled,
  startFrame: element.startFrame, durationInFrames: element.durationInFrames, resourceAlias: element.resourceRefId ?? null,
  codeBytes: element.code?.source.length ?? 0, properties: Object.keys(element.properties), children: element.children.map(layerSummary) });

async function loadOrFail(ctx: ToolContext, id: string) {
  const working = await loadWorkingProduction(ctx.db, id);
  if (!working) throw new Error("Production not found or not editable.");
  return working;
}

export const studioTools = [
  defineTool({
    name: "get_studio_state", risk: "read", capability: "ai.use",
    description: "Distinguish the persisted working draft (database), the administrator's autosaved draft and saved revisions for a production. " +
      "The administrator's unsaved Studio edits are only visible through the page context (selection, frame, unsaved flag); this tool reports what is stored.",
    input: z.strictObject({ productionId: uuid }),
    async run(input, ctx) {
      const working = await loadOrFail(ctx, input.productionId);
      const autosave = await ctx.db.from("studio_autosaves").select("updated_at,base_version").eq("production_id", input.productionId).maybeSingle();
      return { ok: true, summary: `Working draft v${working.version}; ${working.versions.length} revision(s); ` +
        (autosave.data ? `autosave from ${autosave.data.updated_at} based on v${autosave.data.base_version}.` : "no autosave."),
        data: { workingVersion: working.version, publishedRevision: working.publishedRevision, latestRevisions: working.versions.slice(-8),
          autosave: autosave.data ? { updatedAt: autosave.data.updated_at, baseVersion: autosave.data.base_version,
            newerThanWorking: Number(autosave.data.base_version) >= working.version } : null,
          note: "AI edits change the working draft. Studio reloads it on open; if the administrator has unsaved edits open, Studio's version check prevents silent overwrites." } };
    },
  }),
  defineTool({
    name: "get_scene_details", risk: "read", capability: "ai.use",
    description: "Read one scene completely: code, visual layers (tree), audio clips with text and timing, subtitle tracks with cues, and properties. Use this instead of get_production when working on a scene.",
    input: z.strictObject({ productionId: uuid, sceneId, includeCode: z.boolean().default(true) }),
    async run(input, ctx) {
      const { production, version } = await loadOrFail(ctx, input.productionId);
      const scene = findScene(production, input.sceneId);
      const index = production.scenes.indexOf(scene);
      const start = production.scenes.slice(0, index).reduce((sum, s) => sum + s.durationInFrames, 0);
      const fps = production.settings.fps;
      return { ok: true, summary: `Scene ${index + 1} "${scene.name}" (${(scene.durationInFrames / fps).toFixed(2)} s, global frames ${start}–${start + scene.durationInFrames - 1}).`,
        data: { version, index, id: scene.id, name: scene.name, durationInFrames: scene.durationInFrames, fps, globalStartFrame: start,
          properties: scene.properties, code: codeForModel(scene.code, input.includeCode),
          layers: scene.visuals.map(layerSummary),
          audio: scene.audio.map((clip) => ({ id: clip.id, name: clip.name, category: clip.category, enabled: clip.enabled, source: clip.source.type,
            text: clip.source.type === "narration" ? clip.source.text : undefined, voice: clip.source.type === "narration" ? clip.source.voice : undefined,
            language: clip.source.type === "narration" ? clip.source.language : undefined,
            prepared: clip.source.type === "narration" ? !!clip.source.preparedResourceRefId : undefined,
            startFrame: clip.startFrame, durationInFrames: clip.durationInFrames, volume: clip.volume, fadeInFrames: clip.fadeInFrames, fadeOutFrames: clip.fadeOutFrames })),
          subtitles: scene.subtitles.map((track) => ({ id: track.id, language: track.language, label: track.label,
            cues: track.cues.map((cue) => ({ id: cue.id, text: cue.text, startFrame: cue.startFrame, durationInFrames: cue.durationInFrames,
              libraryReferences: cue.libraryReferences ?? [] })) })) } };
    },
  }),
  defineTool({
    name: "inspect_narration", risk: "read", capability: "ai.use",
    description: "Report every narration clip's text, start, length, speech duration (measured from prepared audio when available, otherwise estimated), " +
      "tail after narration, opening delay and problems (overruns, long tails, late opening). Use for any narration timing question or repair.",
    input: z.strictObject({ productionId: uuid, sceneId: sceneId.optional() }),
    async run(input, ctx) {
      const { production, version } = await loadOrFail(ctx, input.productionId);
      const report = analyzeNarration(production, await measuredNarration(ctx.db, production));
      const clips = input.sceneId ? report.clips.filter((clip) => clip.sceneId === findScene(production, input.sceneId!).id) : report.clips;
      const measured = clips.filter((clip) => clip.durationSource === "measured").length;
      return { ok: true, summary: `${clips.length} narration clip(s), ${measured} measured, ${clips.filter((c) => !c.status.includes("fits")).length} with problems. ` +
        (report.openingSeconds !== null ? `Opening narration at ${report.openingSeconds.toFixed(2)} s.` : "No narration."),
        data: { version, fps: report.fps, openingSeconds: report.openingSeconds, rules: DEFAULT_RULES, issues: report.issues, clips,
          scenesWithoutNarration: report.scenesWithoutNarration } };
    },
  }),
  defineTool({
    name: "sync_narration_timing", risk: "draft", capability: "ai.use",
    description: "Fit scene, narration clip, score and subtitle timing to the narration using measured durations where prepared (estimates otherwise): " +
      "opening narration ≈1 s in, scenes extended when speech overruns, idle tails trimmed, cues retimed. Never speeds up speech. Returns every change.",
    input: z.strictObject({ productionId: uuid, sceneIds: z.array(sceneId).max(100).optional(), trimTails: z.boolean().default(true),
      retimeSubtitles: z.boolean().default(true), openingSeconds: z.number().min(0).max(5).default(1), tailSeconds: z.number().min(0).max(3).default(0.6),
      maxTailSeconds: z.number().min(0.5).max(10).default(1.5), dryRun: z.boolean().default(false) }),
    async run(input, ctx) {
      const working = await loadOrFail(ctx, input.productionId);
      const measured = await measuredNarration(ctx.db, working.production);
      const ids = input.sceneIds?.map((id) => findScene(working.production, id).id);
      const rules = { ...DEFAULT_RULES, openingSeconds: input.openingSeconds, tailSeconds: input.tailSeconds, maxTailSeconds: input.maxTailSeconds };
      const { production, changes } = syncNarration(working.production, measured, { sceneIds: ids, trimTails: input.trimTails, retimeSubtitles: input.retimeSubtitles, rules });
      if (!changes.length) return { ok: true, summary: "Timing already matches the narration; nothing changed.", data: { changes } };
      if (input.dryRun) return { ok: true, summary: `${changes.length} change(s) would be made (dry run).`, data: { changes, measuredClips: measured.size } };
      const { version } = await mutateProduction(ctx, input.productionId, (draft) => { draft.scenes = production.scenes; });
      const estimated = analyzeNarration(production, measured).clips.filter((clip) => clip.durationSource === "estimated").length;
      return { ok: true, summary: `${changes.length} timing change(s); draft v${version}.` + (estimated ? ` ${estimated} clip(s) used estimates — prepare narration in Studio, then sync again for measured timing.` : ""),
        data: { changes, version, measuredClips: measured.size, estimatedClips: estimated } };
    },
  }),
  defineTool({
    name: "update_audio_clip", risk: "draft", capability: "ai.use",
    description: "Change one audio clip in a scene: timing, volume, fades, enabled, and for narration its text, voice or speed. Changing narration text invalidates prepared audio until it is prepared again in Studio.",
    input: z.strictObject({ productionId: uuid, sceneId, clipId: z.string().max(100), startFrame: z.int().min(0).optional(), durationInFrames: z.int().min(1).optional(),
      volume: z.number().min(0).max(2).optional(), fadeInFrames: z.int().min(0).optional(), fadeOutFrames: z.int().min(0).optional(), enabled: z.boolean().optional(),
      text: z.string().trim().min(1).max(8000).optional(), voice: z.string().max(40).optional(), speed: z.number().min(0.5).max(1.5).optional() }),
    async run(input, ctx) {
      const changed: string[] = [];
      const { version } = await mutateProduction(ctx, input.productionId, (p) => {
        const scene = findScene(p, input.sceneId);
        const clip = scene.audio.find((item) => item.id === input.clipId);
        if (!clip) return `Clip ${input.clipId} not found. Clips: ${scene.audio.map((c) => `${c.id} (${c.category})`).join(", ")}`;
        for (const key of ["startFrame", "durationInFrames", "volume", "fadeInFrames", "fadeOutFrames", "enabled"] as const)
          if (input[key] !== undefined) { (clip as Record<string, unknown>)[key] = input[key]; changed.push(key); }
        if (input.speed !== undefined) { clip.properties = { ...clip.properties, speed: input.speed }; changed.push("speed"); }
        if (input.text !== undefined || input.voice !== undefined) {
          if (clip.source.type !== "narration") return "Only narration clips have text and voice.";
          clip.source = { type: "narration", text: input.text ?? clip.source.text, language: clip.source.language, voice: input.voice ?? clip.source.voice };
          changed.push(...(input.text !== undefined ? ["text"] : []), ...(input.voice !== undefined ? ["voice"] : []));
        }
        if (clip.startFrame >= scene.durationInFrames) return "The clip would start after the scene ends.";
      });
      return { ok: true, summary: `Updated ${changed.join(", ") || "nothing"}; draft v${version}.` + (changed.some((c) => ["text", "voice", "speed"].includes(c)) ? " Narration must be prepared again in Studio." : "") };
    },
  }),
  defineTool({
    name: "update_subtitle_cue", risk: "draft", capability: "ai.use",
    description: "Change one subtitle cue's text or timing, or its Library links (character ranges of the cue text).",
    input: z.strictObject({ productionId: uuid, sceneId, trackId: z.string().max(100), cueId: z.string().max(100), text: z.string().trim().min(1).max(500).optional(),
      startFrame: z.int().min(0).optional(), durationInFrames: z.int().min(1).optional(),
      libraryReferences: z.array(z.strictObject({ entryId: uuid, start: z.int().min(0), end: z.int().min(1) })).max(24).optional() }),
    async run(input, ctx) {
      const { version } = await mutateProduction(ctx, input.productionId, (p) => {
        const scene = findScene(p, input.sceneId);
        const track = scene.subtitles.find((t) => t.id === input.trackId);
        const cue = track?.cues.find((c) => c.id === input.cueId);
        if (!cue) return "Subtitle cue not found.";
        if (input.text !== undefined) cue.text = input.text;
        if (input.startFrame !== undefined) cue.startFrame = input.startFrame;
        if (input.durationInFrames !== undefined) cue.durationInFrames = input.durationInFrames;
        if (input.libraryReferences) {
          for (const ref of input.libraryReferences) if (ref.end > cue.text.length || ref.start >= ref.end) return `Library link ${ref.start}–${ref.end} is outside the cue text.`;
          cue.libraryReferences = input.libraryReferences;
        }
        if (cue.startFrame + cue.durationInFrames > scene.durationInFrames) return "The cue would extend past the end of the scene.";
      });
      return { ok: true, summary: `Cue updated; draft v${version}.` };
    },
  }),
  defineTool({
    name: "update_layer", risk: "draft", capability: "ai.use",
    description: "Change one visual layer (element) of a scene: name, enabled, timing, code, resource alias or properties.",
    input: z.strictObject({ productionId: uuid, sceneId, layerId: z.string().max(100), name: z.string().trim().min(1).max(120).optional(), enabled: z.boolean().optional(),
      startFrame: z.int().min(0).optional(), durationInFrames: z.int().min(1).optional(), code: code.optional(), resourceAlias: z.string().max(60).nullable().optional(),
      properties: z.record(z.string(), z.any()).optional() }),
    async run(input, ctx) {
      const { version } = await mutateProduction(ctx, input.productionId, (p) => {
        const found = findLayer(findScene(p, input.sceneId).visuals, input.layerId);
        if (!found) return `Layer ${input.layerId} not found.`;
        const layer = found.layer;
        if (input.name) layer.name = input.name;
        if (input.enabled !== undefined) layer.enabled = input.enabled;
        if (input.startFrame !== undefined) layer.startFrame = input.startFrame;
        if (input.durationInFrames !== undefined) layer.durationInFrames = input.durationInFrames;
        if (input.code) layer.code = { language: input.code.language, source: input.code.source };
        if (input.resourceAlias !== undefined) {
          if (input.resourceAlias && !p.resources.some((ref) => ref.id === input.resourceAlias)) return `Resource alias "${input.resourceAlias}" is not attached.`;
          layer.resourceRefId = input.resourceAlias ?? undefined;
        }
        if (input.properties) layer.properties = input.properties;
      });
      return { ok: true, summary: `Layer updated; draft v${version}.` };
    },
  }),
  defineTool({
    name: "add_layer", risk: "draft", capability: "ai.use",
    description: "Add a visual layer to a scene (optionally inside a parent layer) with code or a resource alias.",
    input: z.strictObject({ productionId: uuid, sceneId, parentLayerId: z.string().max(100).optional(), name: z.string().trim().min(1).max(120),
      startFrame: z.int().min(0).default(0), durationInFrames: z.int().min(1).optional(), code: code.optional(), resourceAlias: z.string().max(60).optional(),
      properties: z.record(z.string(), z.any()).default({}) }),
    async run(input, ctx) {
      const id = createId();
      const { version } = await mutateProduction(ctx, input.productionId, (p) => {
        const scene = findScene(p, input.sceneId);
        if (!input.code && !input.resourceAlias) return "A layer needs code or a resource alias.";
        if (input.resourceAlias && !p.resources.some((ref) => ref.id === input.resourceAlias)) return `Resource alias "${input.resourceAlias}" is not attached.`;
        const layer: VisualElement = { id, name: input.name, enabled: true, startFrame: input.startFrame,
          durationInFrames: input.durationInFrames ?? Math.max(1, scene.durationInFrames - input.startFrame), properties: input.properties, children: [],
          ...(input.code ? { code: { language: input.code.language, source: input.code.source } } : {}), ...(input.resourceAlias ? { resourceRefId: input.resourceAlias } : {}) };
        const parent = input.parentLayerId ? findLayer(scene.visuals, input.parentLayerId)?.layer.children : scene.visuals;
        if (!parent) return `Parent layer ${input.parentLayerId} not found.`;
        parent.push(layer);
      });
      return { ok: true, summary: `Added layer ${id}; draft v${version}.`, data: { layerId: id, version } };
    },
  }),
  defineTool({
    name: "remove_layer", risk: "destructive", capability: "ai.use",
    description: "Remove a visual layer (and its children) from a scene.",
    input: z.strictObject({ productionId: uuid, sceneId, layerId: z.string().max(100) }),
    async preview(input, ctx) {
      const { production } = await loadOrFail(ctx, input.productionId);
      const found = findLayer(findScene(production, input.sceneId).visuals, input.layerId);
      return { removes: found ? layerSummary(found.layer) : null, note: "Only the working draft changes; saved revisions keep the layer." };
    },
    async run(input, ctx) {
      const { version } = await mutateProduction(ctx, input.productionId, (p) => {
        const found = findLayer(findScene(p, input.sceneId).visuals, input.layerId);
        if (!found) return "Layer not found.";
        found.parent.splice(found.parent.indexOf(found.layer), 1);
      });
      return { ok: true, summary: `Layer removed; draft v${version}.` };
    },
  }),
  defineTool({
    name: "set_production_settings", risk: "draft", capability: "ai.use",
    description: "Change a production's title, description, mode (timeline, interactive, hybrid), size or frame rate.",
    input: z.strictObject({ productionId: uuid, title: z.string().trim().min(1).max(180).optional(), description: z.string().max(4000).optional(),
      mode: z.enum(["timeline", "interactive", "hybrid"]).optional(), width: z.int().min(64).max(4096).optional(), height: z.int().min(64).max(4096).optional(),
      fps: z.int().min(1).max(120).optional() }),
    async run(input, ctx) {
      const { version } = await mutateProduction(ctx, input.productionId, (p) => {
        if (input.title) p.title = input.title;
        if (input.description !== undefined) p.description = input.description;
        if (input.mode) p.settings.mode = input.mode;
        if (input.width) p.settings.width = input.width;
        if (input.height) p.settings.height = input.height;
        if (input.fps && input.fps !== p.settings.fps) return "Changing fps would shift every frame-based timing; create a new production at the new frame rate instead.";
      });
      return { ok: true, summary: `Settings updated; draft v${version}.` };
    },
  }),
  defineTool({
    name: "reorder_scenes", risk: "draft", capability: "ai.use",
    description: "Reorder a production's scenes. Pass every scene id in the new order.",
    input: z.strictObject({ productionId: uuid, order: z.array(sceneId).min(1).max(200) }),
    async run(input, ctx) {
      const { version } = await mutateProduction(ctx, input.productionId, (p) => {
        const ids = input.order.map((id) => findScene(p, id).id);
        if (new Set(ids).size !== p.scenes.length || ids.length !== p.scenes.length) return "Pass each scene exactly once.";
        p.scenes = ids.map((id) => p.scenes.find((scene) => scene.id === id)!);
      });
      return { ok: true, summary: `Scenes reordered; draft v${version}.` };
    },
  }),
  defineTool({
    name: "list_revisions", risk: "read", capability: "ai.use",
    description: "List a production's saved revisions (newest last) with labels, kinds and which one is published.",
    input: z.strictObject({ productionId: uuid, limit: z.int().min(1).max(100).default(30) }),
    async run(input, ctx) {
      const working = await loadOrFail(ctx, input.productionId);
      const { data } = await ctx.db.from("production_revisions").select("id,version,label,kind,description,created_at")
        .eq("production_id", input.productionId).order("created_at", { ascending: false }).limit(input.limit);
      return { ok: true, summary: `${data?.length ?? 0} revision(s); working draft v${working.version}.`,
        data: { published: working.publishedRevision, revisions: (data ?? []).reverse() } };
    },
  }),
  defineTool({
    name: "restore_revision", risk: "draft", capability: "ai.use",
    description: "Restore a saved revision (or selected scenes from it) into the working draft. The current working draft is first saved as a checkpoint revision, so nothing is lost.",
    input: z.strictObject({ productionId: uuid, revisionId: uuid, sceneIds: z.array(sceneId).max(100).optional() }),
    async run(input, ctx) {
      const snapshot = await loadProductionRevision(ctx.db, input.productionId, input.revisionId);
      if (!snapshot) return { ok: false, summary: "Revision not found." };
      const working = await loadOrFail(ctx, input.productionId);
      const backup = await saveProduction(ctx.db, working.production, working.version, { label: "Before restore", kind: "checkpoint",
        description: `Automatic checkpoint before restoring revision ${input.revisionId} (AI job ${ctx.jobId}).` });
      const { version } = await mutateProduction(ctx, input.productionId, (p) => {
        if (!input.sceneIds?.length) { Object.assign(p, structuredClone(snapshot), { id: p.id }); return; }
        for (const id of input.sceneIds) {
          const restored = snapshot.scenes.find((scene) => scene.id === id || scene.name === id);
          if (!restored) return `Scene ${id} is not in that revision.`;
          const index = p.scenes.findIndex((scene) => scene.id === restored.id);
          if (index >= 0) p.scenes[index] = structuredClone(restored); else p.scenes.push(structuredClone(restored));
        }
      });
      return { ok: true, summary: `Restored ${input.sceneIds?.length ? input.sceneIds.length + " scene(s)" : "the revision"}; previous draft kept as revision ${backup.revision ?? "(unchanged)"}; draft v${version}.` };
    },
  }),
];
