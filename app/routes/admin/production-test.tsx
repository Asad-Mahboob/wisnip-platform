import { PerformanceInspector } from "../../components/admin/performance-inspector";

import { useEffect, useRef, useState } from "react";

import { data } from "react-router";

import {
  Play,
  Pause,
  Square,
  Clapperboard,
  Volume2,
  LoaderCircle,
} from "lucide-react";

import { requireAdmin } from "../../lib/admin.server";

import { ProductionRuntime } from "../../runtime/production-runtime";

import type {
  RuntimeSnapshot,
  ProductionLifecycle,
} from "../../runtime/production-runtime";

import { VisualPreview } from "../../runtime/visual/visual-preview";

import { NarrationGenerator } from "../../runtime/audio/narration/generator";

import { createNarrationRenderer } from "../../runtime/audio/narration/renderer";

import { renderProceduralAudio } from "../../runtime/audio/procedural-renderer";

import type { NarrationBackend } from "../../runtime/audio/narration/types";

import type { NarrationSnapshot } from "../../runtime/audio/narration/generator";

import { createProductionTest } from "../../runtime/production-test";

export async function loader({ request }: { request: Request }) {
  const { headers } = await requireAdmin(request);

  return data({}, { headers });
}

type Diagnostics = ReturnType<ProductionRuntime["getDiagnostics"]>;

const buttonClass =
  "inline-flex items-center justify-center gap-2 " +
  "rounded-lg border border-border px-4 py-2 " +
  "text-sm transition hover:bg-soft " +
  "disabled:cursor-not-allowed disabled:opacity-40";

function formatTime(seconds: number): string {
  const minutes = Math.floor(seconds / 60);

  const remaining = Math.floor(seconds % 60);

  return (
    String(minutes).padStart(2, "0") + ":" + String(remaining).padStart(2, "0")
  );
}

export default function ProductionTest() {
  const runtimeRef = useRef<ProductionRuntime | null>(null);

  const generatorRef = useRef<NarrationGenerator | null>(null);

  const narrationUnsubscribe = useRef<(() => void) | null>(null);

  const busyRef = useRef(false);

  const [runtime, setRuntime] = useState<ProductionRuntime | null>(null);

  const [snapshot, setSnapshot] = useState<RuntimeSnapshot | null>(null);

  const [lifecycle, setLifecycle] = useState<ProductionLifecycle>({
    status: "idle",
    error: null,
    preparationTimeMs: null,
  });

  const [backend, setBackend] = useState<NarrationBackend>("auto");

  const [narration, setNarration] = useState<NarrationSnapshot | null>(null);

  const [diagnostics, setDiagnostics] = useState<Diagnostics | null>(null);

  const [error, setError] = useState<string | null>(null);

  const [subtitles, setSubtitles] = useState(true);

  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const instance = new ProductionRuntime(createProductionTest());

    runtimeRef.current = instance;

    setRuntime(instance);

    setSnapshot(instance.getSnapshot());

    const unsubscribe = instance.subscribe(setSnapshot);

    const unsubscribeLifecycle = instance.subscribeLifecycle(setLifecycle);

    const timer = window.setInterval(() => {
      setDiagnostics(instance.getDiagnostics());
    }, 250);

    return () => {
      window.clearInterval(timer);

      unsubscribe();

      unsubscribeLifecycle();

      narrationUnsubscribe.current?.();

      narrationUnsubscribe.current = null;

      generatorRef.current?.dispose();

      generatorRef.current = null;

      instance.dispose();

      runtimeRef.current = null;

      busyRef.current = false;
    };
  }, []);

  async function prepareProduction() {
    const instance = runtimeRef.current;

    if (!instance || busyRef.current) return;

    busyRef.current = true;

    setBusy(true);
    setError(null);

    try {
      if (!instance.getAudioRuntime()) {
        const generator = new NarrationGenerator(backend);

        generatorRef.current = generator;

        narrationUnsubscribe.current = generator.subscribe(setNarration);

        instance.attachAudio({
          resolveResource: async () => {
            throw new Error("This test does not use external audio resources.");
          },

          renderProcedural: renderProceduralAudio,

          renderNarration: createNarrationRenderer(generator),
        });
      }

      await instance.unlockAudio();

      await instance.prepare();
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      if (runtimeRef.current === instance) {
        busyRef.current = false;

        setBusy(false);
      }
    }
  }

  async function togglePlayback() {
    try {
      await runtimeRef.current?.toggle();
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    }
  }

  const clock = snapshot?.clock;

  const ready = lifecycle.status === "ready";

  const playing = clock?.status === "playing";

  const audio = diagnostics?.audio;

  return (
    <div className="min-h-full space-y-6 bg-page p-5 text-text sm:p-8">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="mb-2 flex items-center gap-2 text-sm text-muted">
            <Clapperboard size={16} />
            Runtime Laboratory
          </div>

          <h1 className="text-2xl font-semibold">Production Laboratory</h1>

          <p className="mt-1 text-sm text-muted">
            Visuals, narration and audio under one master clock.
          </p>
        </div>

        <span className="rounded-lg border border-border bg-surface px-3 py-2 text-sm">
          {lifecycle.status.toUpperCase()}
        </span>
      </header>

      <section className="flex flex-wrap items-end gap-3 rounded-xl border border-border bg-surface p-4">
        <label className="flex flex-col gap-2 text-sm">
          Narration backend
          <select
            className="rounded-lg border border-border bg-page px-3 py-2"
            value={backend}
            disabled={busy || Boolean(runtime?.getAudioRuntime())}
            onChange={(event) =>
              setBackend(event.target.value as NarrationBackend)
            }
          >
            <option value="auto">Automatic</option>

            <option value="webgpu">WebGPU FP32</option>

            <option value="wasm">WASM Q8</option>
          </select>
        </label>

        <button
          className={buttonClass}
          disabled={!runtime || busy || ready}
          onClick={prepareProduction}
        >
          {busy && <LoaderCircle size={16} className="animate-spin" />}

          {ready
            ? "Production prepared"
            : busy
              ? "Preparing production..."
              : "Prepare production"}
        </button>

        <label className="flex items-center gap-2 px-2 py-2 text-sm">
          <input
            type="checkbox"
            checked={subtitles}
            onChange={(event) => setSubtitles(event.target.checked)}
          />
          Subtitles
        </label>
      </section>

      {(error || lifecycle.error) && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-4 text-sm text-red-500">
          {error || lifecycle.error}
        </div>
      )}

      {busy && (
        <section className="space-y-3 rounded-xl border border-border bg-surface p-4">
          <div className="flex justify-between text-sm">
            <span>Narration: {narration?.status ?? "waiting"}</span>

            <span>{Math.round(narration?.progress ?? 0)}%</span>
          </div>

          <div className="h-2 overflow-hidden rounded-full bg-soft">
            <div
              className="h-full rounded-full bg-accent transition-all"
              style={{
                width: `${narration?.progress ?? 0}%`,
              }}
            />
          </div>

          <p className="break-all text-xs text-muted">
            {narration?.file ?? "Preparing production audio..."}
          </p>
        </section>
      )}

      <section className="overflow-hidden rounded-xl border border-border bg-black">
        <div className="relative aspect-video w-full overflow-hidden">
          {runtime && (
            <div className="absolute inset-0">
              <VisualPreview runtime={runtime} />
            </div>
          )}

          {subtitles && snapshot?.subtitles.length !== 0 && (
            <div className="pointer-events-none absolute inset-x-0 bottom-[7%] z-10 flex justify-center px-[8%]">
              <div className="space-y-1 text-center">
                {snapshot?.subtitles.map(({ cue, trackId }) => (
                  <div
                    key={`${trackId}:${cue.id}`}
                    className="rounded bg-black/75 px-4 py-2 text-sm font-medium leading-relaxed text-white sm:text-lg"
                  >
                    {cue.text}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="space-y-3 border-t border-border bg-surface p-4">
          <input
            className="w-full accent-current"
            type="range"
            min={0}
            max={clock?.durationInSeconds ?? 30}
            step={1 / 30}
            value={clock?.time ?? 0}
            disabled={!ready}
            onChange={(event) => runtime?.seek(Number(event.target.value))}
          />

          <div className="flex flex-wrap items-center gap-3">
            <button
              className={buttonClass}
              disabled={!ready}
              onClick={togglePlayback}
            >
              {playing ? <Pause size={17} /> : <Play size={17} />}

              {playing ? "Pause" : "Play"}
            </button>

            <button
              className={buttonClass}
              disabled={!ready}
              onClick={() => runtime?.stop()}
            >
              <Square size={15} />
              Stop
            </button>

            <span className="font-mono text-sm">
              {formatTime(clock?.time ?? 0)}
              {" / "}
              {formatTime(clock?.durationInSeconds ?? 30)}
            </span>

            <select
              className="ml-auto rounded-lg border border-border bg-page px-3 py-2 text-sm"
              value={clock?.playbackRate ?? 1}
              disabled={!ready}
              onChange={(event) =>
                runtime?.setPlaybackRate(Number(event.target.value))
              }
            >
              <option value={0.5}>0.5x</option>
              <option value={0.75}>0.75x</option>
              <option value={1}>1x</option>
              <option value={1.5}>1.5x</option>
              <option value={2}>2x</option>
            </select>
          </div>
        </div>
      </section>

      <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[
          {
            label: "Current frame",
            value: clock?.frame ?? 0,
          },
          {
            label: "Active audio elements",
            value: snapshot?.audio.length ?? 0,
          },
          {
            label: "Audio drift",
            value: `${(audio?.scheduler.driftMs ?? 0).toFixed(1)} ms`,
          },
          {
            label: "Preparation time",
            value:
              lifecycle.preparationTimeMs === null
                ? "—"
                : `${(lifecycle.preparationTimeMs / 1000).toFixed(2)} s`,
          },
        ].map(({ label, value }) => (
          <div
            key={label}
            className="rounded-xl border border-border bg-surface p-4"
          >
            <div className="text-sm text-muted">{label}</div>

            <div className="mt-2 text-xl font-semibold tabular-nums">
              {value}
            </div>
          </div>
        ))}
      </section>

      <section className="space-y-4 rounded-xl border border-border bg-surface p-4">
        <h2 className="flex items-center gap-2 font-medium">
          <Volume2 size={18} />
          Audio Mixer
        </h2>

        {!audio && (
          <p className="text-sm text-muted">
            Prepare the production to activate the mixer.
          </p>
        )}

        {audio && (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {audio.mixer.buses.map((bus) => (
              <div
                key={bus.id}
                className="space-y-3 rounded-lg border border-border bg-page p-3"
              >
                <div className="flex justify-between text-sm">
                  <span className="capitalize">{bus.id}</span>

                  <span className="tabular-nums text-muted">
                    {Math.round(bus.volume * 100)}%
                  </span>
                </div>

                <div className="h-2 overflow-hidden rounded-full bg-soft">
                  <div
                    className={
                      bus.clipping
                        ? "h-full bg-red-500"
                        : "h-full bg-emerald-500"
                    }
                    style={{
                      width: `${Math.max(0, Math.min(100, bus.peak * 100))}%`,
                    }}
                  />
                </div>

                <input
                  className="w-full"
                  type="range"
                  min={0}
                  max={2}
                  step={0.01}
                  value={bus.volume}
                  onChange={(event) =>
                    runtime
                      ?.getAudioRuntime()
                      ?.mixer.setVolume(bus.id, Number(event.target.value))
                  }
                />

                <button
                  className={buttonClass}
                  onClick={() =>
                    runtime
                      ?.getAudioRuntime()
                      ?.mixer.setMuted(bus.id, !bus.muted)
                  }
                >
                  {bus.muted ? "Unmute" : "Mute"}
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {runtime && <PerformanceInspector runtime={runtime} />}

      <details className="rounded-xl border border-border bg-surface p-4">
        <summary className="cursor-pointer text-sm font-medium">
          Runtime diagnostics
        </summary>

        <pre className="mt-4 max-h-96 overflow-auto rounded-lg bg-page p-4 text-xs">
          {JSON.stringify(
            {
              production: diagnostics,
              narration,
            },
            null,
            2,
          )}
        </pre>
      </details>
    </div>
  );
}
