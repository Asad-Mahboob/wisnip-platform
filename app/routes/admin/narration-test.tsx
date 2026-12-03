import { useEffect, useRef, useState } from "react";

import {
  AudioLines,
  Download,
  LoaderCircle,
  Mic,
  RotateCcw,
} from "lucide-react";

import { data } from "react-router";

import { requireAdmin } from "../../lib/admin.server";

import {
  NarrationGenerator,
  type NarrationSnapshot,
} from "../../runtime/audio/narration/generator";

import {
  DEFAULT_NARRATION_VOICE,
  getVoicesByLanguage,
} from "../../runtime/audio/narration/voices";

import type { NarrationResult, NarrationBackend } from "../../runtime/audio/narration/types";

import { createWavBlob } from "../../runtime/audio/narration/wav";

export async function loader({ request }: { request: Request }) {
  const { headers } = await requireAdmin(request);

  return data(null, { headers });
}

const voices = getVoicesByLanguage("en");

const defaultText =
  "Imagine standing at the edge of a black hole. " +
  "Beyond the event horizon, nothing can escape. " +
  "Not even light. But what would happen to time " +
  "as you approached this mysterious boundary?";

const initialSnapshot: NarrationSnapshot = {
  status: "idle",
  device: null,
  precision: null,
  fallback: null,
  progress: 0,
  file: null,
  error: null,
};

const buttonClass =
  "inline-flex items-center justify-center gap-2 " +
  "rounded-lg border border-border px-4 py-2.5 " +
  "text-sm font-medium transition-colors " +
  "hover:bg-soft disabled:opacity-50 " +
  "disabled:cursor-not-allowed";

const inputClass =
  "w-full rounded-lg border border-border " +
  "bg-page px-3 py-2.5 text-text outline-none " +
  "focus:border-accent";

export default function NarrationTest() {
  const generatorRef = useRef<NarrationGenerator | null>(null);

  const audioUrlRef = useRef<string | null>(null);
  const unsubscribeRef = useRef<(() => void) | null>(null);
  const operationRef = useRef(0);

  const [backend, setBackend] = useState<NarrationBackend>("auto");

  const [text, setText] = useState(defaultText);

  const [voice, setVoice] = useState(DEFAULT_NARRATION_VOICE);

  const [speed, setSpeed] = useState(1);

  const [snapshot, setSnapshot] = useState<NarrationSnapshot>(initialSnapshot);

  const [result, setResult] = useState<NarrationResult | null>(null);

  const [audioUrl, setAudioUrl] = useState<string | null>(null);

  const [fileSize, setFileSize] = useState(0);

  const [busy, setBusy] = useState(false);

  const [localError, setLocalError] = useState<string | null>(null);

  const [initializationTime, setInitializationTime] = useState<number | null>(
    null,
  );

  function getGenerator() {
    if (!generatorRef.current) {
      const generator = new NarrationGenerator(backend);

      generatorRef.current = generator;

      unsubscribeRef.current = generator.subscribe(setSnapshot);
    }

    return generatorRef.current;
  }

  function releaseAudio() {
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
  }

  useEffect(() => {
    return () => {
      operationRef.current++;

      unsubscribeRef.current?.();
      generatorRef.current?.dispose();

      generatorRef.current = null;
      unsubscribeRef.current = null;

      if (audioUrlRef.current) {
        URL.revokeObjectURL(audioUrlRef.current);
        audioUrlRef.current = null;
      }
    };
  }, []);

  async function initialize() {
    const operation = ++operationRef.current;

    setBusy(true);
    setLocalError(null);

    try {
      const generator = getGenerator();
      const start = performance.now();

      await generator.initialize();

      if (operation !== operationRef.current) return;

      setInitializationTime(performance.now() - start);
    } catch (error) {
      if (operation !== operationRef.current) return;

      setLocalError(error instanceof Error ? error.message : String(error));
    } finally {
      if (operation === operationRef.current) {
        setBusy(false);
      }
    }
  }

  async function generate() {
    if (busy || !text.trim()) return;

    const operation = ++operationRef.current;

    setBusy(true);
    setLocalError(null);

    try {
      const generator = getGenerator();

      if (generator.getSnapshot().status !== "ready") {
        const start = performance.now();
        await generator.initialize();
        if (operation !== operationRef.current) return;
        setInitializationTime(performance.now() - start);
      }

      const narration = await generator.generate({
        id: crypto.randomUUID(),
        text: text.trim(),
        voice,
        language: "en",
        speed,
      });

      if (operation !== operationRef.current) return;

      const blob = createWavBlob(narration.samples, narration.sampleRate);

      releaseAudio();

      const url = URL.createObjectURL(blob);

      audioUrlRef.current = url;

      setAudioUrl(url);
      setFileSize(blob.size);
      setResult(narration);
    } catch (error) {
      if (operation !== operationRef.current) return;

      setLocalError(error instanceof Error ? error.message : String(error));
    } finally {
      if (operation === operationRef.current) {
        setBusy(false);
      }
    }
  }

  function reset() {
    operationRef.current++;

    unsubscribeRef.current?.();
    generatorRef.current?.dispose();

    generatorRef.current = null;
    unsubscribeRef.current = null;

    releaseAudio();

    setAudioUrl(null);
    setResult(null);
    setFileSize(0);
    setSnapshot(initialSnapshot);
    setLocalError(null);
    setInitializationTime(null);
    setBusy(false);
  }

  const error = localError ?? snapshot.error;

  const generationSeconds = result ? result.generationTimeMs / 1000 : 0;

  const realTimeFactor =
    result && result.duration > 0 ? generationSeconds / result.duration : 0;

  return (
    <div className="mx-auto max-w-6xl p-5 sm:p-8">
      <header className="mb-8">
        <div className="mb-2 flex items-center gap-2 text-muted">
          <AudioLines size={18} />
          <span className="text-sm">Audio Runtime / Diagnostics</span>
        </div>

        <h1 className="text-2xl font-semibold">Narration Laboratory</h1>

        <p className="mt-2 text-sm text-muted">
          Test local Kokoro speech generation, audio quality and inference
          performance.
        </p>
      </header>

      <div className="grid gap-5 lg:grid-cols-[1fr_340px]">
        <section className="rounded-xl border border-border bg-surface p-5">
          <h2 className="mb-5 font-semibold">Speech generation</h2>

          <label className="mb-2 block text-sm font-medium">
            Narration script
          </label>

          <textarea
            className={`${inputClass} min-h-52 resize-y leading-relaxed`}
            value={text}
            maxLength={5000}
            disabled={busy}
            onChange={(event) => setText(event.target.value)}
          />

          <p className="mt-1 text-right text-xs text-muted">
            {text.length} / 5000 characters
          </p>

          <div className="mt-5">
            <label className="mb-2 block text-sm font-medium">Voice</label>

            <select
              className={inputClass}
              value={voice}
              disabled={busy}
              onChange={(event) => setVoice(event.target.value)}
            >
              {["American", "British"].map((accent) => (
                <optgroup key={accent} label={`${accent} English`}>
                  {voices
                    .filter((item) => item.accent === accent)
                    .map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name} — {item.gender}
                      </option>
                    ))}
                </optgroup>
              ))}
            </select>

            <p className="mt-2 text-xs text-muted">
              {voices.length} English voices available in the catalogue.
            </p>
          </div>

          <div className="mt-6">
            <div className="mb-3 flex justify-between text-sm">
              <label>Speech speed</label>

              <span className="font-medium tabular-nums">
                {speed.toFixed(2)}x
              </span>
            </div>

            <input
              className="w-full accent-accent"
              type="range"
              min={0.5}
              max={2}
              step={0.05}
              value={speed}
              disabled={busy}
              onChange={(event) => setSpeed(Number(event.target.value))}
            />

            <div className="mt-1 flex justify-between text-xs text-muted">
              <span>0.5x</span>
              <span>1.0x</span>
              <span>2.0x</span>
            </div>
          </div>

          <div className="mt-5">
            <label htmlFor="narration-backend" className="mb-2 block text-sm font-medium">Inference backend</label>
            <select id="narration-backend" className={inputClass} value={backend} disabled={busy}
              onChange={(event) => { reset(); setBackend(event.target.value as NarrationBackend); }}>
              <option value="auto">Automatic — WebGPU with WASM fallback</option>
              <option value="webgpu">WebGPU — FP32</option>
              <option value="wasm">WASM — Q8</option>
            </select>
          </div>
          <div className="mt-6 flex flex-wrap gap-3">
            <button
              className={buttonClass}
              disabled={busy || snapshot.status === "ready"}
              onClick={initialize}
            >
              {snapshot.status === "loading" ? (
                <LoaderCircle size={16} className="animate-spin" />
              ) : (
                <AudioLines size={16} />
              )}
              Load model
            </button>

            <button
              className={buttonClass}
              disabled={busy || !text.trim()}
              onClick={generate}
            >
              {busy ? (
                <LoaderCircle size={16} className="animate-spin" />
              ) : (
                <Mic size={16} />
              )}
              Generate narration
            </button>

            <button className={buttonClass} onClick={reset}>
              <RotateCcw size={16} />
              Reset worker
            </button>
          </div>

          {error && (
            <div
              role="alert"
              className="mt-5 rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-500"
            >
              {error}
            </div>
          )}

          {audioUrl && result && (
            <div className="mt-6 border-t border-border pt-5">
              <h3 className="mb-4 text-sm font-semibold">
                Generated narration
              </h3>

              <audio
                key={audioUrl}
                controls
                src={audioUrl}
                className="w-full"
              />

              <a
                href={audioUrl}
                download={`wisnip-${result.id}.wav`}
                className={`${buttonClass} mt-4`}
              >
                <Download size={16} />
                Download WAV
              </a>
            </div>
          )}
        </section>

        <aside className="space-y-5">
          <section className="rounded-xl border border-border bg-surface p-5">
            <h2 className="mb-4 font-semibold">Model status</h2>

            <div className="flex items-center justify-between text-sm">
              <span className="text-muted">Status</span>

              <span className="capitalize font-medium">{snapshot.status}</span>
            </div>

            <div className="mt-4 h-2 overflow-hidden rounded-full bg-soft">
              <div
                className="h-full rounded-full bg-accent transition-all"
                style={{
                  width: `${snapshot.progress}%`,
                }}
              />
            </div>

            <p className="mt-2 text-xs text-muted">
              {snapshot.progress.toFixed(1)}%
              {snapshot.file ? ` — ${snapshot.file}` : ""}
            </p>

            <div className="mt-5 space-y-3 border-t border-border pt-4 text-sm">
              <Metric label="Model" value="Kokoro 82M" />

              <Metric label="Backend" value={snapshot.device?.toUpperCase() ?? "—"} />

              <Metric label="Precision" value={snapshot.precision?.toUpperCase() ?? "—"} />

              {snapshot.fallback && <p className="break-words text-xs text-muted">{snapshot.fallback}</p>}
              <Metric label="Execution" value="Web Worker" />

              <Metric
                label="Initialization"
                value={
                  initializationTime === null
                    ? "—"
                    : `${(initializationTime / 1000).toFixed(2)} s`
                }
              />
            </div>
          </section>

          <section className="rounded-xl border border-border bg-surface p-5">
            <h2 className="mb-4 font-semibold">Performance</h2>

            <div className="space-y-4 text-sm">
              <Metric
                label="Audio duration"
                value={result ? `${result.duration.toFixed(2)} s` : "—"}
              />

              <Metric
                label="Generation time"
                value={result ? `${generationSeconds.toFixed(2)} s` : "—"}
              />

              <Metric
                label="Real-time factor"
                value={result ? `${realTimeFactor.toFixed(3)}` : "—"}
              />

              <Metric
                label="Sample rate"
                value={
                  result ? `${result.sampleRate.toLocaleString()} Hz` : "—"
                }
              />

              <Metric
                label="Samples"
                value={result ? result.samples.length.toLocaleString() : "—"}
              />

              <Metric
                label="WAV size"
                value={result ? `${(fileSize / 1024).toFixed(1)} KB` : "—"}
              />
            </div>

            {result && (
              <p className="mt-5 rounded-lg bg-soft p-3 text-xs leading-relaxed text-muted">
                {realTimeFactor <= 1
                  ? "Generation is at least as fast as real-time playback."
                  : "Generation takes longer than real-time playback."}
              </p>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-muted">{label}</span>

      <span className="text-right font-medium tabular-nums">{value}</span>
    </div>
  );
}
