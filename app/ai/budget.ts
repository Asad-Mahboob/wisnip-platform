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
  maxJobMinutes: 45, maxConcurrentJobs: 2, maxOutputTokens: 8192,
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
    maxOutputTokens: bounded("maxOutputTokens", 256, 32768),
  };
}

/** Execution budget. Usage persists with the job so resumed jobs keep counting. */
export class Budget {
  readonly usage: BudgetUsage;
  constructor(readonly limits: BudgetLimits, readonly startedAt: number, usage?: Partial<BudgetUsage>, private now = Date.now) {
    this.usage = { modelCalls: 0, toolCalls: 0, renderIterations: 0, promptTokens: 0, completionTokens: 0, ...usage };
  }
  get deadline() { return this.startedAt + this.limits.maxJobMinutes * 60_000; }
  checkTime() {
    if (this.now() > this.deadline) throw new BudgetExceeded(`The job exceeded its ${this.limits.maxJobMinutes}-minute budget.`);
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
