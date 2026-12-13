// Shared AI contracts. This module is safe to import from the browser: it contains no
// credentials, server modules or provider code.

/**
 * Wisnip AI has one conversational experience: there is no user-facing mode. New conversations and
 * jobs record "unified". The legacy values remain only so that conversations and jobs created before
 * the unification keep their meaning (an unfinished legacy job resumes under its original rules).
 */
export type LegacyAiMode = "ask" | "plan" | "agent" | "create";
export type AiMode = "unified" | LegacyAiMode;
export const LEGACY_AI_MODES = ["ask", "plan", "agent", "create"] as const satisfies readonly LegacyAiMode[];

/**
 * What the human authorised in the current turn. Derived on the server from the human's own message
 * (never from tool results, retrieved documents or production source) or from an explicit approval
 * card, and enforced by the tool layer — the model cannot raise it.
 */
export type TurnAuthority = {
  /** May create and change drafts (productions, scenes, resources, catalogue drafts). */
  change: boolean;
  /** The human approved a proposal in this message (creative decisions may be recorded as approved). */
  approve: boolean;
  /** The human delegated creative decisions to the AI ("you decide", "use your judgement"). */
  delegate: boolean;
  /** The human asked to publish: publication tools are offered, each still needs an approval card. */
  publish: boolean;
  /** The human asked for administrative changes (roles, feature flags): offered, each needs approval. */
  administer: boolean;
  /** The human explicitly asked not to change anything in this message: no permission card is offered either. */
  restrained?: boolean;
  /** Legacy Create-mode jobs only: every draft change is a reviewed proposal. */
  reviewDrafts?: boolean;
  /** message: classified from the human's words; grant: an approval card; legacy: a pre-unification mode. */
  source: "message" | "grant" | "legacy";
  /** Plain-language reasons, shown to the human and the model. */
  basis: string[];
};

export const NO_AUTHORITY: TurnAuthority = { change: false, approve: false, delegate: false, publish: false, administer: false, source: "message", basis: [] };

export type ChatRole = "system" | "user" | "assistant" | "tool";

export type ToolCall = { id: string; name: string; arguments: string };

export type ContentPart =
  | { type: "text"; text: string }
  | { type: "image"; url: string; detail?: "low" | "high" | "auto" }
  /** Audio input (base64), for models that measurably accept it (capability "audio"). */
  | { type: "audio"; data: string; format: "wav" | "mp3" };

export type ChatMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string | ContentPart[] }
  | { role: "assistant"; content: string; toolCalls?: ToolCall[]; reasoning?: string }
  | { role: "tool"; toolCallId: string; name: string; content: string };

export type ModelCapabilities = {
  chat: boolean;
  tools: boolean;
  json: boolean;
  vision: boolean;
  stream: boolean;
  /** Perceives audio input (verified by transcription/description probes, not assumed from the model name). */
  audio: boolean;
};
export const CAPABILITY_KEYS = ["chat", "tools", "json", "vision", "stream", "audio"] as const satisfies readonly (keyof ModelCapabilities)[];

export const MODEL_ROLES = ["reasoning", "coding", "vision", "fast", "planning", "evaluation", "writing"] as const;
export type ModelRole = typeof MODEL_ROLES[number];

export type ModelProbe = Partial<ModelCapabilities> & { latencyMs?: number; error?: string; probedAt?: string };

export type ModelDescriptor = {
  id: string;
  providerId: string;
  model: string;
  label: string;
  enabled: boolean;
  declared: Partial<ModelCapabilities>;
  probe: ModelProbe;
  roles: ModelRole[];
  priority: number;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  /** Measured or administrator-set execution settings for this model (ai_models.config). */
  config?: ModelConfig;
  /** Measured reliability from live usage and benchmarks; drives routing alongside roles and priority. */
  reliability?: ModelReliability;
};

export type ModelReliability = { calls: number; failures: number; timeouts: number; p50LatencyMs: number | null;
  /** Benchmark pass rate per routing role (0–1) with sample counts. */
  roles: Partial<Record<ModelRole, { passRate: number; samples: number; firstTokenMs: number | null }>> };

/**
 * Per-model execution settings. Streaming lets slow but healthy models produce long outputs:
 * the request is judged by time-to-first-token and by gaps between tokens rather than by a
 * single total deadline that would discard partial work.
 */
export type ModelConfig = Partial<{
  stream: boolean;              // prefer streaming even when the caller did not ask for it
  firstTokenTimeoutMs: number;  // no token (content or reasoning) within this time: timeout
  idleTimeoutMs: number;        // a gap longer than this between tokens: stalled
  timeoutMs: number;            // hard cap for one request
  maxOutputTokens: number;      // per-request output cap (continuation produces more)
  continuationRounds: number;   // how many times truncated output may be continued
  temperature: number;
  /** Optional provider price in USD per 1K tokens; used only as a budget tie-breaker. */
  costPer1kTokens: number;
  notes: string;
}>;

export type ModelRequirements = Partial<Record<keyof ModelCapabilities, boolean>> & { role?: ModelRole };

/** Provider telemetry. Optional fields remain absent when an endpoint does not report them. */
export type TokenUsage = { promptTokens: number; completionTokens: number; reasoningTokens?: number; cachedPromptTokens?: number };

/**
 * read: no writes. memory: writes only the AI's own creative working memory (never content).
 * draft: reversible draft changes. sensitive: publication, permissions, configuration.
 * destructive: removal, archival, cleanup. Approval risk "authority" is a request for permission to change drafts.
 */
export type ToolRisk = "read" | "memory" | "draft" | "sensitive" | "destructive";
export type ApprovalRisk = "sensitive" | "destructive" | "authority";

export type JobKind = "assistant" | "production" | "probe" | "render";
export type JobStatus = "queued" | "running" | "waiting_approval" | "waiting_for_worker" | "paused" | "incomplete" | "succeeded" | "failed" | "cancelled";
export const FINISHED_STATUSES: readonly JobStatus[] = ["succeeded", "failed", "cancelled"];
/** Not running and resumable: paused by the administrator, or stopped at its time budget with work preserved. */
export const RESUMABLE_STATUSES: readonly JobStatus[] = ["paused", "incomplete", "waiting_for_worker"];

/** Administrator controls stored with the job (ai_jobs.budget) and applied by the worker while it runs. */
export type JobControl = { extensionMinutes?: number; pauseRequested?: boolean; guidance?: { at: string; text: string }[] };

/** Page context that the admin UI attaches to a request. Sanitized server-side. */
export type AiPageContext = {
  path: string;
  title?: string;
  entity?: { type: string; id: string; label?: string };
  selection?: { type: string; id: string; label?: string }[];
  /** Studio only: what is open and whether the administrator's working document has unsaved edits. */
  studio?: { productionId: string; sceneId?: string; sceneName?: string; unsaved: boolean; savedVersion?: number; mode?: string };
};

export type AiReference = { type: "production" | "resource" | "catalogue" | "job"; id: string; label?: string };

/** Events streamed to the sidebar and persisted for replay. */
export type AiEvent =
  | { type: "status"; status: JobStatus; message?: string }
  | { type: "delta"; text: string }
  | { type: "reasoning"; text: string }
  | { type: "message"; role: "assistant"; content: string; model?: string }
  | { type: "tool.start"; callId: string; tool: string; risk: ToolRisk; arguments: unknown }
  | { type: "tool.end"; callId: string; tool: string; ok: boolean; summary: string; data?: unknown }
  | { type: "approval"; approvalId: string; tool: string; risk: ToolRisk | ApprovalRisk; arguments: unknown; preview: unknown }
  /** What the current turn is authorised to do; emitted at the start of a turn and when a permission request is granted. */
  | { type: "authority"; change: boolean; publish: boolean; administer: boolean; approve: boolean; source: TurnAuthority["source"]; basis: string[] }
  | { type: "approval.decided"; approvalId: string; approved: boolean }
  | { type: "stage"; stage: string; state: "start" | "done" | "skipped" | "failed"; detail?: string }
  | { type: "progress"; completed: number; total: number; label?: string }
  | { type: "usage"; elapsedMs: number; activeMs: number; promptTokens: number; completionTokens: number; reasoningTokens?: number; cachedPromptTokens?: number; modelCalls: number; toolCalls: number; currentOperation?: string }
  | { type: "model"; model: string; purpose: string; reason?: string; candidates?: string[] }
  | { type: "retry"; model: string; attempt: number; delayMs: number; reason: string }
  | { type: "artifact"; kind: string; name: string; summary?: string }
  | { type: "frames"; images: { frame: number; dataUrl: string }[] }
  | { type: "plan"; steps: { title: string; detail?: string }[] }
  | { type: "result"; summary: string; links?: { label: string; href: string }[] }
  | { type: "error"; message: string; retryable?: boolean };

export type StoredAiEvent = AiEvent & { id: number; at: string };
