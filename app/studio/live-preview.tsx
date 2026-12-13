import { PrerenderedVideo } from "./prerendered-video";
import { AssetCache, createRuntimeAudioResolver, type PreparedResources } from "../resources";
import { resourceProvider, resolveLibraryAsset } from "./resource-library";
import { Play, Pause, Square, RefreshCw, Activity, Maximize, Minimize, Frame } from "lucide-react";
import { applyMix, type Mix } from "./studio-mixer";
import { memo, useEffect, useMemo, useState, useRef } from "react";
import type { CodeModule, Production, VisualElement } from "../production/types";
import {
  ProductionRuntime,
  type RuntimeSnapshot,
  type ProductionLifecycle,
} from "../runtime/production-runtime";
import { VisualPreview } from "../runtime/visual/visual-preview";
import { flowAspectRange, responsiveRange, viewportPresets, type ViewportPreset } from "../runtime/visual/viewport";
import { renderProceduralAudio } from "../runtime/audio/procedural-renderer";
import { rememberWaveform } from "./waveforms";
import { subtitleStyle } from "./subtitle-designer";
import { studioInteractionPolicy } from "./interaction-panel";
import { InteractionOverlay } from "../public/interaction-overlay";

import { PerformanceInspector } from "../components/admin/performance-inspector";
import { AdminPlaceholder } from "../components/admin/admin-loading";
import { AudioBufferCache } from "../runtime/audio/buffer-cache";
import { compileVisual, hasVisualTranspiler } from "../runtime/visual/compiler";
import type { EditionStyle, ProductionPresentation } from "../public/theme";
import "../public/platform.css";
const button =
  "rounded border border-border px-2 py-1 text-xs hover:bg-soft disabled:opacity-40";
export const LivePreview = memo(function LivePreview({
  production,
  selected,
  visible,
  onRuntime,
  mix,
  onPrepareNarration,
  narrationLocked,
  onAddNarration,
  selectedVisual,
  onSelectVisual,
  editionTheme,
  presentation,
  onResponsiveChange,
}: {
  production: Production;
  selected: string;
  visible: boolean;
  onRuntime: (r: ProductionRuntime | null) => void;
  mix: Mix;
  onPrepareNarration: (signal: AbortSignal, progress: (message: string) => void) => Promise<boolean>;
  narrationLocked: boolean;
  onAddNarration?: () => void;
  selectedVisual?: string;
  onSelectVisual?: (scene: string, visual: string) => void;
  editionTheme?: EditionStyle;
  presentation?: ProductionPresentation;
  /** Turns responsive stage sizing on (Flow's aspect range) or off. */
  onResponsiveChange?: (responsive: boolean) => void;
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
  const [buffering, setBuffering] = useState(false);
  const [language, setLanguage] = useState("en");
  const [subtitles, setSubtitles] = useState(true);
  const [inspector, setInspector] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [videoActive, setVideoActive] = useState(false);
  const [presetId, setPresetId] = useState("authored");
  const [guides, setGuides] = useState(true);
  const surface = useRef<HTMLDivElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    const sync = () => setFullscreen(document.fullscreenElement === surface.current);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);
  async function toggleFullscreen() {
    const panel = surface.current;
    if (!panel) return;
    try {
      if (document.fullscreenElement === panel) await document.exitFullscreen();
      else if (panel.requestFullscreen) await panel.requestFullscreen();
      else setError("Fullscreen is unavailable in this browser.");
    } catch {
      setError("The browser could not change fullscreen mode.");
    }
  }
  const runtime =
    session?.production === production && session.attempt === attempt
      ? session.runtime
      : null;
  const active = useRef<ProductionRuntime | null>(null);
  const wantsPlayback = useRef(false);
  const [assetCache] = useState(() => new AudioBufferCache(32 * 1024 * 1024));
  const [visualCache] = useState(() => new AssetCache(32 * 1024 * 1024));
  const reusableResources = useRef<{ key: string; resources: PreparedResources }>(undefined);
  const referenceKey = useMemo(() => JSON.stringify(production.resources), [production.resources]);
  useEffect(() => () => { assetCache.clear(); visualCache.clear(); }, [assetCache, visualCache]);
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
      setNarrationProgress("Checking narration…");
      const changed = await onPrepareNarration(controller.signal, setNarrationProgress);
      if (!changed) await prepareRuntime(r);
    } catch (error) {
      if (!controller.signal.aborted) setError(String(error));
    } finally {
      narrationRequest.current = null;
      if (!controller.signal.aborted) setNarrationProgress("");
    }
  }
  const hasAudio = useMemo(() => production.scenes.some(scene => scene.audio.some(clip => clip.enabled)), [production]);
  const hasMissingNarration = useMemo(() => production.scenes.some(scene => scene.audio.some(clip =>
    clip.enabled && clip.source.type === "narration" && !clip.source.preparedResourceRefId)), [production]);
  const languages = useMemo(() => [...new Set(["en", "hiLatn",
    ...production.scenes.flatMap(scene => scene.subtitles.map(track => track.language)),
  ])], [production]);
  useEffect(() => {
    const r = new ProductionRuntime(production, undefined, {
      requireVisual: true,
      // Studio scrubs every branch freely unless "Test as viewer" is chosen in the Interactive Timeline panel.
      interactionPolicy: studioInteractionPolicy(),
    });
    const controller = new AbortController();
    r.attachResources({ provider: resourceProvider(controller.signal),
      prepared: reusableResources.current?.key === referenceKey ? reusableResources.current.resources : undefined });
    active.current = r;
    wantsPlayback.current = false;
    setBuffering(false);
    setPrepared(null);
    if (lastSelected.current !== selected) r.seekScene(selected);
    else r.seekFrame(Math.min(lastFrame.current, r.clock.getSnapshot().durationInFrames - 1));
    setSession({ runtime: r, production, attempt });
    setSnapshot(r.getSnapshot());
    setError(null);
    setBusy(false);
    busyRef.current = false;
    let previous: RuntimeSnapshot | undefined;
    const unsub = r.subscribe((s) => {
      lastFrame.current = s.clock.frame;
      if (s.clock.status === "ended") wantsPlayback.current = false;
      if (s.clock.status === "playing" && previous?.clock.status === "playing" &&
        s.scene?.scene === previous.scene?.scene && Math.abs(s.clock.time - previous.clock.time) < 0.066 &&
        s.subtitles.length === previous.subtitles.length && s.subtitles.every((cue, index) => cue.cue === previous?.subtitles[index]?.cue)) return;
      previous = s;
      setSnapshot(s);
    });
    const unsubLife = r.subscribeLifecycle(setLife);
    void prepareRuntime(r);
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
        // Selecting the scene already under the playhead (e.g. by clicking inside the preview, or the
        // selection following playback) keeps the position: interacting must not rewind the scene.
        if (runtime.getSnapshot().scene?.scene.id !== selected) runtime.seekScene(selected);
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
    if (!visible && runtime && active.current === runtime) {
      wantsPlayback.current = false;
      runtime.pause();
    }
  }, [visible, runtime]);
  useEffect(() => {
    if (!visible) return;
    const index = production.scenes.findIndex(scene => scene.id === selected);
    if (index < 0) return;
    const candidates: CodeModule[] = [];
    function collect(elements: VisualElement[]) {
      for (const element of elements) {
        if (candidates.length >= 12) return;
        if (!element.enabled || element.startFrame >= production.settings.fps * 3) continue;
        if (element.code) candidates.push(element.code);
        collect(element.children);
      }
    }
    for (const scene of [production.scenes[index + 1], production.scenes[index - 1]]) {
      if (!scene || candidates.length >= 12) continue;
      if (scene.code) candidates.push(scene.code);
      collect(scene.visuals);
    }
    let timer: number;
    function warm() {
      if (!hasVisualTranspiler()) return;
      const candidate = candidates.shift();
      if (!candidate) return;
      compileVisual(candidate);
      if (candidates.length) timer = window.setTimeout(warm, 75);
    }
    timer = window.setTimeout(warm, 500);
    return () => window.clearTimeout(timer);
  }, [production, selected, visible]);
  useEffect(() => {
    if (!runtime || !visible || life?.status !== "ready" || !wantsPlayback.current) return;
    if (runtime.clock.getSnapshot().status === "paused")
      void runtime.play({ silent: true }).catch(error => {
        if (active.current === runtime) setError(String(error));
      });
  }, [runtime, visible, life?.status]);
  function publishResources(r: ProductionRuntime) {
    const resources = r.getPreparedResources();
    if (active.current === r && resources) {
      reusableResources.current = { key: referenceKey, resources };
      setPrepared({ runtime: r, resources });
    }
  }
  async function prepareRuntime(r: ProductionRuntime) {
    if (r !== active.current || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      if (hasAudio && !r.getAudioRuntime()) {
        r.attachAudio({
          resolveResource: createRuntimeAudioResolver(r, resolveLibraryAsset, true),
          renderProcedural: renderProceduralAudio,
          onPreparedBuffer: rememberWaveform,
          sharedAssetCache: assetCache,
          cacheBytes: 48 * 1024 * 1024,
          onError: error => { if (active.current === r) setError(String(error)); },
          onBuffering: value => {
            if (active.current !== r) return;
            setBuffering(value);
            if (!value && wantsPlayback.current) queueMicrotask(() => {
              if (active.current === r && wantsPlayback.current)
                void r.play({ silent: true }).catch(error => setError(String(error)));
            });
          },
        });
      }
      await r.prepare(() => publishResources(r));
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
  const interactive = production.settings.mode === "interactive";
  const fitWidth = interactive || (presentation === "exploration" && production.settings.mode === "hybrid");
  const inheritTheme = fitWidth && !!editionTheme;
  const preset = viewportPresets.find(item => item.id === presetId && item.width);
  const clock = runtime ? snapshot?.clock : undefined,
    ready = !!runtime && life?.status === "ready";
  return (
    <div ref={surface} className="flex h-full min-h-0 flex-col bg-surface text-text fullscreen:w-screen fullscreen:h-dvh">
      <div
        className={"relative min-h-0 flex-1 " + (inheritTheme ? "wp-production-preview-surface" : "bg-black")}
        data-presentation={inheritTheme ? presentation ?? "exploration" : undefined}
        data-wisnip-theme-surface={inheritTheme ? "" : undefined}
        style={{ ...(inheritTheme ? editionTheme : undefined), containerType: "size" }}
      >
        {runtime && (!production.resources.length || prepared?.runtime === runtime) ? (
          <PresetSurface preset={fitWidth ? undefined : preset} guides={guides}
            className={videoActive ? "invisible h-full" : fitWidth ? "h-full overflow-y-auto" : "h-full"}><VisualPreview
            key={attempt}
            runtime={runtime}
            resources={prepared?.runtime === runtime ? prepared.resources : undefined}
            resolveAssetUrl={resolveLibraryAsset}
            sharedAssetCache={visualCache}
            suspendRendering={videoActive}
            fitWidth={fitWidth}
            inheritTheme={inheritTheme}
            selectedVisual={selectedVisual}
            onSelectVisual={onSelectVisual ? id => {
              const current = runtime.getSnapshot().scene?.scene.id;
              if (current) onSelectVisual(current, id);
            } : undefined}
            safeArea={fitWidth ? undefined : preset?.safeArea}
          /></PresetSurface>
        ) : <AdminPlaceholder variant="preview" label="Preparing Visual Preview" />}
        {runtime && presentation !== "exploration" && snapshot?.scene?.scene.prerender?.mode === "video" &&
          <PrerenderedVideo production={production} runtime={runtime} snapshot={snapshot} onActive={setVideoActive} />}
        {runtime && snapshot?.interaction && <InteractionOverlay runtime={runtime} view={snapshot.interaction} />}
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
                  className="pointer-events-none absolute inset-x-[8%] text-center"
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
          {!fitWidth && <>
            <label className="flex items-center gap-1 text-muted" title="Preview on a measured Flow surface">
              <Frame size={14} aria-hidden="true" />
              <span className="sr-only">Viewport</span>
              <select className="rounded border border-border bg-surface px-1 py-0.5 text-xs text-text" value={presetId}
                onChange={event => setPresetId(event.target.value)}>
                {viewportPresets.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
              </select>
            </label>
            {preset?.safeArea && <label className="flex items-center gap-1">
              <input type="checkbox" checked={guides} onChange={event => setGuides(event.target.checked)} /> Safe area
            </label>}
            {onResponsiveChange && <label className="flex items-center gap-1"
              title={"Responsive stage: the canvas follows the viewport between aspect " + flowAspectRange.minAspect + " and " + flowAspectRange.maxAspect + ", keeping the authored area."}>
              <input type="checkbox" checked={!!responsiveRange(production.settings)}
                onChange={event => onResponsiveChange(event.target.checked)} /> Responsive
            </label>}
          </>}
          <button type="button" className={button} onClick={() => { void toggleFullscreen(); }}
            aria-pressed={fullscreen} aria-label={fullscreen ? "Exit fullscreen" : "Fullscreen preview"}
            title={fullscreen ? "Exit fullscreen" : "Fullscreen preview"}>
            {fullscreen ? <Minimize size={15} /> : <Maximize size={15} />}
          </button>
          {hasAudio && (!ready || hasMissingNarration) && (
            <button
              className={button}
              disabled={!runtime || busy || !!narrationProgress || narrationLocked}
              title={narrationLocked ? "Apply or discard pending edits before preparing audio" : undefined}
              onClick={() => { if (runtime) void preparePreviewAudio(runtime); }}
            >
              {busy ? "Preparing audio…" : hasMissingNarration ? "Prepare narration" : "Prepare audio"}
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
              if (!r) return;
              if (wantsPlayback.current) {
                wantsPlayback.current = false;
                r.pause();
                return;
              }
              wantsPlayback.current = true;
              setError(null);
              void r.unlockAudio(true).then(() => {
                if (active.current === r && wantsPlayback.current) return r.play({ silent: true });
              }).catch((e) => {
                wantsPlayback.current = false;
                if (active.current === r) setError(String(e));
              });
            }}
          >
            {clock?.status === "playing" || (buffering && wantsPlayback.current) ? (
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
            onClick={() => { wantsPlayback.current = false; runtime?.stop(); }}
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
            {languages.map((v) => (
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
        {busy && <div role="status">Preparing preview resources…</div>}
        {buffering && <div role="status">Buffering audio near the playhead…</div>}
        {(error || life?.error) && (
          <div role="alert" className="max-h-20 overflow-auto text-red-500">
            {error || life?.error}
          </div>
        )}
      </div>
      {inspector && runtime && (
        <div className="max-h-[40%] shrink-0 overflow-auto p-2">
          <PerformanceInspector runtime={runtime} />
        </div>
      )}
    </div>
  );
});

/**
 * Lays the preview out at a preset's true CSS size and scales it to fit, so the
 * production measures the same box, display scale and safe area it gets in Flow.
 */
function PresetSurface({ preset, guides, className, children }: {
  preset?: ViewportPreset; guides: boolean; className: string; children: React.ReactNode;
}) {
  const outer = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(1);
  useEffect(() => {
    const element = outer.current;
    if (!element || !preset?.width || !preset.height) return;
    const { width, height } = preset;
    const measure = () => setFit(Math.min(1, (element.clientWidth - 16) / width, (element.clientHeight - 16) / height));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [preset]);
  if (!preset?.width || !preset.height) return <div className={className}>{children}</div>;
  const safe = preset.safeArea;
  const band = "pointer-events-none absolute inset-x-0 border-dashed border-[#f2c36b] bg-[rgb(242_195_107/12%)]";
  return <div ref={outer} className={className + " grid place-items-center overflow-hidden"} data-viewport-preset={preset.id}>
    <div className="relative shrink-0 overflow-hidden" style={{ width: preset.width, height: preset.height,
      transform: `scale(${Math.max(0.05, fit)})`, boxShadow: "0 0 0 1px rgb(255 255 255 / 18%)" }}>
      {children}
      {guides && safe && <>
        <div className={band + " top-0 border-b"} style={{ height: safe.top }} aria-hidden="true" />
        <div className={band + " bottom-0 border-t"} style={{ height: safe.bottom }} aria-hidden="true" />
        {preset.zones?.map(({ label, ...rect }) => <div key={label} aria-hidden="true" title={label}
          className="pointer-events-none absolute border border-dashed border-[#8fd1ff] bg-[rgb(143_209_255/12%)]"
          style={rect}>
          <span className="absolute left-1 top-0.5 text-[10px] leading-none text-[#cfeaff]">{label}</span>
        </div>)}
      </>}
    </div>
  </div>;
}
