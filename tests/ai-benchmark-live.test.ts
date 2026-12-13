// Live model benchmark against the configured NVIDIA endpoint. Opt-in only:
//   WISNIP_LIVE_BENCH=1 npx vitest run tests/ai-benchmark-live.test.ts
// Writes build/ai-bench/results.json and a Markdown table; nothing is written to the database.
// Also reproduces the Kimi timeout investigation: the same long code task, non-streaming with a
// fixed total timeout (the previous code path) versus streaming with first-token/idle watchdogs.
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { BENCHMARK_TASKS, mapWithConcurrency, runTask, type BenchmarkResult } from "../app/ai/models/benchmark.server";
import { providerConnection } from "../app/ai/server/runtime.server";

if (existsSync(".env")) process.loadEnvFile(".env");
const live = process.env.WISNIP_LIVE_BENCH === "1" && !!process.env.NVIDIA_API_KEY;
const MODELS = (process.env.WISNIP_BENCH_MODELS ?? [
  "moonshotai/kimi-k3.1-pro", "nvidia/nemotron-3-ultra-550b-a55b", "poolside/laguna-xs-2.1", "nvidia/nemotron-3.5-super-vl-120b-a12b",
  "nvidia/nemotron-3.5-lightning-30b-a3b", "minimaxai/minimax-m3.1-flash", "mistralai/mistral-large-4-1t-a52b", "z-ai/glm-5.3-flash",
  "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
].join(",")).split(",").map((m) => m.trim()).filter(Boolean);
const TASKS = process.env.WISNIP_BENCH_TASKS ? BENCHMARK_TASKS.filter((t) => process.env.WISNIP_BENCH_TASKS!.split(",").includes(t)) : BENCHMARK_TASKS;
const TASK_TIMEOUT_MS = Number(process.env.WISNIP_BENCH_TIMEOUT_MS ?? 120_000);
const OUT = process.env.WISNIP_BENCH_OUT ?? "build/ai-bench/results";

it.runIf(live)("benchmarks models on Wisnip task types", { timeout: 45 * 60_000 }, async () => {
  const connection = providerConnection({ baseUrl: process.env.NVIDIA_BASE_URL || "https://integrate.api.nvidia.com/v1", apiKeyEnv: "NVIDIA_API_KEY", enabled: true })!;
  const results: (BenchmarkResult & { variant?: string })[] = [];
  await mapWithConcurrency(MODELS, 2, async (model) => {
    for (const task of TASKS) {
      const result = await runTask(connection, model, task, { stream: true, timeoutMs: TASK_TIMEOUT_MS, firstTokenTimeoutMs: Math.min(120_000, TASK_TIMEOUT_MS), idleTimeoutMs: Math.min(75_000, TASK_TIMEOUT_MS) });
      results.push(result);
      console.log(`${model} ${task}: ${result.ok ? "ok" : "FAIL"} ${result.latencyMs} ms ttft=${result.firstTokenMs} finish=${result.finishReason} ${result.errorKind ?? ""} ${JSON.stringify(result.details).slice(0, 160)}`);
    }
  });
  // Kimi investigation: previous path (non-streaming, 240 s total) vs streaming with watchdogs, same task.
  const kimi = MODELS.find((m) => /kimi/i.test(m));
  if (kimi && process.env.WISNIP_BENCH_KIMI !== "0") {
    for (let i = 0; i < 2; i++) {
      const old = await runTask(connection, kimi, "code", { stream: false, timeoutMs: 240_000 });
      results.push({ ...old, variant: "non-streaming 240s total" });
      const streamed = await runTask(connection, kimi, "code", { stream: true, timeoutMs: 900_000, firstTokenTimeoutMs: 120_000, idleTimeoutMs: 75_000 });
      results.push({ ...streamed, variant: "streaming + watchdogs" });
      console.log(`kimi run ${i}: non-streaming ${old.ok ? "ok" : old.errorKind} ${old.latencyMs} ms; streaming ${streamed.ok ? "ok" : streamed.errorKind} ${streamed.latencyMs} ms ttft=${streamed.firstTokenMs} tps=${streamed.tokensPerSecond}`);
    }
  }
  await mkdir("build/ai-bench", { recursive: true });
  await writeFile(OUT + ".json", JSON.stringify({ at: new Date().toISOString(), results }, null, 2));
  const rows = MODELS.map((model) => {
    const mine = results.filter((r) => r.model === model && !r.variant);
    const cell = (task: string) => { const r = mine.find((x) => x.task === task); return r ? `${r.ok ? "✓" : "✗"} ${(r.latencyMs / 1000).toFixed(1)}s${r.errorKind ? " " + r.errorKind : ""}` : "–"; };
    const ttft = mine.map((r) => r.firstTokenMs).filter((x): x is number => x !== null).sort((a, b) => a - b);
    return `| ${model} | ${TASKS.map(cell).join(" | ")} | ${ttft.length ? (ttft[Math.floor(ttft.length / 2)] / 1000).toFixed(1) + "s" : "–"} |`;
  });
  await writeFile(OUT + ".md", [`| Model | ${TASKS.join(" | ")} | median TTFT |`, `|---|${TASKS.map(() => "---").join("|")}|---|`, ...rows,
    "", "Kimi variants:", ...results.filter((r) => r.variant).map((r) => `- ${r.variant}: ${r.ok ? "ok" : "failed (" + (r.errorKind ?? "invalid") + ")"} in ${(r.latencyMs / 1000).toFixed(1)} s, ` +
      `first token ${r.firstTokenMs === null ? "–" : (r.firstTokenMs / 1000).toFixed(1) + " s"}, ${r.completionTokens} tokens, ${r.tokensPerSecond ?? "–"} tok/s, finish ${r.finishReason}`)].join("\n"));
  expect(results.length).toBeGreaterThan(0);
});
