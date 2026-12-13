// AiStore over the signed-in super administrator's Supabase session. Every query runs under RLS
// as that user; the store has no credential of its own.
import { loadReliability } from "../models/benchmark.server";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { AiEvent, ModelDescriptor, StoredAiEvent } from "../types";
import type { UsageRecord } from "../gateway";
import { readProject, type ProjectRow } from "../creative/project";
import { ProjectConflict, type AiStore, type ApprovalRow, type ArtifactKind, type CheckpointRow, type CheckpointWriteRow, type ConversationRow, type JobPatch, type JobRow, type MessageRow, type ModelPatch, type ModelUpsert, type ProviderRow } from "./store";

type Row = Record<string, any>;

export class AiSchemaMissing extends Error {
  constructor() { super("Apply the Intelligent Admin migrations (supabase/migrations/20261209*) to enable AI administration."); this.name = "AiSchemaMissing"; }
}

function maybe<T>(result: { data: T; error: { code?: string; message: string } | null }): T {
  if (result.error) {
    if (result.error.code === "42P01" || result.error.code === "PGRST205" || result.error.code === "PGRST202" || result.error.code === "42883")
      throw new AiSchemaMissing();
    throw new Error(result.error.message);
  }
  return result.data;
}
function check<T>(result: { data: T; error: { code?: string; message: string } | null }): NonNullable<T> {
  const data = maybe(result);
  if (data === null || data === undefined) throw new Error("The database returned no data.");
  return data as NonNullable<T>;
}

const job = (r: Row): JobRow => ({
  id: r.id, ownerId: r.owner_id, conversationId: r.conversation_id, kind: r.kind, mode: r.mode, status: r.status, title: r.title,
  input: r.input ?? {}, result: r.result, error: r.error, budget: r.budget ?? {}, usage: r.usage ?? {}, progress: r.progress ?? {},
  cancelRequested: r.cancel_requested, leaseOwner: r.lease_owner, leaseExpiresAt: r.lease_expires_at, attempts: r.attempts,
  createdAt: r.created_at, updatedAt: r.updated_at, startedAt: r.started_at, finishedAt: r.finished_at,
});
const conversation = (r: Row): ConversationRow => ({ id: r.id, title: r.title, mode: r.mode, modelPreference: r.model_preference,
  createdAt: r.created_at, updatedAt: r.updated_at, projectId: r.project_id ?? null });
const project = (r: Row): ProjectRow => ({ id: r.id, title: r.title, format: r.format, state: readProject(r.state), version: Number(r.version),
  createdAt: r.created_at, updatedAt: r.updated_at });
const message = (r: Row): MessageRow => ({ id: Number(r.id), conversationId: r.conversation_id, role: r.role, content: r.content,
  parts: r.parts ?? [], model: r.model, jobId: r.job_id, createdAt: r.created_at });
const approval = (r: Row): ApprovalRow => ({ id: r.id, jobId: r.job_id, tool: r.tool, risk: r.risk, arguments: r.arguments,
  preview: r.preview, argumentsHash: r.arguments_hash, status: r.status, note: r.note, decidedAt: r.decided_at, createdAt: r.created_at });
const model = (r: Row): ModelDescriptor => ({ id: r.id, providerId: r.provider_id, model: r.model, label: r.label, enabled: r.enabled,
  declared: r.declared ?? {}, probe: r.probe ?? {}, roles: r.roles ?? [], priority: r.priority, contextWindow: r.context_window,
  maxOutputTokens: r.max_output_tokens, config: r.config ?? {} });

const jobPatch = (patch: JobPatch): Row => {
  const map: Record<string, string> = { cancelRequested: "cancel_requested", leaseOwner: "lease_owner", leaseExpiresAt: "lease_expires_at", finishedAt: "finished_at" };
  return Object.fromEntries(Object.entries(patch).map(([key, value]) => [map[key] ?? key, value]));
};

export class SupabaseAiStore implements AiStore {
  constructor(private db: SupabaseClient, readonly userId: string) {}

  async listProviders(): Promise<ProviderRow[]> {
    return check(await this.db.from("ai_providers").select("id,label,kind,base_url,api_key_env,enabled").order("id"))
      .map((r: Row) => ({ id: r.id, label: r.label, kind: r.kind, baseUrl: r.base_url, apiKeyEnv: r.api_key_env, enabled: r.enabled }));
  }
  async listModels() {
    const models = check(await this.db.from("ai_models").select("*").order("priority").order("model")).map(model);
    // Measured reliability is advisory: routing works without it (e.g. before the migration).
    const reliability = await loadReliability(this.db).catch(() => null);
    return reliability ? models.map((m: ModelDescriptor) => ({ ...m, reliability: reliability.get(m.model) })) : models;
  }
  async upsertModels(rows: ModelUpsert[]) {
    if (!rows.length) return;
    const existing = await this.listModels();
    const fresh = rows.filter((row) => !existing.some((m) => m.providerId === row.providerId && m.model === row.model));
    if (fresh.length) maybe(await this.db.from("ai_models").insert(fresh.map((row) => ({ provider_id: row.providerId, model: row.model,
      label: row.label ?? "", probe: row.probe ?? {} }))));
    await Promise.all(rows.filter((row) => row.probe).flatMap((row) => {
      const match = existing.find((m) => m.providerId === row.providerId && m.model === row.model);
      return match ? [this.updateModel(match.id, { probe: row.probe })] : [];
    }));
  }
  async updateModel(id: string, patch: ModelPatch) {
    const map: Record<string, string> = { contextWindow: "context_window", maxOutputTokens: "max_output_tokens" };
    maybe(await this.db.from("ai_models").update({ ...Object.fromEntries(Object.entries(patch).map(([k, v]) => [map[k] ?? k, v])),
      updated_at: new Date().toISOString() }).eq("id", id));
  }
  async getConfig<T>(key: string) {
    const row = maybe(await this.db.from("wisnip_platform_config").select("value").eq("key", key).maybeSingle());
    return (row?.value as T) ?? null;
  }

  async createConversation(input: { title: string; mode: ConversationRow["mode"] }) {
    return conversation(check(await this.db.from("ai_conversations").insert({ title: input.title.slice(0, 200), mode: input.mode }).select("*").single()));
  }
  async listConversations(limit = 50) {
    return check(await this.db.from("ai_conversations").select("*").is("archived_at", null).order("updated_at", { ascending: false }).limit(limit)).map(conversation);
  }
  async getConversation(id: string) {
    const row = maybe(await this.db.from("ai_conversations").select("*").eq("id", id).is("archived_at", null).maybeSingle());
    return row ? conversation(row) : null;
  }
  async updateConversation(id: string, patch: Partial<Pick<ConversationRow, "title" | "mode" | "modelPreference">> & { archived?: boolean }) {
    maybe(await this.db.from("ai_conversations").update({
      ...(patch.title !== undefined ? { title: patch.title.slice(0, 200) } : {}),
      ...(patch.mode ? { mode: patch.mode } : {}),
      ...(patch.modelPreference !== undefined ? { model_preference: patch.modelPreference } : {}),
      ...(patch.archived ? { archived_at: new Date().toISOString() } : {}),
      updated_at: new Date().toISOString(),
    }).eq("id", id));
  }
  async appendMessage(input: Omit<MessageRow, "id" | "createdAt">) {
    const row = check(await this.db.from("ai_messages").insert({ conversation_id: input.conversationId, role: input.role,
      content: input.content.slice(0, 200_000), parts: input.parts, model: input.model, job_id: input.jobId }).select("*").single());
    void this.db.from("ai_conversations").update({ updated_at: new Date().toISOString() }).eq("id", input.conversationId).then(() => {});
    return message(row);
  }
  async getWorkspace(conversationId: string) {
    const row = maybe(await this.db.from("ai_conversations").select("workspace").eq("id", conversationId).maybeSingle()) as Row | null;
    return row?.workspace ?? null;
  }
  async saveWorkspace(conversationId: string, workspace: unknown) {
    maybe(await this.db.from("ai_conversations").update({ workspace }).eq("id", conversationId));
  }
  async attachProject(conversationId: string, projectId: string | null) {
    maybe(await this.db.from("ai_conversations").update({ project_id: projectId, updated_at: new Date().toISOString() }).eq("id", conversationId));
  }
  async createProject(input: Parameters<AiStore["createProject"]>[0]) {
    return project(check(await this.db.from("ai_creative_projects").insert({ title: input.title.slice(0, 200), format: input.format, state: input.state })
      .select("*").single()));
  }
  async getProject(id: string) {
    const row = maybe(await this.db.from("ai_creative_projects").select("*").eq("id", id).is("archived_at", null).maybeSingle());
    return row ? project(row) : null;
  }
  async listProjects(limit = 50) {
    return check(await this.db.from("ai_creative_projects").select("id,title,format,version,created_at,updated_at,state")
      .is("archived_at", null).order("updated_at", { ascending: false }).limit(limit)).map(project);
  }
  async saveProject(id: string, expectedVersion: number, patch: Parameters<AiStore["saveProject"]>[2]) {
    // The version is advanced by a trigger; matching on it makes the write conditional.
    const row = maybe(await this.db.from("ai_creative_projects").update({ ...(patch.title ? { title: patch.title.slice(0, 200) } : {}),
      ...(patch.format ? { format: patch.format } : {}), state: patch.state }).eq("id", id).eq("version", expectedVersion).select("*").maybeSingle());
    if (!row) throw new ProjectConflict();
    return project(row);
  }
  async listMessages(conversationId: string, limit = 200) {
    const rows = check(await this.db.from("ai_messages").select("*").eq("conversation_id", conversationId).order("id", { ascending: false }).limit(limit));
    return rows.map(message).reverse();
  }

  async createJob(input: Parameters<AiStore["createJob"]>[0]) {
    return job(check(await this.db.from("ai_jobs").insert({ kind: input.kind, mode: input.mode, title: input.title.slice(0, 200),
      input: input.input, conversation_id: input.conversationId ?? null, budget: input.budget ?? {} }).select("*").single()));
  }
  async getJob(id: string) {
    const row = maybe(await this.db.from("ai_jobs").select("*").eq("id", id).maybeSingle());
    return row ? job(row) : null;
  }
  async listJobs(options: { limit?: number; statuses?: JobRow["status"][] } = {}) {
    let query = this.db.from("ai_jobs").select("*").order("created_at", { ascending: false }).limit(options.limit ?? 50);
    if (options.statuses) query = query.in("status", options.statuses);
    return check(await query).map(job);
  }
  async updateJob(id: string, patch: JobPatch) {
    maybe(await this.db.from("ai_jobs").update(jobPatch(patch)).eq("id", id));
  }
  async claimJob(id: string, worker: string, leaseSeconds: number) {
    const row = maybe(await this.db.rpc("ai_claim_job", { p_job: id, p_worker: worker, p_lease_seconds: leaseSeconds }));
    return row?.id ? job(row) : null;
  }
  async renewLease(id: string, worker: string, leaseSeconds: number) {
    return !!maybe(await this.db.rpc("ai_renew_lease", { p_job: id, p_worker: worker, p_lease_seconds: leaseSeconds }));
  }
  async recoverJobs() { return Number(maybe(await this.db.rpc("ai_recover_jobs")) ?? 0); }

  async appendEvents(jobId: string, events: AiEvent[]) {
    if (!events.length) return;
    maybe(await this.db.from("ai_job_events").insert(events.map(({ type, ...payload }) => ({ job_id: jobId, type, payload }))));
  }
  async listEvents(jobId: string, afterId = 0, limit = 500) {
    const rows = check(await this.db.from("ai_job_events").select("id,type,payload,created_at").eq("job_id", jobId).gt("id", afterId)
      .order("id").limit(limit));
    return rows.map((r: Row) => ({ ...r.payload, type: r.type, id: Number(r.id), at: r.created_at }) as StoredAiEvent);
  }

  async createApproval(input: Parameters<AiStore["createApproval"]>[0]) {
    return approval(check(await this.db.from("ai_approvals").insert({ job_id: input.jobId, tool: input.tool, risk: input.risk,
      arguments: input.arguments, preview: input.preview }).select("*").single()));
  }
  async getApproval(id: string) {
    const row = maybe(await this.db.from("ai_approvals").select("*").eq("id", id).maybeSingle());
    return row ? approval(row) : null;
  }
  async listApprovals(jobId: string) {
    return check(await this.db.from("ai_approvals").select("*").eq("job_id", jobId).order("created_at")).map(approval);
  }
  async decideApproval(id: string, approved: boolean, note: string) {
    const row = maybe(await this.db.from("ai_approvals").update({ status: approved ? "approved" : "rejected", note: note.slice(0, 2000),
      decided_by: this.userId, decided_at: new Date().toISOString() }).eq("id", id).eq("status", "pending").select("*").maybeSingle());
    if (!row) throw new Error("This approval is no longer pending.");
    return approval(row);
  }

  async putArtifact(jobId: string, kind: ArtifactKind, name: string, content: unknown, iteration = 0) {
    maybe(await this.db.from("ai_job_artifacts").upsert({ job_id: jobId, kind, name, content, iteration, updated_at: new Date().toISOString() },
      { onConflict: "job_id,kind,name" }));
  }
  async getArtifact<T>(jobId: string, kind: ArtifactKind, name = "current") {
    const row = maybe(await this.db.from("ai_job_artifacts").select("content").eq("job_id", jobId).eq("kind", kind).eq("name", name).maybeSingle());
    return (row?.content as T) ?? null;
  }
  async listArtifacts(jobId: string) {
    const rows = check(await this.db.from("ai_job_artifacts").select("kind,name,iteration,updated_at,content_hash").eq("job_id", jobId).order("updated_at"));
    return rows.map((r: Row) => ({ kind: r.kind, name: r.name, iteration: r.iteration, updatedAt: r.updated_at, bytes: 0 }));
  }

  async putCheckpoint(row: CheckpointRow, keep: number) {
    maybe(await this.db.from("ai_checkpoints").upsert({ thread_id: row.threadId, checkpoint_ns: row.ns, checkpoint_id: row.checkpointId,
      parent_checkpoint_id: row.parentId, checkpoint: row.checkpoint, metadata: row.metadata, encoding: row.encoding },
      { onConflict: "thread_id,checkpoint_ns,checkpoint_id" }));
    const ids = check(await this.db.from("ai_checkpoints").select("checkpoint_id").eq("thread_id", row.threadId).eq("checkpoint_ns", row.ns)
      .order("checkpoint_id", { ascending: false }).range(keep, keep + 50)).map((r: Row) => r.checkpoint_id as string);
    if (ids.length) {
      maybe(await this.db.from("ai_checkpoint_writes").delete().eq("thread_id", row.threadId).eq("checkpoint_ns", row.ns).in("checkpoint_id", ids));
      maybe(await this.db.from("ai_checkpoints").delete().eq("thread_id", row.threadId).eq("checkpoint_ns", row.ns).in("checkpoint_id", ids));
    }
  }
  private checkpointRow(r: Row): CheckpointRow {
    return { threadId: r.thread_id, ns: r.checkpoint_ns, checkpointId: r.checkpoint_id, parentId: r.parent_checkpoint_id,
      checkpoint: r.checkpoint, metadata: r.metadata, encoding: r.encoding };
  }
  async getCheckpoint(threadId: string, ns: string, checkpointId?: string) {
    let query = this.db.from("ai_checkpoints").select("*").eq("thread_id", threadId).eq("checkpoint_ns", ns);
    if (checkpointId) query = query.eq("checkpoint_id", checkpointId);
    const row = maybe(await query.order("checkpoint_id", { ascending: false }).limit(1).maybeSingle());
    return row ? this.checkpointRow(row) : null;
  }
  async listCheckpoints(threadId: string, ns: string | undefined, limit: number, before?: string) {
    let query = this.db.from("ai_checkpoints").select("*").eq("thread_id", threadId);
    if (ns !== undefined) query = query.eq("checkpoint_ns", ns);
    if (before) query = query.lt("checkpoint_id", before);
    return check(await query.order("checkpoint_id", { ascending: false }).limit(limit)).map((r: Row) => this.checkpointRow(r));
  }
  async putWrites(rows: CheckpointWriteRow[]) {
    const wire = (w: CheckpointWriteRow) => ({ thread_id: w.threadId, checkpoint_ns: w.ns, checkpoint_id: w.checkpointId, task_id: w.taskId,
      task_path: w.taskPath, idx: w.idx, channel: w.channel, value: w.value, encoding: w.encoding });
    const special = rows.filter((w) => w.idx < 0), regular = rows.filter((w) => w.idx >= 0);
    const conflict = "thread_id,checkpoint_ns,checkpoint_id,task_id,idx";
    if (special.length) maybe(await this.db.from("ai_checkpoint_writes").upsert(special.map(wire), { onConflict: conflict }));
    if (regular.length) maybe(await this.db.from("ai_checkpoint_writes").upsert(regular.map(wire), { onConflict: conflict, ignoreDuplicates: true }));
  }
  async getWrites(threadId: string, ns: string, checkpointId: string) {
    return check(await this.db.from("ai_checkpoint_writes").select("*").eq("thread_id", threadId).eq("checkpoint_ns", ns).eq("checkpoint_id", checkpointId))
      .map((r: Row) => ({ threadId: r.thread_id, ns: r.checkpoint_ns, checkpointId: r.checkpoint_id, taskId: r.task_id, taskPath: r.task_path,
        idx: r.idx, channel: r.channel, value: r.value, encoding: r.encoding }));
  }
  async deleteThread(threadId: string) {
    maybe(await this.db.from("ai_checkpoint_writes").delete().eq("thread_id", threadId));
    maybe(await this.db.from("ai_checkpoints").delete().eq("thread_id", threadId));
  }

  async recordUsage(record: UsageRecord & { jobId?: string | null }) {
    const { error } = await this.db.from("ai_usage").insert({ job_id: record.jobId ?? null, provider_id: record.providerId, model: record.model,
      purpose: record.purpose.slice(0, 80), status: record.status, prompt_tokens: record.promptTokens, completion_tokens: record.completionTokens,
      reasoning_tokens: record.reasoningTokens ?? null, cached_prompt_tokens: record.cachedPromptTokens ?? null,
      first_token_ms: record.firstTokenMs ?? null, estimated: record.estimate ?? false,
      latency_ms: record.latencyMs, error: record.error?.slice(0, 1000) ?? null });
    if (error) console.warn("AI usage was not recorded:", error.message);
  }
  async audit(input: Parameters<AiStore["audit"]>[0]) {
    maybe(await this.db.rpc("wisnip_record_audit", { p_action: input.action, p_target_type: input.targetType, p_target_id: input.targetId ?? null,
      p_summary: input.summary, p_changes: input.changes ?? {}, p_source: "ai", p_job: input.jobId ?? null }));
  }
}
