// Measures what a model actually supports on this account: chat, tool calling, JSON-schema
// output, image input and streaming. Results are stored with a timestamp and drive routing.
import { complete, type ProviderConnection } from "../providers/openai-compatible";
import { ProviderError } from "../providers/errors";
import { withRetry } from "../providers/retry";
import type { ModelProbe } from "../types";

// 8×8 solid red PNG.
const RED_PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGP4z8CAFWEXHbQSACj/P8Fu7N9hAAAAAElFTkSuQmCC";

async function attempt<T>(run: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: ProviderError }> {
  try { return { ok: true, value: await withRetry(run, { policy: { attempts: 3, baseDelayMs: 1500, maxDelayMs: 10_000 } }) }; }
  catch (error) { return { ok: false, error: error instanceof ProviderError ? error : new ProviderError("network", String(error)) }; }
}

export async function probeModel(connection: ProviderConnection, model: string, signal?: AbortSignal): Promise<ModelProbe> {
  const base = { model, maxTokens: 300, temperature: 0, timeoutMs: 60_000, signal };
  const chat = await attempt(() => complete(connection, { ...base, messages: [{ role: "user", content: "Reply with exactly: OK" }] }));
  const probedAt = new Date().toISOString();
  if (!chat.ok) return { chat: false, tools: false, json: false, vision: false, stream: false, error: chat.error.message.slice(0, 300), probedAt };
  const [tools, json, vision, stream] = await Promise.all([
    attempt(() => complete(connection, { ...base, messages: [{ role: "user", content: "Use the tool to look up sodium (Na)." }],
      tools: [{ name: "lookup_element", description: "Look up a chemical element by symbol",
        parameters: { type: "object", properties: { symbol: { type: "string" } }, required: ["symbol"], additionalProperties: false } }] })),
    attempt(() => complete(connection, { ...base, messages: [{ role: "user", content: "Give the atomic number of carbon." }],
      schema: { name: "element", schema: { type: "object", properties: { element: { type: "string" }, atomicNumber: { type: "integer" } },
        required: ["element", "atomicNumber"], additionalProperties: false } } })),
    attempt(() => complete(connection, { ...base, messages: [{ role: "user", content: [
      { type: "text", text: "What single color fills this image? Answer with one word." }, { type: "image", url: RED_PIXEL }] }] })),
    attempt(() => complete(connection, { ...base, stream: true, maxTokens: 30, messages: [{ role: "user", content: "Count from 1 to 5." }] })),
  ]);
  let jsonOk = false;
  if (json.ok) { try { jsonOk = (JSON.parse(json.value.content) as { atomicNumber?: unknown }).atomicNumber === 6; } catch { jsonOk = false; } }
  return {
    chat: true,
    tools: tools.ok && tools.value.toolCalls.some((call) => call.name === "lookup_element"),
    json: jsonOk,
    vision: vision.ok && /red/i.test(vision.value.content),
    stream: stream.ok && stream.value.content.length > 0,
    latencyMs: chat.value.latencyMs,
    ...(tools.ok ? {} : { error: "tools: " + tools.error.message.slice(0, 120) }),
    probedAt,
  };
}
