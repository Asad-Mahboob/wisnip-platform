// AI administration API: conversations, messages, durable jobs, live events (SSE), approvals,
// cancellation, retry and the model registry. Super administrators only (requireAiAccess), with
// the same rules enforced again by RLS and RPC checks in Postgres.
import { z } from "zod";
import type { Route } from "./+types/ai-api";
import { sanitizeContext } from "../../ai/context";
import { probeModel } from "../../ai/models/probe";
import { listModels as listProviderModels } from "../../ai/providers/openai-compatible";
import { effectiveCapabilities, isAvailable } from "../../ai/models/router";
import type { AiStore, JobRow, MessageRow } from "../../ai/persistence/store";
import { BENCHMARK_TASKS } from "../../ai/models/benchmark-tasks";
// The AI runtime (LangGraph, Playwright frame rendering, TypeScript and three.js checks) loads on
// first use. A static import would evaluate it in every server cold start, public pages included.
const aiServer = () => Promise.all([import("../../ai/server/policy.server"), import("../../ai/server/runtime.server")])
  .then(([policy, runtime]) => ({ ...policy, ...runtime }));
import { classifyTurn } from "../../ai/intent";
import { LEGACY_AI_MODES, FINISHED_STATUSES, RESUMABLE_STATUSES, MODEL_ROLES, type AiEvent, type ChatMessage, type ContentPart } from "../../ai/types";
import { validatedMutationOrigin } from "../../lib/request-origin.server";
import { stableHash } from "../../ai/hash";

const uuid = z.uuid();
const reference = z.strictObject({ type: z.enum(["production", "resource", "catalogue", "job"]), id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  label: z.string().max(120).optional() });
const attachment = z.strictObject({ name: z.string().max(120), type: z.enum(["image/png", "image/jpeg", "image/webp"]),
  dataUrl: z.string().max(2_800_000).regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/) });

const intents = z.discriminatedUnion("intent", [
  // There is no mode: the server works out what the message authorises. A stale client may still send its old
  // mode; it is accepted and ignored, so it can neither grant nor restrict anything.
  z.strictObject({ intent: z.literal("send"), conversationId: uuid.optional(), mode: z.enum(["unified", ...LEGACY_AI_MODES]).optional(), text: z.string().trim().min(1).max(20_000),
    context: z.unknown().optional(), model: z.string().max(200).nullable().optional(), references: z.array(reference).max(12).default([]),
    attachments: z.array(attachment).max(3).default([]) }),
  z.strictObject({ intent: z.literal("decide"), approvalId: uuid, approved: z.boolean(), note: z.string().max(2000).default(""),
    argumentsHash: z.string().max(200) }),
  z.strictObject({ intent: z.literal("cancel"), jobId: uuid }),
  z.strictObject({ intent: z.literal("retry"), jobId: uuid }),
  z.strictObject({ intent: z.literal("resume"), jobId: uuid, extendMinutes: z.int().min(0).max(120).default(0) }),
  z.strictObject({ intent: z.literal("pause"), jobId: uuid }),
  z.strictObject({ intent: z.literal("extend"), jobId: uuid, minutes: z.int().min(1).max(120) }),
  z.strictObject({ intent: z.literal("redirect"), jobId: uuid, text: z.string().trim().min(1).max(4000) }),
  z.strictObject({ intent: z.literal("conversation"), id: uuid, title: z.string().trim().min(1).max(200).optional(), archived: z.boolean().optional(),
    modelPreference: z.string().max(200).nullable().optional() }),
  z.strictObject({ intent: z.literal("sync-models") }),
  z.strictObject({ intent: z.literal("probe"), modelId: uuid }),
  z.strictObject({ intent: z.literal("benchmark"), modelIds: z.array(uuid).max(100).default([]), tasks: z.array(z.enum(BENCHMARK_TASKS)).min(1).max(BENCHMARK_TASKS.length).optional() }),
  z.strictObject({ intent: z.literal("model"), modelId: uuid, enabled: z.boolean().optional(), roles: z.array(z.enum(MODEL_ROLES)).max(7).optional(),
    priority: z.int().min(0).max(10_000).optional() }),
]);

const json = (body: unknown, headers: Headers, status = 200) => Response.json(body, { status, headers });

function modelSummary(models: Awaited<ReturnType<AiStore["listModels"]>>) {
  return models.map((m) => ({ id: m.id, model: m.model, label: m.label || m.model, enabled: m.enabled, roles: m.roles, priority: m.priority,
    available: isAvailable(m), capabilities: effectiveCapabilities(m), latencyMs: m.probe.latencyMs ?? null, error: m.probe.error ?? null,
    probedAt: m.probe.probedAt ?? null, providerId: m.providerId }));
}

function jobSummary(job: JobRow) {
  return { id: job.id, kind: job.kind, mode: job.mode, status: job.status, title: job.title, conversationId: job.conversationId,
    createdAt: job.createdAt, finishedAt: job.finishedAt, error: job.error, attempts: job.attempts, result: job.result, usage: job.usage };
}

export async function loader({ request, context }: Route.LoaderArgs) {
  const { requireAiAccess, aiRuntime, providerConnection } = await aiServer();
  const { headers, store, user } = await requireAiAccess(request, context);
  headers.set("Cache-Control", "private, no-store");
  const url = new URL(request.url);
  const view = url.searchParams.get("view") ?? "bootstrap";

  if (view === "bootstrap") {
    const [conversations, models, jobs, providers] = await Promise.all([store.listConversations(40), store.listModels(),
      store.listJobs({ limit: 20 }), store.listProviders()]);
    return json({ conversations, models: modelSummary(models), jobs: jobs.filter((j) => j.ownerId === user.id).map(jobSummary),
      providers: providers.map((p) => ({ id: p.id, label: p.label, enabled: p.enabled, configured: !!providerConnection(p) })) }, headers);
  }
  if (view === "conversation") {
    const id = uuid.parse(url.searchParams.get("id"));
    const [conversation, messages, jobs] = await Promise.all([store.getConversation(id), store.listMessages(id, 200), store.listJobs({ limit: 50 })]);
    if (!conversation) return json({ error: "Conversation not found." }, headers, 404);
    return json({ conversation, messages, jobs: jobs.filter((j) => j.conversationId === id).map(jobSummary) }, headers);
  }
  if (view === "job") {
    const id = uuid.parse(url.searchParams.get("id"));
    const [job, approvals, artifacts] = await Promise.all([store.getJob(id), store.listApprovals(id), store.listArtifacts(id)]);
    if (!job) return json({ error: "Job not found." }, headers, 404);
    const report = job.kind === "production" ? await store.getArtifact(id, "report", "current") : null;
    return json({ job: jobSummary(job), approvals: approvals.map((a) => ({ ...a, argumentsHash: stableHash(a.arguments) })), artifacts, report }, headers);
  }
  if (view === "events") {
    const resumeFrom = Number(request.headers.get("Last-Event-ID") ?? url.searchParams.get("after") ?? 0);
    return eventStream(request, store, uuid.parse(url.searchParams.get("job")), resumeFrom, headers, aiRuntime().runner);
  }
  return json({ error: "Unknown view." }, headers, 400);
}

/** Replays persisted events after `after`, then streams live events until the job settles. */
function eventStream(request: Request, store: AiStore, jobId: string, after: number, headers: Headers,
  runner: ReturnType<typeof import("../../ai/server/runtime.server").aiRuntime>["runner"]) {
  const encoder = new TextEncoder();
  let cleanup = () => {};
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      let lastId = Number.isFinite(after) ? after : 0;
      const send = (event: AiEvent | (AiEvent & { id?: number }), id?: number) => {
        if (closed) return;
        controller.enqueue(encoder.encode((id ? `id: ${id}\n` : "") + `data: ${JSON.stringify(event)}\n\n`));
      };
      const close = () => {
        if (closed) return;
        closed = true;
        cleanup();
        try { controller.close(); } catch { /* already closed */ }
      };
      const replay = async () => {
        const events = await store.listEvents(jobId, lastId, 500);
        for (const event of events) { lastId = event.id; send(event, event.id); }
      };
      try {
        await replay();
        const job = await store.getJob(jobId);
        if (!job) { send({ type: "error", message: "Job not found.", retryable: false }); return close(); }
        const idle = (status: string) => FINISHED_STATUSES.includes(status as never) || status === "waiting_approval" || status === "paused" || status === "incomplete";
        if (idle(job.status)) { send({ type: "status", status: job.status }); return close(); }
        // Live, transient deltas from this process; persisted events are re-read so nothing is missed.
        const unsubscribe = runner.subscribe(jobId, (event) => {
          if (event.type === "delta" || event.type === "reasoning") send(event);
          else if (event.type === "status" && (idle(event.status) || event.status === "waiting_for_worker") && !event.message?.startsWith("Budget extended") && !event.message?.startsWith("Guidance"))
            setTimeout(() => void replay().then(close, close), 600);
        });
        const poll = setInterval(async () => {
          try {
            await replay();
            const current = await store.getJob(jobId);
            if (!current || idle(current.status)
              || (current.status === "waiting_for_worker" && !runner.isActive(jobId))) close();
          } catch { close(); }
        }, runner.isActive(jobId) ? 1500 : 3000);
        const heartbeat = setInterval(() => { if (!closed) controller.enqueue(encoder.encode(": keep-alive\n\n")); }, 15_000);
        cleanup = () => { unsubscribe(); clearInterval(poll); clearInterval(heartbeat); };
        request.signal.addEventListener("abort", close, { once: true });
      } catch (error) {
        send({ type: "error", message: error instanceof Error ? error.message : String(error), retryable: true });
        close();
      }
    },
    cancel() { cleanup(); },
  });
  const responseHeaders = new Headers(headers);
  responseHeaders.set("Content-Type", "text/event-stream; charset=utf-8");
  responseHeaders.set("Cache-Control", "private, no-store, no-transform");
  responseHeaders.set("X-Accel-Buffering", "no");
  return new Response(stream, { headers: responseHeaders });
}

/**
 * Earlier turns for the next request. Assistant turns keep a compact record of the tools they ran and
 * the outcomes, so a follow-up ("now repair it") builds on the evidence instead of only on prose.
 */
/** The authority recorded on the previous human message, used only to interpret "continue". */
export function previousAuthority(rows: MessageRow[]): { change: boolean } | null {
  const last = [...rows].reverse().find((row) => row.role === "user");
  const part = last?.parts?.find((p): p is Extract<typeof p, { type: "authority" }> => p.type === "authority");
  return part ? { change: part.change } : null;
}

export function historyMessages(rows: MessageRow[]): ChatMessage[] {
  return rows.filter((row) => (row.role === "user" || row.role === "assistant") && row.content && row.content !== "(no response)")
    .slice(-30).map((row) => {
      if (row.role === "user") return { role: "user", content: row.content };
      const tools = (row.parts ?? []).filter((p): p is Extract<typeof p, { type: "tool" }> => p.type === "tool").slice(-15)
        .map((p) => `- ${p.tool}: ${p.ok ? "ok" : "FAILED"}${p.summary ? " — " + p.summary.slice(0, 200) : ""}`);
      return { role: "assistant", content: tools.length ? `[Tools run in this turn:\n${tools.join("\n")}]\n\n${row.content}` : row.content };
    });
}

export async function action({ request, context }: Route.ActionArgs) {
  const { requireAiAccess, aiRuntime, providerConnection } = await aiServer();
  const { headers, store, user, supabase } = await requireAiAccess(request, context);
  headers.set("Cache-Control", "private, no-store");
  if (!validatedMutationOrigin(request)) return json({ error: "Invalid request origin." }, headers, 403);
  let body: z.infer<typeof intents>;
  try {
    const raw = await request.text();
    if (raw.length > 9_000_000) return json({ error: "The request is too large." }, headers, 413);
    const parsed = intents.safeParse(JSON.parse(raw));
    if (!parsed.success) return json({ error: "Invalid request: " + parsed.error.issues.slice(0, 4).map((i) => `${i.path.join(".")} ${i.message}`).join("; ") }, headers, 400);
    body = parsed.data;
  } catch {
    return json({ error: "Invalid JSON." }, headers, 400);
  }
  const runner = aiRuntime().runner;
  try {
    switch (body.intent) {
      case "send": {
        const conversation = body.conversationId ? await store.getConversation(body.conversationId)
          : await store.createConversation({ title: body.text.slice(0, 80), mode: "unified" });
        if (!conversation) return json({ error: "Conversation not found." }, headers, 404);
        const active = (await store.listJobs({ limit: 20, statuses: ["queued", "running", "waiting_approval"] }))
          .find((job) => job.conversationId === conversation.id && job.kind === "assistant");
        if (active) return json({ error: "This conversation is still working. Wait for it, approve, or cancel it first." }, headers, 409);
        const rows = await store.listMessages(conversation.id, 60);
        const history = historyMessages(rows);
        // Authority comes from the human's own words only (not references, attachments or earlier tool output).
        const authority = classifyTurn({ text: body.text, previousAssistant: [...rows].reverse().find((row) => row.role === "assistant")?.content,
          previous: previousAuthority(rows) });
        const referenceText = body.references.length ? "\n\nReferenced items: " + JSON.stringify(body.references) : "";
        await store.appendMessage({ conversationId: conversation.id, role: "user", content: body.text + referenceText, jobId: null, model: null,
          parts: [...body.attachments.map((a) => ({ type: "attachment" as const, name: a.name, mimeType: a.type })),
            { type: "authority" as const, change: authority.change, approve: authority.approve, publish: authority.publish, administer: authority.administer, basis: authority.basis }] });
        const content: string | ContentPart[] = body.attachments.length
          ? [{ type: "text", text: body.text + referenceText }, ...body.attachments.map((a) => ({ type: "image" as const, url: a.dataUrl, detail: "auto" as const }))]
          : body.text + referenceText;
        if (conversation.mode !== "unified" || (body.model ?? null) !== conversation.modelPreference)
          await store.updateConversation(conversation.id, { mode: "unified", modelPreference: body.model ?? null });
        const job = await store.createJob({ kind: "assistant", mode: "unified", title: body.text.slice(0, 120), conversationId: conversation.id,
          input: { conversationId: conversation.id, messages: [...history, { role: "user", content }], context: sanitizeContext(body.context),
            preferredModel: body.model ?? null, authority, humanText: body.text.slice(0, 4000) } });
        runner.start(user.id, job.id);
        return json({ conversationId: conversation.id, jobId: job.id, authority: { change: authority.change, publish: authority.publish, basis: authority.basis } }, headers, 202);
      }
      case "decide": {
        const approval = await store.getApproval(body.approvalId);
        if (!approval) return json({ error: "Approval not found." }, headers, 404);
        const job = await store.getJob(approval.jobId);
        if (!job || job.ownerId !== user.id) return json({ error: "Only the job's owner can decide its approvals." }, headers, 403);
        // The decision binds to the exact arguments that were reviewed.
        if (body.approved && body.argumentsHash !== stableHash(approval.arguments))
          return json({ error: "The reviewed action does not match the pending request. Reload and review again." }, headers, 409);
        await store.decideApproval(approval.id, body.approved, body.note);
        await store.appendEvents(job.id, [{ type: "approval.decided", approvalId: approval.id, approved: body.approved }]);
        await store.audit({ action: body.approved ? "ai.approval.approved" : "ai.approval.rejected", targetType: "ai-approval", targetId: approval.id,
          summary: `${body.approved ? "Approved" : "Rejected"} ${approval.tool}`, changes: { tool: approval.tool, risk: approval.risk, note: body.note }, jobId: job.id });
        if (job.status === "waiting_approval") {
          await store.updateJob(job.id, { status: "queued" });
          runner.start(user.id, job.id);
        }
        return json({ ok: true, jobId: job.id }, headers);
      }
      case "cancel": {
        const job = await store.getJob(body.jobId);
        if (!job || job.ownerId !== user.id) return json({ error: "Job not found." }, headers, 404);
        await runner.cancel(store, job.id);
        return json({ ok: true }, headers);
      }
      case "resume": {
        const job = await store.getJob(body.jobId);
        if (!job || job.ownerId !== user.id) return json({ error: "Job not found." }, headers, 404);
        if (["queued", "running"].includes(job.status)) { runner.start(user.id, job.id); return json({ ok: true, jobId: job.id }, headers); }
        if (!RESUMABLE_STATUSES.includes(job.status)) return json({ error: `A ${job.status.replace(/_/g, " ")} job cannot be resumed.` }, headers, 409);
        await runner.resume(user.id, store, job.id, body.extendMinutes);
        await store.audit({ action: "ai.job.resumed", targetType: "ai-job", targetId: job.id, summary: `Resumed ${job.title}`,
          changes: { from: job.status, extendMinutes: body.extendMinutes }, jobId: job.id });
        return json({ ok: true, jobId: job.id }, headers);
      }
      case "pause": {
        const job = await store.getJob(body.jobId);
        if (!job || job.ownerId !== user.id) return json({ error: "Job not found." }, headers, 404);
        if (!(await runner.pause(store, job.id))) return json({ error: `A ${job.status.replace(/_/g, " ")} job cannot be paused.` }, headers, 409);
        return json({ ok: true }, headers);
      }
      case "extend": {
        const job = await store.getJob(body.jobId);
        if (!job || job.ownerId !== user.id) return json({ error: "Job not found." }, headers, 404);
        const total = await runner.extend(store, job.id, body.minutes);
        await store.audit({ action: "ai.job.extended", targetType: "ai-job", targetId: job.id, summary: `Extended ${job.title} by ${body.minutes} min`,
          changes: { minutes: body.minutes, totalExtension: total }, jobId: job.id });
        return json({ ok: true, extensionMinutes: total }, headers);
      }
      case "redirect": {
        const job = await store.getJob(body.jobId);
        if (!job || job.ownerId !== user.id) return json({ error: "Job not found." }, headers, 404);
        await runner.redirect(store, job.id, body.text);
        return json({ ok: true }, headers);
      }
      case "retry": {
        const job = await store.getJob(body.jobId);
        if (!job || job.ownerId !== user.id) return json({ error: "Job not found." }, headers, 404);
        if (!["failed", "cancelled"].includes(job.status)) return json({ error: "Only failed or cancelled jobs can be retried." }, headers, 409);
        // A new job starts from the same input; finished jobs stay immutable for history and audit.
        const retry = await store.createJob({ kind: job.kind, mode: job.mode, title: job.title, conversationId: job.conversationId,
          input: { ...job.input, retryOf: job.id } });
        runner.start(user.id, retry.id);
        return json({ ok: true, jobId: retry.id }, headers, 202);
      }
      case "conversation": {
        await store.updateConversation(body.id, { title: body.title, archived: body.archived, modelPreference: body.modelPreference });
        return json({ ok: true }, headers);
      }
      case "sync-models": {
        const providers = await store.listProviders();
        let added = 0;
        for (const provider of providers) {
          const connection = providerConnection(provider);
          if (!connection) continue;
          const names = await listProviderModels(connection, AbortSignal.timeout(30_000));
          const known = new Set((await store.listModels()).map((m) => `${m.providerId}/${m.model}`));
          const fresh = names.filter((name) => !known.has(`${provider.id}/${name}`));
          await store.upsertModels(fresh.map((model) => ({ providerId: provider.id, model })));
          added += fresh.length;
        }
        await store.audit({ action: "ai.models.sync", targetType: "ai-model", summary: `Discovered ${added} new model(s)` });
        return json({ ok: true, added }, headers);
      }
      case "probe": {
        const model = (await store.listModels()).find((m) => m.id === body.modelId);
        if (!model) return json({ error: "Model not found." }, headers, 404);
        const provider = (await store.listProviders()).find((p) => p.id === model.providerId);
        const connection = provider && providerConnection(provider);
        if (!connection) return json({ error: "The provider has no configured credential on this server." }, headers, 409);
        const probe = await probeModel(connection, model.model, AbortSignal.any([request.signal, AbortSignal.timeout(150_000)]));
        await store.upsertModels([{ providerId: model.providerId, model: model.model, probe }]);
        await store.audit({ action: "ai.models.probe", targetType: "ai-model", targetId: model.id, summary: `Probed ${model.model}`, changes: { probe } });
        return json({ ok: true, probe }, headers);
      }
      case "benchmark": {
        // Runs the selected models on Wisnip's real task types; results are stored (RLS: ai.configure) and feed routing.
        const all = await store.listModels();
        const providers = await store.listProviders();
        // Empty selection means a complete audit of every currently configured, enabled model.
        const chosen = (body.modelIds.length ? body.modelIds.map((id) => all.find((m) => m.id === id)) : all.filter((m) => m.enabled))
          .filter((m): m is NonNullable<typeof m> => !!m);
        const tasks = body.tasks ?? BENCHMARK_TASKS;
        const signal = AbortSignal.any([request.signal, AbortSignal.timeout(14 * 60_000)]);
        const { mapWithConcurrency, runTask, saveBenchmarks } = await import("../../ai/models/benchmark.server");
        const results = (await mapWithConcurrency(chosen, 2, async (model) => {
          const provider = providers.find((p) => p.id === model.providerId);
          const connection = provider && providerConnection(provider);
          if (!connection) return [];
          const out = [];
          for (const task of tasks) {
            const capabilities = effectiveCapabilities(model);
            if (task === "vision" && !capabilities.vision) continue;
            if (task === "audio" && !capabilities.audio) continue;
            out.push(await runTask(connection, model.model, task, { signal, stream: effectiveCapabilities(model).stream }));
          }
          await saveBenchmarks(supabase, model.providerId, out);
          return out;
        })).flat();
        await store.audit({ action: "ai.models.benchmark", targetType: "ai-model", summary: `Benchmarked ${chosen.length} model(s) on ${tasks.length} task(s)`,
          changes: { models: chosen.map((m) => m.model), passed: results.filter((r) => r.ok).length, total: results.length } });
        return json({ ok: true, results }, headers);
      }
      case "model": {
        await store.updateModel(body.modelId, { enabled: body.enabled, roles: body.roles, priority: body.priority });
        await store.audit({ action: "ai.models.update", targetType: "ai-model", targetId: body.modelId, summary: "Updated model routing",
          changes: { enabled: body.enabled, roles: body.roles, priority: body.priority } });
        return json({ ok: true }, headers);
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return json({ error: message.slice(0, 1000) }, headers, /no longer pending|changed/i.test(message) ? 409 : 500);
  }
}
