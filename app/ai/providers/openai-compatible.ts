// OpenAI-compatible chat completions client (NVIDIA API Catalog and similar endpoints).
// The credential is passed in by server code; this module never reads the environment.
import type { ChatMessage, ContentPart, TokenUsage, ToolCall } from "../types";
import { classifyHttpError, ProviderError, toProviderError } from "./errors";

export type ToolSpec = { name: string; description: string; parameters: Record<string, unknown> };

export type CompletionRequest = {
  model: string;
  messages: ChatMessage[];
  tools?: ToolSpec[];
  toolChoice?: "auto" | "none" | "required";
  schema?: { name: string; schema: Record<string, unknown> };
  maxTokens?: number;
  temperature?: number;
  stream?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
  onDelta?: (delta: { text?: string; reasoning?: string }) => void;
};

export type CompletionResult = {
  content: string;
  reasoning: string;
  toolCalls: ToolCall[];
  usage: TokenUsage;
  finishReason: string | null;
  model: string;
  latencyMs: number;
};

export type ProviderConnection = {
  baseUrl: string;
  apiKey: string;
  fetch?: typeof fetch;
};

function wirePart(part: ContentPart) {
  return part.type === "text" ? { type: "text", text: part.text }
    : { type: "image_url", image_url: { url: part.url, ...(part.detail ? { detail: part.detail } : {}) } };
}

export function toWireMessages(messages: ChatMessage[]) {
  return messages.map((message) => {
    switch (message.role) {
      case "system": return { role: "system", content: message.content };
      case "user": return { role: "user", content: typeof message.content === "string" ? message.content : message.content.map(wirePart) };
      case "assistant": return {
        role: "assistant",
        content: message.content || (message.toolCalls?.length ? null : ""),
        ...(message.toolCalls?.length ? { tool_calls: message.toolCalls.map((call) => ({
          id: call.id, type: "function", function: { name: call.name, arguments: call.arguments || "{}" },
        })) } : {}),
      };
      case "tool": return { role: "tool", tool_call_id: message.toolCallId, content: message.content };
    }
  });
}

export function buildBody(request: CompletionRequest) {
  return {
    model: request.model,
    messages: toWireMessages(request.messages),
    max_tokens: request.maxTokens ?? 4096,
    temperature: request.temperature ?? 0.3,
    ...(request.tools?.length ? {
      tools: request.tools.map((tool) => ({ type: "function", function: tool })),
      tool_choice: request.toolChoice ?? "auto",
    } : {}),
    ...(request.schema ? {
      response_format: { type: "json_schema", json_schema: { name: request.schema.name, strict: false, schema: request.schema.schema } },
    } : {}),
    ...(request.stream ? { stream: true, stream_options: { include_usage: true } } : {}),
  };
}

type WireToolCallDelta = { index?: number; id?: string; function?: { name?: string; arguments?: string } };

/** Accumulates streamed tool-call fragments by index. */
export class ToolCallAccumulator {
  private calls: { id: string; name: string; arguments: string }[] = [];
  add(deltas: WireToolCallDelta[] | undefined) {
    for (const delta of deltas ?? []) {
      const index = delta.index ?? this.calls.length;
      const call = this.calls[index] ??= { id: "", name: "", arguments: "" };
      if (delta.id) call.id = delta.id;
      if (delta.function?.name) call.name += delta.function.name;
      if (delta.function?.arguments) call.arguments += delta.function.arguments;
    }
  }
  result(): ToolCall[] {
    return this.calls.filter((call) => call.name).map((call, index) => ({
      id: call.id || "call_" + index, name: call.name, arguments: call.arguments || "{}",
    }));
  }
}

/** Parses an SSE byte stream into JSON payloads. */
export async function* sseEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<unknown> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary: number;
      while ((boundary = buffer.search(/\r?\n\r?\n/)) >= 0) {
        const block = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary).replace(/^\r?\n\r?\n/, "");
        const data = block.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
        if (!data) continue;
        if (data === "[DONE]") return;
        try { yield JSON.parse(data); } catch { /* ignore keep-alive or malformed fragments */ }
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export async function complete(connection: ProviderConnection, request: CompletionRequest): Promise<CompletionResult> {
  const started = Date.now();
  const timeout = AbortSignal.timeout(request.timeoutMs ?? 120_000);
  const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout;
  const fetcher = connection.fetch ?? fetch;
  let response: Response;
  try {
    response = await fetcher(connection.baseUrl.replace(/\/$/, "") + "/chat/completions", {
      method: "POST",
      signal,
      headers: { Authorization: "Bearer " + connection.apiKey, "Content-Type": "application/json", Accept: request.stream ? "text/event-stream" : "application/json" },
      body: JSON.stringify(buildBody(request)),
    });
  } catch (error) {
    throw toProviderError(error, request.signal);
  }
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw classifyHttpError(response.status, text, response.headers.get("retry-after"));
  }
  try {
    if (request.stream && response.body && response.headers.get("content-type")?.includes("event-stream")) {
      const calls = new ToolCallAccumulator();
      let content = "", reasoning = "", finishReason: string | null = null, model = request.model;
      const usage: TokenUsage = { promptTokens: 0, completionTokens: 0 };
      for await (const raw of sseEvents(response.body)) {
        const chunk = raw as { model?: string; usage?: { prompt_tokens?: number; completion_tokens?: number };
          choices?: { delta?: { content?: string | null; reasoning_content?: string | null; reasoning?: string | null; tool_calls?: WireToolCallDelta[] }; finish_reason?: string | null }[] };
        if (chunk.model) model = chunk.model;
        if (chunk.usage) {
          usage.promptTokens = chunk.usage.prompt_tokens ?? usage.promptTokens;
          usage.completionTokens = chunk.usage.completion_tokens ?? usage.completionTokens;
        }
        const choice = chunk.choices?.[0];
        if (!choice) continue;
        const thought = choice.delta?.reasoning_content ?? choice.delta?.reasoning;
        if (thought) { reasoning += thought; request.onDelta?.({ reasoning: thought }); }
        if (choice.delta?.content) { content += choice.delta.content; request.onDelta?.({ text: choice.delta.content }); }
        calls.add(choice.delta?.tool_calls);
        if (choice.finish_reason) finishReason = choice.finish_reason;
      }
      return { content, reasoning, toolCalls: calls.result(), usage, finishReason, model, latencyMs: Date.now() - started };
    }
    const body = await response.json() as { model?: string; usage?: { prompt_tokens?: number; completion_tokens?: number };
      choices?: { message?: { content?: string | null; reasoning_content?: string | null; reasoning?: string | null;
        tool_calls?: { id: string; function: { name: string; arguments: string } }[] }; finish_reason?: string | null }[] };
    const choice = body.choices?.[0];
    if (!choice?.message) throw new ProviderError("invalid", "The provider returned no completion.");
    const content = choice.message.content ?? "";
    if (content) request.onDelta?.({ text: content });
    return {
      content,
      reasoning: choice.message.reasoning_content ?? choice.message.reasoning ?? "",
      toolCalls: (choice.message.tool_calls ?? []).map((call) => ({ id: call.id, name: call.function.name, arguments: call.function.arguments || "{}" })),
      usage: { promptTokens: body.usage?.prompt_tokens ?? 0, completionTokens: body.usage?.completion_tokens ?? 0 },
      finishReason: choice.finish_reason ?? null,
      model: body.model ?? request.model,
      latencyMs: Date.now() - started,
    };
  } catch (error) {
    throw toProviderError(error, request.signal);
  }
}

export async function listModels(connection: ProviderConnection, signal?: AbortSignal): Promise<string[]> {
  const response = await (connection.fetch ?? fetch)(connection.baseUrl.replace(/\/$/, "") + "/models", {
    headers: { Authorization: "Bearer " + connection.apiKey }, signal: signal ?? AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw classifyHttpError(response.status, await response.text().catch(() => ""), response.headers.get("retry-after"));
  const body = await response.json() as { data?: { id?: unknown }[] };
  return (body.data ?? []).flatMap((item) => typeof item.id === "string" ? [item.id] : []).sort();
}

/** Extracts a JSON value from model output that may be fenced or surrounded by prose. */
export function parseJsonOutput(text: string): unknown {
  const trimmed = text.trim();
  try { return JSON.parse(trimmed); } catch { /* continue */ }
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fenced) { try { return JSON.parse(fenced[1]); } catch { /* continue */ } }
  const start = trimmed.search(/[[{]/);
  if (start >= 0) {
    const open = trimmed[start], close = open === "{" ? "}" : "]";
    let depth = 0, inString = false, escaped = false;
    for (let i = start; i < trimmed.length; i++) {
      const c = trimmed[i];
      if (inString) { if (escaped) escaped = false; else if (c === "\\") escaped = true; else if (c === '"') inString = false; continue; }
      if (c === '"') inString = true;
      else if (c === open) depth++;
      else if (c === close && --depth === 0) { try { return JSON.parse(trimmed.slice(start, i + 1)); } catch { break; } }
    }
  }
  throw new ProviderError("invalid", "The model did not return valid JSON.");
}
