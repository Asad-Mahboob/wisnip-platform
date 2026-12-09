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
  coolingDown(modelId: string) {
    const until = this.cooldowns.get(modelId);
    if (until === undefined) return false;
    if (until <= this.now()) { this.cooldowns.delete(modelId); return false; }
    return true;
  }
}

export type RouteOptions = { preferred?: string | null; health?: ModelHealth; exclude?: Set<string> };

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

/** Returns candidates in the order they should be attempted. */
export function routeModels(models: ModelDescriptor[], requirements: ModelRequirements, options: RouteOptions = {}): ModelDescriptor[] {
  const role = requirements.role;
  const eligible = models.filter((model) => satisfies(model, requirements) && !options.exclude?.has(model.id));
  const score = (model: ModelDescriptor) => [
    options.preferred && (model.id === options.preferred || model.model === options.preferred) ? 0 : 1,
    options.health?.coolingDown(model.id) ? 1 : 0,
    role && model.roles.includes(role) ? 0 : 1,
    unreliable(model) ? 1 : 0,
    model.priority,
    // Measured fitness for this kind of task (benchmarks), before conventional size hints.
    -Math.round(10 * (measuredFit(model, role) ?? 0.5)),
    role === "fast" ? (model.probe.latencyMs ?? 60_000) : role && qualityRoles.includes(role) ? -sizeHint(model.model) : 0,
    model.probe.latencyMs ?? 60_000,
  ];
  return eligible.sort((a, b) => {
    const left = score(a), right = score(b);
    for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) return left[i] - right[i];
    return a.model.localeCompare(b.model);
  });
}
