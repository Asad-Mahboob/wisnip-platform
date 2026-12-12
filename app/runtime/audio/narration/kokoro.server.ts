// Server-side Kokoro synthesis for AI narration preparation. It uses the same open model, voices and
// identity as Studio's in-browser worker (kokoro-js on onnxruntime-node, q8 on CPU), so narration the AI
// prepares is interchangeable with narration an author prepares: same narration key, same stored
// resource, same playback path. No paid service and no credentials are involved; the model files are
// downloaded once from the public Hugging Face hub and cached.
//
// Bounded: one model instance per process (lazy), one generation at a time, text length capped by the
// narration schema, a per-request deadline and cancellation between sentences.
import type { KokoroTTS } from "kokoro-js";
import { NARRATION_MODEL_ID, type NarrationSettings } from "./prepared";
import { isVoiceCompatible } from "./voices";
import { encodeWav } from "./wav";

let model: Promise<KokoroTTS> | null = null;
let queue: Promise<unknown> = Promise.resolve();

function load(): Promise<KokoroTTS> {
  return model ??= (async () => {
    const { KokoroTTS } = await import("kokoro-js");
    return KokoroTTS.from_pretrained(NARRATION_MODEL_ID, { dtype: "q8", device: "cpu" });
  })().catch((error) => { model = null; throw error; });
}

export type SynthesizedNarration = { wav: Buffer; seconds: number; sampleRate: number; synthesisMs: number };

/** Synthesizes narration for exact settings. Rejects unsupported voices; honours the abort signal. */
export function synthesizeNarration(settings: NarrationSettings, signal: AbortSignal): Promise<SynthesizedNarration> {
  if (!isVoiceCompatible(settings.voice, settings.language)) return Promise.reject(new Error(`Voice "${settings.voice}" is not supported for ${settings.language}.`));
  const run = queue.then(async () => {
    signal.throwIfAborted();
    const started = Date.now();
    const tts = await load();
    signal.throwIfAborted();
    const audio = await tts.generate(settings.text, { voice: settings.voice as never, speed: settings.speed });
    signal.throwIfAborted();
    const samples = audio.audio as Float32Array;
    return { wav: Buffer.from(encodeWav(samples, audio.sampling_rate)), seconds: samples.length / audio.sampling_rate,
      sampleRate: audio.sampling_rate, synthesisMs: Date.now() - started };
  });
  queue = run.catch(() => {});
  return run;
}

export function narrationSynthesisAvailable(): boolean {
  return process.env.WISNIP_SERVER_NARRATION !== "off";
}
