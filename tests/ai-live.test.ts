// Live end-to-end demo against the configured NVIDIA endpoint. Opt-in only:
//   WISNIP_LIVE_AI=1 npx vitest run tests/ai-live.test.ts
// A super administrator's Agent-mode request starts the production pipeline through the assistant;
// the pipeline runs with real models and real headless Chromium frames, using in-memory persistence
// and data services (no database writes). Artifacts are written to build/ai-demo/.
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createAssistantExecutor } from "../app/ai/jobs/assistant-executor.server";
import { createProductionExecutor } from "../app/ai/jobs/production-executor.server";
import { JobRunner } from "../app/ai/jobs/runner";
import { ModelGateway } from "../app/ai/gateway";
import { MemoryAiStore } from "../app/ai/persistence/memory-store";
import type { PipelineServices } from "../app/ai/pipeline/production-graph.server";
import { representativeFrames } from "../app/ai/render/frames.server";
import { providerConnection } from "../app/ai/server/runtime.server";
import { productionTools } from "../app/ai/tools/production-tools.server";
import { ToolRegistry, type AiCapability, type FrameRenderer } from "../app/ai/tools/registry";
import { captureFrames } from "../app/export/render.server";
import { validateProduction, type Production } from "../app/production";
import type { ModelDescriptor, ModelRole } from "../app/ai/types";

if (existsSync(".env")) process.loadEnvFile(".env");
const live = process.env.WISNIP_LIVE_AI === "1" && !!process.env.NVIDIA_API_KEY;
const out = "build/ai-demo";

// Seeded from the measured probe (docs/intelligent-admin/architecture.md); routing still falls back on live failures.
const full = { chat: true, tools: true, json: true, stream: true };
const seed = (model: string, vision: boolean, roles: ModelRole[], priority: number): ModelDescriptor => ({
  id: model, providerId: "nvidia", model, label: model, enabled: true, declared: {}, roles, priority,
  probe: { ...full, vision }, contextWindow: null, maxOutputTokens: null });
const models = [
  seed("nvidia/nemotron-3-ultra-550b-a55b", false, ["reasoning", "planning", "coding"], 10),
  seed("nvidia/nemotron-3.5-super-vl-120b-a12b", true, ["vision", "evaluation", "writing", "reasoning"], 20),
  seed("poolside/laguna-xs-2.1", false, ["coding"], 30),
  seed("nvidia/nemotron-3.5-lightning-30b-a3b", false, ["fast"], 40),
];

it.runIf(live)("a super administrator asks the sidebar for a cinematic chemistry Flow and receives a reviewable draft", async () => {
  await mkdir(join(out, "frames"), { recursive: true });
  const connection = providerConnection({ baseUrl: "https://integrate.api.nvidia.com/v1", apiKeyEnv: "NVIDIA_API_KEY", enabled: true })!;
  const store = new MemoryAiStore();
  const productions = new Map<string, { production: Production; version: number }>();
  const revisions: string[] = [];
  const flows: string[] = [];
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
  };
  const render: FrameRenderer = async (input) => {
    const production = productions.get(input.productionId!)!.production;
    const width = input.width ?? 640;
    const height = Math.round(width * production.settings.height / production.settings.width / 2) * 2;
    const result = await captureFrames(production, input.frames?.length ? input.frames : representativeFrames(production), { width, height }, [], {},
      AbortSignal.any([input.signal, AbortSignal.timeout(240_000)]), { format: "jpeg", quality: 75 });
    return { frames: result.frames.map((f) => ({ frame: f.frame, dataUrl: "data:image/jpeg;base64," + f.image.toString("base64") })), errors: result.errors, metrics: result.metrics };
  };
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
    limits: async () => ({ maxModelCallsPerJob: 60, maxToolCallsPerJob: 40, maxRenderIterations: 2, maxJobMinutes: 50, maxConcurrentJobs: 2, maxOutputTokens: 16_000 }),
  });

  // 1. The request from the sidebar, in Agent mode.
  const conversation = await store.createConversation({ title: "Chemistry Flow", mode: "agent" });
  const request = "Create a cinematic chemistry Flow about how sodium and chlorine form table salt — electron transfer, ionic attraction and the cubic crystal lattice. About 45 seconds, English, for curious 14–16 year olds.";
  await store.appendMessage({ conversationId: conversation.id, role: "user", content: request, parts: [], model: null, jobId: null });
  const assistant = await store.createJob({ kind: "assistant", mode: "agent", title: request.slice(0, 80), conversationId: conversation.id,
    input: { conversationId: conversation.id, messages: [{ role: "user", content: request }], context: { path: "/admin/flow" } } });
  runner.start(store.userId, assistant.id);

  // 2. Watch it run.
  const wait = async (predicate: () => Promise<boolean>, ms: number) => {
    const until = Date.now() + ms;
    while (!(await predicate())) { if (Date.now() > until) throw new Error("Timed out"); await new Promise((r) => setTimeout(r, 2000)); }
  };
  await wait(async () => ["succeeded", "failed", "cancelled"].includes((await store.getJob(assistant.id))!.status), 10 * 60_000);
  const production = (await store.listJobs({ limit: 10 })).find((job) => job.kind === "production");
  expect(production, "the assistant should start the production pipeline").toBeTruthy();
  let lastStage = "";
  await wait(async () => {
    const stage = store.events.filter((e) => e.jobId === production!.id && e.type === "stage").at(-1) as { stage: string; state: string } | undefined;
    if (stage && stage.stage + stage.state !== lastStage) { lastStage = stage.stage + stage.state; console.log(`[pipeline] ${stage.stage} ${stage.state}`); }
    return ["succeeded", "failed", "cancelled"].includes((await store.getJob(production!.id))!.status);
  }, 50 * 60_000);

  // 3. Inspect the result (what Studio would open) and keep artifacts for review.
  const done = (await store.getJob(production!.id))!;
  const report = done.result as { productionId: string; title: string; evaluation: { score: number; summary: string } | null; remainingIssues: unknown[] };
  const draft = productions.get(report?.productionId)?.production;
  const frames = await store.getArtifact<{ frames: { frame: number; dataUrl: string }[]; errors: string[]; metrics: unknown }>(production!.id, "frames", "current");
  for (const frame of frames?.frames ?? []) await writeFile(join(out, "frames", `frame-${frame.frame}.jpg`), Buffer.from(frame.dataUrl.split(",")[1], "base64"));
  await writeFile(join(out, "production.json"), JSON.stringify(draft ?? null, null, 2));
  await writeFile(join(out, "report.json"), JSON.stringify({ status: done.status, error: done.error, report, usage: done.usage, flows, revisions,
    renderErrors: frames?.errors, renderMetrics: frames?.metrics, modelCalls: usage,
    conversation: await store.listMessages(conversation.id) }, null, 2));
  await writeFile(join(out, "events.json"), JSON.stringify(store.events.filter((e) => e.type !== "frames"), null, 2));
  for (const artifact of ["storyboard", "direction", "evaluation"] as const)
    await writeFile(join(out, artifact + ".json"), JSON.stringify(await store.getArtifact(production!.id, artifact, "current"), null, 2));

  console.log(`[demo] ${done.status}: "${report?.title}" · ${draft?.scenes.length} scenes · evaluation ${report?.evaluation?.score ?? "n/a"}/10 · ${usage.length} model calls`);
  expect(done.status, done.error ?? "").toBe("succeeded");
  expect(draft && validateProduction(draft).success).toBe(true);
  expect(revisions).toHaveLength(1);
  expect(flows).toHaveLength(1);
}, 65 * 60_000);
