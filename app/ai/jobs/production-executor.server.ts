import type { ModelGateway } from "../gateway";
import { briefSchema, buildProductionGraph, STAGES, type PipelineServices, type PipelineState } from "../pipeline/production-graph.server";
import type { AiCapability } from "../tools/registry";
import { toolContext } from "./assistant-executor.server";
import type { Executor, JobExecution } from "./runner";

export function createProductionExecutor(deps: {
  gateway: (x: JobExecution) => ModelGateway;
  capabilities: (x: JobExecution) => ReadonlySet<AiCapability>;
  services?: (x: JobExecution) => PipelineServices;
  sceneConcurrency?: number;
}): Executor {
  return async (x) => {
    // Production jobs are started only by an authorised request (unified) or by a legacy Agent job.
    if (x.job.mode !== "agent" && x.job.mode !== "unified") throw new Error("Production jobs must be started by an authorised request.");
    const brief = briefSchema.parse(x.job.input);
    const ctx = toolContext(x, deps.capabilities(x));
    const graph = buildProductionGraph({ gateway: deps.gateway(x), ctx, services: deps.services?.(x), sceneConcurrency: deps.sceneConcurrency,
      guidance: x.guidance }, x.checkpointer);
    const config = { configurable: { thread_id: x.job.id }, signal: x.signal, durability: "sync" as const, recursionLimit: 100 };
    const resuming = !!(await x.store.getCheckpoint(x.job.id, ""));
    if (resuming) x.emit({ type: "status", status: "running", message: "Resuming from the last completed stage." });
    const conversationId = (x.job.input as { conversationId?: string }).conversationId ?? x.job.conversationId;
    let state: PipelineState;
    try {
      state = await graph.invoke((resuming ? null : { brief }) as never, config) as PipelineState;
    } catch (error) {
      // At the time budget: stop, keep everything completed (checkpoint + saved draft) and say exactly where it stopped.
      if (!x.budget.expired && !(error instanceof Error && error.name === "BudgetExceeded")) throw error;
      const snapshot = await graph.getState({ configurable: { thread_id: x.job.id } }).catch(() => null);
      const values = (snapshot?.values ?? {}) as Partial<PipelineState>;
      const next = snapshot?.next?.[0]?.replace(/^run_/, "") ?? null;
      const completed = next ? STAGES.slice(0, Math.max(0, STAGES.indexOf(next as never))) : [];
      const reason = `Stopped at the ${Math.round((x.budget.deadline - x.budget.startedAt) / 60_000)}-minute budget` +
        (next ? ` before finishing "${next.replace(/_/g, " ")}".` : ".");
      const result = { incomplete: true, stoppedAt: next, completedStages: completed, productionId: values.productionId ?? null,
        version: values.version ?? null, title: values.objectives?.title ?? null, requirements: values.requirements ?? null,
        evaluation: values.evaluation ? { verdict: values.evaluation.verdict, mean: values.evaluation.mean } : null };
      if (conversationId) await x.store.appendMessage({ conversationId, role: "assistant", jobId: x.job.id, model: null, parts: [],
        content: reason + (values.productionId ? ` The draft saved so far is in Studio (v${values.version}).` : "") +
          " Completed stages are kept; resume the job with more time to continue from where it stopped." });
      return { status: "incomplete", result, reason };
    }
    const report = state.report ?? {};
    if (conversationId) {
      const r = report as { title?: string; evaluation?: { verdict: string; mean: number | null } | null; remainingIssues?: unknown[];
        compliance?: { status: string; requirement: string }[]; mode?: string; explorationJob?: string | null };
      const violated = r.compliance?.filter((c) => c.status === "violated").map((c) => c.requirement) ?? [];
      await x.store.appendMessage({ conversationId, role: "assistant", jobId: x.job.id, model: null, parts: [],
        content: `The ${r.mode ?? ""} draft **${r.title}** is ready for review in Studio` +
          (r.evaluation ? ` (evaluation: ${r.evaluation.verdict}${r.evaluation.mean !== null ? `, mean ${r.evaluation.mean}/10` : ""})` : "") + ". " +
          (violated.length ? `Requirements not met: ${violated.join(", ")}. ` : "") +
          (r.remainingIssues?.length ? `${r.remainingIssues.length} scene(s) still need attention. ` : "") +
          (r.explorationJob ? "The interactive Exploration is being produced by a separate job. " : "") +
          "Nothing has been published." });
    }
    return { status: "succeeded", result: report };
  };
}
