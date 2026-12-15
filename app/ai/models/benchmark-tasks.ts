// Benchmark task names, separate from the benchmark runner so request validation can use them
// without loading the runner's scene-code checks (TypeScript, three.js).
export type BenchmarkTask = "chat" | "science" | "storytelling" | "json" | "tools" | "code" | "canvas" | "glsl" | "instruction" | "recovery" | "context" | "long-output" | "vision" | "audio";
export const BENCHMARK_TASKS: BenchmarkTask[] = ["chat", "science", "storytelling", "json", "tools", "code", "canvas", "glsl", "instruction", "recovery", "context", "long-output", "vision", "audio"];
