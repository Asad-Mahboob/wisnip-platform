// In-memory AiStore for tests and local demonstrations. It mirrors the database contracts
// (lease rules, latest-only checkpoints, finished-job immutability) without enforcing RLS.
import { createHash } from "node:crypto";
import type { AiEvent, ModelDescriptor, StoredAiEvent } from "../types";
import { FINISHED_STATUSES } from "../types";
import { readProject, type ProjectRow } from "../creative/project";
import { ProjectConflict, type AiStore, type ApprovalRow, type ArtifactKind, type CheckpointRow, type CheckpointWriteRow, type ConversationRow, type JobPatch, type JobRow, type MessageRow, type ModelPatch, type ModelUpsert, type ProviderRow } from "./store";

const now = () => new Date().toISOString();
const hash = (value: unknown) => createHash("md5").update(JSON.stringify(value)).digest("hex");

export class MemoryAiStore implements AiStore {
  providers: ProviderRow[] = [];
  models: ModelDescriptor[] = [];
  config = new Map<string, unknown>();
  conversations = new Map<string, ConversationRow>();
  messages: MessageRow[] = [];
  jobs = new Map<string, JobRow>();
  events: (StoredAiEvent & { jobId: string })[] = [];
  approvals = new Map<string, ApprovalRow>();
  artifacts = new Map<string, { kind: ArtifactKind; name: string; content: unknown; iteration: number; updatedAt: string }>();
  checkpoints: CheckpointRow[] = [];
  writes: CheckpointWriteRow[] = [];
  usage: unknown[] = [];
  projects = new Map<string, ProjectRow>();
  auditLog: unknown[] = [];
  private sequence = 0;

  constructor(readonly userId = "00000000-0000-4000-8000-000000000001") {}

  async listProviders() { return this.providers; }
  async listModels() { return this.models; }
  async upsertModels(rows: ModelUpsert[]) {
    for (const row of rows) {
      const existing = this.models.find((m) => m.providerId === row.providerId && m.model === row.model);
      if (existing) { if (row.probe) existing.probe = row.probe; continue; }
      this.models.push({ id: crypto.randomUUID(), providerId: row.providerId, model: row.model, label: row.label ?? "", enabled: true,
        declared: {}, probe: row.probe ?? {}, roles: [], priority: 100, contextWindow: null, maxOutputTokens: null });
    }
  }
  async updateModel(id: string, patch: ModelPatch) {
    const model = this.models.find((m) => m.id === id);
    if (model) Object.assign(model, patch);
  }
  async getConfig<T>(key: string) { return (this.config.get(key) as T) ?? null; }

  async createConversation(input: { title: string; mode: ConversationRow["mode"] }) {
    const row: ConversationRow = { id: crypto.randomUUID(), title: input.title, mode: input.mode, modelPreference: null, createdAt: now(), updatedAt: now(), projectId: null };
    this.conversations.set(row.id, row);
    return row;
  }
  async listConversations(limit = 50) { return [...this.conversations.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, limit); }
  async getConversation(id: string) { return this.conversations.get(id) ?? null; }
  async updateConversation(id: string, patch: Partial<ConversationRow> & { archived?: boolean }) {
    const row = this.conversations.get(id);
    if (!row) return;
    if (patch.archived) { this.conversations.delete(id); return; }
    Object.assign(row, { ...patch, updatedAt: now() });
  }
  async appendMessage(input: Omit<MessageRow, "id" | "createdAt">) {
    const row = { ...input, id: ++this.sequence, createdAt: now() };
    this.messages.push(row);
    const conversation = this.conversations.get(input.conversationId);
    if (conversation) conversation.updatedAt = now();
    return row;
  }
  private workspaces = new Map<string, unknown>();
  async getWorkspace(conversationId: string) { return structuredClone(this.workspaces.get(conversationId) ?? null); }
  async saveWorkspace(conversationId: string, workspace: unknown) {
    if (!this.conversations.has(conversationId)) throw new Error("Conversation not found.");
    this.workspaces.set(conversationId, structuredClone(workspace));
  }
  async attachProject(conversationId: string, projectId: string | null) {
    const row = this.conversations.get(conversationId);
    if (!row) throw new Error("Conversation not found.");
    if (projectId && !this.projects.has(projectId)) throw new Error("Creative project not found.");
    row.projectId = projectId; row.updatedAt = now();
  }
  async createProject(input: Parameters<AiStore["createProject"]>[0]) {
    const row: ProjectRow = { id: crypto.randomUUID(), title: input.title, format: input.format, state: structuredClone(input.state), version: 1, createdAt: now(), updatedAt: now() };
    this.projects.set(row.id, row);
    return structuredClone(row);
  }
  async getProject(id: string) { const row = this.projects.get(id); return row ? { ...structuredClone(row), state: readProject(row.state) } : null; }
  async listProjects(limit = 50) { return [...this.projects.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, limit).map((r) => structuredClone(r)); }
  async saveProject(id: string, expectedVersion: number, patch: Parameters<AiStore["saveProject"]>[2]) {
    const row = this.projects.get(id);
    if (!row) throw new Error("Creative project not found.");
    if (row.version !== expectedVersion) throw new ProjectConflict();
    Object.assign(row, { ...(patch.title ? { title: patch.title } : {}), ...(patch.format ? { format: patch.format } : {}),
      state: structuredClone(patch.state), version: row.version + 1, updatedAt: now() });
    return structuredClone(row);
  }
  async listMessages(conversationId: string, limit = 200) {
    return this.messages.filter((m) => m.conversationId === conversationId).slice(-limit);
  }

  async createJob(input: Parameters<AiStore["createJob"]>[0]) {
    const row: JobRow = { id: crypto.randomUUID(), ownerId: this.userId, conversationId: input.conversationId ?? null, kind: input.kind,
      mode: input.mode, status: "queued", title: input.title, input: input.input, result: null, error: null, budget: input.budget ?? {},
      usage: {}, progress: {}, cancelRequested: false, leaseOwner: null, leaseExpiresAt: null, attempts: 0, createdAt: now(),
      updatedAt: now(), startedAt: null, finishedAt: null };
    this.jobs.set(row.id, row);
    return structuredClone(row);
  }
  async getJob(id: string) { const job = this.jobs.get(id); return job ? structuredClone(job) : null; }
  async listJobs(options: { limit?: number; statuses?: JobRow["status"][] } = {}) {
    return [...this.jobs.values()].filter((job) => !options.statuses || options.statuses.includes(job.status))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, options.limit ?? 50).map((job) => structuredClone(job));
  }
  async updateJob(id: string, patch: JobPatch) {
    const job = this.jobs.get(id);
    if (!job) throw new Error("Unknown job");
    if (FINISHED_STATUSES.includes(job.status) && patch.status && patch.status !== job.status) throw new Error("A finished AI job cannot change state.");
    Object.assign(job, patch, { updatedAt: now() });
  }
  async claimJob(id: string, worker: string, leaseSeconds: number) {
    const job = this.jobs.get(id);
    if (!job || job.cancelRequested) return null;
    const expired = !job.leaseExpiresAt || Date.parse(job.leaseExpiresAt) < Date.now();
    const claimable = job.status === "queued" || job.status === "waiting_for_worker" ||
      (job.status === "running" && (expired || job.leaseOwner === worker));
    if (!claimable) return null;
    Object.assign(job, { leaseOwner: worker, leaseExpiresAt: new Date(Date.now() + leaseSeconds * 1000).toISOString(),
      status: job.status === "running" ? "running" : "running", startedAt: job.startedAt ?? now(), attempts: job.attempts + 1, updatedAt: now() });
    return structuredClone(job);
  }
  async renewLease(id: string, worker: string, leaseSeconds: number) {
    const job = this.jobs.get(id);
    if (!job || job.leaseOwner !== worker || !["running", "waiting_approval"].includes(job.status)) return false;
    job.leaseExpiresAt = new Date(Date.now() + leaseSeconds * 1000).toISOString();
    return true;
  }
  async recoverJobs() {
    let count = 0;
    for (const job of this.jobs.values()) {
      if (job.status === "running" && job.leaseExpiresAt && Date.parse(job.leaseExpiresAt) < Date.now()) {
        Object.assign(job, { status: "waiting_for_worker", leaseOwner: null, leaseExpiresAt: null });
        count++;
      }
    }
    return count;
  }

  async appendEvents(jobId: string, events: AiEvent[]) {
    for (const event of events) this.events.push({ ...event, id: ++this.sequence, at: now(), jobId });
  }
  async listEvents(jobId: string, afterId = 0, limit = 500) {
    return this.events.filter((e) => e.jobId === jobId && e.id > afterId).slice(0, limit).map(({ jobId: _job, ...event }) => event as StoredAiEvent);
  }

  async createApproval(input: Parameters<AiStore["createApproval"]>[0]) {
    const row: ApprovalRow = { id: crypto.randomUUID(), ...input, argumentsHash: hash(input.arguments), status: "pending", note: "", decidedAt: null, createdAt: now() };
    this.approvals.set(row.id, row);
    return structuredClone(row);
  }
  async getApproval(id: string) { const row = this.approvals.get(id); return row ? structuredClone(row) : null; }
  async listApprovals(jobId: string) { return [...this.approvals.values()].filter((a) => a.jobId === jobId); }
  async decideApproval(id: string, approved: boolean, note: string) {
    const row = this.approvals.get(id);
    if (!row || row.status !== "pending") throw new Error("This approval is no longer pending.");
    Object.assign(row, { status: approved ? "approved" : "rejected", note, decidedAt: now() });
    return structuredClone(row);
  }

  async putArtifact(jobId: string, kind: ArtifactKind, name: string, content: unknown, iteration = 0) {
    this.artifacts.set(jobId + "|" + kind + "|" + name, { kind, name, content: structuredClone(content), iteration, updatedAt: now() });
  }
  async getArtifact<T>(jobId: string, kind: ArtifactKind, name = "current") {
    const row = this.artifacts.get(jobId + "|" + kind + "|" + name);
    return row ? structuredClone(row.content) as T : null;
  }
  async listArtifacts(jobId: string) {
    return [...this.artifacts.entries()].filter(([key]) => key.startsWith(jobId + "|"))
      .map(([, a]) => ({ kind: a.kind, name: a.name, iteration: a.iteration, updatedAt: a.updatedAt, bytes: JSON.stringify(a.content).length }));
  }

  async putCheckpoint(row: CheckpointRow, keep: number) {
    this.checkpoints = this.checkpoints.filter((c) => !(c.threadId === row.threadId && c.ns === row.ns && c.checkpointId === row.checkpointId));
    this.checkpoints.push(row);
    const thread = this.checkpoints.filter((c) => c.threadId === row.threadId && c.ns === row.ns)
      .sort((a, b) => b.checkpointId.localeCompare(a.checkpointId));
    const stale = new Set(thread.slice(keep).map((c) => c.checkpointId));
    this.checkpoints = this.checkpoints.filter((c) => !(c.threadId === row.threadId && c.ns === row.ns && stale.has(c.checkpointId)));
    this.writes = this.writes.filter((w) => !(w.threadId === row.threadId && w.ns === row.ns && stale.has(w.checkpointId)));
  }
  async getCheckpoint(threadId: string, ns: string, checkpointId?: string) {
    const rows = this.checkpoints.filter((c) => c.threadId === threadId && c.ns === ns && (!checkpointId || c.checkpointId === checkpointId))
      .sort((a, b) => b.checkpointId.localeCompare(a.checkpointId));
    return rows[0] ?? null;
  }
  async listCheckpoints(threadId: string, ns: string | undefined, limit: number, before?: string) {
    return this.checkpoints.filter((c) => c.threadId === threadId && (ns === undefined || c.ns === ns) && (!before || c.checkpointId < before))
      .sort((a, b) => b.checkpointId.localeCompare(a.checkpointId)).slice(0, limit);
  }
  async putWrites(rows: CheckpointWriteRow[]) {
    for (const row of rows) {
      const exists = this.writes.some((w) => w.threadId === row.threadId && w.ns === row.ns && w.checkpointId === row.checkpointId
        && w.taskId === row.taskId && w.idx === row.idx);
      if (!exists || row.idx < 0) {
        this.writes = this.writes.filter((w) => !(w.threadId === row.threadId && w.ns === row.ns && w.checkpointId === row.checkpointId
          && w.taskId === row.taskId && w.idx === row.idx));
        this.writes.push(row);
      }
    }
  }
  async getWrites(threadId: string, ns: string, checkpointId: string) {
    return this.writes.filter((w) => w.threadId === threadId && w.ns === ns && w.checkpointId === checkpointId);
  }
  async deleteThread(threadId: string) {
    this.checkpoints = this.checkpoints.filter((c) => c.threadId !== threadId);
    this.writes = this.writes.filter((w) => w.threadId !== threadId);
  }
  async recordUsage(record: unknown) { this.usage.push(record); }
  async audit(input: unknown) { this.auditLog.push(input); }
}
