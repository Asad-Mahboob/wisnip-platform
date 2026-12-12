// Measures what a model actually supports on this account: chat, tool calling, JSON-schema
// output, image input and streaming. Results are stored with a timestamp and drive routing.
import { complete, type ProviderConnection } from "../providers/openai-compatible";
import { ProviderError } from "../providers/errors";
import { withRetry } from "../providers/retry";
import type { ModelProbe } from "../types";

// 8×8 solid red PNG.
const RED_PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGP4z8CAFWEXHbQSACj/P8Fu7N9hAAAAAElFTkSuQmCC";

/** 1 s, 16 kHz mono WAV of a 440 Hz tone, base64. */
function toneWav(): string {
  const rate = 16000, data = Buffer.alloc(rate * 2);
  for (let i = 0; i < rate; i++) data.writeInt16LE(Math.round(0.4 * 32767 * Math.sin(2 * Math.PI * 440 * i / rate)), i * 2);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + data.length, 4); h.write("WAVEfmt ", 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]).toString("base64");
}

/**
 * Audio is perceived only if the model describes a tone without saying it cannot hear it. Some endpoints
 * silently drop audio ("I don't see an audio clip") or pass the base64 through as text, which a text model
 * then reasons about; neither is perception.
 */
export function perceivedTone(text: string): boolean {
  return /tone|beep|sine|whistle/i.test(text) && !/don.t (see|hear|have)|no audio|not (see|hear)|base64|can.t (hear|listen)|attach|upload/i.test(text);
}

async function attempt<T>(run: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: ProviderError }> {
  try { return { ok: true, value: await withRetry(run, { policy: { attempts: 3, baseDelayMs: 1500, maxDelayMs: 10_000 } }) }; }
  catch (error) { return { ok: false, error: error instanceof ProviderError ? error : new ProviderError("network", String(error)) }; }
}

export async function probeModel(connection: ProviderConnection, model: string, signal?: AbortSignal): Promise<ModelProbe> {
  const base = { model, maxTokens: 300, temperature: 0, timeoutMs: 60_000, signal };
  const chat = await attempt(() => complete(connection, { ...base, messages: [{ role: "user", content: "Reply with exactly: OK" }] }));
  const probedAt = new Date().toISOString();
  if (!chat.ok) return { chat: false, tools: false, json: false, vision: false, stream: false, audio: false, error: chat.error.message.slice(0, 300), probedAt };
  const [tools, json, vision, stream, audio] = await Promise.all([
    attempt(() => complete(connection, { ...base, messages: [{ role: "user", content: "Use the tool to look up sodium (Na)." }],
      tools: [{ name: "lookup_element", description: "Look up a chemical element by symbol",
        parameters: { type: "object", properties: { symbol: { type: "string" } }, required: ["symbol"], additionalProperties: false } }] })),
    attempt(() => complete(connection, { ...base, messages: [{ role: "user", content: "Give the atomic number of carbon." }],
      schema: { name: "element", schema: { type: "object", properties: { element: { type: "string" }, atomicNumber: { type: "integer" } },
        required: ["element", "atomicNumber"], additionalProperties: false } } })),
    attempt(() => complete(connection, { ...base, messages: [{ role: "user", content: [
      { type: "text", text: "What single color fills this image? Answer with one word." }, { type: "image", url: RED_PIXEL }] }] })),
    attempt(() => complete(connection, { ...base, stream: true, maxTokens: 30, messages: [{ role: "user", content: "Count from 1 to 5." }] })),
    attempt(() => complete(connection, { ...base, maxTokens: 600, messages: [{ role: "user", content: [
      { type: "text", text: "Describe this audio clip in a few words: is it speech, music, a pure tone, or silence?" }, { type: "audio", data: toneWav(), format: "wav" }] }] })),
  ]);
  let jsonOk = false;
  if (json.ok) { try { jsonOk = (JSON.parse(json.value.content) as { atomicNumber?: unknown }).atomicNumber === 6; } catch { jsonOk = false; } }
  return {
    chat: true,
    tools: tools.ok && tools.value.toolCalls.some((call) => call.name === "lookup_element"),
    json: jsonOk,
    vision: vision.ok && /red/i.test(vision.value.content),
    stream: stream.ok && stream.value.content.length > 0,
    audio: audio.ok && perceivedTone(audio.value.content),
    latencyMs: chat.value.latencyMs,
    ...(tools.ok ? {} : { error: "tools: " + tools.error.message.slice(0, 120) }),
    probedAt,
  };
}
