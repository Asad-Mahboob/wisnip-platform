import { PrerenderedVideo } from "./prerendered-video";
import { createRuntimeAudioResolver, type PreparedResources } from "../resources";
import { resourceProvider, resolveLibraryAsset } from "./resource-library";
import { Play, Pause, Square, RefreshCw, Activity } from "lucide-react";
import { applyMix, type Mix } from "./studio-mixer";
import { useEffect, useState, useRef } from "react";
import type { Production } from "../production/types";
import {
  ProductionRuntime,
  type RuntimeSnapshot,
  type ProductionLifecycle,
} from "../runtime/production-runtime";
import { VisualPreview } from "../runtime/visual/visual-preview";
import {
  waveformProcedural as renderProceduralAudio,
  rememberWaveform,
} from "./waveforms";
import { subtitleStyle } from "./subtitle-designer";

import { PerformanceInspector } from "../components/admin/performance-inspector";
const button =
  "rounded border border-border px-2 py-1 text-xs hover:bg-soft disabled:opacity-40";
export function LivePreview({
  production,
  selected,
  visible,
  onRuntime,
  mix,
  onPrepareNarration,
  narrationLocked,
  onAddNarration,
}: {
  production: Production;
  selected: string;
  visible: boolean;
  onRuntime: (r: ProductionRuntime | null) => void;
  mix: Mix;
  onPrepareNarration: (signal: AbortSignal, progress: (message: string) => void) => Promise<boolean>;
  narrationLocked: boolean;
  onAddNarration?: () => void;
}) {
  const [session, setSession] = useState<{
    runtime: ProductionRuntime;
    production: Production;
    attempt: number;
  } | null>(null);
  const [prepared, setPrepared] = useState<{ runtime: ProductionRuntime; resources: PreparedResources } | null>(null);
  const [snapshot, setSnapshot] = useState<RuntimeSnapshot | null>(null);
  const [life, setLife] = useState<ProductionLifecycle | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [language, setLanguage] = useState("en");
  const [subtitles, setSubtitles] = useState(true);
  const [inspector, setInspector] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [videoActive, setVideoActive] = useState(false);
  const runtime =
    session?.production === production && session.attempt === attempt
      ? session.runtime
      : null;
  const active = useRef<ProductionRuntime | null>(null);
  const lastFrame = useRef(0);
  const lastSelected = useRef(selected);

  const busyRef = useRef(false);
  const narrationRequest = useRef<AbortController | null>(null);
  const [narrationProgress, setNarrationProgress] = useState("");
  useEffect(() => () => narrationRequest.current?.abort(), []);
  async function preparePreviewAudio(r: ProductionRuntime) {
    if (narrationRequest.current || busyRef.current) return;
    const controller = new AbortController();
    narrationRequest.current = controller;
    setError(null);
    try {
      setNarrationProgress("Checking narration�");
      const changed = await onPrepareNarration(controller.signal, setNarrationProgress);
      if (!changed) await prepareRuntime(r);
    } catch (error) {
      if (!controller.signal.aborted) setError(String(error));
    } finally {
      narrationRequest.current = null;
      if (!controller.signal.aborted) setNarrationProgress("");
    }
  }
  const hasAudio = production.scenes.some((scene) => scene.audio.some((clip) => clip.enabled));
  useEffect(() => {
    const r = new ProductionRuntime(production, undefined, {
      requireVisual: true,
    });
    const controller = new AbortController();
    r.attachResources({ provider: resourceProvider(controller.signal) });
    active.current = r;
    setPrepared(null);
    setSession({ runtime: r, production, attempt });
    setSnapshot(r.getSnapshot());
    setError(null);
    setBusy(false);
    busyRef.current = false;
    const unsub = r.subscribe((s) => {
        lastFrame.current = s.clock.frame;
        setSnapshot(s);
      }),
      unsubLife = r.subscribeLifecycle(setLife);
    const waitingForNarration = production.scenes.some((scene) => scene.audio.some((clip) =>
      clip.enabled && clip.source.type === "narration" && !clip.source.preparedResourceRefId,
    ));
    if (!waitingForNarration) void prepareRuntime(r);
    return () => {
      lastFrame.current = r.getSnapshot().clock.frame;
      active.current = null;
      unsub();
      unsubLife();
      controller.abort();
      r.dispose();
    };
  }, [production, attempt, hasAudio]);
  useEffect(() => {
    if (runtime && active.current === runtime) {
      if (lastSelected.current !== selected) {
        lastSelected.current = selected;
        runtime.seekScene(selected);
      } else
        runtime.seekFrame(
          Math.min(
            lastFrame.current,
            runtime.getSnapshot().clock.durationInFrames - 1,
          ),
        );
    }
  }, [runtime, selected]);
  useEffect(() => {
    if (!visible && runtime && active.current === runtime) runtime.pause();
  }, [visible, runtime]);
  function publishResources(r: ProductionRuntime) {
    const resources = r.getPreparedResources();
    if (active.current === r && resources) setPrepared({ runtime: r, resources });
  }
  async function prepareRuntime(r: ProductionRuntime) {
    if (r !== active.current || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      if (hasAudio && !r.getAudioRuntime()) {
        r.attachAudio({
          resolveResource: createRuntimeAudioResolver(r, resolveLibraryAsset),
          renderProcedural: renderProceduralAudio,
          onPreparedBuffer: rememberWaveform,
        });
      }
      await r.prepare();
      publishResources(r);
    } catch (e) {
      if (active.current === r) setError(String(e));
    } finally {
      if (active.current === r) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  }
  useEffect(() => {
    onRuntime(runtime);
    return () => onRuntime(null);
  }, [runtime, onRuntime]);
  useEffect(() => {
    const mixer = runtime?.getAudioRuntime()?.mixer;
    if (mixer) applyMix(mixer, mix);
  }, [runtime, mix, life?.status, busy]);
  const clock = runtime ? snapshot?.clock : undefined,
    ready = !!runtime && life?.status === "ready";
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div
        className="relative min-h-0 flex-1 bg-black"
        style={{ containerType: "size" }}
      >
        {runtime && (!production.resources.length || prepared?.runtime === runtime) && (
          <div className={videoActive ? "invisible h-full" : "h-full"}><VisualPreview
            key={attempt}
            runtime={runtime}
            resources={prepared?.runtime === runtime ? prepared.resources : undefined}
            resolveAssetUrl={resolveLibraryAsset}
            suspendRendering={videoActive}
          /></div>
        )}
        {runtime && <PrerenderedVideo production={production} snapshot={snapshot} onActive={setVideoActive} />}
        {runtime &&
          subtitles &&
          snapshot?.subtitles
            .filter((c) => c.language === language)
            .map(({ cue, trackId }) => {
              const style =
                snapshot.scene?.scene.subtitles.find((t) => t.id === trackId)
                  ?.style ?? {};
              return (
                <div
                  key={`${trackId}:${cue.id}`}
                  className="pointer-events-none absolute inset-x-0 text-center"
                  style={{
                    bottom: `${Math.max(0, Math.min(90, Number(style.bottom ?? 7)))}%`,
                  }}
                >
                  <span style={subtitleStyle(style)}>{cue.text}</span>
                </div>
              );
            })}
      </div>
      <div className="shrink-0 space-y-2 border-t border-border p-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-muted">
            {life?.status ?? "idle"} · {snapshot?.scene?.scene.name}
          </span>
          {hasAudio && !ready && (
            <button
              className={button}
              disabled={!runtime || busy || !!narrationProgress || narrationLocked}
              title={narrationLocked ? "Apply or discard pending edits before preparing audio" : undefined}
              onClick={() => { if (runtime) void preparePreviewAudio(runtime); }}
            >
              {busy ? "Preparing audio…" : "Prepare audio"}
            </button>
          )}
          {onAddNarration && <button className={button} disabled={narrationLocked || !!narrationProgress}
            onClick={onAddNarration}>Add narration from English subtitles</button>}
          {narrationProgress && <><span role="status">{narrationProgress}</span><button className={button} onClick={() => {
            narrationRequest.current?.abort();
            setNarrationProgress("");
          }}>Cancel preparation</button></>}
          <button
            className={button}
            title="Play or pause"
            aria-label="Play or pause"
            disabled={!ready}
            onClick={() => {
              const r = active.current;
              void r?.toggle().catch((e) => {
                if (active.current === r) setError(String(e));
              });
            }}
          >
            {clock?.status === "playing" ? (
              <Pause size={15} />
            ) : (
              <Play size={15} />
            )}
          </button>
          <button
            className={button}
            disabled={!ready}
            title="Stop"
            aria-label="Stop"
            onClick={() => runtime?.stop()}
          >
            <Square size={15} />
          </button>
          <select
            aria-label="Playback speed"
            className={button}
            value={clock?.playbackRate ?? 1}
            disabled={!ready}
            onChange={(e) => runtime?.setPlaybackRate(Number(e.target.value))}
          >
            {[0.5, 1, 1.5, 2].map((v) => (
              <option key={v} value={v}>
                {v}x
              </option>
            ))}
          </select>
          <label>
            <input
              type="checkbox"
              checked={subtitles}
              onChange={(e) => setSubtitles(e.target.checked)}
            />{" "}
            Subtitles
          </label>
          <select
            aria-label="Subtitle language"
            value={language}
            onChange={(e) => setLanguage(e.target.value)}
          >
            {Array.from(
              new Set([
                "en",
                "hiLatn",
                ...production.scenes.flatMap((s) =>
                  s.subtitles.map((t) => t.language),
                ),
              ]),
            ).map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
          <button
            className={button}
            title="Performance"
            aria-label="Performance"
            onClick={() => setInspector((v) => !v)}
          >
            <Activity size={15} />
          </button>
          <button
            className={button}
            title="Reload preview"
            aria-label="Reload preview"
            onClick={() => setAttempt((v) => v + 1)}
          >
            <RefreshCw size={15} />
          </button>
        </div>
        <input
          aria-label="Master playhead"
          disabled={!runtime}
          className="w-full"
          type="range"
          min={0}
          max={Math.max(0, (clock?.durationInFrames ?? 1) - 1)}
          value={clock?.frame ?? 0}
          onChange={(e) => runtime?.seekFrame(Number(e.target.value))}
        />
        <div>
          {(clock?.time ?? 0).toFixed(2)} /{" "}
          {(clock?.durationInSeconds ?? 0).toFixed(2)}s · Frame{" "}
          {clock?.frame ?? 0}
        </div>
        {busy && <div>Preparing audio and narration…</div>}
        {(error || life?.error) && (
          <div role="alert" className="max-h-20 overflow-auto text-red-500">
            {error || life?.error}
          </div>
        )}
        {inspector && runtime && (
          <div className="max-h-64 overflow-auto">
            <PerformanceInspector runtime={runtime} />
          </div>
        )}
      </div>
    </div>
  );
}
