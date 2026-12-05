import { useEffect, useRef, useState } from "react";
import { data } from "react-router";
import { Play, Pause, RotateCcw, Volume2, VolumeX } from "lucide-react";

import type { Route } from "./+types/audio-test";

import { requireAdmin } from "../../lib/admin.server";

import { ProductionRuntime } from "../../runtime/production-runtime";

import type { RuntimeSnapshot } from "../../runtime/production-runtime";

import { VisualPreview } from "../../runtime/visual/visual-preview";

import {
  AudioRuntime,
  createAudioTestProduction,
  renderProceduralAudio,
} from "../../runtime/audio";

import type { AudioBusId } from "../../runtime/audio";

export async function loader({ request, context }: Route.LoaderArgs) {
  const { headers } = await requireAdmin(request, context);

  return data(null, { headers });
}

type Diagnostics = ReturnType<AudioRuntime["getDiagnostics"]>;

export default function AudioTest() {
  const audioRef = useRef<AudioRuntime | null>(null);

  const [runtime, setRuntime] = useState<ProductionRuntime | null>(null);

  const [snapshot, setSnapshot] = useState<RuntimeSnapshot | null>(null);

  const [diagnostics, setDiagnostics] = useState<Diagnostics | null>(null);

  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);

  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const production = createAudioTestProduction();

    const instance = new ProductionRuntime(production);

    setRuntime(instance);
    setSnapshot(instance.getSnapshot());

    const unsubscribe = instance.subscribe(setSnapshot);

    return () => {
      unsubscribe();

      const audio = audioRef.current;
      audioRef.current = null;

      if (audio) {
        void audio.dispose();
      }

      instance.dispose();
    };
  }, []);

  useEffect(() => {
    const interval = window.setInterval(() => {
      const audio = audioRef.current;

      if (!audio) return;

      try {
        setDiagnostics(audio.getDiagnostics());
      } catch {
        // Runtime may be disposing.
      }
    }, 100);

    return () => {
      window.clearInterval(interval);
    };
  }, []);

  async function initializeAudio() {
    if (!runtime || busy) return;

    setBusy(true);
    setError(null);

    let audio = audioRef.current;

    try {
      if (!audio) {
        audio = new AudioRuntime({
          runtime,

          resolveResource: async () => {
            throw new Error("This test does not use external audio resources.");
          },

          renderProcedural: renderProceduralAudio,

          onError: (error) => {
            setError(String(error));
          },
        });

        audioRef.current = audio;
      }

      await audio.unlock();
      await audio.prepare();

      if (audioRef.current !== audio) {
        return;
      }

      setReady(true);

      setDiagnostics(audio.getDiagnostics());
    } catch (error) {
      setError(String(error));
    } finally {
      setBusy(false);
    }
  }

  async function togglePlayback() {
    if (!runtime || !ready || busy) return;

    const audio = audioRef.current;

    if (!audio) return;

    try {
      if (runtime.clock.getSnapshot().status === "playing") {
        runtime.clock.pause();
      } else {
        await audio.unlock();

        if (audioRef.current !== audio) {
          return;
        }

        runtime.clock.play();
      }
    } catch (error) {
      setError(String(error));
    }
  }

  function seek(frame: number) {
    if (!runtime) return;

    audioRef.current?.scheduler.reset();

    runtime.clock.seekFrame(frame);
  }

  function reset() {
    if (!runtime) return;

    runtime.clock.pause();

    audioRef.current?.scheduler.reset();

    runtime.clock.seekFrame(0);
  }

  function refreshDiagnostics() {
    if (!audioRef.current) return;

    setDiagnostics(audioRef.current.getDiagnostics());
  }

  function setVolume(id: AudioBusId, volume: number) {
    audioRef.current?.mixer.setVolume(id, volume);

    refreshDiagnostics();
  }

  function toggleMute(id: AudioBusId, muted: boolean) {
    audioRef.current?.mixer.setMuted(id, !muted);

    refreshDiagnostics();
  }

  function toggleSolo(id: AudioBusId, solo: boolean) {
    audioRef.current?.mixer.setSolo(id, !solo);

    refreshDiagnostics();
  }

  function setPan(id: AudioBusId, pan: number) {
    audioRef.current?.mixer.setPan(id, pan);

    refreshDiagnostics();
  }

  if (!runtime || !snapshot) {
    return <div className="p-8 text-muted">Initializing production...</div>;
  }

  const clock = snapshot.clock;

  const playing = clock.status === "playing";

  return (
    <div className="min-h-full bg-page p-4 text-text md:p-6">
      <header className="mb-6">
        <h1 className="text-2xl font-semibold">Audiovisual Runtime Test</h1>

        <p className="mt-1 text-sm text-muted">
          Production synchronization, procedural score, audio mixing and
          diagnostics.
        </p>
      </header>

      {error && (
        <div className="mb-4 rounded-lg border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-500">
          {error}
        </div>
      )}

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_300px]">
        {/* Visual preview */}

        <section className="min-w-0 overflow-hidden rounded-xl border border-border bg-surface">
          <div className="border-b border-border px-4 py-3">
            <h2 className="text-sm font-medium">Production Preview</h2>
          </div>

          <div className="aspect-video bg-black">
            <VisualPreview runtime={runtime} />
          </div>

          <div className="space-y-4 p-4">
            <div className="flex flex-wrap items-center gap-3">
              {!ready ? (
                <button
                  onClick={initializeAudio}
                  disabled={busy}
                  className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
                >
                  {busy ? "Preparing audio..." : "Initialize Audio"}
                </button>
              ) : (
                <button
                  onClick={togglePlayback}
                  className="rounded-lg border border-border bg-soft p-3"
                  aria-label={playing ? "Pause" : "Play"}
                >
                  {playing ? <Pause size={18} /> : <Play size={18} />}
                </button>
              )}

              <button
                onClick={reset}
                className="rounded-lg border border-border bg-soft p-3"
                aria-label="Reset playback"
              >
                <RotateCcw size={18} />
              </button>

              <select
                value={clock.playbackRate}
                onChange={(event) => {
                  audioRef.current?.scheduler.reset();

                  runtime.clock.setPlaybackRate(Number(event.target.value));
                }}
                className="rounded-lg border border-border bg-surface px-3 py-2 text-sm"
              >
                {[0.5, 0.75, 1, 1.5, 2].map((rate) => (
                  <option key={rate} value={rate}>
                    {rate}×
                  </option>
                ))}
              </select>

              <span className="ml-auto font-mono text-xs text-muted">
                {clock.time.toFixed(2)}s / {clock.durationInSeconds.toFixed(2)}s
              </span>
            </div>

            <input
              type="range"
              min={0}
              max={clock.durationInFrames - 1}
              value={clock.frame}
              onChange={(event) => seek(Number(event.target.value))}
              className="w-full accent-accent"
              aria-label="Production timeline"
            />

            <div className="flex justify-between text-xs text-muted">
              <span>Frame {clock.frame}</span>
              <span>{clock.fps} FPS</span>
              <span>{clock.status}</span>
            </div>
          </div>
        </section>

        {/* Diagnostics */}

        <section className="rounded-xl border border-border bg-surface p-4">
          <h2 className="mb-4 text-sm font-semibold">Audio Diagnostics</h2>

          <div className="space-y-3">
            {[
              [
                "Audio context",
                diagnostics?.mixer.contextState ?? "Not initialized",
              ],
              [
                "Sample rate",
                diagnostics ? `${diagnostics.mixer.sampleRate} Hz` : "—",
              ],
              ["Active audio nodes", diagnostics?.scheduler.activeNodes ?? 0],
              ["Scheduled nodes", diagnostics?.scheduler.scheduledNodes ?? 0],
              [
                "Resynchronizations",
                diagnostics?.scheduler.resynchronizations ?? 0,
              ],
              [
                "Clock drift",
                diagnostics
                  ? `${diagnostics.scheduler.driftMs.toFixed(2)} ms`
                  : "—",
              ],
              [
                "Missing buffer attempts",
                diagnostics?.scheduler.missingBuffers ?? 0,
              ],
              ["Cached buffers", diagnostics?.cache.entries ?? 0],
              [
                "Cache memory",
                diagnostics
                  ? `${(diagnostics.cache.usedBytes / 1024 / 1024).toFixed(
                      2,
                    )} MiB`
                  : "—",
              ],
              ["Cache hits", diagnostics?.cache.hits ?? 0],
            ].map(([label, value]) => (
              <div
                key={label}
                className="flex items-center justify-between gap-3 border-b border-border pb-3 text-xs"
              >
                <span className="text-muted">{label}</span>

                <span className="text-right font-mono">{value}</span>
              </div>
            ))}
          </div>
        </section>
      </div>

      {/* Audio mixer */}

      <section className="mt-4 overflow-hidden rounded-xl border border-border bg-surface">
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <h2 className="text-sm font-semibold">Audio Mixer</h2>

          <button
            disabled={!ready}
            onClick={() => {
              audioRef.current?.mixer.reset();
              refreshDiagnostics();
            }}
            className="rounded-md border border-border px-3 py-1.5 text-xs disabled:opacity-40"
          >
            Reset mixer
          </button>
        </div>

        {!diagnostics ? (
          <div className="p-6 text-sm text-muted">
            Initialize audio to activate the mixer.
          </div>
        ) : (
          <div className="flex overflow-x-auto">
            {[...diagnostics.mixer.buses]
              .sort(
                (a, b) => Number(a.id === "master") - Number(b.id === "master"),
              )
              .map((bus) => (
                <div
                  key={bus.id}
                  className="min-w-36 flex-1 space-y-4 border-r border-border p-4 last:border-r-0"
                >
                  <h3 className="text-center text-xs font-semibold capitalize">
                    {bus.id}
                  </h3>

                  <div className="flex justify-center gap-3">
                    {/* Audio meter */}

                    <div className="relative h-40 w-4 overflow-hidden rounded bg-soft">
                      <div
                        className={`absolute inset-x-0 bottom-0 ${
                          bus.clipping ? "bg-red-500" : "bg-emerald-500"
                        }`}
                        style={{
                          height: `${Math.max(
                            0,
                            Math.min(100, ((bus.peakDb + 60) / 60) * 100),
                          )}%`,
                        }}
                      />
                    </div>

                    <div className="flex flex-col justify-between font-mono text-[10px] text-muted">
                      <span>0</span>
                      <span>-12</span>
                      <span>-24</span>
                      <span>-36</span>
                      <span>-48</span>
                      <span>-60</span>
                    </div>
                  </div>

                  <div className="text-center font-mono text-xs">
                    {bus.peakDb.toFixed(1)} dB
                  </div>

                  <div>
                    <div className="mb-1 flex justify-between text-[10px] text-muted">
                      <span>Volume</span>
                      <span>{Math.round(bus.volume * 100)}%</span>
                    </div>

                    <input
                      type="range"
                      min={0}
                      max={2}
                      step={0.01}
                      value={bus.volume}
                      onChange={(event) =>
                        setVolume(bus.id, Number(event.target.value))
                      }
                      className="w-full accent-accent"
                      aria-label={`${bus.id} volume`}
                    />
                  </div>

                  <div>
                    <div className="mb-1 flex justify-between text-[10px] text-muted">
                      <span>Pan</span>
                      <span>{bus.pan.toFixed(2)}</span>
                    </div>

                    <input
                      type="range"
                      min={-1}
                      max={1}
                      step={0.01}
                      value={bus.pan}
                      onChange={(event) =>
                        setPan(bus.id, Number(event.target.value))
                      }
                      className="w-full accent-accent"
                      aria-label={`${bus.id} pan`}
                    />
                  </div>

                  <div className="flex gap-2">
                    <button
                      onClick={() => toggleMute(bus.id, bus.muted)}
                      aria-pressed={bus.muted}
                      aria-label={`Mute ${bus.id}`}
                      className={`flex flex-1 justify-center rounded border p-2 ${
                        bus.muted
                          ? "border-red-500 bg-red-500/15 text-red-500"
                          : "border-border bg-soft"
                      }`}
                    >
                      {bus.muted ? (
                        <VolumeX size={14} />
                      ) : (
                        <Volume2 size={14} />
                      )}
                    </button>

                    {bus.id !== "master" && (
                      <button
                        onClick={() => toggleSolo(bus.id, bus.solo)}
                        aria-pressed={bus.solo}
                        aria-label={`Solo ${bus.id}`}
                        className={`flex-1 rounded border p-2 text-xs ${
                          bus.solo
                            ? "border-accent bg-accent/15 text-accent"
                            : "border-border bg-soft"
                        }`}
                      >
                        S
                      </button>
                    )}
                  </div>
                </div>
              ))}
          </div>
        )}
      </section>
    </div>
  );
}
