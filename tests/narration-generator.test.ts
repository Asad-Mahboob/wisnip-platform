import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NarrationGenerator } from "../app/runtime/audio/narration/generator";
import type { NarrationRequest, NarrationWorkerRequest, NarrationWorkerResponse } from "../app/runtime/audio/narration/types";

const request: NarrationRequest = { id: "speech", text: "Gravity.", voice: "af_heart", language: "en", speed: 1 };
const result = { id: request.id, duration: 0.1, samples: new Float32Array(2400), sampleRate: 24_000, generationTimeMs: 5 };
const gpuError = "no available backend found. ERR: [webgpu] Error: Failed to get GPU adapter.";

class WorkerDouble {
  static instances: WorkerDouble[] = [];
  static respond: (worker: WorkerDouble, message: NarrationWorkerRequest) => void;
  onmessage: ((event: { data: NarrationWorkerResponse }) => void) | null = null;
  onerror = null;
  onmessageerror = null;
  terminate = vi.fn();

  constructor() { WorkerDouble.instances.push(this); }
  postMessage(message: NarrationWorkerRequest) {
    queueMicrotask(() => WorkerDouble.respond(this, message));
  }
  emit(data: NarrationWorkerResponse) { this.onmessage?.({ data }); }
}

beforeEach(() => {
  WorkerDouble.instances = [];
  vi.stubGlobal("Worker", WorkerDouble);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function ready(worker: WorkerDouble, message: Extract<NarrationWorkerRequest, { type: "initialize" }>) {
  const device = message.backend!;
  worker.emit({ type: "backend", device, precision: device === "wasm" ? "q8" : "fp32", fallback: null });
  worker.emit({ type: "status", status: "ready" });
}

it("defaults to Auto and uses a fresh WASM worker after a missing GPU adapter", async () => {
  WorkerDouble.respond = (worker, message) => {
    if (message.type === "generate") return worker.emit({ type: "result", result });
    if (message.backend === "webgpu") return worker.emit({ type: "error", message: gpuError });
    expect(WorkerDouble.instances[0].terminate).toHaveBeenCalledOnce();
    ready(worker, message);
  };
  const generator = new NarrationGenerator();
  try {
    await expect(generator.generate(request)).resolves.toEqual(result);
    expect(generator.getSnapshot()).toMatchObject({
      device: "wasm", status: "ready", fallback: "WebGPU initialization failed: " + gpuError,
    });
    await generator.generate(request);
    expect(WorkerDouble.instances).toHaveLength(2);
  } finally { generator.dispose(); }
});

it("retries the same inference in WASM after WebGPU initialized successfully", async () => {
  WorkerDouble.respond = (worker, message) => {
    if (message.type === "initialize") return ready(worker, message);
    expect(message.request).toEqual(request);
    if (worker === WorkerDouble.instances[0]) worker.emit({ type: "error", id: request.id, message: "GPU device lost" });
    else worker.emit({ type: "result", result });
  };
  const generator = new NarrationGenerator();
  try {
    await expect(generator.generate(request)).resolves.toEqual(result);
    expect(generator.getSnapshot().fallback).toBe("WebGPU inference failed: GPU device lost");
    expect(WorkerDouble.instances[0].terminate).toHaveBeenCalledOnce();
  } finally { generator.dispose(); }
});

it("honors manual backend selection and lets the same generator retry after failure", async () => {
  WorkerDouble.respond = (worker, message) => {
    if (message.type === "initialize") {
      expect(message.backend).toBe("webgpu");
      return ready(worker, message);
    }
    if (worker === WorkerDouble.instances[0]) worker.emit({ type: "error", message: "GPU device lost" });
    else worker.emit({ type: "result", result });
  };
  const generator = new NarrationGenerator("webgpu");
  try {
    await expect(generator.generate(request)).rejects.toThrow("GPU device lost");
    expect(WorkerDouble.instances).toHaveLength(1);
    await expect(generator.generate(request)).resolves.toEqual(result);
    expect(generator.getSnapshot()).toMatchObject({ device: "webgpu", fallback: null, error: null });
    expect(WorkerDouble.instances).toHaveLength(2);
  } finally { generator.dispose(); }
});

it("retries a failed WASM fallback on a later Auto preparation", async () => {
  WorkerDouble.respond = (worker, message) => {
    if (message.type === "generate") return worker.emit({ type: "result", result });
    if (WorkerDouble.instances.length < 3)
      return worker.emit({ type: "error", message: message.backend === "wasm" ? "WASM download failed" : gpuError });
    ready(worker, message);
  };
  const generator = new NarrationGenerator();
  try {
    await expect(generator.generate(request)).rejects.toThrow("WASM download failed");
    await expect(generator.generate(request)).resolves.toEqual(result);
    expect(WorkerDouble.instances).toHaveLength(3);
  } finally { generator.dispose(); }
});
