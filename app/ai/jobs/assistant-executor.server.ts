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
    budget: x.budget, render: x.render };
}

/** Builds the resume input for a graph paused at an approval, from the decision stored in the database. */
export async function resumeInput(x: JobExecution, pending: ApprovalRequest | undefined) {
  if (!pending) return null;
  const approvals = await x.store.listApprovals(x.job.id);
  const decided = approvals.filter((a) => a.status !== "pending" && a.tool === pending.tool).at(-1);
  if (!decided) return { reRequest: pending };
  const decision: ApprovalDecision = { approved: decided.status === "approved", note: decided.note,
    argumentsHash: decided.status === "approved" ? stableHash(decided.arguments) : "" };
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
      context: input.context, preferredModel: input.preferredModel }, x.checkpointer);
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
      await x.store.appendMessage({ conversationId: input.conversationId, role: "assistant", content: state.final || "(no response)",
        parts, model: null, jobId: x.job.id });
    return { status: "succeeded", result: { content: state.final } };
  };
}
