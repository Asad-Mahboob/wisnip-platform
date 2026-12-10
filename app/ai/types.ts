// Shared AI contracts. This module is safe to import from the browser: it contains no
// credentials, server modules or provider code.

/** create: the collaborative creative workflow — discussion first, every change proposed for human review. */
export type AiMode = "ask" | "plan" | "agent" | "create";
export const AI_MODES = ["ask", "plan", "agent", "create"] as const satisfies readonly AiMode[];

export type ChatRole = "system" | "user" | "assistant" | "tool";

export type ToolCall = { id: string; name: string; arguments: string };

export type ContentPart =
  | { type: "text"; text: string }
  | { type: "image"; url: string; detail?: "low" | "high" | "auto" };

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
};
export const CAPABILITY_KEYS = ["chat", "tools", "json", "vision", "stream"] as const satisfies readonly (keyof ModelCapabilities)[];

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
  notes: string;
}>;

export type ModelRequirements = Partial<Record<keyof ModelCapabilities, boolean>> & { role?: ModelRole };

export type TokenUsage = { promptTokens: number; completionTokens: number };

export type ToolRisk = "read" | "draft" | "sensitive" | "destructive";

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
  | { type: "approval"; approvalId: string; tool: string; risk: ToolRisk; arguments: unknown; preview: unknown }
  | { type: "approval.decided"; approvalId: string; approved: boolean }
  | { type: "stage"; stage: string; state: "start" | "done" | "skipped" | "failed"; detail?: string }
  | { type: "progress"; completed: number; total: number; label?: string }
  | { type: "model"; model: string; purpose: string }
  | { type: "retry"; model: string; attempt: number; delayMs: number; reason: string }
  | { type: "artifact"; kind: string; name: string; summary?: string }
  | { type: "frames"; images: { frame: number; dataUrl: string }[] }
  | { type: "plan"; steps: { title: string; detail?: string }[] }
  | { type: "result"; summary: string; links?: { label: string; href: string }[] }
  | { type: "error"; message: string; retryable?: boolean };

export type StoredAiEvent = AiEvent & { id: number; at: string };
