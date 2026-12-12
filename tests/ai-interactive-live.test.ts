// Live benchmark of the AI execution environment on an Interactive Timeline. Opt-in only:
//   WISNIP_LIVE_AI=1 WISNIP_LIVE_INTERACTIVE=1 npx vitest run tests/ai-interactive-live.test.ts
// Real NVIDIA models, the real assistant graph, job runner and tools, real server-side Kokoro narration,
// the headless renderer and offline audio mixer. Database, storage and AI persistence are in memory:
// nothing is written to Supabase and nothing can be published.
//
// Five turns cover the ten steps: discuss → develop/create → prepare narration (measured) → execute,
// observe, test, find a weakness → refine and re-execute → independent review.
// Artifacts: build/ai-live/interactive/ (transcript.md, turns.json, usage.json, production.json, frames/).
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ModelGateway } from "../app/ai/gateway";
import { classifyTurn } from "../app/ai/intent";
import { createAssistantExecutor } from "../app/ai/jobs/assistant-executor.server";
import { JobRunner } from "../app/ai/jobs/runner";
import { MemoryAiStore } from "../app/ai/persistence/memory-store";
import { createFrameRendererWith } from "../app/ai/render/frames.server";
import { providerConnection } from "../app/ai/server/runtime.server";
import { wisnipTools } from "../app/ai/tools/index.server";
import type { AiCapability } from "../app/ai/tools/registry";
import type { AiEvent, ModelDescriptor, ModelRole } from "../app/ai/types";
import { validateProduction, type Production } from "../app/production";
import { validateResource, type Resource } from "../app/resources";
import { historyMessages, previousAuthority } from "../app/routes/admin/ai-api";

if (existsSync(".env")) process.loadEnvFile(".env");
const live = process.env.WISNIP_LIVE_AI === "1" && process.env.WISNIP_LIVE_INTERACTIVE === "1" && !!process.env.NVIDIA_API_KEY
  && !!process.env.WISNIP_EXPORT_CHROMIUM && !!process.env.WISNIP_EXPORT_FFMPEG;
const LARGE = process.env.WISNIP_LIVE_SCENARIO === "large";
const OUT = LARGE ? "build/ai-live/interactive-large" : "build/ai-live/interactive";

const full = { chat: true, tools: true, json: true, stream: true };
const seed = (model: string, extra: { vision?: boolean; audio?: boolean }, roles: ModelRole[], priority: number): ModelDescriptor => ({
  id: model, providerId: "nvidia", model, label: model, enabled: true, declared: {}, roles, priority,
  probe: { ...full, vision: !!extra.vision, audio: !!extra.audio }, contextWindow: null, maxOutputTokens: null });
const MAIN = process.env.WISNIP_LIVE_MAIN_MODEL ?? "nvidia/nemotron-3-ultra-550b-a55b";
// Capabilities as measured by scripts/verify/nvidia-multimodal-probe.mjs (docs/interactive-timeline/provider-capabilities.md).
const models = [
  seed(MAIN, {}, ["reasoning", "planning", "coding", "writing"], 10),
  seed("nvidia/nemotron-3.5-super-vl-120b-a12b", { vision: true }, ["vision", "evaluation"], 20),
  seed("nvidia/nemotron-3-nano-omni-30b-a3b-reasoning", { vision: true, audio: true }, ["vision"], 25),
];

type Turn = { text: string; expect?: { change?: boolean } };
const TURNS: Turn[] = [
  { text: "I want a short Interactive Timeline, 40 to 60 seconds, about why a heavy and a light object fall at the same rate — Galileo's insight, what air resistance changes, and the Apollo 15 hammer-and-feather drop on the Moon. What learner action would genuinely teach this, rather than decorate it? Propose the design: the scenes, one continuous interaction while it plays, one checkpoint where the film waits, the conditional outcome, and what the learner's choice carries into later scenes.", expect: { change: false } },
  { text: "I approve that design. Build it now: create the production (16:9, 30 fps), write every scene with cinematic animation, author the Interactive Timeline (the continuous interaction, the blocking checkpoint, the conditional outcome and the state carried across scenes), add narration and synchronised subtitles, then prepare the real narration and pace scenes and subtitles to the measured durations.", expect: { change: true } },
  { text: "Don't change anything yet — just test it as a viewer would. Run it, use the continuous interaction while it plays, reach the checkpoint and try to continue too early, then satisfy the checkpoint and follow each outcome, seek back and forward, and confirm it returns smoothly to playback. Look at the frames, check the audio and the narration, and tell me honestly what the weakest point is; note your findings in the workspace.", expect: { change: false } },
  { text: "Fix the weakest point you found, then re-execute the same tests to verify it. Resolve the finding only if the re-execution shows it is fixed.", expect: { change: true } },
  { text: "Run an independent review of the production.", expect: { change: false } },
];

// Larger production: about two minutes, two checkpoints, a real branch into sibling scenes, interaction ambience.
const LARGE_TURNS: Turn[] = [
  { text: "Let's design a larger Interactive Timeline, about two minutes, on why the daytime sky is blue but sunsets are red: Rayleigh scattering, path length through the atmosphere, and why clouds are white (Mie scattering). What should the learner do with their own hands that makes this click? Propose scenes, a continuous interaction while it plays, two checkpoints where the film waits, a real branch into different scenes depending on what the learner predicts, and the state that follows them to the end.", expect: { change: false } },
  { text: "I approve the design. Build it: create the production (16:9, 30 fps), write every scene with cinematic animation, author the Interactive Timeline (continuous interaction, both checkpoints, the branch into different scenes, ambience while waiting if it helps, state carried to the ending), add narration and synchronised subtitles, prepare the real narration and pace everything to the measured durations.", expect: { change: true } },
  { text: "Don't change anything yet — test it as a viewer would. Use the continuous interaction through its own controls while it plays, reach each checkpoint and try to continue too early, then satisfy it, follow both branches, seek back and forward, and check the return to playback. Look at the frames, check the audio and narration, and tell me honestly what the weakest point is; note your findings in the workspace.", expect: { change: false } },
  { text: "Fix the weakest points you found, then re-execute the same tests to verify. Resolve a finding only when the re-execution shows it is fixed.", expect: { change: true } },
  { text: "Run an independent review of the production, including the interaction.", expect: { change: false } },
];

type Row = Record<string, unknown>;
type Entry = { production: Production; version: number; revisions: Map<string, Production>; published: string | null };

/** In-memory stand-in for the RPCs, tables and storage the AI tools use (productions, resources, assets). */
function memoryDatabase(productions: Map<string, Entry>, resources: Map<string, { resourceId: string; document: Resource; at: number }>, objects: Map<string, Buffer>) {
  const chain = (table: string) => {
    const eq: [string, unknown][] = [];
    const inn: [string, unknown[]][] = [];
    const rows = (): Row[] => {
      if (table === "resource_revisions") {
        let list = [...resources.entries()].map(([id, r]) => ({ id, resource_id: r.resourceId, document: r.document, created_at: new Date(r.at).toISOString(), at: r.at }));
        for (const [k, v] of eq) list = list.filter((row) => (row as Row)[k] === v);
        for (const [k, v] of inn) list = list.filter((row) => v.includes((row as Row)[k]));
        return list.sort((a, b) => b.at - a.at);
      }
      if (table === "production_revisions") {
        const pid = eq.find(([k]) => k === "production_id")?.[1] as string, rid = eq.find(([k]) => k === "id")?.[1] as string;
        const snapshot = productions.get(pid)?.revisions.get(rid);
        return snapshot ? [{ snapshot }] : [];
      }
      return [];
    };
    const q: Row = {};
    for (const m of ["select", "order", "is", "limit", "neq", "gte", "lte", "ilike", "or", "not", "contains", "filter", "match"]) q[m] = () => q;
    q.eq = (k: string, v: unknown) => { eq.push([k, v]); return q; };
    q.in = (k: string, v: unknown[]) => { inn.push([k, v]); return q; };
    q.range = async () => ({ data: rows(), error: null });
    q.maybeSingle = async () => ({ data: rows()[0] ?? null, error: null });
    q.single = async () => ({ data: rows()[0] ?? null, error: rows()[0] ? null : { message: "not found" } });
    q.then = (resolve: (v: unknown) => unknown) => resolve({ data: rows(), error: null });
    q.insert = () => q; q.update = () => q; q.upsert = () => q;
    return q;
  };
  const key = (bucket: string, path: string) => bucket + "/" + path;
  return {
    from: (table: string) => chain(table),
    storage: { from: (bucket: string) => ({
      upload: async (path: string, bytes: Buffer) => { objects.set(key(bucket, path), Buffer.from(bytes)); return { data: { path }, error: null }; },
      exists: async (path: string) => ({ data: objects.has(key(bucket, path)), error: null }),
      download: async (path: string) => { const b = objects.get(key(bucket, path)); return b ? { data: new Blob([new Uint8Array(b)]), error: null } : { data: null, error: { message: "missing" } }; },
      createSignedUrl: async (path: string) => { const b = objects.get(key(bucket, path)); return b ? { data: { signedUrl: "data:application/octet-stream;base64," + b.toString("base64") }, error: null } : { data: null, error: { message: "missing" } }; },
    }) },
    rpc: async (name: string, args: Row) => {
      if (name === "studio_load_working") {
        const p = productions.get(args.p_id as string);
        return { data: p ? { production: structuredClone(p.production), version: p.version, publishedRevision: p.published, versions: [] } : null, error: null };
      }
      if (name === "studio_save_v2") {
        const doc = validateProduction(args.p_document);
        if (!doc.success) return { data: null, error: { message: "invalid production: " + JSON.stringify(doc.issues.slice(0, 3)) } };
        const current = productions.get(doc.production.id);
        if ((current?.version ?? 0) !== args.p_expected) return { data: null, error: { message: "version conflict" } };
        const entry = current ?? { production: doc.production, version: 0, revisions: new Map(), published: null };
        entry.production = structuredClone(doc.production); entry.version += 1;
        let revision: string | null = null;
        if (args.p_label) { revision = crypto.randomUUID(); entry.revisions.set(revision, structuredClone(doc.production)); }
        productions.set(doc.production.id, entry);
        return { data: { version: entry.version, revision, deduplicated: false, unchanged: false }, error: null };
      }
      if (name === "studio_save_resource_v2") {
        const parsed = validateResource(args.p_document);
        if (!parsed.success) return { data: null, error: { message: "invalid resource" } };
        resources.set(parsed.resource.revisionId, { resourceId: parsed.resource.id, document: parsed.resource, at: Date.now() });
        return { data: { resourceId: parsed.resource.id, revisionId: parsed.resource.revisionId, deduplicated: false }, error: null };
      }
      if (name === "admin_production_list") return { data: [...productions.values()].map((p) => ({ id: p.production.id, title: p.production.title,
        published_revision_id: p.published, settings: p.production.settings, scene_count: p.production.scenes.length, version: p.version, updated_at: new Date().toISOString() })), error: null };
      return { data: null, error: { code: "PGRST202", message: `${name} is not available in the benchmark` } };
    },
  };
}

it.runIf(live)("live Interactive Timeline benchmark", async () => {
  await mkdir(join(OUT, "frames"), { recursive: true });
  const connection = providerConnection({ baseUrl: process.env.NVIDIA_BASE_URL || "https://integrate.api.nvidia.com/v1", apiKeyEnv: "NVIDIA_API_KEY", enabled: true })!;
  const productions = new Map<string, Entry>();
  const resources = new Map<string, { resourceId: string; document: Resource; at: number }>();
  const objects = new Map<string, Buffer>();
  const db = memoryDatabase(productions, resources, objects);
  const store = new MemoryAiStore();
  const { collectRenderResources } = await import("../app/export/render-resources.server");
  const render = createFrameRendererWith({ async load(id) { return productions.get(id)?.production ?? null; },
    collect: (production, signal) => collectRenderResources(db as never, production, signal) });
  const capabilities = new Set<AiCapability>(["ai.use", "ai.agent", "content.publish", "resources.manage"]);
  const usage: { purpose: string; model: string; status: string; latencyMs: number; promptTokens: number; completionTokens: number; error?: string }[] = [];
  const gateway = (x: { emit: (e: never) => void; budget: never }) => new ModelGateway({ models: async () => models, connection: () => connection,
    emit: x.emit, budget: x.budget, recordUsage: (r) => { usage.push({ purpose: r.purpose, model: r.model, status: r.status, latencyMs: r.latencyMs,
      promptTokens: r.promptTokens ?? 0, completionTokens: r.completionTokens ?? 0, ...(r.error ? { error: r.error } : {}) }); } });
  const runner = new JobRunner({
    environment: () => ({ store, db: db as never, render }),
    executors: { assistant: createAssistantExecutor({ gateway, tools: wisnipTools(), capabilities: () => capabilities }) },
    limits: async () => ({ maxModelCallsPerJob: 70, maxToolCallsPerJob: 55, maxRenderIterations: 4, maxJobMinutes: 50, maxConcurrentJobs: 1, maxOutputTokens: 16_000 }),
  });

  const conversation = await store.createConversation({ title: LARGE ? "Benchmark: colours of the sky" : "Benchmark: falling together", mode: "unified" });
  const transcript: string[] = [`# Interactive Timeline benchmark — ${LARGE ? "colours of the sky (larger)" : "falling together"}\n\nMain model: ${MAIN}. Vision: Super VL, Nano Omni. Audio perception: Nano Omni. Narration: Kokoro (server).\n`];
  const turns: Row[] = [];
  const selected = (process.env.WISNIP_LIVE_TURNS ?? "").split(",").filter(Boolean).map(Number);
  for (const [index, turn] of (LARGE ? LARGE_TURNS : TURNS).entries()) {
    if (selected.length && !selected.includes(index + 1)) continue;
    const t0 = Date.now();
    const calls0 = usage.length;
    const rows = await store.listMessages(conversation.id, 60);
    const authority = classifyTurn({ text: turn.text, previousAssistant: [...rows].reverse().find((r) => r.role === "assistant")?.content, previous: previousAuthority(rows) });
    const history = historyMessages(rows);
    await store.appendMessage({ conversationId: conversation.id, role: "user", content: turn.text, jobId: null, model: null,
      parts: [{ type: "authority", change: authority.change, approve: authority.approve, publish: authority.publish, administer: authority.administer, basis: authority.basis }] });
    const job = await store.createJob({ kind: "assistant", mode: "unified", title: turn.text.slice(0, 80), conversationId: conversation.id,
      input: { conversationId: conversation.id, messages: [...history, { role: "user", content: turn.text }], context: { path: "/admin/ai" }, authority, humanText: turn.text } });
    runner.start(store.userId, job.id);
    for (;;) {
      const current = (await store.getJob(job.id))!;
      if (["succeeded", "failed", "cancelled", "incomplete"].includes(current.status)) break;
      if (current.status === "waiting_approval") {
        // Publication or destructive changes are never approved in this benchmark.
        for (const approval of (await store.listApprovals(job.id)).filter((a) => a.status === "pending")) {
          const approve = approval.risk === "authority";
          await store.decideApproval(approval.id, approve, approve ? "" : "Not in this benchmark.");
          await store.appendEvents(job.id, [{ type: "approval.decided", approvalId: approval.id, approved: approve }]);
        }
        await store.updateJob(job.id, { status: "queued" });
        runner.start(store.userId, job.id);
      }
      if (Date.now() - t0 > 55 * 60_000) { await runner.cancel(store, job.id); break; }
      await new Promise((r) => setTimeout(r, 2000));
    }
    const final = (await store.getJob(job.id))!;
    const events = store.events.filter((e) => e.jobId === job.id) as (AiEvent & { jobId: string })[];
    const tools = events.filter((e) => e.type === "tool.end").map((e) => e as Extract<AiEvent, { type: "tool.end" }>).map((e) => ({ tool: e.tool, ok: e.ok, summary: e.summary.slice(0, 600) }));
    const retries = events.filter((e) => e.type === "retry").map((e) => (e as Extract<AiEvent, { type: "retry" }>).reason);
    for (const event of events.filter((e) => e.type === "frames"))
      for (const image of (event as Extract<AiEvent, { type: "frames" }>).images.slice(0, 8))
        await writeFile(join(OUT, "frames", `turn${index + 1}-${image.frame}-${Math.random().toString(36).slice(2, 6)}.${image.dataUrl.startsWith("data:image/png") ? "png" : "jpg"}`), Buffer.from(image.dataUrl.split(",")[1], "base64"));
    const reply = (await store.listMessages(conversation.id, 5)).filter((m) => m.role === "assistant" && m.jobId === job.id).at(-1)?.content ?? `(no reply; job ${final.status}: ${final.error ?? ""})`;
    const turnUsage = usage.slice(calls0);
    const main = turnUsage.filter((u) => u.model === MAIN && u.status === "ok");
    const record = { turn: index + 1, human: turn.text, authority: { change: authority.change, publish: authority.publish, basis: authority.basis },
      status: final.status, error: final.error, seconds: Math.round((Date.now() - t0) / 1000), tools, retries,
      modelCalls: turnUsage.length, mainCalls: main.length, avgMainPromptTokens: main.length ? Math.round(main.reduce((n, u) => n + u.promptTokens, 0) / main.length) : 0,
      maxMainPromptTokens: Math.max(0, ...main.map((u) => u.promptTokens)),
      failures: turnUsage.filter((u) => u.status !== "ok").map((u) => `${u.model} ${u.purpose}: ${u.status} ${u.error ?? ""}`.slice(0, 200)),
      workspace: await store.getWorkspace(conversation.id),
      productions: [...productions.values()].map((p) => ({ id: p.production.id, title: p.production.title, mode: p.production.settings.mode, version: p.version,
        seconds: p.production.scenes.reduce((n, s) => n + s.durationInFrames, 0) / p.production.settings.fps, scenes: p.production.scenes.map((s) => s.name),
        interaction: p.production.interaction ? { variables: p.production.interaction.variables.length, checkpoints: p.production.interaction.checkpoints.length,
          regions: p.production.interaction.regions.length, routes: p.production.interaction.routes.length } : null,
        narration: p.production.scenes.flatMap((s) => s.audio.filter((a) => a.source.type === "narration")).map((a) => ({ id: a.id, prepared: !!(a.source as { preparedResourceRefId?: string }).preparedResourceRefId })) })) };
    turns.push(record);
    transcript.push(`\n---\n\n## Turn ${index + 1}\n\n**Human:** ${turn.text}\n\n*Server authority:* ${authority.change ? "change drafts" : "no content changes"} — ${authority.basis.join("; ")}\n\n` +
      `*Job:* ${final.status} in ${record.seconds}s · ${record.modelCalls} model calls (main avg prompt ${record.avgMainPromptTokens} tokens, max ${record.maxMainPromptTokens}) · tools: ${tools.map((t) => `${t.tool}${t.ok ? "" : " ✗"}`).join(", ") || "none"}` +
      (retries.length ? ` · retries: ${retries.join(", ")}` : "") + `\n\n**Wisnip AI:**\n\n${reply}\n`);
    await writeFile(join(OUT, "transcript.md"), transcript.join(""));
    await writeFile(join(OUT, "turns.json"), JSON.stringify(turns, null, 2));
    await writeFile(join(OUT, "usage.json"), JSON.stringify(usage, null, 2));
    for (const entry of productions.values()) await writeFile(join(OUT, "production.json"), JSON.stringify(entry.production, null, 2));
    // Narration assets, so the production can be replayed in the public player fixture.
    await writeFile(join(OUT, "resources.json"), JSON.stringify([...resources.values()].map((r) => ({ document: r.document,
      bytes: r.document.source.type === "asset" ? objects.get(r.document.source.bucket + "/" + r.document.source.path)?.toString("base64") : null }))));
    if (turn.expect?.change !== undefined) expect(authority.change).toBe(turn.expect.change);
  }
}, 6 * 60 * 60_000);
