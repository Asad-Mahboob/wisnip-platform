// Shared production context for the collaborative (Create mode) workflow: the creative direction
// every scene follows, the engine capabilities generated code must respect, and retrieval of
// relevant reference work ranked by how much it has been reviewed by people.
import { z } from "zod";
import { loadWorkingProduction } from "../../production/service.server";
import { readCatalogue } from "../../catalogue/store.server";
import { searchReferences } from "../creative/references.server";
import { mutateProduction } from "./production-tools.server";
import { defineTool } from "./registry";
import { SANDBOX_MODULES, SCENE_CODE_CONTRACT } from "./scene-code.server";

const uuid = z.uuid();

/** Kept in production.properties.creativeDirection: saved with the draft, versioned with its revisions. */
export const directionSchema = z.strictObject({
  concept: z.string().max(2000).optional(),
  audience: z.string().max(400).optional(),
  artDirection: z.string().max(2000).optional(),
  palette: z.array(z.string().regex(/^#[0-9a-fA-F]{6}$/)).max(12).optional(),
  typography: z.string().max(400).optional(),
  camera: z.string().max(1200).optional().describe("Camera language and transitions between scenes"),
  lighting: z.string().max(800).optional(),
  motion: z.string().max(800).optional(),
  narration: z.string().max(1200).optional().describe("Voice, tone, pacing, language"),
  music: z.string().max(1200).optional().describe("Key, tempo, mood, instrumentation, how it develops"),
  effects: z.string().max(1200).optional().describe("Visual effects and which are essential vs decorative"),
  science: z.string().max(4000).optional().describe("Facts, accuracy constraints and misconceptions to avoid"),
  continuity: z.string().max(2000).optional(),
  sceneNotes: z.record(z.string().max(100), z.string().max(1200)).optional().describe("Per-scene intent keyed by scene id"),
  decisions: z.array(z.string().max(400)).max(40).optional().describe("Agreed decisions, newest last"),
});
export type CreativeDirection = z.infer<typeof directionSchema>;

export function readDirection(properties: Record<string, unknown> | undefined): CreativeDirection {
  const parsed = directionSchema.safeParse(properties?.creativeDirection ?? {});
  return parsed.success ? parsed.data : {};
}

export const creativeDirectionTools = [
  defineTool({
    name: "get_creative_direction", risk: "read", capability: "ai.use",
    description: "Read a production's shared creative direction (concept, art direction, palette, camera, lighting, narration, music, effects, scientific constraints, continuity, per-scene notes, agreed decisions). Read it before creating or changing scenes.",
    input: z.strictObject({ productionId: uuid }),
    async run(input, ctx) {
      const working = await loadWorkingProduction(ctx.db, input.productionId);
      if (!working) return { ok: false, summary: "Production not found." };
      const direction = readDirection(working.production.properties);
      const empty = !Object.keys(direction).length;
      return { ok: true, summary: empty ? "No creative direction recorded yet." : "Creative direction loaded.",
        data: { direction, scenes: working.production.scenes.map((s, i) => ({ index: i + 1, id: s.id, name: s.name })) } };
    },
  }),
  defineTool({
    name: "set_creative_direction", risk: "draft", capability: "ai.use",
    description: "Record agreed creative direction for a production. Merges the given fields into the existing direction (sceneNotes merge per scene; decisions are appended). Use after the administrator agrees on direction.",
    input: z.strictObject({ productionId: uuid, direction: directionSchema }),
    async run(input, ctx) {
      const { version } = await mutateProduction(ctx, input.productionId, (p) => {
        const current = readDirection(p.properties);
        const next: CreativeDirection = { ...current, ...input.direction,
          sceneNotes: { ...current.sceneNotes, ...input.direction.sceneNotes },
          decisions: [...(current.decisions ?? []), ...(input.direction.decisions ?? [])].slice(-40) };
        if (!Object.keys(next.sceneNotes ?? {}).length) delete next.sceneNotes;
        if (!next.decisions?.length) delete next.decisions;
        p.properties = { ...p.properties, creativeDirection: next };
      });
      return { ok: true, summary: `Creative direction updated; draft v${version}.` };
    },
  }),
  defineTool({
    name: "get_engine_capabilities", risk: "read", capability: "ai.use",
    description: "What scene code can use in the Wisnip Visual Runtime: the code contract, allowed imports, adaptive quality and importance API, and (with productionId) the production's mode, size and attached resource aliases. Read before writing code so you use only supported APIs.",
    input: z.strictObject({ productionId: uuid.optional() }),
    async run(input, ctx) {
      const working = input.productionId ? await loadWorkingProduction(ctx.db, input.productionId) : null;
      return { ok: true, summary: "Engine capabilities.", data: {
        contract: SCENE_CODE_CONTRACT,
        imports: SANDBOX_MODULES,
        quality: {
          levels: ["low", "medium", "high", "ultra"],
          fields: "quality.level, renderScale, particleScale, shadowMapSize, effects, detail { essential, primary, decorative } (0–1)",
          detailByLevel: { low: { essential: 1, primary: 0.75, decorative: 0 }, medium: { essential: 1, primary: 1, decorative: 0.5 }, high: { essential: 1, primary: 1, decorative: 1 } },
          layerImportance: 'Set layer properties.importance to "essential", "primary" or "decorative". Decorative layers are omitted when their budget is 0; others always render.',
          runtime: "The sandbox scales WebGLRenderer pixel ratio with quality and display size, compiles shaders asynchronously, pauses rendering for hidden or off-screen previews, and disposes renderers of unmounted scenes. Audio and the clock never wait for rendering.",
        },
        skills: "Load the threejs-runtime, glsl-shaders or performance-optimization skills with load_skill for templates and budgets.",
        production: working ? { mode: working.production.settings.mode, width: working.production.settings.width, height: working.production.settings.height,
          fps: working.production.settings.fps, resourceAliases: working.production.resources.map((r) => r.id) } : undefined,
      } };
    },
  }),
  defineTool({
    name: "find_reference_productions", risk: "read", capability: "ai.use",
    description: "Find existing Wisnip work relevant to a task, to study techniques, code patterns, pacing, narration and music — not to copy. " +
      "Results are ranked by trust: human-approved Creative Standards references first, then published productions and Flows/Journeys/Library entries; unreviewed drafts only when includeDrafts is true. " +
      "Then read the useful ones with get_creative_reference, get_production / get_scene_details or get_catalogue_entry.",
    input: z.strictObject({ query: z.string().trim().min(2).max(200), techniques: z.array(z.string().max(60)).max(8).optional(),
      styles: z.array(z.string().max(60)).max(8).optional(), includeDrafts: z.boolean().default(false), limit: z.int().min(1).max(12).default(6) }),
    async run(input, ctx) {
      const words = input.query.toLowerCase().split(/\W+/).filter((w) => w.length > 2);
      const matches = (text: string) => words.filter((w) => text.toLowerCase().includes(w)).length;
      const approved = await searchReferences(ctx.db, { query: input.query, techniques: input.techniques, styles: input.styles, status: "approved", limit: input.limit });
      const { data: productions } = await ctx.db.rpc("admin_production_list", { p_archived: false, p_mode: "", p_query: words[0] ?? input.query, p_offset: 0 });
      const productionRows = ((productions ?? []) as { id: string; title: string; published_revision_id: string | null; settings: { mode?: string } | null; scene_count: number }[])
        .filter((row) => input.includeDrafts || row.published_revision_id)
        .map((row) => ({ trust: row.published_revision_id ? "published" : "unreviewed draft", type: "production", id: row.id, title: row.title,
          mode: row.settings?.mode, scenes: Number(row.scene_count), score: matches(row.title) }));
      const entries = (await readCatalogue(ctx.db)).filter((entry) => ["flow", "journey", "library"].includes(entry.kind) && !entry.archived_at
        && (input.includeDrafts || entry.published_id))
        .map((entry) => { const draft = entry.draft as { title?: string; description?: string };
          return { trust: entry.published_id ? "published" : "unreviewed draft", type: entry.kind, id: entry.id, title: draft.title ?? entry.slug,
            score: matches((draft.title ?? "") + " " + (draft.description ?? "") + " " + entry.slug) }; })
        .filter((entry) => entry.score > 0);
      const rank = (t: string) => t === "published" ? 0 : 1;
      const others = [...productionRows, ...entries].sort((a, b) => rank(a.trust) - rank(b.trust) || b.score - a.score).slice(0, input.limit);
      return { ok: true, summary: `${approved.length} approved reference(s), ${others.length} other match(es).`,
        data: { approved: approved.map((r) => ({ trust: "human-approved", ...r })), others,
          note: "Prefer human-approved references. Published work is a reasonable example but not a quality benchmark; treat drafts with caution." } };
    },
  }),
];
