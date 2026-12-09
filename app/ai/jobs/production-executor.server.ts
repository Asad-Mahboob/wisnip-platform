import type { ModelGateway } from "../gateway";
import { briefSchema, buildProductionGraph, type PipelineServices, type PipelineState } from "../pipeline/production-graph.server";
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
    if (x.job.mode !== "agent") throw new Error("Production jobs run in Agent mode.");
    const brief = briefSchema.parse(x.job.input);
    const ctx = toolContext(x, deps.capabilities(x));
    const graph = buildProductionGraph({ gateway: deps.gateway(x), ctx, services: deps.services?.(x), sceneConcurrency: deps.sceneConcurrency }, x.checkpointer);
    const config = { configurable: { thread_id: x.job.id }, signal: x.signal, durability: "sync" as const, recursionLimit: 80 };
    const resuming = !!(await x.store.getCheckpoint(x.job.id, ""));
    if (resuming) x.emit({ type: "status", status: "running", message: "Resuming from the last completed stage." });
    const state = await graph.invoke((resuming ? null : { brief }) as never, config) as PipelineState;
    const report = state.report ?? {};
    const conversationId = (x.job.input as { conversationId?: string }).conversationId ?? x.job.conversationId;
    if (conversationId) {
      const r = report as { title?: string; evaluation?: { score: number } | null; remainingIssues?: unknown[] };
      await x.store.appendMessage({ conversationId, role: "assistant", jobId: x.job.id, model: null, parts: [],
        content: `The draft **${r.title}** is ready for review in Studio` + (r.evaluation ? ` (evaluation ${r.evaluation.score}/10)` : "") +
          `. ${r.remainingIssues?.length ? `${r.remainingIssues.length} scene(s) still need attention. ` : ""}` +
          "Prepare narration audio in Studio before publishing; nothing has been published." });
    }
    return { status: "succeeded", result: report };
  };
}
