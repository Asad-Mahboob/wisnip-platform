// The AI production pipeline. Each stage is a LangGraph node whose output is checkpointed, so a
// disconnected worker resumes at the next unfinished stage. The output is a Unified Studio draft,
// an AI checkpoint revision and (optionally) an unpublished Flow draft. Nothing is published.
import { Annotation, END, START, StateGraph, type BaseCheckpointSaver } from "@langchain/langgraph";
import { z } from "zod";
import { createAudio, createId, createProduction, createScene, validateProduction, type Production } from "../../production";
import { loadWorkingProduction, saveProduction, verifyProductionResources } from "../../production/service.server";
import { saveCatalogueEntry } from "../../catalogue/service.server";
import { readCatalogue } from "../../catalogue/store.server";
import { listLibraryRevisions } from "../../resources/admin-library.server";
import { loadResourceDocument, saveResource } from "../../resources/service.server";
import { createResource, validateResource, type Resource } from "../../resources";
import { DEFAULT_VOICES } from "../../runtime/audio/narration/voices";
import type { ModelGateway } from "../gateway";
import { checkSceneCode, SCENE_CODE_CONTRACT } from "../tools/scene-code.server";
import { truncate, type ToolContext } from "../tools/registry";
import type { ChatMessage, ContentPart } from "../types";
import { composeScene, type MusicDirection } from "./score";
import { sceneFrames, subtitleCues } from "./timing";

// ---------------------------------------------------------------------------
// Stage schemas (validated model output)
// ---------------------------------------------------------------------------
export const briefSchema = z.object({
  request: z.string().min(1).max(8000),
  language: z.enum(["en", "hi"]).default("en"),
  audience: z.string().max(200).default("curious learners aged 14+"),
  targetSeconds: z.int().min(20).max(900).default(90),
  orientation: z.enum(["landscape", "portrait"]).default("landscape"),
  createFlow: z.boolean().default(true),
  subjectId: z.uuid().nullable().default(null),
  topicId: z.uuid().nullable().default(null),
});
export type Brief = z.infer<typeof briefSchema>;

const researchSchema = z.object({
  topic: z.string(),
  facts: z.array(z.object({ claim: z.string(), detail: z.string(), confidence: z.enum(["established", "likely", "uncertain"]) })).min(3).max(30),
  misconceptions: z.array(z.string()).max(10),
  safety: z.array(z.string()).max(10),
});
const verificationSchema = z.object({
  verdicts: z.array(z.object({ index: z.int().min(0), verdict: z.enum(["correct", "corrected", "remove"]), correction: z.string().optional() })),
  notes: z.string().optional(),
});
const objectivesSchema = z.object({
  title: z.string().min(1).max(160),
  summary: z.string().max(600),
  objectives: z.array(z.string().max(300)).min(2).max(8),
});
const storyboardSchema = z.object({
  description: z.string().max(1200),
  scenes: z.array(z.object({
    name: z.string().min(1).max(80),
    purpose: z.string().max(400),
    seconds: z.number().min(3).max(90),
    visual: z.string().min(1).max(1600),
    technique: z.enum(["three", "shader", "canvas", "svg", "hybrid"]),
    narration: z.string().max(1400),
    onScreenText: z.array(z.string().max(120)).max(6).default([]),
  })).min(2).max(14),
});
const directionSchema = z.object({
  palette: z.array(z.string().regex(/^#[0-9a-fA-F]{6}$/)).min(3).max(8),
  typography: z.string().max(200),
  motion: z.string().max(600),
  lighting: z.string().max(400),
  continuity: z.string().max(600),
  music: z.object({
    key: z.string().regex(/^[A-G](#|b)?m?$/), mode: z.enum(["major", "minor", "dorian", "lydian"]),
    tempo: z.number().min(50).max(160), mood: z.enum(["calm", "wonder", "tension", "triumph", "mystery"]),
    intensity: z.array(z.number().min(0).max(1)),
  }),
});
const resourceChoiceSchema = z.object({
  reuse: z.array(z.object({ resourceId: z.string(), alias: z.string().regex(/^[a-z][a-z0-9-]{1,40}$/), usage: z.string().max(300) })).max(6),
  create: z.array(z.object({ name: z.string().max(80), alias: z.string().regex(/^[a-z][a-z0-9-]{1,40}$/),
    kind: z.enum(["character", "environment", "object", "material", "shader", "module"]), purpose: z.string().max(600) })).max(2),
});
const evaluationSchema = z.object({
  score: z.number().min(0).max(10),
  summary: z.string().max(1200),
  scenes: z.array(z.object({ index: z.int().min(0), acceptable: z.boolean(), problems: z.array(z.string().max(300)).max(6) })),
});

type Research = z.infer<typeof researchSchema>;
type Storyboard = z.infer<typeof storyboardSchema>;
type Direction = z.infer<typeof directionSchema>;
type Evaluation = z.infer<typeof evaluationSchema>;
type Attached = { alias: string; resourceId: string; revisionId: string; name: string; kind: string; usage: string; api: string };
type SceneCode = { source: string; issues: string[] };

export const STAGES = ["research", "verify", "objectives", "storyboard", "direction", "discover_resources", "generate_resources",
  "program_scenes", "narration", "score", "assemble", "render", "evaluate", "correct", "finalize"] as const;

const replace = <T>(initial: T) => Annotation<T>({ reducer: (_old, next) => next, default: () => initial });
const State = Annotation.Root({
  brief: replace<Brief | null>(null),
  research: replace<Research | null>(null),
  objectives: replace<z.infer<typeof objectivesSchema> | null>(null),
  storyboard: replace<Storyboard | null>(null),
  direction: replace<Direction | null>(null),
  resources: replace<Attached[]>([]),
  code: replace<SceneCode[]>([]),
  narration: replace<{ text: string; cues: { text: string; startFrame: number; durationInFrames: number }[] }[]>([]),
  scores: replace<{ notes: unknown[]; volume: number }[]>([]),
  productionId: replace<string | null>(null),
  sceneIds: replace<string[]>([]),
  version: replace<number>(0),
  render: replace<{ frames: number[]; errors: string[]; metrics?: unknown; skipped?: string } | null>(null),
  evaluation: replace<Evaluation | null>(null),
  iteration: replace<number>(0),
  report: replace<Record<string, unknown> | null>(null),
});
export type PipelineState = typeof State.State;

/** Data access used by the pipeline. Defaults to the shared services over the job's delegated session. */
export type PipelineServices = {
  listCodeResources(): Promise<{ id: string; revisionId: string; name: string; kind: string }[]>;
  loadResource(resourceId: string, revisionId: string): Promise<unknown>;
  createResource(resource: Resource): Promise<{ resourceId: string; revisionId: string }>;
  loadProduction(id: string): Promise<{ production: Production; version: number } | null>;
  saveProduction(production: Production, expected: number, revision?: { label: string; kind: "ai"; description: string }): Promise<{ version: number; revision: string | null }>;
  createFlowDraft(input: { slug: string; title: string; description: string; subject: string | null; topic: string | null }): Promise<string>;
};

export function supabasePipelineServices(ctx: ToolContext): PipelineServices {
  return {
    async listCodeResources() {
      return (await listLibraryRevisions(ctx.db, null, ctx.signal)).filter((row) => !row.archived && row.sourceType === "code" && row.target !== "audio")
        .map((row) => ({ id: row.id, revisionId: row.revisionId, name: row.name, kind: row.kind }));
    },
    loadResource: (resourceId, revisionId) => loadResourceDocument(ctx.db, resourceId, revisionId),
    createResource: (resource) => saveResource(ctx.db, resource, true),
    async loadProduction(id) {
      const working = await loadWorkingProduction(ctx.db, id);
      return working && { production: working.production, version: working.version };
    },
    async saveProduction(production, expected, revision) {
      await verifyProductionResources(ctx.db, production, ctx.signal);
      const saved = await saveProduction(ctx.db, production, expected, revision);
      return { version: saved.version, revision: saved.revision ?? null };
    },
    async createFlowDraft(input) {
      const entries = await readCatalogue(ctx.db);
      const existing = entries.find((entry) => entry.slug === input.slug && entry.kind === "flow");
      if (existing) return existing.id;
      const created = await saveCatalogueEntry(ctx.db, { kind: "flow", slug: input.slug, parent_id: null, position: 0, draft: {
        title: input.title, description: input.description, subject: input.subject, topic: input.topic,
        artwork: "", summary: null, exploration: null } }, undefined, entries);
      return created.id;
    },
  };
}

export type PipelineDeps = { gateway: ModelGateway; ctx: ToolContext; preferredModel?: string | null; sceneConcurrency?: number; services?: PipelineServices };

const SYSTEM = "You are part of Wisnip's educational film studio. Wisnip makes original, cinematic, scientifically accurate " +
  "learning films rendered in real time in the browser — not slide decks or template diagrams. Be precise, concrete and original.";

export function buildProductionGraph(deps: PipelineDeps, checkpointer: BaseCheckpointSaver) {
  const { gateway, ctx } = deps;
  const signal = ctx.signal;
  const services = deps.services ?? supabasePipelineServices(ctx);

  const stage = async <T>(name: typeof STAGES[number], work: () => Promise<T>, detail?: (value: T) => string): Promise<T> => {
    ctx.emit({ type: "stage", stage: name, state: "start" });
    ctx.emit({ type: "progress", completed: STAGES.indexOf(name), total: STAGES.length, label: name.replace(/_/g, " ") });
    try {
      const value = await work();
      ctx.emit({ type: "stage", stage: name, state: "done", detail: detail?.(value) });
      return value;
    } catch (error) {
      ctx.emit({ type: "stage", stage: name, state: "failed", detail: error instanceof Error ? error.message.slice(0, 300) : String(error) });
      throw error;
    }
  };
  const ask = <T>(purpose: string, schema: z.ZodType<T>, name: string, prompt: string, role: "reasoning" | "planning" | "writing" | "evaluation" = "reasoning") =>
    gateway.structured({ purpose: "pipeline." + purpose, name, schema, signal, preferred: deps.preferredModel, maxTokens: 12_000,
      requirements: { role }, messages: [{ role: "system", content: SYSTEM }, { role: "user", content: prompt }] }).then((r) => r.value);
  const brief = (s: PipelineState) => s.brief!;
  const verifiedFacts = (s: PipelineState) => s.research!.facts.map((f) => `- ${f.claim}: ${f.detail}`).join("\n");

  async function research(s: PipelineState) {
    const value = await stage("research", () => ask("research", researchSchema, "research",
      `Research the subject of this request for an educational film. List the key scientific facts a learner must see, ` +
      `common misconceptions and any safety notes. Mark confidence honestly.\n\nRequest: ${brief(s).request}\nAudience: ${brief(s).audience}`),
      (v) => `${v.facts.length} facts`);
    await ctx.store.putArtifact(ctx.jobId, "research", "facts", value);
    return { research: value };
  }

  async function verify(s: PipelineState) {
    const research = s.research!;
    const result = await stage("verify", () => ask("verify", verificationSchema, "verification",
      `Independently fact-check each claim. Mark each "correct", "corrected" (give the correction) or "remove" if wrong or unverifiable.\n\n` +
      research.facts.map((f, i) => `${i}. ${f.claim} — ${f.detail}`).join("\n"), "evaluation"),
      (v) => `${v.verdicts.filter((x) => x.verdict !== "correct").length} correction(s)`);
    const facts = research.facts.flatMap((fact, index) => {
      const verdict = result.verdicts.find((v) => v.index === index);
      if (verdict?.verdict === "remove") return [];
      if (verdict?.verdict === "corrected" && verdict.correction) return [{ ...fact, detail: verdict.correction }];
      return [fact];
    });
    if (facts.length < 2) throw new Error("Verification removed too many facts to make an accurate film. Refine the request.");
    const verified = { ...research, facts };
    await ctx.store.putArtifact(ctx.jobId, "research", "verified", { ...verified, verification: result });
    return { research: verified };
  }

  async function objectives(s: PipelineState) {
    const value = await stage("objectives", () => ask("objectives", objectivesSchema, "objectives",
      `Write a short, evocative film title, a one-paragraph summary and 2–8 measurable learning objectives for ${brief(s).audience}.\n\n` +
      `Request: ${brief(s).request}\nVerified facts:\n${verifiedFacts(s)}`, "planning"), (v) => v.title);
    await ctx.store.putArtifact(ctx.jobId, "objectives", "current", value);
    return { objectives: value };
  }

  async function storyboard(s: PipelineState) {
    const language = brief(s).language === "hi" ? "Hindi (Devanagari script)" : "English";
    const value = await stage("storyboard", () => ask("storyboard", storyboardSchema, "storyboard",
      `Design a cinematic storyboard of about ${brief(s).targetSeconds} seconds for "${s.objectives!.title}".\n` +
      `Every scene must be visually specific and filmic: camera moves, scale changes, macro-to-micro transitions, light, particles, ` +
      `procedural environments, characters or shaders. Avoid static diagrams and bullet points. Choose a real-time technique per scene ` +
      `(three = Three.js 3D, shader = GLSL ShaderMaterial, canvas = 2D canvas, svg = vector animation, hybrid = mix).\n` +
      `Narration is in ${language}, conversational, at most about 2.5 words per second of the scene.\n\n` +
      `Objectives:\n${s.objectives!.objectives.map((o) => "- " + o).join("\n")}\nVerified facts:\n${verifiedFacts(s)}\n` +
      `Misconceptions to address: ${s.research!.misconceptions.join("; ") || "none"}`, "planning"), (v) => `${v.scenes.length} scenes`);
    await ctx.store.putArtifact(ctx.jobId, "storyboard", "current", value);
    ctx.emit({ type: "plan", steps: value.scenes.map((scene) => ({ title: scene.name, detail: scene.purpose })) });
    return { storyboard: value };
  }

  async function direction(s: PipelineState) {
    const scenes = s.storyboard!.scenes;
    const value = await stage("direction", () => ask("direction", directionSchema, "art_direction",
      `Define a coherent art direction for this film: palette (hex), typography, motion language, lighting, continuity rules ` +
      `that keep scenes feeling like one film, and a music direction with one intensity value (0–1) per scene (${scenes.length} scenes).\n\n` +
      scenes.map((scene, i) => `${i}. ${scene.name} [${scene.technique}] ${scene.visual}`).join("\n"), "planning"),
      (v) => v.palette.join(" "));
    value.music.intensity = scenes.map((_, i) => value.music.intensity[i] ?? 0.5);
    await ctx.store.putArtifact(ctx.jobId, "direction", "current", value);
    return { direction: value };
  }

  async function discoverResources(s: PipelineState) {
    return stage("discover_resources", async () => {
      const rows = (await services.listCodeResources()).slice(0, 120);
      if (!rows.length) return { resources: [] as Attached[], pendingCreate: [] };
      const choice = await ask("resources", resourceChoiceSchema, "resource_choice",
        `Choose existing library resources worth reusing for this film (only when they clearly fit), and at most two new reusable ` +
        `resources worth creating (e.g. a character rig or environment used across several scenes). Prefer reuse.\n\n` +
        `Storyboard:\n${s.storyboard!.scenes.map((x, i) => `${i}. ${x.name}: ${x.visual}`).join("\n")}\n\nLibrary:\n` +
        rows.map((row) => `${row.id} | ${row.kind} | ${row.name}`).join("\n"), "planning");
      const attached: Attached[] = [];
      for (const pick of choice.reuse) {
        const row = rows.find((candidate) => candidate.id === pick.resourceId);
        if (!row || attached.some((a) => a.alias === pick.alias)) continue;
        const parsed = validateResource(await services.loadResource(row.id, row.revisionId));
        if (!parsed.success || parsed.resource.source.type !== "code") continue;
        attached.push({ alias: pick.alias, resourceId: row.id, revisionId: row.revisionId, name: row.name, kind: row.kind, usage: pick.usage,
          api: describeApi(parsed.resource.source.code.source, parsed.resource.source.entryPoint) });
      }
      await ctx.store.putArtifact(ctx.jobId, "plan", "resources", { attached, create: choice.create });
      return { resources: attached, pendingCreate: choice.create };
    }, (v) => `${v.resources.length} reused`).then(async ({ resources, pendingCreate }) => {
      await ctx.store.putArtifact(ctx.jobId, "plan", "resource-requests", pendingCreate);
      return { resources };
    });
  }

  async function generateResources(s: PipelineState) {
    const requests = (await ctx.store.getArtifact<z.infer<typeof resourceChoiceSchema>["create"]>(ctx.jobId, "plan", "resource-requests")) ?? [];
    if (!requests.length) { ctx.emit({ type: "stage", stage: "generate_resources", state: "skipped" }); return {}; }
    return stage("generate_resources", async () => {
      const created: Attached[] = [];
      for (const request of requests.slice(0, 2)) {
        signal.throwIfAborted();
        const source = await writeCode(`Write a reusable ${request.kind} module named "${request.name}" for a Three.js/React film.\n` +
          `Purpose: ${request.purpose}\nArt direction: ${JSON.stringify(s.direction)}\n` +
          `Export named factory functions (e.g. \`export function create(THREE, options)\` returning a THREE.Object3D with an ` +
          `\`update(time)\` method) and a default export with the same API. Deterministic: motion is a pure function of time. ` +
          `Imports allowed: three only.`, []);
        if (!source) continue;
        const resource = createResource(request.name, request.kind, { type: "code", code: { language: "jsx", source }, entryPoint: "default" });
        resource.description = request.purpose;
        resource.tags = ["ai-generated"];
        resource.metadata = { createdBy: "ai", job: ctx.jobId };
        const parsed = validateResource(resource);
        if (!parsed.success) continue;
        const { resourceId, revisionId } = await services.createResource(parsed.resource);
        await ctx.store.audit({ action: "ai.pipeline.create_resource", targetType: "resource", targetId: resourceId,
          summary: `Created ${request.kind} "${request.name}"`, changes: { revisionId }, jobId: ctx.jobId });
        ctx.emit({ type: "artifact", kind: "resource", name: request.name, summary: request.kind });
        created.push({ alias: request.alias, resourceId, revisionId, name: request.name, kind: request.kind, usage: request.purpose,
          api: describeApi(source, "default") });
      }
      return { resources: [...s.resources.filter((a) => !created.some((c) => c.alias === a.alias)), ...created] };
    }, (v) => `${(v.resources?.length ?? 0) - s.resources.length} created`);
  }

  /** Asks the coding model for one module and repairs it against the sandbox checks. */
  async function writeCode(prompt: string, aliases: string[], previous?: { source: string; problems: string[] }): Promise<string | null> {
    const messages: ChatMessage[] = [
      { role: "system", content: SYSTEM + "\n\n" + SCENE_CODE_CONTRACT + "\nReply with one ```jsx code block and nothing else." },
      { role: "user", content: prompt + (previous ? `\n\nRevise this code to fix the problems below. Keep what works.\nProblems:\n- ${previous.problems.join("\n- ")}\n\n\`\`\`jsx\n${previous.source}\n\`\`\`` : "") },
    ];
    for (let round = 0; round < 3; round++) {
      const result = await gateway.complete({ purpose: "pipeline.code", requirements: { role: "coding" }, preferred: deps.preferredModel,
        messages, maxTokens: 12_000, temperature: 0.4, signal, timeoutMs: 240_000 });
      const source = extractCode(result.content);
      const base = source ? checkSceneCode({ language: "jsx", source }, aliases) : { ok: false as const, errors: ["No code block was returned."] };
      const lint = source ? lintSceneRuntime(source) : [];
      const check = base.ok && lint.length ? { ok: false as const, errors: lint } : base;
      if (check.ok) return source;
      messages.push({ role: "assistant", content: result.content },
        { role: "user", content: "The code failed validation:\n- " + check.errors.join("\n- ") + "\nReturn the complete corrected module." });
    }
    return null;
  }

  const scenePrompt = (s: PipelineState, index: number) => {
    const scene = s.storyboard!.scenes[index];
    const story = s.storyboard!.scenes.map((x, i) => `${i === index ? "→" : " "} ${i}. ${x.name}`).join("\n");
    const portrait = brief(s).orientation === "portrait";
    return `Program scene ${index + 1} of the film "${s.objectives!.title}" (${portrait ? "1080×1920 portrait" : "1920×1080 landscape"}; ` +
      `the component receives width/height and must fill them).\n\nScene: ${scene.name}\nPurpose: ${scene.purpose}\n` +
      `Technique: ${scene.technique}\nVisual direction: ${scene.visual}\nOn-screen text: ${scene.onScreenText.join(" | ") || "none"}\n` +
      `Duration: ${(scene.seconds).toFixed(1)} s — use props.time and props.durationInFrames/props.fps to choreograph the whole scene, with ` +
      `an establishing beat, development and a resolved ending.\n\nArt direction: ${JSON.stringify(s.direction)}\n` +
      `Accurate facts to depict:\n${verifiedFacts(s)}\n\nFilm outline:\n${story}\n` +
      (s.resources.length ? `\nAvailable resource modules (import by alias):\n${s.resources.map((r) => `- "${r.alias}" (${r.kind} ${r.name}): ${r.usage}\n  API: ${r.api}`).join("\n")}` : "") +
      `\nText must be legible (min 3% of height), inside safe margins, and never overlap the bottom 18% where subtitles appear.`;
  };

  async function mapLimit<T>(items: number[], work: (index: number) => Promise<T>): Promise<T[]> {
    const results: T[] = new Array(items.length);
    let next = 0;
    const workers = Array.from({ length: Math.min(deps.sceneConcurrency ?? 2, items.length) }, async () => {
      while (next < items.length) { const i = next++; results[i] = await work(items[i]); }
    });
    await Promise.all(workers);
    return results;
  }

  async function programScenes(s: PipelineState) {
    const scenes = s.storyboard!.scenes;
    const aliases = s.resources.map((r) => r.alias);
    const code = await stage("program_scenes", () => mapLimit(scenes.map((_, i) => i), async (index) => {
      const cached = await ctx.store.getArtifact<SceneCode>(ctx.jobId, "production-draft", `scene:${index}`);
      if (cached) return cached;
      ctx.emit({ type: "progress", completed: index, total: scenes.length, label: `Programming ${scenes[index].name}` });
      const source = await writeCode(scenePrompt(s, index), aliases);
      const result: SceneCode = source ? { source, issues: [] } : { source: fallbackScene(scenes[index].name, s.direction!), issues: ["Generated code failed validation; a placeholder was used."] };
      await ctx.store.putArtifact(ctx.jobId, "production-draft", `scene:${index}`, result);
      return result;
    }), (v) => `${v.filter((c) => !c.issues.length).length}/${v.length} scenes valid`);
    return { code };
  }

  async function narration(s: PipelineState) {
    const fps = 30;
    const value = await stage("narration", async () => s.storyboard!.scenes.map((scene) => {
      const frames = sceneFrames(scene.seconds, scene.narration, fps);
      return { text: scene.narration.trim(), cues: scene.narration.trim() ? subtitleCues(scene.narration, frames, fps) : [] };
    }), (v) => `${v.reduce((n, x) => n + x.cues.length, 0)} subtitle cues`);
    await ctx.store.putArtifact(ctx.jobId, "narration", "current", value);
    return { narration: value };
  }

  async function score(s: PipelineState) {
    const fps = 30;
    const value = await stage("score", async () => s.storyboard!.scenes.map((scene, index) =>
      composeScene(s.direction!.music as MusicDirection, index, sceneFrames(scene.seconds, scene.narration, fps) / fps)),
    (v) => `${v.reduce((n, x) => n + x.notes.length, 0)} notes`);
    await ctx.store.putArtifact(ctx.jobId, "score", "current", { direction: s.direction!.music, scenes: value.map((v) => v.notes.length) });
    return { scores: value };
  }

  function compose(s: PipelineState, base?: Production): Production {
    const portrait = brief(s).orientation === "portrait";
    const production = base ? structuredClone(base) : createProduction(s.objectives!.title, {
      width: portrait ? 1080 : 1920, height: portrait ? 1920 : 1080, fps: 30, mode: "timeline" });
    const fps = production.settings.fps;
    production.title = s.objectives!.title;
    production.description = s.storyboard!.description || s.objectives!.summary;
    production.resources = [
      ...production.resources.filter((ref) => !s.resources.some((r) => r.alias === ref.id)),
      ...s.resources.map((r) => ({ id: r.alias, resourceId: r.resourceId, revisionId: r.revisionId, parameters: {} })),
    ];
    const language = brief(s).language;
    production.scenes = s.storyboard!.scenes.map((spec, index) => {
      const existing = base?.scenes.find((scene) => scene.id === s.sceneIds[index]);
      const frames = sceneFrames(spec.seconds, spec.narration, fps);
      const scene = existing ? structuredClone(existing) : createScene(spec.name, frames);
      scene.name = spec.name;
      scene.durationInFrames = frames;
      scene.code = { language: "jsx", source: s.code[index].source };
      scene.properties = { ...scene.properties, purpose: spec.purpose, technique: spec.technique };
      const narration = s.narration[index];
      const keep = scene.audio.filter((clip) => clip.category !== "narration" && clip.category !== "score");
      const previousNarration = scene.audio.find((clip) => clip.category === "narration");
      const audio = [...keep];
      if (narration?.text) {
        const unchanged = previousNarration?.source.type === "narration" && previousNarration.source.text === narration.text;
        const clip = unchanged ? previousNarration! : createAudio({ type: "narration", text: narration.text, language, voice: DEFAULT_VOICES[language] },
          "Narration", "narration", Math.max(1, frames - Math.round(0.5 * fps)));
        clip.startFrame = Math.round(0.5 * fps);
        clip.durationInFrames = Math.max(1, frames - clip.startFrame);
        audio.push(clip);
      }
      const music = s.scores[index];
      if (music) {
        const clip = createAudio({ type: "code", code: { language: "javascript", source: JSON.stringify(music) } }, "Score", "score", frames);
        const previous = scene.audio.find((item) => item.category === "score");
        if (previous) clip.id = previous.id;
        clip.volume = 0.3;
        clip.fadeOutFrames = Math.min(fps, frames);
        audio.push(clip);
      }
      scene.audio = audio;
      const track = scene.subtitles.find((t) => t.language === language);
      scene.subtitles = narration?.cues.length ? [...scene.subtitles.filter((t) => t.language !== language), {
        id: track?.id ?? createId(), language, label: track?.label ?? language.toUpperCase(), style: track?.style ?? {},
        cues: narration.cues.map((cue) => ({ id: createId(), ...cue })) }] : scene.subtitles.filter((t) => t.language !== language);
      return scene;
    });
    return production;
  }

  async function assemble(s: PipelineState) {
    return stage("assemble", async () => {
      const working = s.productionId ? await services.loadProduction(s.productionId) : null;
      if (s.productionId && !working) throw new Error("The pipeline's production draft is no longer available.");
      const production = compose(s, working?.production);
      const parsed = validateProduction(production);
      if (!parsed.success) throw new Error("Assembled production is invalid: " + parsed.issues.slice(0, 6).map((i) => `${i.path} ${i.message}`).join("; "));
      const saved = await services.saveProduction(parsed.production, working?.version ?? 0);
      if (!working) await ctx.store.audit({ action: "ai.pipeline.create_production", targetType: "production", targetId: parsed.production.id,
        summary: `Created draft "${parsed.production.title}"`, changes: { scenes: parsed.production.scenes.length }, jobId: ctx.jobId });
      ctx.emit({ type: "artifact", kind: "production", name: parsed.production.title, summary: `Draft v${saved.version}` });
      await ctx.store.putArtifact(ctx.jobId, "production-draft", "current", { id: parsed.production.id, version: saved.version }, s.iteration);
      return { productionId: parsed.production.id, sceneIds: parsed.production.scenes.map((scene) => scene.id), version: saved.version };
    }, (v) => `draft v${v.version}`);
  }

  async function render(s: PipelineState) {
    if (!ctx.render) {
      ctx.emit({ type: "stage", stage: "render", state: "skipped", detail: "No render worker configured." });
      return { render: { frames: [], errors: [], skipped: "No render worker is configured (WISNIP_EXPORT_CHROMIUM)." } };
    }
    return stage("render", async () => {
      const result = await ctx.render!({ productionId: s.productionId!, width: 640, signal });
      ctx.emit({ type: "frames", images: result.frames });
      await ctx.store.putArtifact(ctx.jobId, "frames", "current", { frames: result.frames, errors: result.errors, metrics: result.metrics }, s.iteration);
      return { render: { frames: result.frames.map((f) => f.frame), errors: result.errors, metrics: result.metrics } };
    }, (v) => v.render.errors.length ? `${v.render.errors.length} error(s)` : `${v.render.frames.length} frames`);
  }

  async function evaluate(s: PipelineState) {
    return stage("evaluate", async () => {
      const frames = (await ctx.store.getArtifact<{ frames: { frame: number; dataUrl: string }[] }>(ctx.jobId, "frames", "current"))?.frames ?? [];
      const starts: number[] = [];
      const working = await services.loadProduction(s.productionId!);
      let cursor = 0;
      for (const scene of working!.production.scenes) { starts.push(cursor); cursor += scene.durationInFrames; }
      const sceneOf = (frame: number) => Math.max(0, starts.reduce((found, start, i) => start <= frame ? i : found, 0));
      const text = `Evaluate this educational film draft. Judge accuracy against the facts, cinematic quality (composition, ` +
        `depth, motion, lighting, not template diagrams), legibility, continuity with the art direction and runtime errors. ` +
        `Mark a scene unacceptable only for concrete problems worth another programming pass.\n\nFacts:\n${verifiedFacts(s)}\n` +
        `Art direction: ${JSON.stringify(s.direction)}\nScenes:\n${s.storyboard!.scenes.map((x, i) => `${i}. ${x.name}: ${x.visual}` +
          (s.code[i]?.issues.length ? ` [code issues: ${s.code[i].issues.join("; ")}]` : "")).join("\n")}\n` +
        `Runtime errors: ${s.render?.errors.join(" | ") || "none"}${s.render?.skipped ? `\nNo frames: ${s.render.skipped}` : ""}\n` +
        (frames.length ? `Frames follow, labelled by scene.` : "");
      const content: ContentPart[] = [{ type: "text", text }];
      for (const frame of frames) content.push({ type: "text", text: `Scene ${sceneOf(frame.frame)}, frame ${frame.frame}:` },
        { type: "image", url: frame.dataUrl, detail: "low" });
      const value = await gateway.structured({ purpose: "pipeline.evaluate", name: "evaluation", schema: evaluationSchema, signal,
        requirements: { vision: frames.length > 0, role: frames.length ? "vision" : "evaluation" }, maxTokens: 12_000,
        messages: [{ role: "system", content: SYSTEM + " You are the film's critical reviewer." }, { role: "user", content }] })
        .then((r) => r.value, (error: unknown) => {
          // A failed review must not discard a finished draft: record it and continue with runtime evidence only.
          if (signal.aborted || (error instanceof Error && ["CredentialsUnavailable", "BudgetExceeded"].includes(error.name))) throw error;
          const reason = error instanceof Error ? error.message : String(error);
          ctx.emit({ type: "error", message: "Evaluation unavailable: " + reason.slice(0, 300), retryable: true });
          return { score: 0, summary: "Automatic evaluation was unavailable: " + reason.slice(0, 300), scenes: [] } as Evaluation;
        });
      for (const [index, code] of s.code.entries())
        if (code.issues.length && !value.scenes.some((scene) => scene.index === index && !scene.acceptable))
          value.scenes.push({ index, acceptable: false, problems: code.issues });
      await ctx.store.putArtifact(ctx.jobId, "evaluation", "current", value, s.iteration);
      return { evaluation: value };
    }, (v) => `score ${v.evaluation.score}/10`);
  }

  const failing = (s: PipelineState) => {
    const flagged = (s.evaluation?.scenes ?? []).filter((scene) => !scene.acceptable && scene.index < (s.storyboard?.scenes.length ?? 0));
    // Runtime errors are concrete evidence even when the reviewer missed them: attribute them to the scenes they name.
    for (const error of s.render?.errors ?? []) {
      const missing = /\b([A-Za-z_$][\w$]*) is not defined/.exec(error)?.[1];
      const suspects = s.code.map((code, index) => ({ code, index }))
        .filter(({ code }) => missing ? new RegExp("\\b" + missing.replace(/\$/g, "\\$") + "\\b").test(code.source) : false);
      for (const { index } of suspects.length ? suspects : []) {
        const existing = flagged.find((scene) => scene.index === index);
        if (existing) { if (!existing.problems.includes(error)) existing.problems.push(error.split("\n")[0]); }
        else flagged.push({ index, acceptable: false, problems: [error.split("\n")[0] + " — declare it, e.g. destructure it from the component props."] });
      }
    }
    return flagged;
  };

  async function correct(s: PipelineState) {
    return stage("correct", async () => {
      const aliases = s.resources.map((r) => r.alias);
      const code = [...s.code];
      const targets = failing(s).slice(0, 4);
      await mapLimit(targets.map((t) => t.index), async (index) => {
        const problems = [...targets.find((t) => t.index === index)!.problems, ...(s.render?.errors ?? []).slice(0, 3)];
        const source = await writeCode(scenePrompt(s, index), aliases, { source: code[index].source, problems });
        if (source) code[index] = { source, issues: [] };
        await ctx.store.putArtifact(ctx.jobId, "production-draft", `scene:${index}`, code[index], s.iteration + 1);
      });
      return { code, iteration: s.iteration + 1 };
    }, (v) => `iteration ${v.iteration}`);
  }

  async function finalize(s: PipelineState) {
    return stage("finalize", async () => {
      const working = await services.loadProduction(s.productionId!);
      if (!working) throw new Error("The production draft is missing.");
      const saved = await services.saveProduction(working.production, working.version, { label: `AI draft: ${s.objectives!.title}`,
        kind: "ai", description: `Generated by AI job ${ctx.jobId}. Evaluation ${s.evaluation?.score ?? "n/a"}/10 after ${s.iteration} correction pass(es).` });
      let flowId: string | null = null;
      if (brief(s).createFlow && ctx.capabilities.has("ai.agent")) {
        const slug = slugify(s.objectives!.title) + "-" + ctx.jobId.slice(0, 6);
        flowId = await services.createFlowDraft({ slug, title: s.objectives!.title, description: s.objectives!.summary,
          subject: brief(s).subjectId, topic: brief(s).topicId });
        await ctx.store.audit({ action: "ai.pipeline.create_flow_draft", targetType: "catalogue_entry", targetId: flowId,
          summary: `Flow draft "${s.objectives!.title}"`, changes: { slug }, jobId: ctx.jobId });
      }
      const remaining = failing(s).map((scene) => ({ scene: s.storyboard!.scenes[scene.index]?.name, problems: scene.problems }));
      const report = {
        productionId: s.productionId, version: saved.version, revision: saved.revision, flowId,
        title: s.objectives!.title, scenes: s.storyboard!.scenes.length, iterations: s.iteration,
        evaluation: s.evaluation ? { score: s.evaluation.score, summary: s.evaluation.summary } : null,
        remainingIssues: remaining, renderErrors: s.render?.errors ?? [], renderSkipped: s.render?.skipped ?? null,
        resources: s.resources.map((r) => ({ alias: r.alias, name: r.name })),
        nextSteps: [
          "Open the draft in Unified Studio and review every scene.",
          "Prepare narration audio in Studio (browser voice synthesis) before publishing.",
          "Publish the reviewed revision, then link it to the Flow's summary and publish the Flow.",
        ],
      };
      await ctx.store.putArtifact(ctx.jobId, "report", "current", report);
      ctx.emit({ type: "result", summary: `Draft "${s.objectives!.title}" is ready for review` + (s.evaluation ? ` (evaluation ${s.evaluation.score}/10).` : "."),
        links: [{ label: "Open in Studio", href: `/admin/studio?id=${s.productionId}` },
          ...(flowId ? [{ label: "Flow draft", href: `/admin/flow?id=${flowId}` }] : [])] });
      return { report };
    }, () => "ready for review");
  }

  const shouldCorrect = (s: PipelineState) => {
    if (!failing(s).length) return "run_finalize";
    if (!ctx.budget || ctx.budget.allowRenderIteration()) return "run_correct";
    return "run_finalize";
  };

  return new StateGraph(State)
    .addNode("run_research", research)
    .addNode("run_verify", verify)
    .addNode("run_objectives", objectives)
    .addNode("run_storyboard", storyboard)
    .addNode("run_direction", direction)
    .addNode("run_discover_resources", discoverResources)
    .addNode("run_generate_resources", generateResources)
    .addNode("run_program_scenes", programScenes)
    .addNode("run_narration", narration)
    .addNode("run_score", score)
    .addNode("run_assemble", assemble)
    .addNode("run_render", render)
    .addNode("run_evaluate", evaluate)
    .addNode("run_correct", correct)
    .addNode("run_finalize", finalize)
    .addEdge(START, "run_research")
    .addEdge("run_research", "run_verify")
    .addEdge("run_verify", "run_objectives")
    .addEdge("run_objectives", "run_storyboard")
    .addEdge("run_storyboard", "run_direction")
    .addEdge("run_direction", "run_discover_resources")
    .addEdge("run_discover_resources", "run_generate_resources")
    .addEdge("run_generate_resources", "run_program_scenes")
    .addEdge("run_program_scenes", "run_narration")
    .addEdge("run_narration", "run_score")
    .addEdge("run_score", "run_assemble")
    .addEdge("run_assemble", "run_render")
    .addEdge("run_render", "run_evaluate")
    .addConditionalEdges("run_evaluate", shouldCorrect, ["run_correct", "run_finalize"])
    .addEdge("run_correct", "run_assemble")
    .addEdge("run_finalize", END)
    .compile({ checkpointer });
}

/** Mistakes the static sandbox check cannot see but that crash or blank a scene at runtime (found in live runs). */
export function lintSceneRuntime(source: string): string[] {
  const problems: string[] = [];
  const shaders = [...source.matchAll(/`([^`]*\b(?:gl_FragColor|gl_Position|void\s+main)\b[^`]*)`/g)].map((m) => m[1]);
  if (shaders.some((glsl) => /\b0x[0-9a-fA-F]+\b/.test(glsl)))
    problems.push("GLSL has no hex literals: write colours as float literals such as vec3(0.0, 1.0, 1.0), or pass a THREE.Color uniform.");
  if (shaders.some((glsl) => /(?<![\w.])\d+\s*[/*]\s*\d*\.\d/.test(glsl)))
    problems.push("GLSL does not mix int and float: write integer constants with a decimal point (255.0, not 255).");
  if (/\.add\(\s*</.test(source) || /\.add\(\s*(?:React\.)?createElement\(/.test(source))
    problems.push("THREE.Object3D.add takes three.js objects, never React elements: build meshes with new THREE.Mesh(...).");
  return problems;
}

export function extractCode(text: string): string | null {
  const fenced = [...text.matchAll(/```(?:jsx|tsx|javascript|js|typescript|ts)?\s*\n([\s\S]*?)```/g)].map((m) => m[1].trim());
  const best = fenced.sort((a, b) => b.length - a.length)[0];
  if (best) return best;
  return /export\s+default/.test(text) ? text.trim() : null;
}

function describeApi(source: string, entryPoint: string) {
  const exports = [...source.matchAll(/export\s+(?:default\s+)?(?:async\s+)?(?:function|const|class)\s+([A-Za-z_$][\w$]*)\s*(\([^)]*\))?/g)]
    .map((m) => m[1] + (m[2] ?? "")).slice(0, 8);
  return truncate(`entry ${entryPoint}; exports ${exports.join(", ") || "default"}`, 400) as string;
}

function slugify(value: string) {
  return value.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 70) || "flow";
}

/** A valid, on-brand placeholder used only when generated code repeatedly fails validation. */
export function fallbackScene(title: string, direction: Pick<Direction, "palette">) {
  const [background, accent, text] = [direction.palette[0], direction.palette[1] ?? "#ffd166", direction.palette[2] ?? "#ffffff"];
  return `import React from "react";
export default function Scene({ time, width, height }) {
  const pulse = 0.5 + 0.5 * Math.sin(time * 1.6);
  return (
    <div style={{ width: "100%", height: "100%", background: ${JSON.stringify(background)}, display: "grid", placeItems: "center", overflow: "hidden" }}>
      <div style={{ width: Math.min(width, height) * (0.25 + pulse * 0.05), aspectRatio: "1", borderRadius: "50%",
        background: ${JSON.stringify(accent)}, opacity: 0.35, filter: "blur(" + (8 + pulse * 6) + "px)", position: "absolute" }} />
      <h1 style={{ color: ${JSON.stringify(text)}, font: "600 " + Math.round(height * 0.05) + "px system-ui", position: "relative" }}>
        {${JSON.stringify(title)}}
      </h1>
    </div>
  );
}`;
}
