export type NarrationBackend = "auto" | "webgpu" | "wasm";
export type NarrationDevice = "webgpu" | "wasm";
export type NarrationPrecision = "fp32" | "q8";

export type NarrationRequest = {
  id: string;
  text: string;
  voice: string;
  language: "en";
  speed: number;
};

export type NarrationResult = {
  id: string;
  samples: Float32Array;
  sampleRate: number;
  duration: number;
  generationTimeMs: number;
};

export type NarrationStatus =
  | "idle"
  | "loading"
  | "ready"
  | "generating"
  | "error"
  | "disposed";

export type NarrationWorkerRequest =
  | {
      type: "initialize";
      backend?: NarrationBackend;
    }
  | {
      type: "generate";
      request: NarrationRequest;
    };

export type NarrationWorkerResponse =
  | { type: "backend"; device: NarrationDevice; precision: NarrationPrecision; fallback: string | null }
  | {
      type: "status";
      status: NarrationStatus;
    }
  | {
      type: "progress";
      progress: number;
      file?: string;
    }
  | {
      type: "result";
      result: NarrationResult;
    }
  | {
      type: "error";
      id?: string;
      message: string;
    };
