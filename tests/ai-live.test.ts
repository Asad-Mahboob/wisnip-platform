// Live acceptance scenarios against the configured NVIDIA endpoint. Opt-in only:
//   WISNIP_LIVE_AI=1 [WISNIP_LIVE_SCENARIOS=interactive,narrated,flow] npx vitest run tests/ai-live.test.ts
// Real models, real headless Chromium (same renderer as export), real pipeline and job runner, with
// in-memory persistence and data services: nothing is written to the database and nothing is
// published. Per-scenario artifacts (production, frames, report, events) go to build/ai-live/<scenario>/.
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createAssistantExecutor } from "../app/ai/jobs/assistant-executor.server";
import { createProductionExecutor } from "../app/ai/jobs/production-executor.server";
import { JobRunner } from "../app/ai/jobs/runner";
import { ModelGateway } from "../app/ai/gateway";
import { MemoryAiStore } from "../app/ai/persistence/memory-store";
import type { LibraryEntrySummary, PipelineServices } from "../app/ai/pipeline/production-graph.server";
import { createFrameRendererWith } from "../app/ai/render/frames.server";
import { providerConnection } from "../app/ai/server/runtime.server";
import { productionTools } from "../app/ai/tools/production-tools.server";
import { ToolRegistry, type AiCapability } from "../app/ai/tools/registry";
import { validateProduction, type Production } from "../app/production";
import type { AiJob, ModelDescriptor, ModelRole } from "../app/ai/types";

if (existsSync(".env")) process.loadEnvFile(".env");
const live = process.env.WISNIP_LIVE_AI === "1" && !!process.env.NVIDIA_API_KEY && !!process.env.WISNIP_EXPORT_CHROMIUM;
const selected = (process.env.WISNIP_LIVE_SCENARIOS ?? "interactive,narrated,flow").split(",").map((s) => s.trim());

// Seeded from the live benchmark (build/ai-bench): models that passed code/vision/JSON reliably and
// answered quickly. Kimi is excluded (overloaded and ~20–30 s to first token in measurement); GLM did not respond.
const full = { chat: true, tools: true, json: true, stream: true };
const seed = (model: string, vision: boolean, roles: ModelRole[], priority: number): ModelDescriptor => ({
  id: model, providerId: "nvidia", model, label: model, enabled: true, declared: {}, roles, priority,
  probe: { ...full, vision }, contextWindow: null, maxOutputTokens: null });
const models = [
  seed("poolside/laguna-xs-2.1", false, ["coding"], 5),
  seed("nvidia/nemotron-3-ultra-550b-a55b", false, ["reasoning", "planning", "coding", "writing"], 10),
  seed("nvidia/nemotron-3.5-super-vl-120b-a12b", true, ["vision", "evaluation", "writing", "reasoning"], 20),
  seed("minimaxai/minimax-m3.1-flash", false, ["planning", "writing", "coding"], 30),
  seed("nvidia/nemotron-3.5-lightning-30b-a3b", false, ["fast"], 40),
];

type Scenario = { name: string; via: "assistant" | "pipeline"; request: string; brief?: Record<string, unknown>;
  check(result: Outcome): void };
type Outcome = { jobs: AiJob[]; productions: Map<string, { production: Production; version: number }>; flows: string[]; library: string[];
  report: Record<string, any> | null; childReport: Record<string, any> | null };

const scenarios: Scenario[] = [
  // B: the Lunar Nocturne request shape — a single still, artistic, no audio, no research.
  { name: "still", via: "pipeline",
    request: "Create an exceptionally beautiful, original cinematic illustration of the Moon rising over a quiet mountain landscape at night, as a single-frame production without narration or music.",
    check({ report, productions }) {
      const draft = productions.get(report!.productionId)!.production;
      expect(report!.requirements).toMatchObject({ exactFrames: 1, narration: false, music: false });
      expect(draft.scenes.reduce((n, s) => n + s.durationInFrames, 0)).toBe(1);
      expect(draft.scenes.flatMap((s) => s.audio)).toHaveLength(0);
      expect(report!.timings.stages.research).toBeUndefined(); // skipped stages are not timed
      expect(report!.timings.stages.verify).toBeUndefined();
    } },
  // E: original cinematic animation (entertainment, not a lesson).
  { name: "cinematic", via: "pipeline",
    request: "An original 20-second cinematic animation: a paper boat drifts down a rain-soaked street at dusk, neon reflections in the puddles, ending as it passes under a lit window. No narration, no music.",
    check({ report, productions }) {
      const draft = productions.get(report!.productionId)!.production;
      expect(report!.requirements.purpose).not.toBe("educational");
      expect(draft.scenes.flatMap((s) => s.audio)).toHaveLength(0);
    } },
  { name: "interactive", via: "pipeline",
    request: "Build an interactive exploration where a student drags a temperature slider and watches water molecules move faster or slower, with the current temperature shown. No narration and no music.",
    check({ report, productions }) {
      const draft = productions.get(report!.productionId)!.production;
      expect(draft.settings.mode).not.toBe("timeline");
      expect(draft.scenes.flatMap((s) => s.audio)).toHaveLength(0);
      expect(report!.requirements.narration).toBe(false);
    } },
  { name: "narrated", via: "pipeline",
    request: "A 30-second narrated film about how photosynthesis turns light into sugar, for 12-year-olds, with English subtitles.",
    check({ report, productions }) {
      const draft = productions.get(report!.productionId)!.production;
      const narration = draft.scenes.flatMap((s) => s.audio).filter((a) => a.source.type === "narration");
      expect(narration.length).toBeGreaterThan(0);
      expect(draft.scenes[0].audio.find((a) => a.source.type === "narration")!.startFrame).toBe(draft.settings.fps); // opening at 1 s
      expect(draft.scenes.some((s) => s.subtitles.some((t) => t.cues.length))).toBe(true);
    } },
  { name: "flow", via: "assistant",
    request: "Create a cinematic chemistry Flow about how sodium and chlorine form table salt — electron transfer, ionic attraction and the cubic crystal lattice. About 45 seconds, English, for curious 14–16 year olds.",
    check({ flows, report, childReport, jobs }) {
      expect(flows).toHaveLength(1);
      expect(report!.requirements.contentType).toBe("flow");
      expect(jobs.filter((j) => j.kind === "production")).toHaveLength(2); // Summary + Exploration
      expect(childReport, "the Exploration job should finish").toBeTruthy();
    } },
];

for (const scenario of scenarios) {
  it.runIf(live && selected.includes(scenario.name))(`live scenario: ${scenario.name}`, async () => {
    const out = join("build/ai-live", scenario.name);
    await mkdir(join(out, "frames"), { recursive: true });
    const connection = providerConnection({ baseUrl: process.env.NVIDIA_BASE_URL || "https://integrate.api.nvidia.com/v1", apiKeyEnv: "NVIDIA_API_KEY", enabled: true })!;
    const store = new MemoryAiStore();
    const productions = new Map<string, { production: Production; version: number }>();
    const flows: string[] = [], library: string[] = [], revisions: string[] = [];
    const entries: LibraryEntrySummary[] = [{ id: "lib-ion", slug: "ion", title: "Ion", aliases: ["ions"] }];
    const services: PipelineServices = {
      async listCodeResources() { return []; },
      async loadResource() { return null; },
      async createResource(resource) { return { resourceId: resource.id, revisionId: resource.revisionId }; },
      async loadProduction(id) { const p = productions.get(id); return p ? structuredClone(p) : null; },
      async saveProduction(production, expected, revision) {
        const parsed = validateProduction(production);
        if (!parsed.success) throw new Error("Invalid production: " + JSON.stringify(parsed.issues.slice(0, 3)));
        productions.set(production.id, { production: structuredClone(parsed.production), version: expected + 1 });
        if (revision) revisions.push(revision.label);
        return { version: expected + 1, revision: revision ? "rev-" + revisions.length : null };
      },
      async createFlowDraft(input) { flows.push(input.slug); return "flow-" + input.slug; },
      async listLibraryEntries() { return entries; },
      async createLibraryEntry(input) { library.push(input.slug); entries.push({ id: "lib-" + input.slug, slug: input.slug, title: input.title, aliases: input.aliases }); return "lib-" + input.slug; },
    };
    const render = createFrameRendererWith({ async load(id) { return productions.get(id)?.production ?? null; }, async collect() { return { resources: [], signedAssets: {} }; } });
    const capabilities = new Set<AiCapability>(["ai.use", "ai.agent"]);
    const usage: string[] = [];
    const gateway = (x: { emit: (e: never) => void; budget: never }) => new ModelGateway({ models: async () => models, connection: () => connection,
      emit: x.emit, budget: x.budget, recordUsage: (r) => { usage.push(`${r.purpose} ${r.model} ${r.status} ${r.latencyMs}ms ${r.promptTokens}/${r.completionTokens}`); } });
    const runner = new JobRunner({
      environment: () => ({ store, db: {} as never, render }),
      executors: {
        assistant: createAssistantExecutor({ gateway, capabilities: () => capabilities,
          tools: new ToolRegistry(productionTools.filter((tool) => tool.name === "start_production_pipeline")) }),
        production: createProductionExecutor({ gateway, capabilities: () => capabilities, services: () => services }),
      },
      limits: async () => ({ maxModelCallsPerJob: 150, maxToolCallsPerJob: 60, maxRenderIterations: 2, maxJobMinutes: 30, maxConcurrentJobs: 3, maxOutputTokens: 16_000 }),
    });

    const started = Date.now();
    // Partial artifacts are written even when the scenario fails or times out.
    const dump = async () => {
      const jobs = (await store.listJobs({ limit: 20 })).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      await writeFile(join(out, "events.json"), JSON.stringify(store.events.filter((e) => e.type !== "frames" && e.type !== "delta"), null, 2));
      await writeFile(join(out, "partial.json"), JSON.stringify({ minutes: +((Date.now() - started) / 60_000).toFixed(1), memoryMb: Math.round(process.memoryUsage().rss / 1e6),
        jobs: jobs.map((j) => ({ kind: j.kind, status: j.status, error: j.error })), modelCalls: usage,
        productions: [...productions.values()].map((p) => p.production) }, null, 2));
    };
    try {
    if (scenario.via === "assistant") {
      const conversation = await store.createConversation({ title: scenario.name, mode: "agent" });
      await store.appendMessage({ conversationId: conversation.id, role: "user", content: scenario.request, parts: [], model: null, jobId: null });
      const job = await store.createJob({ kind: "assistant", mode: "agent", title: scenario.request.slice(0, 80), conversationId: conversation.id,
        input: { conversationId: conversation.id, messages: [{ role: "user", content: scenario.request }], context: { path: "/admin/flow" } } });
      runner.start(store.userId, job.id);
    } else {
      const job = await store.createJob({ kind: "production", mode: "agent", title: scenario.name, conversationId: null, input: { request: scenario.request, ...scenario.brief } });
      runner.start(store.userId, job.id);
    }

    // Wait until every job (including children such as the Flow's Exploration) has settled.
    const settled = (j: AiJob) => ["succeeded", "failed", "cancelled", "incomplete"].includes(j.status);
    let seen = "";
    for (;;) {
      const jobs = await store.listJobs({ limit: 20 });
      const stages = jobs.map((j) => { const e = store.events.filter((x) => x.jobId === j.id && x.type === "stage").at(-1) as { stage?: string; state?: string } | undefined;
        return `${j.kind}:${j.status}${e ? ` ${e.stage} ${e.state}` : ""}`; }).join(" | ");
      if (stages !== seen) { seen = stages; console.log(`[${scenario.name} ${Math.round((Date.now() - started) / 1000)}s] ${stages}`); }
      if (jobs.length && jobs.every(settled) && (scenario.via === "pipeline" || jobs.some((j) => j.kind === "production"))) {
        // A Flow's Summary starts the Exploration while finalizing; give it a moment to be created.
        await new Promise((r) => setTimeout(r, 3000));
        if ((await store.listJobs({ limit: 20 })).every(settled)) break;
      }
      if (Date.now() - started > 75 * 60_000) throw new Error("Scenario exceeded 75 minutes");
      await new Promise((r) => setTimeout(r, 3000));
    }
    } finally { await dump().catch(() => {}); }

    const jobs = (await store.listJobs({ limit: 20 })).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const productionJobs = jobs.filter((j) => j.kind === "production");
    const main = productionJobs[0], child = productionJobs[1];
    const report = (main?.result ?? null) as Record<string, any> | null;
    const childReport = (child?.result ?? null) as Record<string, any> | null;
    for (const [i, job] of productionJobs.entries()) {
      const frames = await store.getArtifact<{ frames: { frame: number; dataUrl: string }[] }>(job.id, "frames", "current");
      for (const frame of frames?.frames ?? []) await writeFile(join(out, "frames", `${i ? "exploration" : "main"}-${frame.frame}.${frame.dataUrl.startsWith("data:image/png") ? "png" : "jpg"}`), Buffer.from(frame.dataUrl.split(",")[1], "base64"));
      await writeFile(join(out, `${i ? "exploration" : "main"}-production.json`), JSON.stringify(productions.get((job.result as { productionId?: string } | null)?.productionId ?? "")?.production ?? null, null, 2));
    }
    const summary = { scenario: scenario.name, request: scenario.request, minutes: +((Date.now() - started) / 60_000).toFixed(1),
      jobs: jobs.map((j) => ({ kind: j.kind, status: j.status, error: j.error, usage: j.usage })), report, childReport, flows, library, revisions, modelCalls: usage };
    await writeFile(join(out, "report.json"), JSON.stringify(summary, null, 2));
    await writeFile(join(out, "events.json"), JSON.stringify(store.events.filter((e) => e.type !== "frames" && e.type !== "delta"), null, 2));
    console.log(`[${scenario.name}] ${jobs.map((j) => j.kind + ":" + j.status).join(", ")} in ${summary.minutes} min · ${usage.length} model calls · ` +
      `evaluation ${report?.evaluation?.verdict ?? "n/a"} ${JSON.stringify(report?.evaluation?.dimensions ?? {})}`);

    expect(main?.status, main?.error ?? "").toBe("succeeded");
    expect(validateProduction(productions.get(report!.productionId)!.production).success).toBe(true);
    scenario.check({ jobs, productions, flows, library, report, childReport });
  }, 80 * 60_000);
}
