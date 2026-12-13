// Capability-based model routing. Capabilities come from administrator declarations or from
// measured probes; nothing here assumes what a model supports.
import { CAPABILITY_KEYS, type ModelCapabilities, type ModelDescriptor, type ModelRequirements, type ModelRole } from "../types";

export function effectiveCapabilities(model: ModelDescriptor): ModelCapabilities {
  return Object.fromEntries(CAPABILITY_KEYS.map((key) =>
    [key, model.declared[key] ?? model.probe[key] ?? false])) as ModelCapabilities;
}

export function isAvailable(model: ModelDescriptor): boolean {
  return model.enabled && effectiveCapabilities(model).chat;
}

export function satisfies(model: ModelDescriptor, requirements: ModelRequirements): boolean {
  const capabilities = effectiveCapabilities(model);
  return isAvailable(model) && CAPABILITY_KEYS.every((key) => !requirements[key] || capabilities[key]);
}

/**
 * A weak tie-breaker derived from conventional parameter counts in model identifiers
 * ("550b", "e4b", "30b-a3b"). It only orders otherwise equivalent candidates for quality-oriented
 * roles; administrators set roles and priorities to override it.
 */
export function sizeHint(model: string): number {
  const match = /(?:^|[-_/])e?(\d+(?:\.\d+)?)b(?:[-_]|$)/i.exec(model);
  return match ? Number(match[1]) : 0;
}

const qualityRoles: ModelRole[] = ["reasoning", "coding", "planning", "writing", "evaluation"];

/** In-process circuit breaker so a failing model is skipped for a while. */
export class ModelHealth {
  private cooldowns = new Map<string, number>();
  constructor(private now: () => number = Date.now) {}
  fail(modelId: string, kind: string) {
    const ms = kind === "unavailable" || kind === "auth" ? 30 * 60_000 : kind === "unsupported" ? 0
      : kind === "rate_limited" ? 30_000 : 60_000;
    if (ms > 0) this.cooldowns.set(modelId, this.now() + ms);
  }
  succeed(modelId: string) { this.cooldowns.delete(modelId); }

  // Media-input circuits, per model and medium. A provider's image or audio path can fail (e.g. NVIDIA's
  // "content safety screening is temporarily unavailable" 503 on every image) while text works: only that
  // medium is opened, with exponential backoff (1, 2, 4, 8, then 15 minutes), so text keeps working and
  // media requests fail fast instead of burning retries.
  private media = new Map<string, { until: number; failures: number }>();
  private mediaCalls: number[] = [];
  failMedia(modelId: string, medium: Medium) {
    const key = modelId + ":" + medium;
    const failures = (this.media.get(key)?.failures ?? 0) + 1;
    this.media.set(key, { failures, until: this.now() + Math.min(15, 2 ** (failures - 1)) * 60_000 });
  }
  succeedMedia(modelId: string, medium: Medium) { this.media.delete(modelId + ":" + medium); }
  /** Milliseconds until the medium may be tried again on this model, or 0 when the circuit is closed. */
  mediaOpenFor(modelId: string, medium: Medium) {
    const entry = this.media.get(modelId + ":" + medium);
    return entry ? Math.max(0, entry.until - this.now()) : 0;
  }
  /**
   * Media request rate limit (per process): at most `limit` image/audio requests per minute. Returns how
   * long to wait before the next one may start (0 = go now; the slot is then taken).
   */
  mediaSlot(limit = 12): number {
    const now = this.now();
    this.mediaCalls = this.mediaCalls.filter((t) => now - t < 60_000);
    if (this.mediaCalls.length < limit) { this.mediaCalls.push(now); return 0; }
    return 60_000 - (now - this.mediaCalls[0]);
  }
  coolingDown(modelId: string) {
    const until = this.cooldowns.get(modelId);
    if (until === undefined) return false;
    if (until <= this.now()) { this.cooldowns.delete(modelId); return false; }
    return true;
  }
}

export type Medium = "vision" | "audio";
export type RouteOptions = {
  preferred?: string | null;
  health?: ModelHealth;
  exclude?: Set<string>;
  /** Simple work favours responsiveness; demanding work favours measured quality. */
  complexity?: "simple" | "standard" | "demanding";
  /** A soft latency target used to avoid known-slow candidates on inexpensive work. */
  budgetMs?: number;
};

/** Measured as unreliable: most recent live calls failed (enough samples to mean something). */
export function unreliable(model: ModelDescriptor) {
  const r = model.reliability;
  return !!r && r.calls >= 6 && r.failures / r.calls > 0.5;
}

/** Benchmark pass rate for the role (0–1), or null without enough samples. */
export function measuredFit(model: ModelDescriptor, role?: ModelRole) {
  const entry = role ? model.reliability?.roles[role] : undefined;
  return entry && entry.samples >= 2 ? entry.passRate : null;
}

export function routingReason(model: ModelDescriptor, requirements: ModelRequirements, options: RouteOptions = {}) {
  const role = requirements.role;
  const fit = measuredFit(model, role);
  const parts = [
    role ? `role=${role}` : "general chat",
    `capabilities=${Object.entries(effectiveCapabilities(model)).filter(([, value]) => value).map(([key]) => key).join(",")}`,
    fit === null ? "no benchmark history" : `measured fit=${Math.round(fit * 100)}%`,
  ];
  if (options.complexity) parts.push(`complexity=${options.complexity}`);
  if (options.budgetMs !== undefined) parts.push(`latency budget=${options.budgetMs}ms`);
  if (options.preferred && (model.id === options.preferred || model.model === options.preferred)) parts.push("explicitly selected");
  return parts.join("; ");
}

/** Returns candidates in the order they should be attempted. */
export function routeModels(models: ModelDescriptor[], requirements: ModelRequirements, options: RouteOptions = {}): ModelDescriptor[] {
  const role = requirements.role;
  const eligible = models.filter((model) => satisfies(model, requirements) && !options.exclude?.has(model.id));
  const score = (model: ModelDescriptor) => [
    options.preferred && (model.id === options.preferred || model.model === options.preferred) ? 0 : 1,
    options.health?.coolingDown(model.id) ? 1 : 0,
    options.budgetMs !== undefined && (model.probe.latencyMs ?? 60_000) > options.budgetMs ? 1 : 0,
    role && model.roles.includes(role) ? 0 : 1,
    unreliable(model) ? 1 : 0,
    // Measured fitness for this kind of task (benchmarks), before conventional size hints.
    -Math.round(10 * (measuredFit(model, role) ?? 0.5)),
    options.complexity === "demanding" && role && qualityRoles.includes(role) ? 0 : model.priority,
    options.complexity === "simple" || role === "fast" ? (model.probe.latencyMs ?? 60_000) : role && qualityRoles.includes(role) ? -sizeHint(model.model) : 0,
    options.complexity === "simple" ? (model.config?.costPer1kTokens ?? Number.MAX_SAFE_INTEGER) : 0,
    model.probe.latencyMs ?? 60_000,
  ];
  return eligible.sort((a, b) => {
    const left = score(a), right = score(b);
    for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) return left[i] - right[i];
    return a.model.localeCompare(b.model);
  });
}
