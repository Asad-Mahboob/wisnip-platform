// Model benchmarks on the tasks Wisnip actually runs. Each task is verified objectively (valid JSON,
// sandbox-valid code, correct tool call, colours really seen), and timing separates time to first
// token from generation speed, so slow-but-steady models are distinguished from stalled ones.
// Results are stored in ai_model_benchmarks and feed routing.
import { deflateSync } from "node:zlib";
import type { SupabaseClient } from "@supabase/supabase-js";
import { crc32 } from "../../lib/zip.server";
import { joinContinuation } from "../gateway";
import { complete, parseJsonOutput, type CompletionRequest, type CompletionResult, type ProviderConnection } from "../providers/openai-compatible";
import { ProviderError, toProviderError } from "../providers/errors";
import { checkSceneCode, lintSceneRuntime } from "../tools/scene-code.server";
import type { ModelReliability, ModelRole } from "../types";

export type BenchmarkTask = "chat" | "science" | "storytelling" | "json" | "tools" | "code" | "canvas" | "glsl" | "instruction" | "recovery" | "context" | "long-output" | "vision" | "audio";
export const BENCHMARK_TASKS: BenchmarkTask[] = ["chat", "science", "storytelling", "json", "tools", "code", "canvas", "glsl", "instruction", "recovery", "context", "long-output", "vision", "audio"];
/** Which routing role a task measures. */
export const TASK_ROLE: Record<BenchmarkTask, ModelRole> = { chat: "fast", science: "reasoning", storytelling: "writing", json: "planning", tools: "reasoning", code: "coding", canvas: "coding", glsl: "coding", instruction: "evaluation", recovery: "reasoning", context: "fast", "long-output": "coding", vision: "vision", audio: "vision" };

export type BenchmarkResult = {
  model: string; task: BenchmarkTask; ok: boolean; score: number | null; latencyMs: number; firstTokenMs: number | null;
  tokensPerSecond: number | null; promptTokens: number; completionTokens: number; finishReason: string | null;
  errorKind: string | null; continuations: number; details: Record<string, unknown>;
};

/** Runs independent model audits with a small, explicit concurrency bound. */
export async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const output = new Array<R>(items.length);
  let next = 0;
  async function worker() {
    for (;;) {
      const index = next++;
      if (index >= items.length) return;
      output[index] = await fn(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), items.length) }, () => worker()));
  return output;
}

// --- A two-colour test image: a model that sees must tell left from right --------------------------
function png(width: number, height: number, pixel: (x: number, y: number) => [number, number, number]) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 3 + 1)] = 0;
    for (let x = 0; x < width; x++) { const [r, g, b] = pixel(x, y); raw.set([r, g, b], y * (width * 3 + 1) + 1 + x * 3); }
  }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const out = Buffer.alloc(8 + data.length + 4);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body) >>> 0, 8 + data.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header.set([8, 2, 0, 0, 0], 8);
  return "data:image/png;base64," + Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]).toString("base64");
}
/** Left half blue, right half yellow, with a white circle in the top-right quadrant. */
export const VISION_TEST_IMAGE = png(64, 32, (x, y) => {
  if ((x - 48) ** 2 + (y - 8) ** 2 < 25) return [255, 255, 255];
  return x < 32 ? [20, 60, 220] : [240, 210, 20];
});

type Timed = { result: CompletionResult; firstTokenMs: number | null };
async function timed(connection: ProviderConnection, request: CompletionRequest, fn = complete): Promise<Timed> {
  const started = Date.now();
  let first: number | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ProviderError("timeout", `Benchmark task exceeded ${request.timeoutMs ?? 300_000} ms.`)), request.timeoutMs ?? 300_000);
  });
  try {
    const result = await Promise.race([fn(connection, { ...request, onDelta: () => { first ??= Date.now() - started; } }), timeout]);
    return { result, firstTokenMs: first };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const LONG_PROMPT = "Write a complete, self-contained JavaScript module (no imports) that exports 40 small, documented pure functions for " +
  "2D vector and colour math (add, sub, scale, dot, lerp, clamp, hsl-to-rgb, …). Each function has a JSDoc comment and a short body. " +
  "Reply with one ```js code block only.";

const CODE_PROMPT = "Write a Wisnip scene: one ES module whose default export is a React component with props { time, width, height }. " +
  "Use three.js imperatively: create a WebGLRenderer once in a useLayoutEffect keyed on [width, height] (dispose on cleanup), and in a second " +
  "useLayoutEffect keyed on [time] rotate a lit icosahedron by time and render. Return a <canvas> with a ref. Allowed imports: react, three. " +
  "No Date.now, performance.now, requestAnimationFrame or THREE.Clock. Reply with one ```jsx code block only.";

const TASK_PROMPTS: Record<Exclude<BenchmarkTask, "chat" | "json" | "tools" | "code" | "long-output" | "vision" | "audio">, string> = {
  science: "Explain why diffusion slows as concentration equalizes. Include the governing law and one falsifiable prediction in three sentences.",
  storytelling: "Write a six-sentence cinematic scene about a scientist discovering a signal under Antarctic ice. Use concrete camera direction and sensory detail.",
  canvas: "Write one JavaScript function that draws an animated 2D canvas scene with requestAnimationFrame, resize-safe coordinates, and no external libraries. Return one ```js code block only.",
  glsl: "Write a GLSL fragment shader for a procedural blue nebula using uv, time, smoothstep and fbm/noise. Return one ```glsl code block only.",
  instruction: "Return exactly the three words: BLUE MOON RISE. Do not add punctuation or explanation.",
  recovery: "The previous implementation failed with a WebGL context-loss error. Give a concise repair plan with exactly three numbered steps and mention resource disposal.",
  context: "Using only the supplied facts: Wisnip renders React scenes; scenes receive time, width and height. State the three facts as a JSON array of strings.",
};

/** Runs one task. Never throws: failures are results. */
export async function runTask(connection: ProviderConnection, model: string, task: BenchmarkTask,
  options: { signal?: AbortSignal; stream?: boolean; timeoutMs?: number; firstTokenTimeoutMs?: number; idleTimeoutMs?: number; completeFn?: typeof complete } = {}): Promise<BenchmarkResult> {
  const stream = options.stream ?? true;
  // Provider adapters should enforce their own timeout, but a hosted endpoint must never be able to
  // hold the complete audit open indefinitely. This outer signal also covers adapters that ignore
  // timeoutMs while waiting for a response body.
  const watchdog = AbortSignal.timeout(options.timeoutMs ?? 300_000);
  const signal = options.signal ? AbortSignal.any([options.signal, watchdog]) : watchdog;
  const base = { model, temperature: 0, signal, stream, timeoutMs: options.timeoutMs ?? 300_000,
    firstTokenTimeoutMs: stream ? options.firstTokenTimeoutMs ?? 120_000 : undefined, idleTimeoutMs: stream ? options.idleTimeoutMs ?? 75_000 : undefined };
  const fn = options.completeFn ?? complete;
  const started = Date.now();
  const empty = { promptTokens: 0, completionTokens: 0 };
  const finish = (t: Timed | null, ok: boolean, score: number | null, details: Record<string, unknown>, continuations = 0, usage = t?.result.usage ?? empty,
    errorKind: string | null = null): BenchmarkResult => {
    const latencyMs = Date.now() - started;
    const genMs = t?.firstTokenMs !== null && t?.firstTokenMs !== undefined ? latencyMs - t.firstTokenMs : latencyMs;
    return { model, task, ok, score, latencyMs, firstTokenMs: t?.firstTokenMs ?? null,
      tokensPerSecond: usage.completionTokens && genMs > 0 ? Math.round(10 * usage.completionTokens / (genMs / 1000)) / 10 : null,
      promptTokens: usage.promptTokens, completionTokens: usage.completionTokens, finishReason: t?.result.finishReason ?? null, errorKind, continuations, details };
  };
  try {
    switch (task) {
      case "chat": {
        const t = await timed(connection, { ...base, maxTokens: 2000, messages: [{ role: "user", content: "In one sentence, why is the sky blue?" }] }, fn);
        const ok = /scatter/i.test(t.result.content);
        return finish(t, ok, ok ? 10 : 0, { reply: t.result.content.slice(0, 300) });
      }
      case "science":
      case "storytelling":
      case "canvas":
      case "glsl":
      case "instruction":
      case "recovery":
      case "context": {
        const prompt = TASK_PROMPTS[task];
        const t = await timed(connection, { ...base, maxTokens: task === "storytelling" ? 1800 : 1200,
          messages: [{ role: "user", content: prompt }] }, fn);
        const text = t.result.content.trim();
        let ok = text.length > 0;
        if (task === "science") ok = /diffusion|Fick|concentration|gradient/i.test(text) && /prediction|test|measure|therefore|approach(?:es)? zero|falsifiable/i.test(text);
        if (task === "storytelling") ok = text.split(/[.!?]+/).filter(Boolean).length >= 5 && /camera|close-up|wide|sound|light|ice/i.test(text);
        if (task === "canvas") ok = /canvas|getContext|requestAnimationFrame/i.test(text) && /```/.test(text);
        if (task === "glsl") ok = /gl_FragColor|fragment/i.test(text) && /smoothstep|noise|fbm/i.test(text) && /```/.test(text);
        if (task === "instruction") ok = text === "BLUE MOON RISE";
        if (task === "recovery") ok = /1\.|2\.|3\./.test(text) && /dispos/i.test(text);
        if (task === "context") { try { const value = parseJsonOutput(text); ok = Array.isArray(value) && value.length === 3 && value.every((item) => typeof item === "string"); } catch { ok = false; } }
        return finish(t, ok, ok ? 10 : 0, { reply: text.slice(0, 600) });
      }
      case "json": {
        const t = await timed(connection, { ...base, maxTokens: 1500, schema: { name: "scenes", schema: { type: "object", additionalProperties: false,
          required: ["scenes"], properties: { scenes: { type: "array", minItems: 3, maxItems: 3, items: { type: "object", additionalProperties: false,
            required: ["name", "seconds"], properties: { name: { type: "string" }, seconds: { type: "number" } } } } } } },
          messages: [{ role: "user", content: "Plan exactly 3 film scenes about photosynthesis. Respond with JSON {\"scenes\":[{\"name\":string,\"seconds\":number}]} only." }] }, fn);
        let ok = false;
        try { const v = parseJsonOutput(t.result.content) as { scenes?: { name?: unknown; seconds?: unknown }[] };
          ok = Array.isArray(v.scenes) && v.scenes.length === 3 && v.scenes.every((s) => typeof s.name === "string" && typeof s.seconds === "number"); } catch { ok = false; }
        return finish(t, ok, ok ? 10 : 0, { reply: t.result.content.slice(0, 400) });
      }
      case "tools": {
        const t = await timed(connection, { ...base, maxTokens: 2000, messages: [{ role: "user", content: "What is the melting point of sodium chloride? Use the tool." }],
          tools: [{ name: "lookup_property", description: "Look up a physical property of a substance.", parameters: { type: "object", additionalProperties: false,
            required: ["substance", "property"], properties: { substance: { type: "string" }, property: { type: "string", enum: ["melting_point", "boiling_point", "density"] } } } }] }, fn);
        const call = t.result.toolCalls.find((c) => c.name === "lookup_property");
        let ok = false;
        try { const a = JSON.parse(call?.arguments ?? "{}") as { substance?: string; property?: string };
          ok = a.property === "melting_point" && /sodium chloride|nacl|salt/i.test(a.substance ?? ""); } catch { ok = false; }
        return finish(t, ok, ok ? 10 : call ? 5 : 0, { call });
      }
      case "code": {
        const t = await timed(connection, { ...base, maxTokens: 6000, messages: [{ role: "user", content: CODE_PROMPT }] }, fn);
        const source = /```(?:jsx|js|javascript)?\s*\n([\s\S]*?)```/.exec(t.result.content)?.[1] ?? "";
        const check = source ? checkSceneCode({ language: "jsx", source }) : { ok: false as const, errors: ["no code block"] };
        const lint = source && check.ok ? lintSceneRuntime(source) : [];
        const ok = check.ok && !lint.length;
        return finish(t, ok, ok ? 10 : check.ok ? 5 : 0, { errors: check.ok ? lint : check.errors, bytes: source.length });
      }
      case "long-output": {
        // Deliberately capped below what the task needs: measures whether continuation completes it.
        // The cap leaves room for hidden reasoning (reasoning models spend part of every round on it).
        let t = await timed(connection, { ...base, maxTokens: 4000, messages: [{ role: "user", content: LONG_PROMPT }] }, fn);
        let content = t.result.content;
        const usage = { ...t.result.usage };
        let continuations = 0;
        while (["length", "stalled", "timeout"].includes(t.result.finishReason ?? "") && continuations < 6 && content.trim()) {
          continuations++;
          const next = await timed(connection, { ...base, maxTokens: 4000, messages: [{ role: "user", content: LONG_PROMPT }, { role: "assistant", content },
            { role: "user", content: "Your previous reply was cut off. Continue exactly from the last character you wrote. Do not repeat anything and do not open a new code fence." }] }, fn);
          const before = content.length;
          content = joinContinuation(content, next.result.content);
          if (content.length === before) { t = { result: { ...next.result, content }, firstTokenMs: t.firstTokenMs }; break; } // no progress
          usage.promptTokens += next.result.usage.promptTokens; usage.completionTokens += next.result.usage.completionTokens;
          t = { result: { ...next.result, content }, firstTokenMs: t.firstTokenMs };
        }
        const fences = (content.match(/```/g) ?? []).length;
        // Definitions in any style (export function, function + export list, const arrow).
        const functions = new Set([...content.matchAll(/(?:^|\n)\s*(?:export\s+)?(?:function\s+(\w+)|const\s+(\w+)\s*=\s*(?:\([^)]*\)|\w+)\s*=>)/g)].map((m) => m[1] ?? m[2])).size;
        const ok = fences >= 2 && fences % 2 === 0 && functions >= 30;
        return finish(t, ok, Math.min(10, Math.round(functions / 4)), { functions, fences, bytes: content.length }, continuations, usage);
      }
      case "vision": {
        const t = await timed(connection, { ...base, maxTokens: 2000, messages: [{ role: "user", content: [
          { type: "text", text: "Describe this image precisely: the colour of the left half, the colour of the right half, and where the small white shape is. Answer as JSON {\"left\":string,\"right\":string,\"shape\":string}." },
          { type: "image", url: VISION_TEST_IMAGE }] }] }, fn);
        const text = t.result.content.toLowerCase();
        let parsed: { left?: string; right?: string; shape?: string } = {};
        try { parsed = parseJsonOutput(t.result.content) as typeof parsed; } catch { /* scored from text */ }
        const left = /blue/.test((parsed.left ?? text).toLowerCase());
        const right = /yellow|gold/.test((parsed.right ?? text).toLowerCase());
        const shape = /(top|upper).*(right)|right.*(top|upper)/.test((parsed.shape ?? text).toLowerCase());
        const score = (left ? 4 : 0) + (right ? 4 : 0) + (shape ? 2 : 0);
        // An empty reply with no tokens at all means the endpoint silently dropped the image input.
        const unsupported = !t.result.content && !t.result.usage.completionTokens;
        return finish(t, left && right, score, { reply: t.result.content.slice(0, 300), left, right, shape }, 0, t.result.usage, unsupported ? "unsupported" : null);
      }
      case "audio": {
        const rate = 16000, data = Buffer.alloc(rate * 2);
        for (let i = 0; i < rate; i++) data.writeInt16LE(Math.round(0.4 * 32767 * Math.sin(2 * Math.PI * 440 * i / rate)), i * 2);
        const h = Buffer.alloc(44); h.write("RIFF", 0); h.writeUInt32LE(36 + data.length, 4); h.write("WAVEfmt ", 8); h.writeUInt32LE(16, 16);
        h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(data.length, 40);
        const t = await timed(connection, { ...base, maxTokens: 1200, messages: [{ role: "user", content: [
          { type: "text", text: "Classify this audio as speech, music, a pure tone, or silence. Answer with one label and no explanation." },
          { type: "audio", data: Buffer.concat([h, data]).toString("base64"), format: "wav" },
        ] }] }, fn);
        const text = t.result.content.trim().toLowerCase();
        const ok = /tone|beep|sine|whistle/.test(text) && !/cannot|can't|no audio|base64/.test(text);
        const unsupported = !text && !t.result.usage.completionTokens;
        return finish(t, ok, ok ? 10 : 0, { reply: text.slice(0, 300) }, 0, t.result.usage, unsupported ? "unsupported" : null);
      }
    }
  } catch (raw) {
    const error = raw instanceof ProviderError ? raw : toProviderError(raw, options.signal);
    return finish(null, false, 0, { error: error.message.slice(0, 300), status: error.status }, 0, empty, error.kind);
  }
}

export async function saveBenchmarks(db: SupabaseClient, providerId: string, results: BenchmarkResult[]) {
  if (!results.length) return;
  const { error } = await db.from("ai_model_benchmarks").insert(results.map((r) => ({ provider_id: providerId, model: r.model, task: r.task, ok: r.ok,
    score: r.score, latency_ms: r.latencyMs, prompt_tokens: r.promptTokens, completion_tokens: r.completionTokens, finish_reason: r.finishReason,
    error_kind: r.errorKind, details: { ...r.details, firstTokenMs: r.firstTokenMs, tokensPerSecond: r.tokensPerSecond, continuations: r.continuations } })));
  if (error) throw new Error(error.message);
}


/** Aggregates live usage (ai_model_reliability) and recent benchmarks into per-model reliability. */
export async function loadReliability(db: SupabaseClient, days = 30): Promise<Map<string, ModelReliability>> {
  const out = new Map<string, ModelReliability>();
  const get = (model: string) => { let r = out.get(model); if (!r) { r = { calls: 0, failures: 0, timeouts: 0, p50LatencyMs: null, roles: {} }; out.set(model, r); } return r; };
  const usage = await db.rpc("ai_model_reliability", { p_days: days });
  for (const row of (usage.data ?? []) as { model: string; calls: number; failures: number; timeouts: number; p50_latency_ms: number | null }[]) {
    const r = get(row.model);
    r.calls += Number(row.calls); r.failures += Number(row.failures); r.timeouts += Number(row.timeouts);
    r.p50LatencyMs = r.p50LatencyMs === null ? row.p50_latency_ms : Math.min(r.p50LatencyMs, row.p50_latency_ms ?? r.p50LatencyMs);
  }
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const benchmarks = await db.from("ai_model_benchmarks").select("model,task,ok,details").gte("created_at", since).limit(2000);
  const tally = new Map<string, { pass: number; n: number; ttft: number[] }>();
  for (const row of (benchmarks.data ?? []) as { model: string; task: BenchmarkTask; ok: boolean; details: { firstTokenMs?: number } }[]) {
    const key = row.model + "\u0000" + TASK_ROLE[row.task];
    const t = tally.get(key) ?? { pass: 0, n: 0, ttft: [] };
    t.n++; if (row.ok) t.pass++; if (typeof row.details?.firstTokenMs === "number") t.ttft.push(row.details.firstTokenMs);
    tally.set(key, t);
  }
  for (const [key, t] of tally) {
    const [model, role] = key.split("\u0000") as [string, ModelRole];
    const sorted = t.ttft.sort((a, b) => a - b);
    get(model).roles[role] = { passRate: t.pass / t.n, samples: t.n, firstTokenMs: sorted.length ? sorted[Math.floor(sorted.length / 2)] : null };
  }
  return out;
}
