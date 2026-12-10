import { Command } from "@langchain/langgraph";
import type { ModelGateway } from "../gateway";
import { buildAssistantGraph, type ApprovalDecision, type ApprovalRequest, type AssistantState } from "../graphs/assistant.server";
import type { MessagePart } from "../persistence/store";
import { stableHash, type AiCapability, type ToolContext, type ToolRegistry } from "../tools/registry";
import type { AiMode, AiPageContext, ChatMessage } from "../types";
import type { Executor, JobExecution } from "./runner";

export type AssistantJobInput = {
  conversationId: string;
  messages: ChatMessage[];
  context?: AiPageContext | null;
  preferredModel?: string | null;
};

export function toolContext(x: JobExecution, capabilities: ReadonlySet<AiCapability>): ToolContext {
  return { db: x.db, userId: x.store.userId, jobId: x.job.id, store: x.store, signal: x.signal, capabilities, emit: x.emit,
    budget: x.budget, render: x.render, startJob: x.startJob };
}

/**
 * Builds the resume input for a graph paused at an approval. Only the job's most recent approval
 * can answer the pending request, and only if it was decided for exactly these arguments.
 */
export async function resumeInput(x: JobExecution, pending: ApprovalRequest | undefined) {
  if (!pending) return null;
  const latest = (await x.store.listApprovals(x.job.id)).at(-1);
  if (!latest || latest.status === "pending" || latest.tool !== pending.tool || stableHash(latest.arguments) !== pending.argumentsHash)
    return { reRequest: pending };
  // Each decision answers one request: record it as consumed before resuming.
  const consumed = (await x.store.getArtifact<string[]>(x.job.id, "plan", "consumed-approvals")) ?? [];
  if (consumed.includes(latest.id)) return { reRequest: pending };
  await x.store.putArtifact(x.job.id, "plan", "consumed-approvals", [...consumed, latest.id].slice(-200));
  const decision: ApprovalDecision = { approved: latest.status === "approved", note: latest.note, argumentsHash: pending.argumentsHash };
  return { command: new Command({ resume: decision }) };
}

export function createAssistantExecutor(deps: {
  gateway: (x: JobExecution) => ModelGateway;
  tools: ToolRegistry;
  capabilities: (x: JobExecution) => ReadonlySet<AiCapability>;
}): Executor {
  return async (x) => {
    const input = x.job.input as AssistantJobInput;
    const ctx = toolContext(x, deps.capabilities(x));
    const graph = buildAssistantGraph({ gateway: deps.gateway(x), tools: deps.tools, ctx, mode: x.job.mode as AiMode,
      context: input.context, preferredModel: input.preferredModel, guidance: x.guidance }, x.checkpointer);
    const config = { configurable: { thread_id: x.job.id }, signal: x.signal, durability: "sync" as const, recursionLimit: 120 };
    let run: unknown = { messages: input.messages };
    if (await x.store.getCheckpoint(x.job.id, "")) {
      const snapshot = await graph.getState(config);
      const pending = snapshot.tasks.flatMap((task) => task.interrupts.map((item) => item.value as ApprovalRequest))[0];
      const resume = await resumeInput(x, pending);
      if (resume && "reRequest" in resume) return { status: "interrupted", request: resume.reRequest! };
      run = resume?.command ?? null;
    }
    const state = await graph.invoke(run as never, config) as AssistantState & { __interrupt__?: { value: ApprovalRequest }[] };
    if (state.__interrupt__?.length) return { status: "interrupted", request: state.__interrupt__[0].value };
    const parts: MessagePart[] = state.messages.flatMap((message) => message.role === "tool"
      ? [{ type: "tool", callId: message.toolCallId, tool: message.name, ok: /"ok":true/.test(message.content),
        summary: (() => { try { return String((JSON.parse(message.content) as { summary?: string }).summary ?? "").slice(0, 300); } catch { return ""; } })() } as MessagePart]
      : []).slice(-40);
    if (input.conversationId)
      await x.store.appendMessage({ conversationId: input.conversationId, role: "assistant", content: state.final || ("The assistant ended without a final answer." +
        (parts.length ? ` Tools run: ${parts.map((p) => p.type === "tool" ? `${p.tool} (${p.ok ? "ok" : "failed"})` : "").filter(Boolean).join(", ")}.` : " No tools were run.") +
        " Ask me to continue."),
        parts, model: null, jobId: x.job.id });
    return { status: "succeeded", result: { content: state.final } };
  };
}
