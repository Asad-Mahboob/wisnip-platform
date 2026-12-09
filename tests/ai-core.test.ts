import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { Budget, BudgetExceeded, normalizeBudget } from "../app/ai/budget";
import { ModelGateway } from "../app/ai/gateway";
import { createAssistantExecutor } from "../app/ai/jobs/assistant-executor.server";
import { JobRunner } from "../app/ai/jobs/runner";
import { ModelHealth, routeModels, sizeHint } from "../app/ai/models/router";
import { MemoryAiStore } from "../app/ai/persistence/memory-store";
import { classifyHttpError, ProviderError } from "../app/ai/providers/errors";
import { complete, parseJsonOutput, type CompletionRequest, type CompletionResult } from "../app/ai/providers/openai-compatible";
import { withRetry } from "../app/ai/providers/retry";
import { authorizeCall, defineTool, ToolDenied, ToolRegistry, type AiCapability } from "../app/ai/tools/registry";
import type { ModelDescriptor } from "../app/ai/types";

const model = (name: string, probe: ModelDescriptor["probe"], extra: Partial<ModelDescriptor> = {}): ModelDescriptor => ({
  id: name, providerId: "test", model: name, label: "", enabled: true, declared: {}, probe, roles: [], priority: 100,
  contextWindow: null, maxOutputTokens: null, ...extra,
});
const full = { chat: true, tools: true, json: true, vision: false, stream: true, latencyMs: 500 };
const result = (content: string, toolCalls: CompletionResult["toolCalls"] = []): CompletionResult => ({
  content, reasoning: "", toolCalls, usage: { promptTokens: 10, completionTokens: 5 }, finishReason: "stop", model: "m", latencyMs: 5,
});
const fastRetry = { attempts: 3, baseDelayMs: 1, maxDelayMs: 2 };

describe("model routing", () => {
  it("routes by measured capability, never by assumption", () => {
    const models = [model("text-only", { ...full, latencyMs: 100 }), model("vision", { ...full, vision: true, latencyMs: 900 }),
      model("broken", { chat: false, error: "404" }), model("disabled", { ...full, vision: true }, { enabled: false })];
    expect(routeModels(models, { vision: true }).map((m) => m.id)).toEqual(["vision"]);
    expect(routeModels(models, { tools: true }).map((m) => m.id)).toEqual(["text-only", "vision"]);
    const declared = model("declared", { ...full }, { declared: { tools: false } });
    expect(routeModels([declared], { tools: true })).toHaveLength(0);
  });

  it("orders by role, priority, then size or latency, and skips cooling-down models", () => {
    const models = [model("a-8b", full), model("b-120b", { ...full, latencyMs: 2000 }), model("c-4b", { ...full, latencyMs: 100 }, { roles: ["coding"] })];
    expect(routeModels(models, { role: "reasoning" })[0].id).toBe("b-120b");
    expect(routeModels(models, { role: "fast" })[0].id).toBe("c-4b");
    expect(routeModels(models, { role: "coding" })[0].id).toBe("c-4b");
    expect(routeModels(models, {}, { preferred: "a-8b" })[0].id).toBe("a-8b");
    const health = new ModelHealth();
    health.fail("b-120b", "overloaded");
    expect(routeModels(models, { role: "reasoning" }, { health }).map((m) => m.id).at(-1)).toBe("b-120b");
    expect(sizeHint("nvidia/nemotron-3.5-bolt-e4b")).toBe(4);
    expect(sizeHint("nvidia/nemotron-3-ultra-550b-a55b")).toBe(550);
  });
});

describe("provider errors and retries", () => {
  it("classifies rate limits, overload, unavailability and unsupported features", () => {
    expect(classifyHttpError(429, "slow down", "2")).toMatchObject({ kind: "rate_limited", retryAfterMs: 2000, retryable: true });
    expect(classifyHttpError(503, "queue max_wait_ms limit reached", null)).toMatchObject({ kind: "overloaded", retryable: true });
    expect(classifyHttpError(404, "Function not found for account", null)).toMatchObject({ kind: "unavailable", retryable: false, fallback: true });
    expect(classifyHttpError(400, "multimodal processing is not enabled", null)).toMatchObject({ kind: "unsupported", fallback: true });
    expect(classifyHttpError(400, "bad request", null)).toMatchObject({ kind: "invalid", fallback: false });
  });

  it("retries transient failures with backoff and stops on permanent ones", async () => {
    const flaky = vi.fn().mockRejectedValueOnce(new ProviderError("rate_limited", "429", 429, 1)).mockResolvedValue("ok");
    const retries: number[] = [];
    await expect(withRetry(flaky, { policy: fastRetry, onRetry: (_e, attempt) => retries.push(attempt) })).resolves.toBe("ok");
    expect(retries).toEqual([1]);
    const permanent = vi.fn().mockRejectedValue(new ProviderError("invalid", "bad"));
    await expect(withRetry(permanent, { policy: fastRetry })).rejects.toMatchObject({ kind: "invalid" });
    expect(permanent).toHaveBeenCalledTimes(1);
    const always = vi.fn().mockRejectedValue(new ProviderError("overloaded", "503"));
    await expect(withRetry(always, { policy: fastRetry })).rejects.toMatchObject({ kind: "overloaded" });
    expect(always).toHaveBeenCalledTimes(3);
  });

  it("parses streamed content, reasoning and fragmented tool calls", async () => {
    const chunks = [
      { choices: [{ delta: { reasoning_content: "Thinking" } }] },
      { choices: [{ delta: { content: "Hel" } }] },
      { choices: [{ delta: { content: "lo", tool_calls: [{ index: 0, id: "c1", function: { name: "look", arguments: "{\"sym" } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: "bol\":\"Na\"}" } }] }, finish_reason: "tool_calls" }] },
      { choices: [], usage: { prompt_tokens: 12, completion_tokens: 7 } },
    ];
    const body = chunks.map((c) => "data: " + JSON.stringify(c) + "\n\n").join("") + "data: [DONE]\n\n";
    const fetcher = vi.fn().mockResolvedValue(new Response(body, { headers: { "content-type": "text/event-stream" } }));
    const deltas: string[] = [];
    const output = await complete({ baseUrl: "https://x.test/v1", apiKey: "k", fetch: fetcher }, {
      model: "m", stream: true, messages: [{ role: "user", content: "hi" }], onDelta: (d) => d.text && deltas.push(d.text) });
    expect(output).toMatchObject({ content: "Hello", reasoning: "Thinking", finishReason: "tool_calls", usage: { promptTokens: 12, completionTokens: 7 } });
    expect(output.toolCalls).toEqual([{ id: "c1", name: "look", arguments: "{\"symbol\":\"Na\"}" }]);
    expect(deltas).toEqual(["Hel", "lo"]);
    const sent = JSON.parse(fetcher.mock.calls[0][1].body);
    expect(sent).toMatchObject({ stream: true, stream_options: { include_usage: true } });
    expect(fetcher.mock.calls[0][1].headers.Authorization).toBe("Bearer k");
  });

  it("extracts JSON from fenced or chatty output", () => {
    expect(parseJsonOutput("```json\n{\"a\":1}\n```")).toEqual({ a: 1 });
    expect(parseJsonOutput("Sure! {\"a\": {\"b\": \"}\"}} done")).toEqual({ a: { b: "}" } });
    expect(() => parseJsonOutput("no json")).toThrow(ProviderError);
  });
});

describe("model gateway", () => {
  it("falls back across models, records usage and enforces the budget", async () => {
    const usage: string[] = [];
    const completeFn = vi.fn(async (_c: unknown, request: CompletionRequest) => {
      if (request.model === "first") throw new ProviderError("unavailable", "404");
      return result("from " + request.model);
    });
    const budget = new Budget({ ...normalizeBudget({}), maxModelCallsPerJob: 3 }, Date.now());
    const gateway = new ModelGateway({ models: async () => [model("first", full, { priority: 1 }), model("second", full, { priority: 2 })],
      connection: () => ({ baseUrl: "https://x.test", apiKey: "k" }), completeFn, budget, retry: fastRetry, health: new ModelHealth(),
      recordUsage: (r) => { usage.push(r.model + ":" + r.status); } });
    const answer = await gateway.complete({ purpose: "test", messages: [{ role: "user", content: "x" }] });
    expect(answer.content).toBe("from second");
    expect(usage).toEqual(["first:error", "second:ok"]);
    await gateway.complete({ purpose: "test", messages: [{ role: "user", content: "x" }] });
    await expect(gateway.complete({ purpose: "test", messages: [{ role: "user", content: "x" }] })).rejects.toBeInstanceOf(BudgetExceeded);
  });

  it("falls back immediately when a model exceeds the request deadline", async () => {
    const completeFn = vi.fn(async (_c: unknown, request: CompletionRequest) => {
      if (request.model === "slow") throw new ProviderError("timeout", "The model request timed out.");
      return result("fast answer");
    });
    const gateway = new ModelGateway({ models: async () => [model("slow", full, { priority: 1 }), model("fast", full, { priority: 2 })],
      connection: () => ({ baseUrl: "x", apiKey: "k" }), completeFn, retry: fastRetry, health: new ModelHealth() });
    expect((await gateway.complete({ purpose: "t", messages: [] })).content).toBe("fast answer");
    expect(completeFn.mock.calls.map((c) => (c[1] as CompletionRequest).model)).toEqual(["slow", "fast"]);
  });

  it("does not fall back on cancellation or invalid requests", async () => {
    const completeFn = vi.fn().mockRejectedValue(new ProviderError("invalid", "bad"));
    const gateway = new ModelGateway({ models: async () => [model("a", full), model("b", full)], connection: () => ({ baseUrl: "x", apiKey: "k" }),
      completeFn, retry: fastRetry, health: new ModelHealth() });
    await expect(gateway.complete({ purpose: "t", messages: [] })).rejects.toMatchObject({ kind: "invalid" });
    expect(completeFn).toHaveBeenCalledTimes(1);
  });

  it("validates structured output and repairs once", async () => {
    const replies = ["{\"count\": \"three\"}", "{\"count\": 3}"];
    const completeFn = vi.fn(async () => result(replies.shift()!));
    const gateway = new ModelGateway({ models: async () => [model("a", full)], connection: () => ({ baseUrl: "x", apiKey: "k" }), completeFn, health: new ModelHealth() });
    const { value } = await gateway.structured({ purpose: "t", name: "c", schema: z.object({ count: z.number() }), messages: [] });
    expect(value).toEqual({ count: 3 });
    expect(completeFn).toHaveBeenCalledTimes(2);
    expect((completeFn.mock.calls[0] as unknown as [unknown, CompletionRequest])[1].schema?.name).toBe("c");
  });

  it("reports when no model satisfies the requirements", async () => {
    const gateway = new ModelGateway({ models: async () => [model("a", full)], connection: () => null, health: new ModelHealth() });
    await expect(gateway.complete({ purpose: "t", requirements: { vision: true }, messages: [] })).rejects.toThrow(/No enabled model/);
  });
});

// ---------------------------------------------------------------------------
// Tools, graph and runner
// ---------------------------------------------------------------------------
const executions: string[] = [];
let fragileFailures = 0;
const testTools = new ToolRegistry([
  defineTool({ name: "fragile", description: "Read that may lose its session", risk: "read", capability: "ai.use", input: z.strictObject({}),
    async run() {
      if (fragileFailures > 0) { fragileFailures--; throw Object.assign(new Error("session expired"), { name: "CredentialsUnavailable" }); }
      executions.push("fragile"); return { ok: true, summary: "ok" };
    } }),
  defineTool({ name: "lookup", description: "Read", risk: "read", capability: "ai.use", input: z.strictObject({ q: z.string() }),
    async run(input) { executions.push("lookup:" + input.q); return { ok: true, summary: "found " + input.q }; } }),
  defineTool({ name: "make_draft", description: "Draft", risk: "draft", capability: "ai.use", input: z.strictObject({ title: z.string() }),
    async run(input) { executions.push("draft:" + input.title); return { ok: true, summary: "drafted" }; } }),
  defineTool({ name: "publish_it", description: "Publish", risk: "sensitive", capability: "content.publish", input: z.strictObject({ id: z.string() }),
    async preview(input) { return { publishes: input.id }; },
    async run(input) { executions.push("publish:" + input.id); return { ok: true, summary: "published" }; } }),
]);
const everything = new Set<AiCapability>(["ai.use", "ai.agent", "content.publish"]);

describe("tool authorization", () => {
  it("enforces modes, capabilities and argument validation on model output", () => {
    expect(testTools.specs("ask", everything).map((t) => t.name)).toEqual(["fragile", "lookup"]);
    expect(testTools.specs("agent", everything).map((t) => t.name)).toEqual(["fragile", "lookup", "make_draft", "publish_it"]);
    expect(testTools.specs("agent", new Set<AiCapability>(["ai.use"])).map((t) => t.name)).toEqual(["fragile", "lookup"]);
    expect(() => authorizeCall(testTools, "make_draft", "{\"title\":\"x\"}", "ask", everything)).toThrow(/not available in ask mode/);
    expect(() => authorizeCall(testTools, "make_draft", "{\"title\":\"x\"}", "plan", everything)).toThrow(ToolDenied);
    expect(() => authorizeCall(testTools, "publish_it", "{\"id\":\"1\"}", "agent", new Set<AiCapability>(["ai.use", "ai.agent"]))).toThrow(/not authorized/);
    expect(() => authorizeCall(testTools, "drop_tables", "{}", "agent", everything)).toThrow(/Unknown tool/);
    expect(() => authorizeCall(testTools, "lookup", "{\"q\":1}", "agent", everything)).toThrow(/Invalid arguments/);
    expect(() => authorizeCall(testTools, "lookup", "{\"q\":\"a\",\"sql\":\"drop\"}", "agent", everything)).toThrow(/Invalid arguments/);
  });
});

type Script = (request: CompletionRequest) => Promise<CompletionResult> | CompletionResult;

function harness(script: Script, options: { credentialFailure?: () => boolean } = {}) {
  const store = new MemoryAiStore();
  store.models = [model("scripted", full)];
  const gateway = (x: { emit: (e: never) => void }) => new ModelGateway({ models: async () => store.models, connection: () => ({ baseUrl: "x", apiKey: "k" }),
    completeFn: async (_c, request) => script(request), retry: fastRetry, health: new ModelHealth(), emit: x.emit });
  const makeRunner = (workerId: string) => new JobRunner({
    workerId, renewEveryMs: 10, flushEveryMs: 5,
    environment: () => {
      if (options.credentialFailure?.()) throw new Error("no credentials");
      return { store, db: {} as never };
    },
    executors: { assistant: createAssistantExecutor({ gateway, tools: testTools, capabilities: () => everything }) },
    isCredentialError: (error) => error instanceof Error && error.name === "CredentialsUnavailable",
  });
  return { store, makeRunner };
}

async function settle(store: MemoryAiStore, jobId: string, statuses: string[], ms = 5000) {
  const until = Date.now() + ms;
  for (;;) {
    const job = await store.getJob(jobId);
    if (job && statuses.includes(job.status)) return job;
    if (Date.now() > until) throw new Error("Job stuck in " + job?.status + (job?.error ? ": " + job.error : ""));
    await new Promise((r) => setTimeout(r, 5));
  }
}

async function newJob(store: MemoryAiStore, mode: "ask" | "plan" | "agent", text: string) {
  const conversation = await store.createConversation({ title: "t", mode });
  await store.appendMessage({ conversationId: conversation.id, role: "user", content: text, parts: [], model: null, jobId: null });
  return store.createJob({ kind: "assistant", mode, title: text, conversationId: conversation.id,
    input: { conversationId: conversation.id, messages: [{ role: "user", content: text }] } });
}

const call = (id: string, name: string, args: unknown) => ({ id, name, arguments: JSON.stringify(args) });

describe("assistant graph and durable runner", () => {
  it("answers in Ask mode using read tools and persists the reply", async () => {
    executions.length = 0;
    const { store, makeRunner } = harness((request) => {
      const last = request.messages.at(-1)!;
      return last.role === "tool" ? result("Sodium is element 11.") : result("", [call("c1", "lookup", { q: "Na" })]);
    });
    const job = await newJob(store, "ask", "What is Na?");
    const runner = makeRunner("w1");
    const events: string[] = [];
    runner.subscribe(job.id, (e) => events.push(e.type));
    runner.start(store.userId, job.id);
    await settle(store, job.id, ["succeeded"]);
    expect(executions).toEqual(["lookup:Na"]);
    expect(events).toEqual(expect.arrayContaining(["status", "model", "tool.start", "tool.end", "message"]));
    const messages = await store.listMessages(job.conversationId!);
    expect(messages.at(-1)).toMatchObject({ role: "assistant", content: "Sodium is element 11." });
    expect(store.events.some((e) => e.type === "delta")).toBe(false);
  });

  it("refuses mutating tools that a model calls in Ask mode", async () => {
    executions.length = 0;
    const { store, makeRunner } = harness((request) => request.messages.at(-1)!.role === "tool"
      ? result("I cannot change anything in Ask mode.") : result("", [call("c1", "make_draft", { title: "x" })]));
    const job = await newJob(store, "ask", "Make a draft");
    makeRunner("w1").start(store.userId, job.id);
    await settle(store, job.id, ["succeeded"]);
    expect(executions).toEqual([]);
    expect(store.events.find((e) => e.type === "tool.end")).toMatchObject({ ok: false });
  });

  it("pauses for approval, then executes each tool exactly once", async () => {
    executions.length = 0;
    const { store, makeRunner } = harness((request) => {
      const tools = request.messages.filter((m) => m.role === "tool").length;
      if (tools === 0) return result("", [call("c1", "make_draft", { title: "Atoms" }), call("c2", "publish_it", { id: "p1" })]);
      return result("Drafted and published.");
    });
    const job = await newJob(store, "agent", "Draft and publish");
    const runner = makeRunner("w1");
    runner.start(store.userId, job.id);
    await settle(store, job.id, ["waiting_approval"]);
    expect(executions).toEqual(["draft:Atoms"]);
    const [approval] = await store.listApprovals(job.id);
    expect(approval).toMatchObject({ tool: "publish_it", status: "pending", arguments: { id: "p1" }, preview: { publishes: "p1" } });

    await store.decideApproval(approval.id, true, "");
    await store.updateJob(job.id, { status: "queued" });
    makeRunner("w2").start(store.userId, job.id);
    await settle(store, job.id, ["succeeded"]);
    expect(executions).toEqual(["draft:Atoms", "publish:p1"]);
    expect(store.auditLog).toHaveLength(2);
  });

  it("does not execute a rejected action", async () => {
    executions.length = 0;
    const { store, makeRunner } = harness((request) => request.messages.some((m) => m.role === "tool")
      ? result("Understood, not published.") : result("", [call("c1", "publish_it", { id: "p9" })]));
    const job = await newJob(store, "agent", "Publish p9");
    makeRunner("w1").start(store.userId, job.id);
    await settle(store, job.id, ["waiting_approval"]);
    const [approval] = await store.listApprovals(job.id);
    await store.decideApproval(approval.id, false, "Not yet");
    await store.updateJob(job.id, { status: "queued" });
    makeRunner("w1").start(store.userId, job.id);
    await settle(store, job.id, ["succeeded"]);
    expect(executions).toEqual([]);
    expect(store.events.filter((e) => e.type === "tool.end").at(-1)).toMatchObject({ ok: false, summary: expect.stringContaining("Not yet") });
  });

  it("resumes from the last checkpoint after losing its worker, without repeating completed work", async () => {
    executions.length = 0;
    fragileFailures = 1;
    const { store, makeRunner } = harness((request) => {
      const tools = request.messages.filter((m) => m.role === "tool").length;
      if (tools === 0) return result("", [call("c1", "make_draft", { title: "Once" })]);
      if (tools === 1) return result("", [call("c2", "fragile", {})]);
      return result("Done.");
    });
    const job = await newJob(store, "agent", "Draft once");
    makeRunner("w1").start(store.userId, job.id);
    const paused = await settle(store, job.id, ["waiting_for_worker"]);
    expect(paused.leaseOwner).toBeNull();
    expect(executions).toEqual(["draft:Once"]);
    const runner = makeRunner("w2");
    expect(await runner.recover(store.userId, store)).toBe(1);
    const done = await settle(store, job.id, ["succeeded"]);
    expect(done.attempts).toBe(2);
    expect(executions).toEqual(["draft:Once", "fragile"]);
    expect(store.checkpoints.filter((c) => c.threadId === job.id).length).toBeLessThanOrEqual(2);
  });

  it("cancels a running job promptly", async () => {
    const { store, makeRunner } = harness((request) => new Promise((_resolve, reject) => {
      request.signal?.addEventListener("abort", () => reject(new ProviderError("cancelled", "Cancelled.")));
    }));
    const job = await newJob(store, "ask", "Slow");
    const runner = makeRunner("w1");
    runner.start(store.userId, job.id);
    await settle(store, job.id, ["running"]);
    await runner.cancel(store, job.id);
    const cancelled = await settle(store, job.id, ["cancelled"]);
    expect(cancelled.finishedAt).toBeTruthy();
    await expect(store.updateJob(job.id, { status: "running" })).rejects.toThrow(/finished/);
  });

  it("bounds the job with its budget", () => {
    const now = vi.fn(() => 0);
    const budget = new Budget({ ...normalizeBudget({}), maxJobMinutes: 1, maxToolCallsPerJob: 1 }, 0, undefined, now);
    budget.chargeTool();
    expect(() => budget.chargeTool()).toThrow(BudgetExceeded);
    now.mockReturnValue(61_000);
    expect(() => budget.chargeModel()).toThrow(/minute budget/);
    expect(normalizeBudget({ maxRenderIterations: 99, maxConcurrentJobs: -1 })).toMatchObject({ maxRenderIterations: 10, maxConcurrentJobs: 1 });
  });
});
