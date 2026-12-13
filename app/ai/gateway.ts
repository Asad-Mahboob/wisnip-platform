// The model gateway is the only path from orchestration code to a model. It routes by capability,
// retries transient failures, falls back across models, enforces the job budget and records usage.
import { z } from "zod";
import type { Budget } from "./budget";
import { ModelHealth, routeModels, effectiveCapabilities, type Medium } from "./models/router";
import { complete as defaultComplete, parseJsonOutput, type CompletionRequest, type CompletionResult, type ProviderConnection, type ToolSpec } from "./providers/openai-compatible";
import { ProviderError, toProviderError } from "./providers/errors";
import { sleep, withRetry, type RetryPolicy } from "./providers/retry";
import { BudgetExceeded } from "./budget";
import type { AiEvent, ChatMessage, ModelConfig, ModelDescriptor, ModelRequirements, ModelRole } from "./types";

export type UsageRecord = {
  providerId: string; model: string; purpose: string;
  status: "ok" | "error" | "rate_limited" | "timeout" | "cancelled";
  promptTokens: number; completionTokens: number; reasoningTokens?: number; cachedPromptTokens?: number;
  latencyMs: number; firstTokenMs?: number; error?: string; estimate?: boolean;
};

export type GatewayDeps = {
  models: () => Promise<ModelDescriptor[]>;
  connection: (providerId: string) => ProviderConnection | null;
  health?: ModelHealth;
  recordUsage?: (record: UsageRecord) => void | Promise<void>;
  emit?: (event: AiEvent) => void;
  budget?: Budget;
  retry?: RetryPolicy;
  completeFn?: typeof defaultComplete;
};

export type GatewayRequest = {
  purpose: string;
  requirements?: ModelRequirements;
  preferred?: string | null;
  messages: ChatMessage[];
  tools?: ToolSpec[];
  stream?: boolean;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  onDelta?: CompletionRequest["onDelta"];
  maxCandidates?: number;
  /** Continue output cut off by the token limit or a stalled stream (long code, documents). */
  continuation?: boolean;
  /** Routing hint derived from task scope; it never overrides an explicit model selection. */
  complexity?: "simple" | "standard" | "demanding";
};

export type GatewayResult = CompletionResult & { modelId: string; providerId: string; continuations?: number };

/** Defaults for streamed requests: judged by responsiveness, not by total length. */
export const STREAM_DEFAULTS = { firstTokenTimeoutMs: 120_000, idleTimeoutMs: 75_000, timeoutMs: 900_000 } as const;

const CONTINUE_PROMPT = "Your previous reply was cut off. Continue exactly from the last character you wrote. " +
  "Do not repeat anything, do not restart, do not add commentary, and do not open a new code fence.";

/** Joins a continuation to the text it continues, removing a repeated overlap and a re-opened fence. */
export function joinContinuation(previous: string, next: string) {
  let addition = next;
  const fenceOpen = (previous.match(/```/g) ?? []).length % 2 === 1;
  if (fenceOpen) addition = addition.replace(/^\s*```[\w-]*\s*\n/, "");
  // Models often restart the unfinished last line: drop it when the continuation repeats it.
  const lastLine = previous.slice(previous.lastIndexOf("\n") + 1);
  if (lastLine.trim().length >= 4 && addition.startsWith(lastLine)) return previous + addition.slice(lastLine.length);
  const max = Math.min(600, previous.length, addition.length);
  for (let size = max; size >= 12; size--) {
    if (previous.endsWith(addition.slice(0, size))) { addition = addition.slice(size); break; }
  }
  return previous + addition;
}

export class NoModelAvailable extends Error {
  constructor(message: string) { super(message); this.name = "NoModelAvailable"; }
}

const globalHealth = new ModelHealth();

export class ModelGateway {
  readonly health: ModelHealth;
  constructor(private deps: GatewayDeps) { this.health = deps.health ?? globalHealth; }

  async candidates(requirements: ModelRequirements, preferred?: string | null) {
    const all = await this.deps.models();
    return routeModels(all, requirements, { preferred, health: this.health });
  }

  async complete(request: GatewayRequest & { schema?: CompletionRequest["schema"] }): Promise<GatewayResult> {
    const medium = mediumOf(request.messages);
    const requirements: ModelRequirements = { chat: true, ...request.requirements,
      ...(request.tools?.length ? { tools: true } : {}), ...(medium === "vision" ? { vision: true } : medium === "audio" ? { audio: true } : {}) };
    const all = await this.deps.models();
    const routed = routeModels(all, requirements, { preferred: request.preferred, health: this.health, complexity: request.complexity,
      budgetMs: request.timeoutMs });
    if (!routed.length)
      throw new NoModelAvailable("No enabled model satisfies " + describe(requirements) + ". Probe models in AI administration.");
    // Media circuits: skip models whose image/audio path recently failed; fail fast when none remain.
    const candidates = (medium ? routed.filter((model) => !this.health.mediaOpenFor(model.id, medium)) : routed).slice(0, request.maxCandidates ?? 3);
    if (!candidates.length) {
      const wait = Math.min(...routed.map((model) => this.health.mediaOpenFor(model.id, medium!)));
      throw new MediaUnavailable(`${medium === "vision" ? "Image" : "Audio"} input is temporarily unavailable at every capable model ` +
        `(recent provider failures); retry in about ${Math.ceil(wait / 60_000)} min. Nothing was perceived.`);
    }
    if (medium) {
      const wait = this.health.mediaSlot();
      if (wait > 15_000) throw new MediaUnavailable(`Too many ${medium} requests this minute; nothing was perceived. Retry in ${Math.ceil(wait / 1000)} s.`);
      if (wait > 0) { await sleep(wait, request.signal); this.health.mediaSlot(); }
    }
    let last: ProviderError | undefined;
    for (const model of candidates) {
      const connection = this.deps.connection(model.providerId);
      if (!connection) { last = new ProviderError("auth", `Provider "${model.providerId}" has no configured credential.`); continue; }
      const capabilities = effectiveCapabilities(model);
      const config: ModelConfig = model.config ?? {};
      this.deps.budget?.chargeModel();
      const role = requirements.role as ModelRole | undefined;
      this.deps.emit?.({ type: "model", model: model.model, purpose: request.purpose,
        reason: `Selected for ${request.purpose}: ${role && model.roles.includes(role) ? `declared ${role} role` : "capability match"}; ` +
          `${role && model.reliability?.roles[role]?.passRate !== undefined ? "measured benchmark fit available" : "benchmark history unavailable"}`,
        candidates: candidates.map((candidate) => candidate.model) });
      const started = Date.now();
      let firstTokenMs: number | undefined;
      const budget = this.deps.budget;
      const signal = budget ? (request.signal ? AbortSignal.any([request.signal, budget.signal]) : budget.signal) : request.signal;
      const stream = (request.stream ?? config.stream ?? false) && !!capabilities.stream;
      const baseTimeout = stream ? config.timeoutMs ?? Math.max(request.timeoutMs ?? 0, STREAM_DEFAULTS.timeoutMs) : request.timeoutMs ?? config.timeoutMs;
      const timeoutMs = budget ? Math.max(1_000, Math.min(baseTimeout ?? 120_000, budget.remainingMs)) : baseTimeout;
      const call = (messages: ChatMessage[]) => withRetry(() => (this.deps.completeFn ?? defaultComplete)(connection, {
          model: model.model,
          messages,
          tools: request.tools,
          schema: request.schema && capabilities.json ? request.schema : undefined,
          stream,
          maxTokens: Math.min(request.maxTokens ?? (request.complexity === "demanding" ? 65536 : 16384), config.maxOutputTokens ?? Number.MAX_SAFE_INTEGER, model.maxOutputTokens ?? Number.MAX_SAFE_INTEGER,
            this.deps.budget?.limits.maxOutputTokens ?? Number.MAX_SAFE_INTEGER),
          temperature: request.temperature ?? config.temperature,
          timeoutMs,
          firstTokenTimeoutMs: stream ? config.firstTokenTimeoutMs ?? STREAM_DEFAULTS.firstTokenTimeoutMs : undefined,
          idleTimeoutMs: stream ? config.idleTimeoutMs ?? STREAM_DEFAULTS.idleTimeoutMs : undefined,
          signal,
          onDelta: (delta) => { firstTokenMs ??= Date.now() - started; request.onDelta?.(delta); },
        }), {
          policy: this.deps.retry,
          signal,
          // Retrying a failed media path immediately is wasted: the circuit handles it (another model, or later).
          retryIf: (error) => !(medium && isMediaFailure(error)),
          onRetry: (error, attempt, delayMs) => {
            void this.deps.recordUsage?.({ providerId: model.providerId, model: model.model, purpose: request.purpose,
              status: error.kind === "rate_limited" ? "rate_limited" : error.kind === "timeout" ? "timeout" : "error",
              promptTokens: 0, completionTokens: 0, latencyMs: Date.now() - started, error: error.message.slice(0, 300) });
            this.deps.emit?.({ type: "retry", model: model.model, attempt, delayMs, reason: error.kind });
          },
        });
      try {
        let result = await call(request.messages);
        this.health.succeed(model.id);
        if (medium) this.health.succeedMedia(model.id, medium);
        const record = (r: CompletionResult, purpose: string) => {
          this.deps.budget?.recordTokens(r.usage.promptTokens, r.usage.completionTokens);
          void this.deps.recordUsage?.({ providerId: model.providerId, model: model.model, purpose, status: "ok",
            promptTokens: r.usage.promptTokens, completionTokens: r.usage.completionTokens,
            reasoningTokens: r.usage.reasoningTokens, cachedPromptTokens: r.usage.cachedPromptTokens, firstTokenMs, latencyMs: r.latencyMs });
        };
        record(result, request.purpose);
        let continuations = 0;
        const rounds = config.continuationRounds ?? 4;
        while (request.continuation && !result.toolCalls.length && result.content.trim() && continuations < rounds &&
          (result.finishReason === "length" || result.finishReason === "stalled" || result.finishReason === "timeout")) {
          continuations++;
          this.deps.emit?.({ type: "retry", model: model.model, attempt: continuations, delayMs: 0, reason: "continuation:" + result.finishReason });
          this.deps.budget?.chargeModel();
          let next: CompletionResult;
          try {
            next = await call([...request.messages, { role: "assistant", content: result.content }, { role: "user", content: CONTINUE_PROMPT }]);
          } catch (raw) {
            // A failed continuation must not discard the work already generated: return the partial
            // result (its finishReason still says it is incomplete) and let the caller decide.
            if (raw instanceof Error && (raw.name === "CredentialsUnavailable" || raw.name === "BudgetExceeded")) throw raw;
            if (request.signal?.aborted) throw raw;
            const error = toProviderError(raw, request.signal);
            this.deps.emit?.({ type: "retry", model: model.model, attempt: continuations, delayMs: 0, reason: "continuation-failed:" + error.kind });
            break;
          }
          record(next, request.purpose + ".continuation");
          const joined = joinContinuation(result.content, next.content);
          const progressed = joined.length > result.content.length;
          result = { ...next, content: joined, reasoning: "",
            usage: { promptTokens: result.usage.promptTokens + next.usage.promptTokens, completionTokens: result.usage.completionTokens + next.usage.completionTokens },
            latencyMs: result.latencyMs + next.latencyMs };
          if (!progressed) break; // e.g. a reasoning model spent the whole round thinking
        }
        return { ...result, modelId: model.id, providerId: model.providerId, continuations };
      } catch (raw) {
        if (raw instanceof Error && (raw.name === "CredentialsUnavailable" || raw.name === "BudgetExceeded")) throw raw;
        if (budget?.expired && !request.signal?.aborted) throw new BudgetExceeded(`The job reached its time budget during ${request.purpose}.`);
        const error = toProviderError(raw, request.signal);
        void this.deps.recordUsage?.({ providerId: model.providerId, model: model.model, purpose: request.purpose,
          status: error.kind === "cancelled" ? "cancelled" : error.kind === "rate_limited" ? "rate_limited" : error.kind === "timeout" ? "timeout" : "error",
          promptTokens: 0, completionTokens: 0, latencyMs: Date.now() - started, error: error.message.slice(0, 300) });
        if (error.kind === "cancelled") throw error;
        if (medium && isMediaFailure(error)) {
          // Only this model's media path is opened; its text path stays available.
          this.health.failMedia(model.id, medium);
          this.deps.emit?.({ type: "retry", model: model.model, attempt: 1, delayMs: 0, reason: medium + "-unavailable" });
          last = error;
          continue;
        }
        if (!error.fallback) throw error;
        this.health.fail(model.id, error.kind);
        last = error;
      }
    }
    throw last ?? new NoModelAvailable("No model completed the request.");
  }

  /**
   * Requests output that must validate against a zod schema. Uses native JSON-schema output when
   * the routed model supports it, otherwise instructs and parses. One repair round is attempted.
   */
  async structured<T>(request: GatewayRequest & { schema: z.ZodType<T>; name: string }): Promise<{ value: T; model: string }> {
    const jsonSchema = z.toJSONSchema(request.schema, { target: "draft-7", unrepresentable: "any" }) as Record<string, unknown>;
    delete jsonSchema.$schema;
    const instruction = "Respond with a single JSON value that conforms to this JSON Schema. Do not add prose or code fences.\n" +
      JSON.stringify(jsonSchema);
    const messages: ChatMessage[] = [...request.messages, { role: "user", content: instruction }];
    let result = await this.complete({ ...request, messages, schema: { name: request.name, schema: jsonSchema } });
    for (let round = 0; ; round++) {
      let issue: string;
      try {
        const parsed = request.schema.safeParse(parseJsonOutput(result.content));
        if (parsed.success) return { value: parsed.data, model: result.model };
        issue = parsed.error.issues.slice(0, 8).map((i) => (i.path.join(".") || "value") + ": " + i.message).join("\n");
      } catch (error) {
        issue = error instanceof Error ? error.message : String(error);
      }
      if (round >= 1) throw new ProviderError("invalid", "The model output did not match the required structure: " + issue.slice(0, 500));
      result = await this.complete({ ...request, preferred: result.model, messages: [...messages,
        { role: "assistant", content: result.content.slice(0, 20_000) },
        { role: "user", content: "That output is invalid:\n" + issue + "\nReturn the corrected JSON only." }],
        schema: { name: request.name, schema: jsonSchema } });
    }
  }
}

/** The input medium a request carries (images take precedence when both are present). */
export function mediumOf(messages: ChatMessage[]): Medium | null {
  let audio = false;
  for (const message of messages) {
    if (message.role !== "user" || typeof message.content === "string") continue;
    for (const part of message.content) { if (part.type === "image") return "vision"; if (part.type === "audio") audio = true; }
  }
  return audio ? "audio" : null;
}

/**
 * A failure of the provider's media path rather than the model: screening outages (503 "content safety
 * screening is temporarily unavailable"), or an endpoint without multimodal processing (400).
 */
export function isMediaFailure(error: ProviderError): boolean {
  return /safety|screening|multimodal|image|audio|vision|input_audio|media/i.test(error.message) &&
    (error.kind === "overloaded" || error.kind === "unsupported" || error.kind === "invalid");
}

/** Image or audio input cannot be processed now; callers must not claim anything was perceived. */
export class MediaUnavailable extends Error { constructor(message: string) { super(message); this.name = "MediaUnavailable"; } }

function describe(requirements: ModelRequirements) {
  const parts = Object.entries(requirements).filter(([key, value]) => value && key !== "role").map(([key]) => key);
  return (parts.join(", ") || "chat") + (requirements.role ? " (" + requirements.role + ")" : "");
}
