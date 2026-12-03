import { NARRATION_MODEL_ID as MODEL_ID } from "./prepared";
import { KokoroTTS } from "kokoro-js";

import type {
  NarrationRequest,
  NarrationBackend,
  NarrationDevice,
  NarrationWorkerRequest,
  NarrationWorkerResponse,
} from "./types";

import { isSupportedVoice } from "./voices";



const worker = self as unknown as {
  postMessage(
    message: NarrationWorkerResponse,
    transfer?: Transferable[],
  ): void;

  onmessage: ((event: MessageEvent<NarrationWorkerRequest>) => void) | null;
};

let model: KokoroTTS | null = null;

let initialization: Promise<KokoroTTS> | null = null;

let generating = false;
let preference: NarrationBackend = "wasm";

function send(message: NarrationWorkerResponse, transfer?: Transferable[]) {
  worker.postMessage(message, transfer);
}

async function initialize(): Promise<KokoroTTS> {
  if (model) return model;

  if (initialization) return initialization;

  send({
    type: "status",
    status: "loading",
  });

  async function load(device: NarrationDevice, fallback: string | null) {
    const precision = device === "webgpu" ? "fp32" : "q8";
    send({ type: "backend", device, precision, fallback });
    send({ type: "progress", progress: 0 });
    return KokoroTTS.from_pretrained(MODEL_ID, {
      dtype: precision,
      device,
      progress_callback: (event) => {
        if (event.status === "progress" && "progress" in event) {
          send({ type: "progress", progress: event.progress,
            file: "file" in event ? String(event.file) : undefined });
        }
      },
    });
  }

  initialization = (async () => {
    if (preference === "wasm") return load("wasm", null);
    try {
      return await load("webgpu", null);
    } catch (error) {
      if (preference !== "auto") throw error;
      return load("wasm", `WebGPU initialization failed: ${String(error)}`);
    }
  })().then((instance) => {
    model = instance;
    send({ type: "status", status: "ready" });
    return instance;
  }).finally(() => { initialization = null; });

  return initialization;
}

function validateRequest(request: NarrationRequest): void {
  if (!request.text.trim()) {
    throw new Error("Narration text cannot be empty.");
  }

  if (request.text.length > 5000) {
    throw new Error("Narration text exceeds 5000 characters.");
  }

  if (request.language !== "en") {
    throw new Error("Only English narration is currently supported.");
  }

  if (!isSupportedVoice(request.voice)) {
    throw new Error(`Unsupported voice: ${request.voice}`);
  }

  if (
    !Number.isFinite(request.speed) ||
    request.speed < 0.5 ||
    request.speed > 2
  ) {
    throw new Error("Speech speed must be between 0.5 and 2.");
  }
}

async function generate(request: NarrationRequest): Promise<void> {
  if (generating) {
    throw new Error("Narration generation is already in progress.");
  }

  validateRequest(request);

  generating = true;

  try {
    const tts = await initialize();

    send({
      type: "status",
      status: "generating",
    });

    const startedAt = performance.now();

    const audio = await tts.generate(request.text, {
      voice: request.voice as Parameters<
        KokoroTTS["generate"]
      >[1] extends infer Options
        ? NonNullable<Options> extends {
            voice?: infer Voice;
          }
          ? Voice
          : never
        : never,

      speed: request.speed,
    });

    const samples = new Float32Array(audio.audio);

    const sampleRate = audio.sampling_rate;

    const duration = samples.length / sampleRate;

    send(
      {
        type: "result",
        result: {
          id: request.id,
          samples,
          sampleRate,
          duration,
          generationTimeMs: performance.now() - startedAt,
        },
      },
      [samples.buffer],
    );

    send({
      type: "status",
      status: "ready",
    });
  } finally {
    generating = false;
  }
}

worker.onmessage = async (event) => {
  const message = event.data;

  try {
    switch (message.type) {
      case "initialize":
        if (!model && !initialization) preference = message.backend ?? "wasm";
        await initialize();
        break;

      case "generate":
        await generate(message.request);
        break;
    }
  } catch (error) {
    send({
      type: "error",
      id: message.type === "generate" ? message.request.id : undefined,

      message: error instanceof Error ? error.message : String(error),
    });

    send({
      type: "status",
      status: "error",
    });
  }
};
