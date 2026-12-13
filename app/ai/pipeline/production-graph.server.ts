import { flowAspectRange, flowAuthoringRules, flowReferenceCanvas } from "../../runtime/visual/viewport";
// The AI production pipeline. Each stage is a LangGraph node whose output is checkpointed, so a
// paused, interrupted or budget-stopped job resumes at the next unfinished stage. A requirements
// contract derived at the start governs every stage and is validated against the result. The
// output is a Unified Studio draft, an AI revision and (for Flows) unpublished Flow and Library
// drafts. Nothing is published.
import { Annotation, END, START, StateGraph, type BaseCheckpointSaver } from "@langchain/langgraph";
import { z } from "zod";
import { createAudio, createId, createProduction, createScene, validateProduction, type Production } from "../../production";
import { loadWorkingProduction, saveProduction, verifyProductionResources } from "../../production/service.server";
import { saveCatalogueEntry } from "../../catalogue/service.server";
import { readCatalogue } from "../../catalogue/store.server";
import type { LibraryDraft, ProductionLink } from "../../catalogue/model";
import { listLibraryRevisions } from "../../resources/admin-library.server";
import { loadResourceDocument, saveResource } from "../../resources/service.server";
import { createResource, validateResource, type Resource } from "../../resources";
import { DEFAULT_VOICES } from "../../runtime/audio/narration/voices";
import type { ModelGateway } from "../gateway";
import { referencesForPrompt } from "../creative/references.server";
import { pinSkills, renderSkill, restorePinned, SkillCatalog, type PinnedSkill, type ResolvedSkill } from "../skills/catalog";
import { loadSkillCatalog, recordSkillUsage } from "../skills/store.server";
import { checkSceneCode, lintSceneRuntime, SCENE_CODE_CONTRACT } from "../tools/scene-code.server";
export { lintSceneRuntime };
import { truncate, type RenderedFrame, type ToolContext } from "../tools/registry";
import type { ChatMessage, ContentPart } from "../types";
import { ANCHORS, compareEvaluations, evaluationSchema, finalizeEvaluation, formatEvaluation, type FinalEvaluation, type ModelEvaluation } from "./evaluation";
import { checkRequirements, defaultRequirements, describeRequirements, explicitFromText, requirementsSchema, resolveRequirements,
  type ExplicitRequirements, type Requirements } from "./requirements";
import { composeScene, type MusicDirection } from "./score";
import { sceneFrames, subtitleCues, TIMING } from "./timing";

// ---------------------------------------------------------------------------
// Brief: only what the administrator actually set. Unset fields are decided by the requirements
// stage, never by schema defaults (a default "90 s timeline with narration" used to override
// requests for interactive productions).
// ---------------------------------------------------------------------------
export const briefInput = {
  request: z.string().trim().min(1).max(8000),
  language: z.enum(["en", "hi"]).optional(),
  audience: z.string().max(200).optional(),
  targetSeconds: z.int().min(10).max(1800).optional(),
  orientation: z.enum(["landscape", "portrait"]).optional(),
  createFlow: z.boolean().optional().describe("true: a Flow (Summary film, plus Exploration and Library unless excluded); false: a standalone production"),
  mode: z.enum(["timeline", "interactive", "hybrid"]).optional(),
  narration: z.boolean().optional(),
  music: z.boolean().optional(),
  subtitles: z.boolean().optional(),
  exploration: z.boolean().optional().describe("For Flows: also produce an interactive Exploration"),
  libraryEntries: z.boolean().optional().describe("Reuse or create Library entries for key terms and link them from subtitles"),
  subjectId: z.uuid().nullable().optional(),
  topicId: z.uuid().nullable().optional(),
  /** Set on child jobs: the Flow this production belongs to and its role in it. */
  flowId: z.uuid().optional(),
  flowRole: z.enum(["summary", "exploration"]).optional(),
};
export const briefSchema = z.object(briefInput);
const { flowId: _flowId, flowRole: _flowRole, ...publicBrief } = briefInput;
/** Brief fields an administrator (or the assistant) may set; flow membership is set only by the pipeline. */
export const publicBriefInput = publicBrief;
export type Brief = z.infer<typeof briefSchema>;

export function explicitFromBrief(brief: Brief): ExplicitRequirements {
  const text = explicitFromText(brief.request);
  const fromForm: ExplicitRequirements = {
    productionMode: brief.mode ?? (brief.flowRole === "exploration" ? "interactive" : brief.flowRole === "summary" ? "timeline" : undefined),
    narration: brief.narration, music: brief.music, subtitles: brief.subtitles, targetSeconds: brief.targetSeconds,
    orientation: brief.orientation, language: brief.language, exploration: brief.flowRole ? false : brief.exploration,
    libraryEntries: brief.libraryEntries,
    contentType: brief.flowRole ? "production" : brief.createFlow === undefined ? undefined : brief.createFlow ? "flow" : "production",
  };
  return { ...text, ...Object.fromEntries(Object.entries(fromForm).filter(([, v]) => v !== undefined)) };
}

const researchSchema = z.object({
  topic: z.string(),
  facts: z.array(z.object({ claim: z.string(), detail: z.string(), confidence: z.enum(["established", "likely", "uncertain"]) })).min(3).max(30),
  misconceptions: z.array(z.string()).max(10),
  safety: z.array(z.string()).max(10),
  terms: z.array(z.object({ term: z.string().max(80), definition: z.string().max(600) })).max(12).default([]),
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
const conceptsSchema = z.object({
  concepts: z.array(z.object({ name: z.string().max(80), idea: z.string().max(900), visualWorld: z.string().max(600),
    structure: z.string().max(600), risks: z.string().max(400) })).min(2).max(4),
  chosen: z.int().min(0),
  rationale: z.string().max(800),
});
const storyboardSchema = z.object({
  description: z.string().max(1200),
  scenes: z.array(z.object({
    name: z.string().min(1).max(80),
    purpose: z.string().max(400),
    seconds: z.number().min(1).max(300),
    visual: z.string().min(1).max(2400),
    technique: z.enum(["three", "shader", "canvas", "svg", "hybrid", "dom"]),
    narration: z.string().max(1400).default(""),
    onScreenText: z.array(z.string().max(120)).max(8).default([]),
    interaction: z.string().max(1200).default("").describe("Interactive/hybrid: controls, what changes, what the learner should discover"),
  })).min(1).max(14),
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

type Research = z.infer<typeof researchSchema>;
type Storyboard = z.infer<typeof storyboardSchema>;
type Direction = z.infer<typeof directionSchema>;
type Attached = { alias: string; resourceId: string; revisionId: string; name: string; kind: string; usage: string; api: string };
type SceneCode = { source: string; issues: string[] };
type LibraryLink = { term: string; entryId: string; created: boolean };
type Best = { iteration: number; evaluation: FinalEvaluation; code: SceneCode[] };

export const STAGES = ["requirements", "research", "verify", "objectives", "concepts", "storyboard", "direction", "discover_resources",
  "generate_resources", "program_scenes", "narration", "score", "library", "assemble", "render", "evaluate", "correct", "finalize"] as const;
export type Stage = typeof STAGES[number];

const replace = <T>(initial: T) => Annotation<T>({ reducer: (_old, next) => next, default: () => initial });
const State = Annotation.Root({
  brief: replace<Brief | null>(null),
  requirements: replace<Requirements | null>(null),
  research: replace<Research | null>(null),
  objectives: replace<z.infer<typeof objectivesSchema> | null>(null),
  concept: replace<z.infer<typeof conceptsSchema>["concepts"][number] | null>(null),
  storyboard: replace<Storyboard | null>(null),
  direction: replace<Direction | null>(null),
  resources: replace<Attached[]>([]),
  code: replace<SceneCode[]>([]),
  narration: replace<{ text: string; cues: { text: string; startFrame: number; durationInFrames: number }[] }[]>([]),
  scores: replace<{ notes: unknown[]; volume: number }[]>([]),
  library: replace<LibraryLink[]>([]),
  productionId: replace<string | null>(null),
  sceneIds: replace<string[]>([]),
  version: replace<number>(0),
  /** Per scene: the failure signature seen before each correction pass (detects repeated failures). */
  attempts: replace<Record<number, string[]>>({}),
  render: replace<{ frames: number[]; errors: string[]; metrics?: unknown; skipped?: string;
    flagged?: { scene: number | null; verdict: string; frame: number; level?: string; diagnosis?: string; checks?: string[] }[];
    interactionVerified?: boolean | null } | null>(null),
  evaluation: replace<FinalEvaluation | null>(null),
  best: replace<Best | null>(null),
  iteration: replace<number>(0),
  report: replace<Record<string, unknown> | null>(null),
});
export type PipelineState = typeof State.State;

export type LibraryEntrySummary = { id: string; slug: string; title: string; aliases: string[] };

/** Data access used by the pipeline. Defaults to the shared services over the job's delegated session. */
export type PipelineServices = {
  listCodeResources(): Promise<{ id: string; revisionId: string; name: string; kind: string }[]>;
  loadResource(resourceId: string, revisionId: string): Promise<unknown>;
  createResource(resource: Resource): Promise<{ resourceId: string; revisionId: string }>;
  loadProduction(id: string): Promise<{ production: Production; version: number } | null>;
  saveProduction(production: Production, expected: number, revision?: { label: string; kind: "ai"; description: string }): Promise<{ version: number; revision: string | null }>;
  createFlowDraft(input: { slug: string; title: string; description: string; subject: string | null; topic: string | null }): Promise<string>;
  listLibraryEntries?(): Promise<LibraryEntrySummary[]>;
  createLibraryEntry?(input: { slug: string; title: string; definition: string; aliases: string[]; entryType: LibraryDraft["entryType"] }): Promise<string>;
  /** Approved Creative Standards formatted for a prompt ("" when none). */
  references?(task: { query: string; techniques?: string[] }): Promise<string>;
  skills?(): Promise<SkillCatalog>;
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
    async listLibraryEntries() {
      return (await readCatalogue(ctx.db)).filter((entry) => entry.kind === "library" && !entry.archived_at)
        .map((entry) => ({ id: entry.id, slug: entry.slug, title: entry.draft.title, aliases: (entry.draft as LibraryDraft).aliases ?? [] }));
    },
    async createLibraryEntry(input) {
      const entries = await readCatalogue(ctx.db);
      const existing = entries.find((entry) => entry.kind === "library" && entry.slug === input.slug);
      if (existing) return existing.id;
      const draft: LibraryDraft = { title: input.title, description: "", entryType: input.entryType, definition: input.definition,
        aliases: input.aliases, libraryProduction: null, related: [] };
      return (await saveCatalogueEntry(ctx.db, { kind: "library", slug: input.slug, parent_id: null, position: 0, draft }, undefined, entries)).id;
    },
    references: (task) => referencesForPrompt(ctx.db, task),
    skills: () => loadSkillCatalog(ctx.db),
  };
}

export type PipelineDeps = { gateway: ModelGateway; ctx: ToolContext; preferredModel?: string | null; sceneConcurrency?: number; services?: PipelineServices;
  /** Administrator guidance sent to the running job. */
  guidance?: () => string[] };

const SYSTEM = "You are part of Wisnip's studio, a programmable creative production environment rendered in real time in the browser. " +
  "It makes original work of every kind: learning films and Flows, self-paced interactive explorations, single-frame artwork, cinematic animation, " +
  "original anime and character work, hybrids and reusable resources — never slide decks or template diagrams. " +
  "Follow the requirements contract exactly: mandatory requirements are binding; decisions left to you deserve real artistic judgment. Be precise, concrete and original.";

/** Which skill stage tags a pipeline stage uses. */
const SKILL_STAGE: Partial<Record<Stage, string>> = { requirements: "requirements", research: "research", verify: "verify", objectives: "objectives",
  concepts: "creative", storyboard: "storyboard", direction: "direction", discover_resources: "resources", generate_resources: "program",
  program_scenes: "program", narration: "narration", score: "score", library: "library", evaluate: "evaluate", correct: "correct", finalize: "flow" };

export function buildProductionGraph(deps: PipelineDeps, checkpointer: BaseCheckpointSaver) {
  const { gateway, ctx } = deps;
  const signal = ctx.signal;
  const services = deps.services ?? supabasePipelineServices(ctx);
  const startedAt = Date.now();
  const timings: Record<string, number> = {};

  const stage = async <T>(name: Stage, work: () => Promise<T>, detail?: (value: T) => string): Promise<T> => {
    ctx.emit({ type: "stage", stage: name, state: "start" });
    ctx.emit({ type: "progress", completed: STAGES.indexOf(name), total: STAGES.length, label: name.replace(/_/g, " ") });
    const begun = Date.now();
    try {
      const value = await work();
      timings[name] = (timings[name] ?? 0) + Date.now() - begun;
      ctx.emit({ type: "stage", stage: name, state: "done", detail: [detail?.(value), `${((Date.now() - begun) / 1000).toFixed(0)} s`].filter(Boolean).join(" · ") });
      return value;
    } catch (error) {
      ctx.emit({ type: "stage", stage: name, state: "failed", detail: error instanceof Error ? error.message.slice(0, 300) : String(error) });
      throw error;
    }
  };
  const skip = (name: Stage, detail: string) => ctx.emit({ type: "stage", stage: name, state: "skipped", detail });

  // --- Skills: pinned on first use so resumed stages use identical instructions ----------------
  let pinned: SkillCatalog | null = null;
  async function skillsFor(name: Stage, text: string, limit = 3): Promise<string> {
    if (!pinned) {
      const stored = await ctx.store.getArtifact<PinnedSkill[]>(ctx.jobId, "skills", "pinned");
      if (stored) pinned = SkillCatalog.of(restorePinned(stored));
      else {
        const catalog = await (services.skills?.() ?? Promise.resolve(new SkillCatalog())).catch(() => new SkillCatalog());
        const enabled: ResolvedSkill[] = catalog.enabled();
        await ctx.store.putArtifact(ctx.jobId, "skills", "pinned", pinSkills(enabled));
        pinned = SkillCatalog.of(enabled);
      }
    }
    const chosen = pinned.select({ stage: SKILL_STAGE[name], text, limit });
    if (!chosen.length) return "";
    void recordSkillUsage(ctx.db, ctx.jobId, chosen, "pipeline." + name);
    const inline = name === "program_scenes" || name === "correct" || name === "generate_resources";
    return "\n\nSkills (versioned studio expertise; follow them):\n" + chosen.map((skill) => renderSkill(skill,
      { inlineReferences: inline ? Object.keys(skill.document.files).filter((f) => f.startsWith("references/")).slice(0, 2) : [] })).join("\n\n");
  }

  const guidance = () => {
    const notes = deps.guidance?.() ?? [];
    return notes.length ? "\n\nAdministrator guidance received during the job (overrides earlier choices where they conflict):\n" + notes.map((n) => "- " + n).join("\n") : "";
  };
  const contract = (s: PipelineState) => s.requirements ? "\n\nRequirements contract:\n" + describeRequirements(s.requirements) : "";

  const ask = async <T>(purpose: Stage, schema: z.ZodType<T>, name: string, prompt: string, s: PipelineState | null,
    role: "reasoning" | "planning" | "writing" | "evaluation" = "reasoning") => {
    const skills = await skillsFor(purpose, prompt);
    return gateway.structured({ purpose: "pipeline." + purpose, name, schema, signal, preferred: deps.preferredModel, maxTokens: 32_768, complexity: "demanding", stream: true,
      continuation: true, requirements: { role },
      messages: [{ role: "system", content: SYSTEM + skills }, { role: "user", content: prompt + (s ? contract(s) : "") + guidance() }] }).then((r) => r.value);
  };
  const brief = (s: PipelineState) => s.brief!;
  const req = (s: PipelineState) => s.requirements!;
  const interactive = (s: PipelineState) => req(s).productionMode === "interactive";
  /** Flow Summaries without an explicit orientation are authored once on the responsive Flow canvas. */
  const flowCanvas = (s: PipelineState) =>
    (brief(s).flowRole ?? (req(s).contentType === "flow" ? "summary" : null)) === "summary" &&
    !explicitFromBrief(brief(s)).orientation && req(s).productionMode !== "interactive";
  const verifiedFacts = (s: PipelineState) => s.research!.facts.map((f) => `- ${f.claim}: ${f.detail}`).join("\n");
  const fatal = (error: unknown) => signal.aborted || (error instanceof Error && ["CredentialsUnavailable", "BudgetExceeded"].includes(error.name));

  async function requirements(s: PipelineState) {
    const explicit = explicitFromBrief(brief(s));
    const value = await stage("requirements", async () => {
      const derived = await ask("requirements", requirementsSchema, "requirements",
        `Derive the requirements contract for this request. Read it literally: what kind of content, whether it is a film (timeline), ` +
        `self-paced interactive, or hybrid, whether narration, music and subtitles are wanted, length, orientation, language, audience, ` +
        `deliverables, exclusions, and explicit statements that must hold. Do not add audio, a timeline or a film structure the request does not imply.\n\n` +
        `Request: ${brief(s).request}\n` + (brief(s).audience ? `Audience: ${brief(s).audience}\n` : "") +
        (Object.keys(explicit).length ? `Explicit settings (binding): ${JSON.stringify(explicit)}` : ""), null, "planning")
        .catch((error: unknown) => {
          if (fatal(error)) throw error;
          ctx.emit({ type: "error", message: "Requirements derived from explicit settings only: " + String(error instanceof Error ? error.message : error).slice(0, 200), retryable: true });
          return null;
        });
      return derived ? resolveRequirements({ ...derived, audience: brief(s).audience ?? derived.audience }, explicit)
        : defaultRequirements(brief(s).request, explicit, brief(s).audience);
    }, (v) => `${v.productionMode}${v.narration ? ", narrated" : ""}${v.music ? ", music" : ""}${v.contentType === "flow" ? ", Flow" : ""}`);
    await ctx.store.putArtifact(ctx.jobId, "requirements", "contract", { requirements: value, explicit });
    return { requirements: value };
  }

  const noResearch = { topic: "", facts: [], misconceptions: [], safety: [], terms: [] } satisfies Research;
  const educational = (s: PipelineState) => req(s).purpose === "educational";
  const still = (s: PipelineState) => req(s).exactFrames === 1;

  async function research(s: PipelineState) {
    if (!req(s).factual && !req(s).libraryEntries) {
      skip("research", `Not needed: ${req(s).purpose} work without factual claims.`);
      return { research: noResearch };
    }
    const value = await stage("research", () => ask("research", researchSchema, "research",
      `Research the subject of this request. List the key scientific facts a learner must see, common misconceptions, ` +
      `safety notes, and up to 8 key terms with one-sentence definitions (candidates for Library entries). Mark confidence honestly.\n\n` +
      `Request: ${brief(s).request}\nAudience: ${req(s).audience}`, s), (v) => `${v.facts.length} facts, ${v.terms.length} terms`);
    await ctx.store.putArtifact(ctx.jobId, "research", "facts", value);
    return { research: value };
  }

  async function verify(s: PipelineState) {
    const research = s.research!;
    if (!research.facts.length || !req(s).factual) { skip("verify", "No factual claims to check."); return { research }; }
    const result = await stage("verify", () => ask("verify", verificationSchema, "verification",
      `Independently fact-check each claim. Mark each "correct", "corrected" (give the correction) or "remove" if wrong or unverifiable.\n\n` +
      research.facts.map((f, i) => `${i}. ${f.claim} — ${f.detail}`).join("\n"), null, "evaluation"),
      (v) => `${v.verdicts.filter((x) => x.verdict !== "correct").length} correction(s)`);
    const facts = research.facts.flatMap((fact, index) => {
      const verdict = result.verdicts.find((v) => v.index === index);
      if (verdict?.verdict === "remove") return [];
      if (verdict?.verdict === "corrected" && verdict.correction) return [{ ...fact, detail: verdict.correction }];
      return [fact];
    });
    if (facts.length < 2) throw new Error("Verification removed too many facts to make an accurate production. Refine the request.");
    const verified = { ...research, facts };
    await ctx.store.putArtifact(ctx.jobId, "research", "verified", { ...verified, verification: result });
    return { research: verified };
  }

  async function objectives(s: PipelineState) {
    const value = await stage("objectives", () => ask("objectives", objectivesSchema, "objectives", educational(s)
      ? `Write a short, evocative title, a one-paragraph summary and 2–8 measurable learning objectives for ${req(s).audience}.\n\n` +
        `Request: ${brief(s).request}\nVerified facts:\n${verifiedFacts(s) || "(none)"}`
      : `Write a short, evocative title, a one-paragraph creative brief and 2–5 artistic intentions (field "objectives"): what the viewer should feel, ` +
        `notice and remember, stated concretely (mood, focal point, light, motion). This is ${req(s).purpose} work, not a lesson.\n\nRequest: ${brief(s).request}`,
      s, "planning"), (v) => v.title);
    await ctx.store.putArtifact(ctx.jobId, "objectives", "current", value);
    return { objectives: value };
  }

  async function concepts(s: PipelineState) {
    const value = await stage("concepts", () => ask("concepts", conceptsSchema, "concepts",
      `Propose 2–3 genuinely different creative concepts for "${s.objectives!.title}" (different visual worlds, compositions, techniques or structures, ` +
      `not variations of one idea), then choose the strongest for ${educational(s) ? "the learner" : "the audience"} and the requirements, and explain why. ` +
      `For each, name the rendering approach that best serves it (2D, 2.5D layered, SVG, canvas, shader, procedural 3D or a combination); more effects or code is not better art.\n\n` +
      `${educational(s) ? "Objectives" : "Artistic intentions"}:\n${s.objectives!.objectives.map((o) => "- " + o).join("\n")}` +
      (verifiedFacts(s) ? `\nVerified facts:\n${verifiedFacts(s)}` : ""), s, "planning")
      .catch((error: unknown) => {
        // Concepts improve originality but are not essential: continue from the objectives if they fail.
        if (fatal(error)) throw error;
        return null;
      }), (v) => v ? v.concepts[Math.min(v.chosen, v.concepts.length - 1)].name : "skipped (model output unusable)");
    if (value) await ctx.store.putArtifact(ctx.jobId, "plan", "concepts", value);
    return { concept: value ? value.concepts[Math.min(value.chosen, value.concepts.length - 1)] : null };
  }

  async function storyboard(s: PipelineState) {
    const r = req(s);
    const language = r.language === "hi" ? "Hindi (Devanagari script)" : "English";
    const shape = r.exactFrames === 1
      ? `Design ONE single still image (exactly one frame, one scene; "seconds" = 1). Describe the finished picture precisely: composition and focal point, ` +
        `foreground/midground/background, light sources and their direction, atmosphere, palette and the technique. Nothing animates.`
      : r.productionMode === "interactive"
      ? `Design a self-paced interactive production (usually ONE scene; at most 3 sections). For each scene describe the layout, the controls, ` +
        `what the learner manipulates, what changes, and what they should discover (field "interaction"). "seconds" is nominal (use 10). ` +
        `Leave narration empty${r.narration ? " unless short spoken guidance is required" : ""}.`
      : r.productionMode === "hybrid"
        ? `Design a hybrid production of about ${r.targetSeconds ?? 90} seconds: timed cinematic scenes plus at least one scene the learner explores (describe its "interaction").`
        : `Design a cinematic storyboard of about ${r.targetSeconds ?? 90} seconds. Every scene must be visually specific and filmic: camera moves, ` +
          `scale changes, macro-to-micro transitions, light, particles, procedural environments, characters or shaders. Avoid static diagrams and bullet points.`;
    const narration = r.narration ? `Narration is natural, conversational ${language}: short sentences, concrete words, about 2.3 words per second of scene, ` +
      `written to be heard (no parentheses, lists or symbols read aloud).` : "There is NO narration: leave every narration field empty and tell the story visually.";
    const value = await stage("storyboard", () => ask("storyboard", storyboardSchema, "storyboard",
      `${shape}\nChoose a real-time technique per scene (three = Three.js 3D, shader = GLSL, canvas = 2D canvas, svg = vector animation, dom = HTML/CSS UI, hybrid = mix).\n` +
      `${narration}\n\nConcept: ${s.concept ? `${s.concept.name} — ${s.concept.idea}\nVisual world: ${s.concept.visualWorld}\nStructure: ${s.concept.structure}` : "(none)"}\n` +
      `${educational(s) ? "Objectives" : "Artistic intentions"}:\n${s.objectives!.objectives.map((o) => "- " + o).join("\n")}\n` +
      (verifiedFacts(s) ? `Verified facts:\n${verifiedFacts(s)}\nMisconceptions to address: ${s.research!.misconceptions.join("; ") || "none"}` : ""),
      s, "planning"), (v) => `${v.scenes.length} scene(s)`);
    if (!r.narration) for (const scene of value.scenes) scene.narration = "";
    if (r.exactFrames === 1) { value.scenes = value.scenes.slice(0, 1); value.scenes[0].seconds = 1; value.scenes[0].narration = ""; }
    await ctx.store.putArtifact(ctx.jobId, "storyboard", "current", value);
    ctx.emit({ type: "plan", steps: value.scenes.map((scene) => ({ title: scene.name, detail: scene.purpose })) });
    return { storyboard: value };
  }

  async function direction(s: PipelineState) {
    const scenes = s.storyboard!.scenes;
    const value = await stage("direction", () => ask("direction", directionSchema, "art_direction",
      `Define a coherent art direction: palette (hex), typography, motion language, lighting, continuity rules that keep scenes feeling like one work, ` +
      `and a music direction with one intensity value (0–1) per scene (${scenes.length} scenes; it is ignored when the contract excludes music).\n\n` +
      (s.concept ? `Concept: ${s.concept.name} — ${s.concept.visualWorld}\n` : "") +
      scenes.map((scene, i) => `${i}. ${scene.name} [${scene.technique}] ${scene.visual}`).join("\n"), s, "planning"),
      (v) => v.palette.join(" "));
    value.music.intensity = scenes.map((_, i) => value.music.intensity[i] ?? 0.5);
    await ctx.store.putArtifact(ctx.jobId, "direction", "current", value);
    return { direction: value };
  }

  async function discoverResources(s: PipelineState) {
    return stage("discover_resources", async () => {
      const rows = (await services.listCodeResources()).slice(0, 120);
      if (!rows.length) return { resources: [] as Attached[], pendingCreate: [] };
      const choice = await ask("discover_resources", resourceChoiceSchema, "resource_choice",
        `Choose existing library resources worth reusing (only when they clearly fit), and at most two new reusable ` +
        `resources worth creating (e.g. a character rig or environment used across several scenes). Prefer reuse.\n\n` +
        `Storyboard:\n${s.storyboard!.scenes.map((x, i) => `${i}. ${x.name}: ${x.visual}`).join("\n")}\n\nLibrary:\n` +
        rows.map((row) => `${row.id} | ${row.kind} | ${row.name}`).join("\n"), s, "planning");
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
    if (!requests.length) { skip("generate_resources", "Nothing to create; existing resources reused."); return {}; }
    return stage("generate_resources", async () => {
      const created: Attached[] = [];
      for (const request of requests.slice(0, 2)) {
        signal.throwIfAborted();
        const source = await writeCode("generate_resources", `Write a reusable ${request.kind} module named "${request.name}".\n` +
          `Purpose: ${request.purpose}\nArt direction: ${JSON.stringify(s.direction)}\n` +
          `Export named factory functions (e.g. \`export function create(THREE, options)\` returning a THREE.Object3D with an ` +
          `\`update(time)\` method) and a default export with the same API. Deterministic: motion is a pure function of time. ` +
          `Imports allowed: three only.`, [], "timeline");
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

  /**
   * Asks the coding model for one module and repairs it against the sandbox checks. Output is
   * streamed and continued when it is cut off, so large modules are not limited by one response.
   */
  async function writeCode(purpose: Stage, prompt: string, aliases: string[], mode: Requirements["productionMode"],
    previous?: { source: string; problems: string[] }): Promise<string | null> {
    const skills = await skillsFor(purpose, prompt + " " + mode, 4);
    const messages: ChatMessage[] = [
      { role: "system", content: SYSTEM + "\n\n" + SCENE_CODE_CONTRACT + skills + "\nReply with one ```jsx code block and nothing else." },
      { role: "user", content: prompt + guidance() + (previous ? `\n\nRevise this code to fix the problems below. Keep what works.\nProblems:\n- ${previous.problems.join("\n- ")}\n\n\`\`\`jsx\n${previous.source}\n\`\`\`` : "") },
    ];
    for (let round = 0; round < 3; round++) {
      const result = await gateway.complete({ purpose: "pipeline.code", requirements: { role: "coding" }, preferred: deps.preferredModel,
      messages, maxTokens: 65_536, complexity: "demanding", temperature: 0.4, signal, stream: true, continuation: true });
      const source = extractCode(result.content);
      const base = source ? checkSceneCode({ language: "jsx", source }, aliases) : { ok: false as const, errors: ["No code block was returned."] };
      const lint = source && base.ok ? lintSceneRuntime(source, mode) : [];
      const check = base.ok && lint.length ? { ok: false as const, errors: lint } : base;
      if (check.ok) return source;
      messages.push({ role: "assistant", content: result.content },
        { role: "user", content: "The code failed validation:\n- " + check.errors.join("\n- ") + "\nReturn the complete corrected module." });
    }
    return null;
  }

  const sceneMode = (s: PipelineState, index: number): Requirements["productionMode"] =>
    interactive(s) || (req(s).productionMode === "hybrid" && s.storyboard!.scenes[index].interaction.trim()) ? "interactive" : "timeline";

  const scenePrompt = async (s: PipelineState, index: number) => {
    const scene = s.storyboard!.scenes[index];
    const r = req(s);
    const story = s.storyboard!.scenes.map((x, i) => `${i === index ? "→" : " "} ${i}. ${x.name}`).join("\n");
    const portrait = r.orientation === "portrait";
    const responsiveFlow = flowCanvas(s);
    const references = await (services.references?.({ query: `${scene.technique} ${scene.visual}`.slice(0, 300), techniques: [scene.technique] }) ?? Promise.resolve(""))
      .catch(() => "");
    const timing = still(s)
      ? `This is a SINGLE STILL IMAGE: the production has exactly one frame (frame 0). Compose a complete, finished picture that is fully drawn on the ` +
        `first render — no animation, no reliance on time advancing, no fade-in from black. Light it deliberately (key, fill, rim or emissive sources; ` +
        `exposure set so nothing important is crushed to black), frame the subject with the camera, and keep the focal element clearly visible.`
      : sceneMode(s, index) === "interactive"
      ? `This scene is SELF-PACED and interactive: it does not play over time. Build it with React state and real controls; the learner drives every change. ` +
        `Layout is fit-width (a column that grows vertically; responsive from 360 px). Use edition theme variables (--wp-text, --wp-surface, --wp-primary…) with fallbacks. ` +
        `Interaction: ${scene.interaction || r.interaction || "design the controls that best reveal the idea"}.`
      : `Duration: ${scene.seconds.toFixed(1)} s — use props.time and props.durationInFrames/props.fps to choreograph the whole scene, with ` +
        `an establishing beat, development and a resolved ending.` + (r.subtitles && r.narration ? " Never place important content in the bottom 18% where subtitles appear." : "");
    const canvas = responsiveFlow
      ? `a RESPONSIVE Flow Summary: reference canvas ${flowReferenceCanvas.width}×${flowReferenceCanvas.height}, stage aspect ${flowAspectRange.minAspect}–${flowAspectRange.maxAspect}. ` +
        flowAuthoringRules
      : `${portrait ? "1080×1920 portrait" : "1920×1080 landscape"}; the component receives width/height and must fill them`;
    return `Program scene ${index + 1} of "${s.objectives!.title}" (${canvas}).\n\nScene: ${scene.name}\nPurpose: ${scene.purpose}\n` +
      `Technique: ${scene.technique}\nVisual direction: ${scene.visual}\nOn-screen text: ${scene.onScreenText.join(" | ") || "none"}\n${timing}\n\n` +
      `Art direction: ${JSON.stringify({ ...s.direction, music: undefined })}\n` +
      (s.concept ? `Concept: ${s.concept.name} — ${s.concept.visualWorld}\n` : "") +
      (verifiedFacts(s) ? `Accurate facts to depict:\n${verifiedFacts(s)}\n\n` : "") + `Outline:\n${story}\n` +
      (s.library.length ? `\nLibrary entries (wrap the term in an element with data-library-id to link it): ${s.library.map((l) => `${l.term} = ${l.entryId}`).join(", ")}\n` : "") +
      (s.resources.length ? `\nAvailable resource modules (import by alias):\n${s.resources.map((a) => `- "${a.alias}" (${a.kind} ${a.name}): ${a.usage}\n  API: ${a.api}`).join("\n")}` : "") +
      `\nText must be legible (min 3% of height) and inside safe margins.` + contract(s) +
      (references ? `\n\nCreative Standards (human-approved references; learn from them, do not copy):\n${references}` : "");
  };

  async function mapLimit<T>(items: number[], work: (index: number) => Promise<T>): Promise<T[]> {
    const results: T[] = new Array(items.length);
    let next = 0;
    const workers = Array.from({ length: Math.min(deps.sceneConcurrency ?? 3, items.length) }, async () => {
      while (next < items.length) { const i = next++; results[i] = await work(items[i]); }
    });
    await Promise.all(workers);
    return results;
  }

  async function programScenes(s: PipelineState) {
    const scenes = s.storyboard!.scenes;
    const aliases = s.resources.map((r) => r.alias);
    let done = 0;
    const code = await stage("program_scenes", () => mapLimit(scenes.map((_, i) => i), async (index) => {
      const cached = await ctx.store.getArtifact<SceneCode>(ctx.jobId, "production-draft", `scene:${index}`);
      if (cached) return cached;
      const source = await writeCode("program_scenes", await scenePrompt(s, index), aliases, sceneMode(s, index));
      const result: SceneCode = source ? { source, issues: [] } : { source: fallbackScene(scenes[index].name, s.direction!), issues: ["Generated code failed validation; a placeholder was used."] };
      await ctx.store.putArtifact(ctx.jobId, "production-draft", `scene:${index}`, result);
      ctx.emit({ type: "progress", completed: ++done, total: scenes.length, label: `Programmed ${scenes[index].name}` });
      return result;
    }), (v) => `${v.filter((c) => !c.issues.length).length}/${v.length} scenes valid`);
    return { code };
  }

  const leadFor = (index: number) => index === 0 ? TIMING.openingSeconds : TIMING.leadSeconds;

  async function narration(s: PipelineState) {
    if (!req(s).narration) { skip("narration", "The requirements exclude narration."); return { narration: s.storyboard!.scenes.map(() => ({ text: "", cues: [] })) }; }
    const fps = 30;
    const value = await stage("narration", async () => s.storyboard!.scenes.map((scene, index) => {
      const text = scene.narration.replace(/\s+/g, " ").trim();
      const frames = sceneFrames(scene.seconds, text, fps, leadFor(index));
      return { text, cues: text && req(s).subtitles ? subtitleCues(text, frames, fps, leadFor(index)) : [] };
    }), (v) => `${v.filter((x) => x.text).length} narrated scene(s), ${v.reduce((n, x) => n + x.cues.length, 0)} cues; timing ESTIMATED from word count (audio not prepared)`);
    await ctx.store.putArtifact(ctx.jobId, "narration", "current", value);
    return { narration: value };
  }

  async function score(s: PipelineState) {
    if (!req(s).music || interactive(s)) { skip("score", "The requirements exclude music."); return { scores: [] }; }
    const fps = 30;
    const value = await stage("score", async () => s.storyboard!.scenes.map((scene, index) =>
      composeScene(s.direction!.music as MusicDirection, index, sceneFrames(scene.seconds, s.narration[index]?.text ?? "", fps, leadFor(index)) / fps)),
    (v) => `${v.reduce((n, x) => n + x.notes.length, 0)} notes`);
    await ctx.store.putArtifact(ctx.jobId, "score", "current", { direction: s.direction!.music, scenes: value.map((v) => v.notes.length) });
    return { scores: value };
  }

  /** Reuses existing Library entries for key terms and creates missing ones as unpublished drafts. */
  async function library(s: PipelineState) {
    const terms = s.research!.terms ?? [];
    if (!req(s).libraryEntries || !terms.length || !services.listLibraryEntries || !services.createLibraryEntry || !ctx.capabilities.has("ai.agent")) {
      skip("library", !req(s).libraryEntries ? "Library entries not requested." : "No key terms or Library access."); return {};
    }
    return stage("library", async () => {
      const existing = await services.listLibraryEntries!();
      const norm = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
      const links: LibraryLink[] = [];
      for (const { term, definition } of terms.slice(0, 8)) {
        const match = existing.find((entry) => norm(entry.title) === norm(term) || entry.aliases.some((alias) => norm(alias) === norm(term)) || entry.slug === slugify(term));
        if (match) { links.push({ term, entryId: match.id, created: false }); continue; }
        const id = await services.createLibraryEntry!({ slug: slugify(term), title: term.slice(0, 180), definition, aliases: [], entryType: "term" });
        await ctx.store.audit({ action: "ai.pipeline.create_library_entry", targetType: "catalogue_entry", targetId: id,
          summary: `Library draft "${term}"`, changes: { term }, jobId: ctx.jobId });
        links.push({ term, entryId: id, created: true });
      }
      await ctx.store.putArtifact(ctx.jobId, "library", "links", links);
      return { library: links };
    }, (v) => `${v.library.filter((l) => !l.created).length} reused, ${v.library.filter((l) => l.created).length} created`);
  }

  function compose(s: PipelineState, base?: Production): Production {
    const r = req(s);
    const portrait = r.orientation === "portrait";
    const canvas = flowCanvas(s) ? flowReferenceCanvas : portrait ? { width: 1080, height: 1920 } : { width: 1920, height: 1080 };
    const production = base ? structuredClone(base) : createProduction(s.objectives!.title, {
      ...canvas, fps: 30, mode: r.productionMode });
    if (!base && flowCanvas(s)) production.settings.responsive = { ...flowAspectRange };
    production.settings.mode = r.productionMode;
    const fps = production.settings.fps;
    production.title = s.objectives!.title;
    production.description = s.storyboard!.description || s.objectives!.summary;
    production.resources = [
      ...production.resources.filter((ref) => !s.resources.some((a) => a.alias === ref.id)),
      ...s.resources.map((a) => ({ id: a.alias, resourceId: a.resourceId, revisionId: a.revisionId, parameters: {} })),
    ];
    const language = r.language;
    production.scenes = s.storyboard!.scenes.map((spec, index) => {
      const existing = base?.scenes.find((scene) => scene.id === s.sceneIds[index]);
      const narration = r.narration ? s.narration[index] : undefined;
      const frames = r.exactFrames && s.storyboard!.scenes.length === 1 ? r.exactFrames
        : sceneMode(s, index) === "interactive" && !narration?.text ? Math.round(Math.max(1, spec.seconds) * fps)
        : sceneFrames(spec.seconds, narration?.text ?? "", fps, leadFor(index));
      const scene = existing ? structuredClone(existing) : createScene(spec.name, frames);
      scene.name = spec.name;
      scene.durationInFrames = frames;
      scene.code = { language: "jsx", source: s.code[index].source };
      scene.properties = { ...scene.properties, purpose: spec.purpose, technique: spec.technique, ...(spec.interaction ? { interaction: spec.interaction } : {}) };
      // Only the audio the requirements ask for; other administrator-added clips are kept.
      const keep = scene.audio.filter((clip) => clip.category !== "narration" && clip.category !== "score");
      const previousNarration = scene.audio.find((clip) => clip.category === "narration");
      const audio = [...keep];
      if (narration?.text) {
        const unchanged = previousNarration?.source.type === "narration" && previousNarration.source.text === narration.text;
        const start = Math.round(leadFor(index) * fps);
        const clip = unchanged ? previousNarration! : createAudio({ type: "narration", text: narration.text, language, voice: DEFAULT_VOICES[language] },
          "Narration", "narration", Math.max(1, frames - start));
        clip.startFrame = start;
        clip.durationInFrames = Math.max(1, frames - start);
        audio.push(clip);
      }
      const music = r.music ? s.scores[index] : undefined;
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
      const cues = narration?.cues ?? [];
      scene.subtitles = cues.length && r.subtitles ? [...scene.subtitles.filter((t) => t.language !== language), {
        id: track?.id ?? createId(), language, label: track?.label ?? language.toUpperCase(), style: track?.style ?? {},
        cues: cues.map((cue) => ({ id: createId(), ...cue, ...linkTerms(cue.text, s.library) })) }] : scene.subtitles.filter((t) => t.language !== language);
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
        summary: `Created draft "${parsed.production.title}"`, changes: { scenes: parsed.production.scenes.length, mode: parsed.production.settings.mode }, jobId: ctx.jobId });
      ctx.emit({ type: "artifact", kind: "production", name: parsed.production.title, summary: `Draft v${saved.version}` });
      await ctx.store.putArtifact(ctx.jobId, "production-draft", "current", { id: parsed.production.id, version: saved.version }, s.iteration);
      return { productionId: parsed.production.id, sceneIds: parsed.production.scenes.map((scene) => scene.id), version: saved.version };
    }, (v) => `draft v${v.version}`);
  }

  async function render(s: PipelineState) {
    if (!ctx.render) {
      skip("render", "No render worker configured.");
      return { render: { frames: [], errors: [], skipped: "No render worker is configured (WISNIP_EXPORT_CHROMIUM)." } };
    }
    return stage("render", async () => {
      // Several frames per scene for films; desktop, mobile and an interaction state for self-paced work.
      const timeline = !interactive(s);
      const results = timeline
        ? [await ctx.render!({ productionId: s.productionId!, width: 640, signal, plan: "scenes", perScene: 2, analyze: true, maxFrames: 16, format: "jpeg" })]
        : [await ctx.render!({ productionId: s.productionId!, width: 900, viewport: "desktop", signal, frames: [0], analyze: true, format: "jpeg" }),
           await ctx.render!({ productionId: s.productionId!, width: 390, viewport: "mobile", signal, frames: [0], analyze: true, format: "jpeg" }),
           await ctx.render!({ productionId: s.productionId!, width: 900, viewport: "desktop", signal, frames: [0], analyze: true, format: "jpeg",
             actions: [{ type: "click", selector: "button, [role=button], input[type=range]" }, { type: "wait", ms: 300 }] }).catch(() => null)];
      const ok = results.filter((r): r is NonNullable<typeof r> => !!r);
      const frames: RenderedFrame[] = ok.flatMap((r) => r.frames);
      const errors = [...new Set(ok.flatMap((r) => r.errors))];
      const flagged = frames.filter((f) => (f.stats && f.stats.verdict !== "ok") || f.diagnosis?.level === "shader-failed").map((f) => ({ scene: f.scene?.index ?? null,
        verdict: f.stats?.verdict ?? "unknown", frame: f.frame, level: f.diagnosis?.level, diagnosis: f.diagnosis?.summary, checks: f.diagnosis?.checks }));
      // An interaction that changes nothing on screen is a defect for interactive work.
      const interactionVerified = timeline || ok.length < 3 ? null : !samePicture(ok[0].frames[0]?.dataUrl, ok[2].frames[0]?.dataUrl);
      ctx.emit({ type: "frames", images: frames.map((f) => ({ frame: f.frame, dataUrl: f.dataUrl })) });
      await ctx.store.putArtifact(ctx.jobId, "frames", "current", { frames, errors, metrics: ok.map((r) => r.metrics) }, s.iteration);
      return { render: { frames: frames.map((f) => f.frame), errors, metrics: ok.map((r) => r.metrics), flagged, interactionVerified } };
    }, (v) => v.render.errors.length ? `${v.render.errors.length} error(s)` : `${v.render.frames.length} frames${v.render.flagged?.length ? `, ${v.render.flagged.length} flagged` : ""}`);
  }

  async function evaluate(s: PipelineState) {
    return stage("evaluate", async () => {
      const frames = (await ctx.store.getArtifact<{ frames: RenderedFrame[] }>(ctx.jobId, "frames", "current"))?.frames ?? [];
      const working = await services.loadProduction(s.productionId!);
      const violations = working ? checkRequirements(req(s), working.production).filter((c) => c.status === "violated").map((c) => `${c.requirement}: ${c.detail}`) : [];
      // Anonymized: the reviewer is not told who or what made the work, only what it must achieve.
      const text = `Review this ${req(s).purpose} production draft against the requirements${verifiedFacts(s) ? " and the verified facts" : ""}. ` +
        `Judge what is actually visible in the frames, not what the descriptions intend.\n${ANCHORS}\n\n` +
        `Title: ${s.objectives!.title}\n${educational(s) ? "Objectives" : "Artistic intentions"}:\n${s.objectives!.objectives.map((o) => "- " + o).join("\n")}\n` +
        (verifiedFacts(s) ? `Facts:\n${verifiedFacts(s)}\n` : "") +
        `Art direction: ${JSON.stringify({ ...s.direction, music: undefined })}\nScenes:\n${s.storyboard!.scenes.map((x, i) => `${i}. ${x.name}: ${x.visual}` +
          (x.interaction ? ` [interaction: ${x.interaction}]` : "") + (s.narration[i]?.text ? ` [narration: ${s.narration[i].text}]` : "")).join("\n")}\n` +
        `Runtime errors: ${s.render?.errors.join(" | ") || "none"}${s.render?.skipped ? `\nNo frames: ${s.render.skipped}` : ""}\n` +
        (s.render?.flagged?.length ? `Objective image checks flagged: ${s.render.flagged.map((f) => `frame ${f.frame} ${f.verdict}`).join(", ")}\n` : "") +
        (frames.length ? `${frames.length} frame(s) follow, labelled by scene and time.` : "No images are available: return null for artistic and experiential.") +
        contract(s);
      const content: ContentPart[] = [{ type: "text", text }];
      for (const frame of frames.slice(0, 16)) content.push({ type: "text", text: frame.scene ? `Scene ${frame.scene.index} "${frame.scene.name}", frame ${frame.scene.frame}:` : `Frame ${frame.frame}:` },
        { type: "image", url: frame.dataUrl, detail: "low" });
      const skills = await skillsFor("evaluate", text, 2);
      let failure: string | undefined;
      const judged = await gateway.structured({ purpose: "pipeline.evaluate", name: "evaluation", schema: evaluationSchema, signal, stream: true,
        requirements: { vision: frames.length > 0, role: frames.length ? "vision" : "evaluation" }, maxTokens: 32_768, complexity: "demanding",
        messages: [{ role: "system", content: "You are an exacting, independent reviewer of visual media (art direction, cinematography, animation, accuracy and usability). Judge only the evidence." + skills }, { role: "user", content }] })
        .then((r) => r.value as ModelEvaluation, (error: unknown) => {
          // A failed review must not discard a finished draft: record it and rely on objective evidence.
          if (fatal(error)) throw error;
          failure = (error instanceof Error ? error.message : String(error)).slice(0, 300);
          ctx.emit({ type: "error", message: "Evaluation unavailable: " + failure, retryable: true });
          return null;
        });
      const value = finalizeEvaluation(judged, { frames: frames.length, renderSkipped: s.render?.skipped ?? null, runtimeErrors: s.render?.errors ?? [],
        flaggedFrames: s.render?.flagged ?? [], codeIssues: s.code.flatMap((c, scene) => c.issues.map((issue) => ({ scene, issue }))),
        requirementViolations: violations, interactionVerified: s.render?.interactionVerified ?? null }, failure);
      await ctx.store.putArtifact(ctx.jobId, "evaluation", "current", value, s.iteration);
      // Regression protection: remember the best verified state of the scene code.
      const best = !s.best || compareEvaluations(value, s.best.evaluation) > 0 ? { iteration: s.iteration, evaluation: value, code: s.code } : s.best;
      return { evaluation: value, best };
    }, (v) => formatEvaluation(v.evaluation));
  }

  const failing = (s: PipelineState) => {
    const flagged = (s.evaluation?.scenes ?? []).filter((scene) => !scene.acceptable && scene.index < (s.storyboard?.scenes.length ?? 0))
      .map((scene) => ({ ...scene, problems: [...scene.problems] }));
    // Runtime errors are concrete evidence even when the reviewer missed them: attribute them to the scenes they name.
    for (const error of s.render?.errors ?? []) {
      const missing = /\b([A-Za-z_$][\w$]*) is not defined/.exec(error)?.[1];
      const suspects = s.code.map((code, index) => ({ code, index }))
        .filter(({ code }) => missing ? new RegExp("\\b" + missing.replace(/\$/g, "\\$") + "\\b").test(code.source) : false);
      for (const { index } of suspects) {
        const existing = flagged.find((scene) => scene.index === index);
        if (existing) { if (!existing.problems.includes(error)) existing.problems.push(error.split("\n")[0]); }
        else flagged.push({ index, acceptable: false, problems: [error.split("\n")[0] + " — declare it, e.g. destructure it from the component props."] });
      }
    }
    // Objective frame evidence, with its diagnosis, is attributed to the scene it came from.
    for (const frame of s.render?.flagged ?? []) {
      if (frame.scene === null || frame.scene >= (s.storyboard?.scenes.length ?? 0)) continue;
      const problem = `Rendered frame ${frame.frame} is ${frame.verdict}` + (frame.diagnosis ? `: ${frame.diagnosis}` : ".") +
        (frame.checks?.length ? ` Likely causes to check: ${frame.checks.join(" | ")}` : "");
      const existing = flagged.find((scene) => scene.index === frame.scene);
      if (existing) { if (!existing.problems.some((p) => p.startsWith(`Rendered frame ${frame.frame} `))) existing.problems.unshift(problem); }
      else flagged.push({ index: frame.scene, acceptable: false, problems: [problem] });
    }
    return flagged;
  };
  /** A coarse signature of why a scene fails, to notice when a correction did not change anything. */
  const signature = (s: PipelineState, index: number) => [
    ...(s.render?.flagged ?? []).filter((f) => f.scene === index).map((f) => `${f.verdict}/${f.level ?? ""}`),
    ...(s.render?.errors ?? []).map((e) => e.split("\n")[0].replace(/\d+/g, "#").slice(0, 80)),
  ].sort().join(";");

  async function correct(s: PipelineState) {
    return stage("correct", async () => {
      const aliases = s.resources.map((r) => r.alias);
      const code = [...s.code];
      const targets = failing(s).slice(0, 4);
      const attempts = { ...s.attempts };
      const strategies: string[] = [];
      await mapLimit(targets.map((t) => t.index), async (index) => {
        const problems = [...targets.find((t) => t.index === index)!.problems, ...(s.render?.errors ?? []).slice(0, 3)];
        const sig = signature(s, index);
        const repeated = !!sig && (attempts[index] ?? []).includes(sig);
        attempts[index] = [...(attempts[index] ?? []), sig];
        let source: string | null;
        if (repeated) {
          // The same failure survived a correction: patching again is speculation. Redesign the scene.
          strategies.push(`scene ${index + 1}: redesign (same failure repeated: ${sig})`);
          source = await writeCode("correct", await scenePrompt(s, index) + `\n\nA previous implementation of this scene failed twice in the same way ` +
            `(${problems.slice(0, 3).join(" | ")}). Write a NEW implementation with a simpler, more robust approach (it may use a different technique) ` +
            `that is guaranteed to draw visible content on the first render.`, aliases, sceneMode(s, index));
        } else {
          strategies.push(`scene ${index + 1}: targeted fix`);
          source = await writeCode("correct", await scenePrompt(s, index), aliases, sceneMode(s, index), { source: code[index].source,
            problems: [...problems, "Fix the diagnosed cause with the smallest change that resolves it; keep the composition and everything that works identical."] });
        }
        if (source) code[index] = { source, issues: [] };
        await ctx.store.putArtifact(ctx.jobId, "production-draft", `scene:${index}`, code[index], s.iteration + 1);
      });
      await ctx.store.putArtifact(ctx.jobId, "plan", `correction:${s.iteration + 1}`, { strategies, attempts }).catch(() => {});
      return { code, iteration: s.iteration + 1, attempts, strategies };
    }, (v) => `iteration ${v.iteration}: ${v.strategies.join("; ")}`).then(({ code, iteration, attempts }) => ({ code, iteration, attempts }));
  }

  async function finalize(s: PipelineState) {
    return stage("finalize", async () => {
      let working = await services.loadProduction(s.productionId!);
      if (!working) throw new Error("The production draft is missing.");
      let restored = false;
      // Keep the best verified revision: a correction pass that made things worse is rolled back.
      if (s.best && s.evaluation && s.best.iteration !== s.iteration && compareEvaluations(s.best.evaluation, s.evaluation) > 0) {
        const production = compose({ ...s, code: s.best.code }, working.production);
        const saved = await services.saveProduction(production, working.version);
        working = { production, version: saved.version };
        restored = true;
      }
      const evaluation = restored ? s.best!.evaluation : s.evaluation;
      const compliance = checkRequirements(req(s), working.production);
      const saved = await services.saveProduction(working.production, working.version, { label: `AI draft: ${s.objectives!.title}`,
        kind: "ai", description: `Generated by AI job ${ctx.jobId}. ${evaluation ? formatEvaluation(evaluation) : "Not evaluated"} after ${s.iteration} correction pass(es)` +
          (restored ? `; restored iteration ${s.best!.iteration}, which evaluated better.` : ".") });
      let flowId: string | null = brief(s).flowId ?? null;
      let explorationJob: string | null = null;
      if (req(s).contentType === "flow" && !brief(s).flowRole && ctx.capabilities.has("ai.agent")) {
        const slug = slugify(s.objectives!.title) + "-" + ctx.jobId.slice(0, 6);
        flowId = await services.createFlowDraft({ slug, title: s.objectives!.title, description: s.objectives!.summary,
          subject: brief(s).subjectId ?? null, topic: brief(s).topicId ?? null });
        await ctx.store.audit({ action: "ai.pipeline.create_flow_draft", targetType: "catalogue_entry", targetId: flowId,
          summary: `Flow draft "${s.objectives!.title}"`, changes: { slug }, jobId: ctx.jobId });
        if (req(s).exploration && ctx.startJob) {
          // The Exploration is a separate interactive production made by its own job (checkpointed, resumable).
          const child = await ctx.startJob({ kind: "production", title: `Exploration: ${s.objectives!.title}`.slice(0, 120), input: {
            request: (`Interactive Exploration for the Flow "${s.objectives!.title}": a self-paced simulation where the learner manipulates the key ` +
              `variables and discovers the ideas themselves. Objectives: ${s.objectives!.objectives.join("; ")}. Original request: ${brief(s).request}`).slice(0, 7900),
            mode: "interactive", createFlow: false, language: req(s).language, orientation: req(s).orientation, libraryEntries: false,
            flowId, flowRole: "exploration", subjectId: brief(s).subjectId ?? null, topicId: brief(s).topicId ?? null } });
          explorationJob = child.id;
        }
      }
      const role = brief(s).flowRole ?? (req(s).contentType === "flow" ? "summary" : null);
      const flowLink: { role: string; link: ProductionLink } | null = flowId && role && saved.revision
        ? { role, link: { productionId: s.productionId!, revisionId: saved.revision } } : null;
      const remaining = failing(s).map((scene) => ({ scene: s.storyboard!.scenes[scene.index]?.name, problems: scene.problems }));
      const report = {
        productionId: s.productionId, version: saved.version, revision: saved.revision, flowId, flowLink, explorationJob,
        title: s.objectives!.title, mode: req(s).productionMode, scenes: s.storyboard!.scenes.length, iterations: s.iteration, restoredBest: restored,
        concept: s.concept?.name ?? null, requirements: req(s), compliance,
        // Kokoro runs in the administrator's browser: the pipeline writes the script and estimates timing, it never prepares audio.
        narration: req(s).narration ? { scripted: s.narration.filter((n) => n.text).length, audioPrepared: false, timing: "estimated" } : null,
        complete: !compliance.some((c) => c.status === "violated") && evaluation?.verdict !== "blocked",
        evaluation: evaluation ? { verdict: evaluation.verdict, mean: evaluation.mean, summary: evaluation.summary, blocking: evaluation.blocking,
          dimensions: evaluation.dimensions } : null,
        remainingIssues: remaining, renderErrors: s.render?.errors ?? [], renderSkipped: s.render?.skipped ?? null,
        resources: s.resources.map((r) => ({ alias: r.alias, name: r.name })), library: s.library,
        timings: { totalMs: Date.now() - startedAt, stages: timings },
        nextSteps: [
          "Open the draft in Unified Studio and review every scene.",
          ...(req(s).narration ? ["Prepare narration audio in Studio, then ask the assistant to sync narration timing (measured durations)."] : []),
          ...(flowLink ? [`Publish revision ${flowLink.link.revisionId} in Studio, then set it as the Flow's ${flowLink.role} (Flows link published revisions only).`] : []),
          ...(explorationJob ? ["The Exploration is being produced by its own job; review and publish it, then set it as the Flow's Exploration."] : []),
          ...(s.library.some((l) => l.created) ? ["Review the new Library entry drafts."] : []),
        ],
      };
      await ctx.store.putArtifact(ctx.jobId, "report", "current", report);
      const verdict = evaluation ? ` (${formatEvaluation(evaluation)})` : "";
      ctx.emit({ type: "result", summary: `Draft "${s.objectives!.title}" is ready for review${verdict}.` +
        (compliance.some((c) => c.status === "violated") ? " Some requirements are not met; see the report." : ""),
        links: [{ label: "Open in Studio", href: `/admin/studio?id=${s.productionId}` },
          ...(flowId ? [{ label: "Flow draft", href: `/admin/flow?id=${flowId}` }] : [])] });
      return { report };
    }, () => "ready for review");
  }

  const shouldCorrect = (s: PipelineState) => {
    if (!failing(s).length) return "run_finalize";
    // Leave room to finish: no new correction pass when less than ~15% of the time budget remains.
    if (ctx.budget && ctx.budget.remainingMs < ctx.budget.limits.maxJobMinutes * 60_000 * 0.15) return "run_finalize";
    if (!ctx.budget || ctx.budget.allowRenderIteration()) return "run_correct";
    return "run_finalize";
  };

  return new StateGraph(State)
    .addNode("run_requirements", requirements)
    .addNode("run_research", research)
    .addNode("run_verify", verify)
    .addNode("run_objectives", objectives)
    .addNode("run_concepts", concepts)
    .addNode("run_storyboard", storyboard)
    .addNode("run_direction", direction)
    .addNode("run_discover_resources", discoverResources)
    .addNode("run_generate_resources", generateResources)
    .addNode("run_library", library)
    .addNode("run_program_scenes", programScenes)
    .addNode("run_narration", narration)
    .addNode("run_score", score)
    .addNode("run_assemble", assemble)
    .addNode("run_render", render)
    .addNode("run_evaluate", evaluate)
    .addNode("run_correct", correct)
    .addNode("run_finalize", finalize)
    .addEdge(START, "run_requirements")
    .addEdge("run_requirements", "run_research")
    .addEdge("run_research", "run_verify")
    .addEdge("run_verify", "run_objectives")
    .addEdge("run_objectives", "run_concepts")
    .addEdge("run_concepts", "run_storyboard")
    .addEdge("run_storyboard", "run_direction")
    .addEdge("run_direction", "run_discover_resources")
    .addEdge("run_discover_resources", "run_generate_resources")
    .addEdge("run_generate_resources", "run_library")
    .addEdge("run_library", "run_program_scenes")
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

/** Library links for a subtitle cue: first whole-word occurrence of each term, non-overlapping, in order. */
export function linkTerms(text: string, links: { term: string; entryId: string }[]) {
  const ranges: { entryId: string; start: number; end: number }[] = [];
  for (const { term, entryId } of links) {
    const match = new RegExp(`(^|[^\\p{L}\\p{N}])(${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})(?=$|[^\\p{L}\\p{N}])`, "iu").exec(text);
    if (!match) continue;
    const start = match.index + match[1].length, end = start + match[2].length;
    if (ranges.some((r) => start < r.end && end > r.start)) continue;
    ranges.push({ entryId, start, end });
  }
  ranges.sort((a, b) => a.start - b.start);
  return ranges.length ? { libraryReferences: ranges } : {};
}

/** Two captures are the same picture (identical encodings of an unchanged state). */
function samePicture(a?: string, b?: string) {
  return !!a && !!b && a === b;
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
