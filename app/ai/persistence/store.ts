import type { ProjectFormat, ProjectRow, ProjectState } from "../creative/project";
import type { AiEvent, AiMode, ApprovalRisk, JobKind, JobStatus, ModelDescriptor, ModelProbe, ModelRole, StoredAiEvent, ToolRisk } from "../types";
import type { UsageRecord } from "../gateway";

export type ProviderRow = { id: string; label: string; kind: "openai-compatible"; baseUrl: string; apiKeyEnv: string; enabled: boolean };

export type ConversationRow = { id: string; title: string; mode: AiMode; modelPreference: string | null; createdAt: string; updatedAt: string;
  /** Creative project memory attached to this conversation, if any. */
  projectId?: string | null };

export type MessagePart =
  | { type: "context"; context: unknown }
  | { type: "reference"; reference: unknown }
  | { type: "attachment"; name: string; mimeType: string; dataUrl?: string; text?: string }
  | { type: "tool"; callId: string; tool: string; ok: boolean; summary: string }
  /** Recorded on the human's message: what the server understood them to authorise. */
  | { type: "authority"; change: boolean; approve: boolean; publish: boolean; administer: boolean; basis: string[] };

export type MessageRow = { id: number; conversationId: string; role: "user" | "assistant" | "tool" | "system";
  content: string; parts: MessagePart[]; model: string | null; jobId: string | null; createdAt: string };

export type JobRow = {
  id: string; ownerId: string; conversationId: string | null; kind: JobKind; mode: AiMode; status: JobStatus; title: string;
  input: Record<string, unknown>; result: Record<string, unknown> | null; error: string | null;
  budget: Record<string, unknown>; usage: Record<string, unknown>; progress: Record<string, unknown>;
  cancelRequested: boolean; leaseOwner: string | null; leaseExpiresAt: string | null; attempts: number;
  createdAt: string; updatedAt: string; startedAt: string | null; finishedAt: string | null;
};

export type JobPatch = Partial<Pick<JobRow, "status" | "result" | "error" | "usage" | "progress" | "cancelRequested" | "title" | "budget"
  | "leaseOwner" | "leaseExpiresAt" | "finishedAt">>;

export type ApprovalRow = { id: string; jobId: string; tool: string; risk: ApprovalRisk;
  arguments: unknown; preview: unknown; argumentsHash: string; status: "pending" | "approved" | "rejected" | "expired";
  note: string; decidedAt: string | null; createdAt: string };

export type CheckpointRow = { threadId: string; ns: string; checkpointId: string; parentId: string | null;
  checkpoint: string; metadata: string; encoding: "json" | "base64" };
export type CheckpointWriteRow = { threadId: string; ns: string; checkpointId: string; taskId: string; taskPath: string;
  idx: number; channel: string; value: string; encoding: "json" | "base64" };

export type ArtifactKind = "production-draft" | "research" | "objectives" | "storyboard" | "direction" | "frames"
  | "evaluation" | "plan" | "narration" | "score" | "report" | "requirements" | "skills" | "creative" | "library" | "visual" | "benchmark";

export type ModelUpsert = { providerId: string; model: string; probe?: ModelProbe; label?: string };
export type ModelPatch = Partial<{ enabled: boolean; roles: ModelRole[]; priority: number; declared: ModelDescriptor["declared"];
  label: string; contextWindow: number | null; maxOutputTokens: number | null; probe: ModelProbe; config: NonNullable<ModelDescriptor["config"]> }>;

/** Persistence boundary for orchestration. Implementations enforce ownership through RLS. */
export interface AiStore {
  readonly userId: string;
  listProviders(): Promise<ProviderRow[]>;
  listModels(): Promise<ModelDescriptor[]>;
  upsertModels(rows: ModelUpsert[]): Promise<void>;
  updateModel(id: string, patch: ModelPatch): Promise<void>;
  getConfig<T = unknown>(key: string): Promise<T | null>;

  createConversation(input: { title: string; mode: AiMode }): Promise<ConversationRow>;
  listConversations(limit?: number): Promise<ConversationRow[]>;
  getConversation(id: string): Promise<ConversationRow | null>;
  updateConversation(id: string, patch: Partial<Pick<ConversationRow, "title" | "mode" | "modelPreference">> & { archived?: boolean }): Promise<void>;
  appendMessage(input: Omit<MessageRow, "id" | "createdAt">): Promise<MessageRow>;
  /** Attaches (or detaches, with null) a creative project to a conversation. */
  attachProject(conversationId: string, projectId: string | null): Promise<void>;
  /** The AI's logical Studio workspace for a conversation (see ai/workspace/workspace.ts); empty when none. */
  getWorkspace(conversationId: string): Promise<unknown>;
  saveWorkspace(conversationId: string, workspace: unknown): Promise<void>;

  createProject(input: { title: string; format: ProjectFormat; state: ProjectState }): Promise<ProjectRow>;
  getProject(id: string): Promise<ProjectRow | null>;
  listProjects(limit?: number): Promise<ProjectRow[]>;
  /** Optimistic update: fails with ProjectConflict when the stored version is not `expectedVersion`. */
  saveProject(id: string, expectedVersion: number, patch: { title?: string; format?: ProjectFormat; state: ProjectState }): Promise<ProjectRow>;
  listMessages(conversationId: string, limit?: number): Promise<MessageRow[]>;

  createJob(input: { kind: JobKind; mode: AiMode; title: string; input: Record<string, unknown>; conversationId?: string | null;
    budget?: Record<string, unknown> }): Promise<JobRow>;
  getJob(id: string): Promise<JobRow | null>;
  listJobs(options?: { limit?: number; statuses?: JobStatus[] }): Promise<JobRow[]>;
  updateJob(id: string, patch: JobPatch): Promise<void>;
  claimJob(id: string, worker: string, leaseSeconds: number): Promise<JobRow | null>;
  renewLease(id: string, worker: string, leaseSeconds: number): Promise<boolean>;
  recoverJobs(): Promise<number>;

  appendEvents(jobId: string, events: AiEvent[]): Promise<void>;
  listEvents(jobId: string, afterId?: number, limit?: number): Promise<StoredAiEvent[]>;

  createApproval(input: { jobId: string; tool: string; risk: ApprovalRow["risk"]; arguments: unknown; preview: unknown }): Promise<ApprovalRow>;
  getApproval(id: string): Promise<ApprovalRow | null>;
  listApprovals(jobId: string): Promise<ApprovalRow[]>;
  decideApproval(id: string, approved: boolean, note: string): Promise<ApprovalRow>;

  putArtifact(jobId: string, kind: ArtifactKind, name: string, content: unknown, iteration?: number): Promise<void>;
  getArtifact<T = unknown>(jobId: string, kind: ArtifactKind, name?: string): Promise<T | null>;
  listArtifacts(jobId: string): Promise<{ kind: ArtifactKind; name: string; iteration: number; updatedAt: string; bytes: number }[]>;

  putCheckpoint(row: CheckpointRow, keep: number): Promise<void>;
  getCheckpoint(threadId: string, ns: string, checkpointId?: string): Promise<CheckpointRow | null>;
  listCheckpoints(threadId: string, ns: string | undefined, limit: number, before?: string): Promise<CheckpointRow[]>;
  putWrites(rows: CheckpointWriteRow[]): Promise<void>;
  getWrites(threadId: string, ns: string, checkpointId: string): Promise<CheckpointWriteRow[]>;
  deleteThread(threadId: string): Promise<void>;

  recordUsage(record: UsageRecord & { jobId?: string | null }): Promise<void>;
  audit(input: { action: string; targetType: string; targetId?: string | null; summary: string; changes?: Record<string, unknown>; jobId?: string | null }): Promise<void>;
}

export class ProjectConflict extends Error {
  constructor() { super("The creative project changed since it was read. Read it again and retry."); this.name = "ProjectConflict"; }
}
