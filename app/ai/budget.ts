export type BudgetLimits = {
  maxModelCallsPerJob: number;
  maxToolCallsPerJob: number;
  maxRenderIterations: number;
  maxJobMinutes: number;
  maxConcurrentJobs: number;
  maxOutputTokens: number;
};

export const defaultBudget: BudgetLimits = {
  maxModelCallsPerJob: 60, maxToolCallsPerJob: 80, maxRenderIterations: 3,
  maxJobMinutes: 45, maxConcurrentJobs: 2, maxOutputTokens: 131072,
};

export type BudgetUsage = { modelCalls: number; toolCalls: number; renderIterations: number; promptTokens: number; completionTokens: number };

export class BudgetExceeded extends Error {
  constructor(message: string) { super(message); this.name = "BudgetExceeded"; }
}

export function normalizeBudget(value: unknown): BudgetLimits {
  const input = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const bounded = (key: keyof BudgetLimits, min: number, max: number) => {
    const n = Number(input[key]);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : defaultBudget[key];
  };
  return {
    maxModelCallsPerJob: bounded("maxModelCallsPerJob", 1, 500),
    maxToolCallsPerJob: bounded("maxToolCallsPerJob", 0, 500),
    maxRenderIterations: bounded("maxRenderIterations", 0, 10),
    maxJobMinutes: bounded("maxJobMinutes", 1, 240),
    maxConcurrentJobs: bounded("maxConcurrentJobs", 1, 8),
    maxOutputTokens: bounded("maxOutputTokens", 256, 131072),
  };
}

/**
 * Execution budget. Usage persists with the job so resumed jobs keep counting. The deadline is
 * enforced actively: `signal` aborts in-flight model calls, renders and tools when time runs out,
 * so a job never overruns silently; `extend` moves the deadline while the job runs.
 */
export class Budget {
  readonly usage: BudgetUsage;
  private controller = new AbortController();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private extraMs = 0;
  constructor(readonly limits: BudgetLimits, readonly startedAt: number, usage?: Partial<BudgetUsage>, private now = Date.now) {
    this.usage = { modelCalls: 0, toolCalls: 0, renderIterations: 0, promptTokens: 0, completionTokens: 0, ...usage };
  }
  get deadline() { return this.startedAt + this.limits.maxJobMinutes * 60_000 + this.extraMs; }
  get remainingMs() { return Math.max(0, this.deadline - this.now()); }
  get expired() { return this.now() > this.deadline || this.controller.signal.aborted; }
  /** Aborts when the deadline passes. Created lazily; the timer is re-armed by extend(). */
  get signal(): AbortSignal {
    if (!this.timer && !this.controller.signal.aborted) this.arm();
    return this.controller.signal;
  }
  private arm() {
    if (this.timer) clearTimeout(this.timer);
    const ms = this.deadline - this.now();
    if (ms <= 0) { this.controller.abort(new BudgetExceeded(this.message())); return; }
    // setTimeout cannot exceed ~24.8 days; re-arm in steps for long budgets.
    this.timer = setTimeout(() => { this.timer = null; this.arm(); }, Math.min(ms, 2 ** 31 - 1));
    (this.timer as { unref?: () => void }).unref?.();
  }
  /** Adds time to a running job (live budget extension). Has no effect once the deadline has passed. */
  extend(minutes: number) {
    if (this.controller.signal.aborted) return false;
    this.extraMs += Math.max(0, minutes) * 60_000;
    if (this.timer) this.arm();
    return true;
  }
  /** Sets the total extension (from persisted job state). */
  setExtension(minutes: number) {
    const ms = Math.max(0, minutes) * 60_000;
    if (ms === this.extraMs || this.controller.signal.aborted) return;
    this.extraMs = ms;
    if (this.timer) this.arm();
  }
  dispose() { if (this.timer) clearTimeout(this.timer); this.timer = null; }
  private message() { return `The job reached its ${Math.round((this.limits.maxJobMinutes * 60_000 + this.extraMs) / 60_000)}-minute budget.`; }
  checkTime() {
    if (this.expired) throw new BudgetExceeded(this.message());
  }
  chargeModel() {
    this.checkTime();
    if (this.usage.modelCalls >= this.limits.maxModelCallsPerJob)
      throw new BudgetExceeded(`The job reached its limit of ${this.limits.maxModelCallsPerJob} model calls.`);
    this.usage.modelCalls++;
  }
  recordTokens(prompt: number, completion: number) {
    this.usage.promptTokens += prompt;
    this.usage.completionTokens += completion;
  }
  chargeTool() {
    this.checkTime();
    if (this.usage.toolCalls >= this.limits.maxToolCallsPerJob)
      throw new BudgetExceeded(`The job reached its limit of ${this.limits.maxToolCallsPerJob} tool calls.`);
    this.usage.toolCalls++;
  }
  /** Returns false when another refinement iteration is not allowed. */
  allowRenderIteration() {
    if (this.usage.renderIterations >= this.limits.maxRenderIterations) return false;
    this.usage.renderIterations++;
    return true;
  }
}
