import type {
  NarrationRequest,
  NarrationBackend,
  NarrationDevice,
  NarrationPrecision,
  NarrationResult,
  NarrationStatus,
  NarrationWorkerRequest,
  NarrationWorkerResponse,
} from "./types";

import { isVoiceCompatible } from "./voices";

export type NarrationSnapshot = {
  status: NarrationStatus;
  device: NarrationDevice | null;
  precision: NarrationPrecision | null;
  fallback: string | null;
  progress: number;
  file: string | null;
  error: string | null;
};

type PendingGeneration = {
  id: string;
  resolve: (result: NarrationResult) => void;
  reject: (error: Error) => void;
};

const INITIALIZATION_TIMEOUT = 300_000;
const GENERATION_TIMEOUT = 300_000;

export class NarrationGenerator {
  private worker: Worker | null = null;

  private snapshot: NarrationSnapshot = {
    status: "idle",
    device: null,
    precision: null,
    fallback: null,
    progress: 0,
    file: null,
    error: null,
  };

  private listeners = new Set<(snapshot: NarrationSnapshot) => void>();

  private pending: PendingGeneration | null = null;

  private initialization: Promise<void> | null = null;

  private resolveInitialization: (() => void) | null = null;

  private rejectInitialization: ((error: Error) => void) | null = null;

  private initializationTimer: ReturnType<typeof setTimeout> | null = null;

  private generationTimer: ReturnType<typeof setTimeout> | null = null;

  private disposed = false;
  private initialized = false;
  private initializingWithFallback: Promise<void> | null = null;
  private generating = false;
  private device: NarrationDevice;

  constructor(private readonly backend: NarrationBackend = "auto") {
    this.device = backend === "wasm" ? "wasm" : "webgpu";
    console.info("[Wisnip Narration] Generator created");
  }

  private createWorker(): Worker {
    if (this.disposed) {
      throw new Error("Narration generator is disposed.");
    }

    if (this.worker) {
      return this.worker;
    }

    console.info("[Wisnip Narration] Creating worker");

    const worker = new Worker(new URL("./kokoro.worker.ts", import.meta.url), {
      type: "module",
      name: "wisnip-narration",
    });

    this.worker = worker;

    worker.onmessage = (event: MessageEvent<NarrationWorkerResponse>) => {
      if (this.worker !== worker) return;

      if (event.data.type !== "result") {
        console.debug("[Wisnip Narration] Worker message:", event.data);
      }

      this.handleMessage(event.data);
    };

    worker.onerror = (event) => {
      if (this.worker !== worker) return;

      console.error("[Wisnip Narration] Worker failed", event, {
        message: event.message,
        filename: event.filename,
        line: event.lineno,
        column: event.colno,
        error: event.error,
      });

      const location = event.filename
        ? `${event.filename}:${event.lineno}:${event.colno}`
        : "unknown source";

      this.fail(
        new Error(
          event.message ||
            `Narration worker failed at ${location}. Check the worker request in Network.`,
        ),
      );
    };

    worker.onmessageerror = (event) => {
      if (this.worker !== worker) return;

      console.error("[Wisnip Narration] Message decoding failed", event);

      this.fail(new Error("Unable to decode narration worker message."));
    };

    return worker;
  }

  private destroyWorker(): void {
    const worker = this.worker;

    this.worker = null;
    this.initialized = false;

    if (worker) {
      worker.onmessage = null;
      worker.onerror = null;
      worker.onmessageerror = null;

      worker.terminate();

      console.info("[Wisnip Narration] Worker terminated");
    }
  }

  private clearInitializationTimer(): void {
    if (this.initializationTimer !== null) {
      clearTimeout(this.initializationTimer);
      this.initializationTimer = null;
    }
  }

  private clearGenerationTimer(): void {
    if (this.generationTimer !== null) {
      clearTimeout(this.generationTimer);
      this.generationTimer = null;
    }
  }

  getSnapshot(): NarrationSnapshot {
    return { ...this.snapshot };
  }

  subscribe(listener: (snapshot: NarrationSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());

    return () => {
      this.listeners.delete(listener);
    };
  }

  private update(changes: Partial<NarrationSnapshot>): void {
    this.snapshot = {
      ...this.snapshot,
      ...changes,
    };

    for (const listener of this.listeners) {
      try {
        listener(this.getSnapshot());
      } catch (error) {
        console.error("[Wisnip Narration] Listener failed:", error);
      }
    }
  }

  private send(message: NarrationWorkerRequest): void {
    if (this.disposed) {
      throw new Error("Narration generator is disposed.");
    }

    const worker = this.createWorker();

    console.info("[Wisnip Narration] Sending:", message.type);

    worker.postMessage(message);
  }

  private handleMessage(message: NarrationWorkerResponse): void {
    if (this.disposed) return;

    switch (message.type) {
      case "backend":
        this.update({ device: message.device, precision: message.precision, fallback: this.snapshot.fallback ?? message.fallback });
        break;
      case "status": {
        if (message.status === "ready") {
          this.initialized = true;

          this.clearInitializationTimer();

          const resolve = this.resolveInitialization;

          this.resolveInitialization = null;
          this.rejectInitialization = null;
          this.initialization = null;

          this.update({
            status: "ready",
            progress: 100,
            file: null,
            error: null,
          });

          resolve?.();

          console.info("[Wisnip Narration] Model ready");
        } else {
          this.update({
            status: message.status,
          });
        }

        break;
      }

      case "progress": {
        this.update({
          progress: Number.isFinite(message.progress)
            ? Math.max(0, Math.min(100, message.progress))
            : 0,
          file: message.file ?? null,
        });

        break;
      }

      case "result": {
        if (this.pending?.id !== message.result.id) {
          return;
        }

        this.clearGenerationTimer();

        const pending = this.pending;

        this.pending = null;

        this.update({
          status: "ready",
          progress: 100,
          error: null,
        });

        console.info("[Wisnip Narration] Generation completed", {
          duration: message.result.duration,
          sampleRate: message.result.sampleRate,
          generationTimeMs: message.result.generationTimeMs,
        });

        pending.resolve(message.result);

        break;
      }

      case "error": {
        this.fail(new Error(message.message));
        break;
      }
    }
  }

  private fail(error: Error): void {
    if (this.disposed) return;

    console.error("[Wisnip Narration] Operation failed:", error);

    this.clearInitializationTimer();
    this.clearGenerationTimer();

    const rejectInitialization = this.rejectInitialization;

    const pending = this.pending;

    this.resolveInitialization = null;
    this.rejectInitialization = null;
    this.initialization = null;
    this.pending = null;

    this.destroyWorker();

    this.update({
      status: "error",
      error: error.message,
    });

    rejectInitialization?.(error);
    pending?.reject(error);
  }

  initialize(): Promise<void> {
    if (this.initializingWithFallback) return this.initializingWithFallback;
    if (!this.worker && !this.initialized) {
      this.device = this.backend === "wasm" ? "wasm" : "webgpu";
    }
    const task = this.initializeWorker(null).catch((error) =>
      this.fallbackToWasm("initialization", error),
    ).finally(() => { this.initializingWithFallback = null; });
    this.initializingWithFallback = task;
    return task;
  }

  private fallbackToWasm(phase: "initialization" | "inference", error: unknown): Promise<void> {
    if (this.disposed || this.backend !== "auto" || this.device !== "webgpu")
      return Promise.reject(error);
    // ONNX retains its first session promise inside the worker, including a rejection.
    this.destroyWorker();
    this.device = "wasm";
    const reason = error instanceof Error ? error.message : String(error);
    return this.initializeWorker(`WebGPU ${phase} failed: ${reason}`);
  }

  private initializeWorker(fallback: string | null): Promise<void> {
    if (this.disposed) {
      return Promise.reject(new Error("Narration generator is disposed."));
    }

    if (this.initialized && this.worker) {
      return Promise.resolve();
    }

    if (this.initialization) {
      return this.initialization;
    }

    const task = new Promise<void>((resolve, reject) => {
      this.resolveInitialization = resolve;
      this.rejectInitialization = reject;
    });

    this.initialization = task;

    this.update({
      status: "loading",
      device: null,
      precision: null,
      fallback,
      progress: 0,
      file: null,
      error: null,
    });

    this.initializationTimer = setTimeout(() => {
      this.fail(
        new Error(
          "Kokoro initialization timed out after 5 minutes. Check the model download and worker requests.",
        ),
      );
    }, INITIALIZATION_TIMEOUT);

    try {
      this.send({
        type: "initialize",
        backend: this.device,
      });
    } catch (error) {
      this.fail(error instanceof Error ? error : new Error(String(error)));
    }

    return task;
  }

  async generate(request: NarrationRequest): Promise<NarrationResult> {
    if (this.disposed) {
      throw new Error("Narration generator is disposed.");
    }

    if (!request.text.trim()) {
      throw new Error("Narration text cannot be empty.");
    }

    if (request.text.length > 5000) {
      throw new Error("Narration text exceeds 5000 characters.");
    }

    if (request.language !== "en") {
      throw new Error("Only English narration is currently enabled.");
    }

    if (!isVoiceCompatible(request.voice, request.language)) {
      throw new Error("Invalid narration voice.");
    }

    if (
      !Number.isFinite(request.speed) ||
      request.speed < 0.5 ||
      request.speed > 2
    ) {
      throw new Error("Narration speed must be between 0.5 and 2.");
    }

    if (this.generating) throw new Error("Narration generation is already running.");
    this.generating = true;
    try {
      await this.initialize();
      try {
        return await this.generateInWorker(request);
      } catch (error) {
        await this.fallbackToWasm("inference", error);
        return await this.generateInWorker(request);
      }
    } finally {
      this.generating = false;
    }
  }

  private generateInWorker(request: NarrationRequest): Promise<NarrationResult> {
    if (this.disposed) return Promise.reject(new Error("Narration generator is disposed."));
    return new Promise<NarrationResult>((resolve, reject) => {
      this.pending = {
        id: request.id,
        resolve,
        reject,
      };

      this.update({
        status: "generating",
        progress: 0,
        error: null,
      });

      this.generationTimer = setTimeout(() => {
        this.fail(new Error("Narration generation timed out after 5 minutes."));
      }, GENERATION_TIMEOUT);

      try {
        this.send({
          type: "generate",
          request,
        });
      } catch (error) {
        this.fail(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  dispose(): void {
    if (this.disposed) return;

    this.disposed = true;

    this.clearInitializationTimer();
    this.clearGenerationTimer();

    const error = new Error("Narration generator disposed.");

    this.rejectInitialization?.(error);
    this.pending?.reject(error);

    this.pending = null;
    this.initialization = null;
    this.resolveInitialization = null;
    this.rejectInitialization = null;

    this.destroyWorker();

    this.update({
      status: "disposed",
    });

    this.listeners.clear();

    console.info("[Wisnip Narration] Generator disposed");
  }
}
