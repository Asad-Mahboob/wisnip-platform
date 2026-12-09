// Shared AI contracts. This module is safe to import from the browser: it contains no
// credentials, server modules or provider code.

export type AiMode = "ask" | "plan" | "agent";
export const AI_MODES: readonly AiMode[] = ["ask", "plan", "agent"];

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
};

export type ModelRequirements = Partial<Record<keyof ModelCapabilities, boolean>> & { role?: ModelRole };

export type TokenUsage = { promptTokens: number; completionTokens: number };

export type ToolRisk = "read" | "draft" | "sensitive" | "destructive";

export type JobKind = "assistant" | "production" | "probe" | "render";
export type JobStatus = "queued" | "running" | "waiting_approval" | "waiting_for_worker" | "succeeded" | "failed" | "cancelled";
export const FINISHED_STATUSES: readonly JobStatus[] = ["succeeded", "failed", "cancelled"];

/** Page context that the admin UI attaches to a request. Sanitized server-side. */
export type AiPageContext = {
  path: string;
  title?: string;
  entity?: { type: string; id: string; label?: string };
  selection?: { type: string; id: string; label?: string }[];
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
