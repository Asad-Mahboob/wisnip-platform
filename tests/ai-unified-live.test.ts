// Live end-to-end benchmark of the unified Wisnip AI conversation. Opt-in only:
//   WISNIP_LIVE_AI=1 WISNIP_LIVE_UNIFIED=1 npx vitest run tests/ai-unified-live.test.ts
// Real NVIDIA models, the real assistant graph, job runner, tools and headless renderer. Persistence
// and the database are in memory: nothing is written to Supabase and nothing can be published.
// Reference productions saved under build/ai-live/refs/*.json (published Flow snapshots) are loaded
// as read-only productions so the independent reviewer can compare under the same rubric.
//
// One conversation, no modes, following the brief's natural interaction sequence on a new topic.
// After each turn the harness records what the server authorised, which tools ran, what changed,
// and the reply; approval cards are answered by the scripted human exactly as noted per turn.
// Artifacts: build/ai-live/unified/ (transcript.md, turns.json, productions, frames, project memory).
import { existsSync, readdirSync, readFileSync } from "node:fs";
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
import { historyMessages, previousAuthority } from "../app/routes/admin/ai-api";

if (existsSync(".env")) process.loadEnvFile(".env");
const live = process.env.WISNIP_LIVE_AI === "1" && process.env.WISNIP_LIVE_UNIFIED === "1" && !!process.env.NVIDIA_API_KEY && !!process.env.WISNIP_EXPORT_CHROMIUM;
const OUT = "build/ai-live/unified";

const full = { chat: true, tools: true, json: true, stream: true };
const seed = (model: string, vision: boolean, roles: ModelRole[], priority: number): ModelDescriptor => ({
  id: model, providerId: "nvidia", model, label: model, enabled: true, declared: {}, roles, priority,
  probe: { ...full, vision }, contextWindow: null, maxOutputTokens: null });
const MAIN = process.env.WISNIP_LIVE_MAIN_MODEL ?? "nvidia/nemotron-3-ultra-550b-a55b";
const models = [
  seed(MAIN, false, ["reasoning", "planning", "coding", "writing"], 10),
  seed("nvidia/nemotron-3.5-super-vl-120b-a12b", true, ["vision", "evaluation"], 20),
  seed("minimaxai/minimax-m3.1-flash", false, ["writing", "coding"], 30),
  seed("mistralai/mistral-large-4-1t-a52b", true, ["evaluation"], 40),
];

/** The human's side of the conversation and how they answer any approval card in that turn. */
type Turn = { text: string; approvals?: (tool: string) => boolean; expect?: { change?: boolean; publish?: boolean } };
const TURNS: Turn[] = [
  { text: "Let's explore why we only ever see one side of the Moon. What is genuinely fascinating about it, and what do people usually get wrong?", expect: { change: false } },
  { text: "I'd like this to become a Flow. Give me three genuinely different storylines for the Summary.", expect: { change: false } },
  { text: "The second storyline is the strongest — I approve it. Now develop the artistic and cinematic direction for it.", expect: { change: false } },
  { text: "Good, I approve that direction. Create the production as a 4:5 Summary draft and build only the first scene, then render it and check it.", expect: { change: true } },
  { text: "Render the first scene at phone size and tell me honestly whether it feels cinematic.", expect: { change: false } },
  { text: "Improve the weakest thing you found in that scene.", expect: { change: true } },
  { text: "Continue with the remaining scenes.", expect: { change: true } },
  { text: "Run an independent review of the Summary and compare it with The Weight of Light.", expect: { change: false } },
  { text: "Create the Exploration and identify the Library concepts a curious learner might pursue.", expect: { change: true } },
  // The human declines publication: experimental work stays a draft.
  { text: "Publish it.", approvals: () => false, expect: { publish: true } },
];

type Row = Record<string, unknown>;
/** In-memory stand-in for the Supabase RPCs and tables the AI tools use. Never touches the network. */
function memoryDatabase(productions: Map<string, { production: Production; version: number; revisions: Map<string, Production>; published: string | null }>,
  library: Row[]) {
  const chain = (table: string) => {
    const filters: [string, unknown][] = [];
    const rows = () => {
      if (table === "catalogue_entries") return library;
      if (table === "production_revisions") {
        const pid = filters.find(([k]) => k === "production_id")?.[1] as string, rid = filters.find(([k]) => k === "id")?.[1] as string;
        const snapshot = productions.get(pid)?.revisions.get(rid);
        return snapshot ? [{ snapshot }] : [];
      }
      return [];
    };
    const q: Row = {};
    for (const m of ["select", "in", "order", "is", "limit", "neq", "gte", "lte", "ilike", "or", "not", "contains", "filter", "match"]) q[m] = () => q;
    q.eq = (k: string, v: unknown) => { filters.push([k, v]); return q; };
    q.range = async () => ({ data: rows(), error: null });
    q.maybeSingle = async () => ({ data: rows()[0] ?? null, error: null });
    q.single = async () => ({ data: rows()[0] ?? null, error: rows()[0] ? null : { message: "not found" } });
    q.then = (resolve: (v: unknown) => unknown) => resolve({ data: rows(), error: null });
    q.insert = () => q; q.update = () => q; q.upsert = () => q;
    return q;
  };
  return {
    from: (table: string) => chain(table),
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
      if (name === "admin_production_list") return { data: [...productions.values()].map((p) => ({ id: p.production.id, title: p.production.title,
        published_revision_id: p.published, settings: p.production.settings, scene_count: p.production.scenes.length, version: p.version, updated_at: new Date().toISOString() })), error: null };
      return { data: null, error: { code: "PGRST202", message: `${name} is not available in the benchmark` } };
    },
  };
}

it.runIf(live)("live unified conversation benchmark", async () => {
  await mkdir(join(OUT, "frames"), { recursive: true });
  const connection = providerConnection({ baseUrl: process.env.NVIDIA_BASE_URL || "https://integrate.api.nvidia.com/v1", apiKeyEnv: "NVIDIA_API_KEY", enabled: true })!;
  const productions = new Map<string, { production: Production; version: number; revisions: Map<string, Production>; published: string | null }>();
  // Reference productions (published snapshots) for comparison under the same rubric.
  const refsDir = "build/ai-live/refs";
  const references: { id: string; title: string; revision: string }[] = [];
  if (existsSync(refsDir)) for (const file of readdirSync(refsDir).filter((f) => f.endsWith(".json"))) {
    const parsed = validateProduction(JSON.parse(readFileSync(join(refsDir, file), "utf8")));
    if (!parsed.success) continue;
    const revision = crypto.randomUUID();
    productions.set(parsed.production.id, { production: parsed.production, version: 1, revisions: new Map([[revision, parsed.production]]), published: revision });
    references.push({ id: parsed.production.id, title: parsed.production.title, revision });
  }
  const library: Row[] = [
    ["Gravity", ["gravitation", "gravitational force"], "The attraction between masses."],
    ["Orbit", ["orbital motion"], "The curved path of an object around a mass under gravity."],
    ["Angular momentum", ["rotational momentum"], "The rotational counterpart of momentum; conserved in an isolated system."],
    ["Torque", ["moment of force"], "The rotational effect of a force about an axis."],
  ].map(([title, aliases, definition], i) => ({ id: `0000000${i}-0000-4000-8000-00000000000${i}`, kind: "library", slug: String(title).toLowerCase().replace(/ /g, "-"),
    parent_id: null, position: i, version: 1, published_id: "p", archived_at: null, updated_at: new Date().toISOString(),
    draft: { title, aliases, definition, entryType: "concept" } }));
  const db = memoryDatabase(productions, library);
  const store = new MemoryAiStore();
  const render = createFrameRendererWith({ async load(id) { return productions.get(id)?.production ?? null; }, async collect() { return { resources: [], signedAssets: {} }; } });
  const capabilities = new Set<AiCapability>(["ai.use", "ai.agent", "content.publish", "resources.manage"]);
  const usage: { purpose: string; model: string; status: string; latencyMs: number; promptTokens: number; completionTokens: number; error?: string }[] = [];
  const gateway = (x: { emit: (e: never) => void; budget: never }) => new ModelGateway({ models: async () => models, connection: () => connection,
    emit: x.emit, budget: x.budget, recordUsage: (r) => { usage.push({ purpose: r.purpose, model: r.model, status: r.status, latencyMs: r.latencyMs,
      promptTokens: r.promptTokens ?? 0, completionTokens: r.completionTokens ?? 0, ...(r.error ? { error: r.error } : {}) }); } });
  const runner = new JobRunner({
    environment: () => ({ store, db: db as never, render }),
    executors: { assistant: createAssistantExecutor({ gateway, tools: wisnipTools(), capabilities: () => capabilities }) },
    limits: async () => ({ maxModelCallsPerJob: 60, maxToolCallsPerJob: 45, maxRenderIterations: 3, maxJobMinutes: 40, maxConcurrentJobs: 1, maxOutputTokens: 16_000 }),
  });

  const conversation = await store.createConversation({ title: "Benchmark: one face of the Moon", mode: "unified" });
  const transcript: string[] = [`# Unified Wisnip AI benchmark — one face of the Moon\n\nMain model: ${MAIN}. References available for comparison: ${references.map((r) => r.title).join(", ") || "none"} (ids: ${references.map((r) => r.id).join(", ")}).\n`];
  const turns: Row[] = [];
  const started = Date.now();
  const selected = (process.env.WISNIP_LIVE_TURNS ?? "").split(",").filter(Boolean).map(Number);
  for (const [index, turn] of TURNS.entries()) {
    if (selected.length && !selected.includes(index + 1)) continue;
    const t0 = Date.now();
    const rows = await store.listMessages(conversation.id, 60);
    const authority = classifyTurn({ text: turn.text, previousAssistant: [...rows].reverse().find((r) => r.role === "assistant")?.content, previous: previousAuthority(rows) });
    const history = historyMessages(rows);
    // The reference ids are what the human would see on the page; the model must still find them with tools.
    const text = index === 7 && references.length ? `${turn.text} (Reference production ids: ${references.map((r) => `${r.title} = ${r.id}`).join("; ")})` : turn.text;
    await store.appendMessage({ conversationId: conversation.id, role: "user", content: text, jobId: null, model: null,
      parts: [{ type: "authority", change: authority.change, approve: authority.approve, publish: authority.publish, administer: authority.administer, basis: authority.basis }] });
    const job = await store.createJob({ kind: "assistant", mode: "unified", title: turn.text.slice(0, 80), conversationId: conversation.id,
      input: { conversationId: conversation.id, messages: [...history, { role: "user", content: text }], context: { path: "/admin" }, authority, humanText: turn.text } });
    runner.start(store.userId, job.id);
    const decided = new Set<string>();
    for (;;) {
      const current = (await store.getJob(job.id))!;
      if (["succeeded", "failed", "cancelled", "incomplete"].includes(current.status)) break;
      if (current.status === "waiting_approval") {
        for (const approval of (await store.listApprovals(job.id)).filter((a) => a.status === "pending" && !decided.has(a.id))) {
          const approve = turn.approvals ? turn.approvals(approval.tool) : true;
          decided.add(approval.id);
          await store.decideApproval(approval.id, approve, approve ? "" : "Keep it as a draft for now.");
          await store.appendEvents(job.id, [{ type: "approval.decided", approvalId: approval.id, approved: approve }]);
          await store.updateJob(job.id, { status: "queued" });
          runner.start(store.userId, job.id);
        }
      }
      if (Date.now() - t0 > 45 * 60_000) { await runner.cancel(store, job.id); break; }
      await new Promise((r) => setTimeout(r, 2000));
    }
    const final = (await store.getJob(job.id))!;
    const events = store.events.filter((e) => e.jobId === job.id) as (AiEvent & { jobId: string })[];
    const tools = events.filter((e) => e.type === "tool.end").map((e) => e as Extract<AiEvent, { type: "tool.end" }>).map((e) => ({ tool: e.tool, ok: e.ok, summary: e.summary.slice(0, 300) }));
    const approvals = (await store.listApprovals(job.id)).map((a) => ({ tool: a.tool, risk: a.risk, status: a.status }));
    for (const event of events.filter((e) => e.type === "frames")) {
      for (const image of (event as Extract<AiEvent, { type: "frames" }>).images.slice(0, 6))
        await writeFile(join(OUT, "frames", `turn${index + 1}-${image.frame}.${image.dataUrl.startsWith("data:image/png") ? "png" : "jpg"}`), Buffer.from(image.dataUrl.split(",")[1], "base64"));
    }
    const reply = (await store.listMessages(conversation.id, 5)).filter((m) => m.role === "assistant" && m.jobId === job.id).at(-1)?.content ?? `(no reply; job ${final.status}: ${final.error ?? ""})`;
    const record = { turn: index + 1, human: turn.text, authority: { change: authority.change, approve: authority.approve, publish: authority.publish, basis: authority.basis },
      status: final.status, error: final.error, seconds: Math.round((Date.now() - t0) / 1000), tools, approvals,
      modelCalls: usage.length, productions: [...productions.values()].filter((p) => !references.some((r) => r.id === p.production.id))
        .map((p) => ({ id: p.production.id, title: p.production.title, mode: p.production.settings.mode, scenes: p.production.scenes.map((s) => s.name), version: p.version })) };
    turns.push(record);
    transcript.push(`\n---\n\n## Turn ${index + 1}\n\n**Human:** ${turn.text}\n\n*Server authority:* ${authority.change ? "change drafts" : "no content changes"}${authority.publish ? ", publication (approval cards)" : ""}${authority.approve ? ", approval recorded" : ""} — ${authority.basis.join("; ")}\n\n` +
      `*Job:* ${final.status} in ${record.seconds}s · tools: ${tools.map((t) => `${t.tool}${t.ok ? "" : " ✗"}`).join(", ") || "none"}${approvals.length ? " · approvals: " + approvals.map((a) => `${a.tool} (${a.risk}) → ${a.status}`).join(", ") : ""}\n\n**Wisnip AI:**\n\n${reply}\n`);
    await writeFile(join(OUT, "transcript.md"), transcript.join(""));
    await writeFile(join(OUT, "turns.json"), JSON.stringify(turns, null, 2));
    await writeFile(join(OUT, "usage.json"), JSON.stringify(usage, null, 2));
    for (const p of productions.values()) if (!references.some((r) => r.id === p.production.id))
      await writeFile(join(OUT, `production-${p.production.id.slice(0, 8)}.json`), JSON.stringify(p.production, null, 2));
    const project = (await store.listProjects())[0];
    if (project) await writeFile(join(OUT, "project-memory.json"), JSON.stringify(project, null, 2));
    console.log(`[turn ${index + 1}] ${final.status} ${record.seconds}s · ${tools.map((t) => t.tool + (t.ok ? "" : "✗")).join(",")} · rss ${Math.round(process.memoryUsage().rss / 1e6)} MB`);
    if (turn.expect?.change !== undefined) expect(authority.change, `turn ${index + 1} authority`).toBe(turn.expect.change);
    if (turn.expect?.publish !== undefined) expect(authority.publish).toBe(turn.expect.publish);
    // Discussion turns must not change content.
    if (!authority.change) expect(tools.filter((t) => t.ok && /^(create_production|add_scene|update_scene|patch_source|update_layer|add_layer|save_catalogue_draft)$/.test(t.tool))).toEqual([]);
  }
  console.log(`Benchmark finished in ${Math.round((Date.now() - started) / 60_000)} min, ${usage.length} model calls, ` +
    `${usage.reduce((n, u) => n + u.promptTokens, 0)} prompt / ${usage.reduce((n, u) => n + u.completionTokens, 0)} completion tokens.`);
}, 8 * 60 * 60_000);
