import { Skeleton } from "./skeleton";
import { PrerenderedVideo } from "../studio/prerendered-video";
import { useCallback, useEffect, useRef, useState } from "react";
import { Maximize, Pause, Play, Volume2, VolumeX } from "lucide-react";
import type { Production } from "../production";
import { ProductionRuntime, type RuntimeSnapshot } from "../runtime/production-runtime";
import { VisualPreview } from "../runtime/visual/visual-preview";
import { createRuntimeAudioResolver, type AssetUrlResolver, type Resource } from "../resources";
import { waveformProcedural } from "../studio/waveforms";
import { applyMix, readMix } from "../studio/studio-mixer";
import { subtitleStyle } from "../studio/subtitle-designer";
import { usePlatform } from "../routes/public/layout";
import { productionUrl } from "./links";

async function read<T>(url: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, { signal });
  if (!response.ok) throw Error("Published production could not be loaded.");
  return response.json();
}

const flowPreloads = new Map<string, { expires: number; production: Promise<Production | null> }>();

export function prefetchFlowProduction(entry: string, revision: string) {
  const url = productionUrl(entry, revision);
  const now = Date.now();
  for (const [key, value] of flowPreloads) if (value.expires <= now) flowPreloads.delete(key);
  if (flowPreloads.has(url) || flowPreloads.size >= 4) return;
  flowPreloads.set(url, {
    expires: now + 10_000,
    production: read<Production>(url, AbortSignal.timeout(5000)).catch(() => null),
  });
}

async function readFlowProduction(url: string, signal: AbortSignal) {
  const cached = flowPreloads.get(url);
  flowPreloads.delete(url);
  const preloaded = cached && cached.expires > Date.now() ? await cached.production : null;
  signal.throwIfAborted();
  return preloaded ?? read<Production>(url, signal);
}

export default function Player({ entry, revision, active, mode, start = 0, onPlayingChange, fitExploration = false }: {
  entry: string; revision: string; active: boolean; mode: "flow" | "journey" | "background" | "exploration"; start?: number; onPlayingChange?: (playing: boolean) => void; fitExploration?: boolean;
}) {
  const { blocked, muted, setMuted, open, user, preferences, preview } = usePlatform();
  const [productionData, setProductionData] = useState<Production | null>(null);
  const [runtime, setRuntime] = useState<ProductionRuntime | null>(null);
  const [snapshot, setSnapshot] = useState<RuntimeSnapshot | null>(null);
  const [prepared, setPrepared] = useState(false);
  const [videoActive, setVideoActive] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  const [manual, setManual] = useState<boolean | null>(null);
  const [volume, setVolume] = useState(1);
  const [indicator, setIndicator] = useState("");
  const [controls, setControls] = useState(true);
  const [captions, setCaptions] = useState(preferences?.subtitles ?? "off");
  const [language, setLanguage] = useState(preferences?.narration ?? "");
  const [motion, setMotion] = useState(false);
  const [hidden, setHidden] = useState(false);
  const surface = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const indicatorTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const historyAt = useRef(-10);
  const positionKey = `wisnip-position-${entry}-${revision}`;
  const position = useRef(start);
  useEffect(() => {
    if (mode === "flow") {
      const saved = sessionStorage.getItem(positionKey + "-manual");
      setManual(saved === null ? null : saved === "true");
    }
  }, [mode, positionKey]);
  const playing = snapshot?.clock.status === "playing";
  const background = mode === "background";
  const interactiveExploration = mode === "exploration" && productionData?.settings.mode === "interactive";
  const playingCallback = useRef(onPlayingChange);
  playingCallback.current = onPlayingChange;
  useEffect(() => {
    playingCallback.current?.(playing);
    return () => { if (playing) playingCallback.current?.(false); };
  }, [playing]);
  const automatic = mode === "flow" || background;

  useEffect(() => {
    const query = matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setMotion(query.matches);
    update();
    query.addEventListener("change", update);
    const visibility = () => setHidden(document.hidden);
    visibility();
    document.addEventListener("visibilitychange", visibility);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      query.removeEventListener("change", update);
      clearTimeout(timer.current); clearTimeout(indicatorTimer.current);
    };
  }, []);

  useEffect(() => {
    if (background && matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const abort = new AbortController();
    let instance: ProductionRuntime | undefined;
    let unsubscribe: (() => void) | undefined;
    let lifecycle: (() => void) | undefined;
    setError(""); setPrepared(false); setReady(false); setRuntime(null); setProductionData(null);
    const url = productionUrl(entry, revision) + (preview && background ? "?preview=1" : "");
    const request = mode === "flow" || fitExploration ? readFlowProduction(url, abort.signal) : read<Production>(url, abort.signal);
    void request.then(async production => {
      if (abort.signal.aborted) return;
      setProductionData(production);
      const languages = [...new Set(production.scenes.flatMap(scene => scene.audio.flatMap(clip =>
        clip.enabled && clip.source.type === "narration" ? [clip.source.language] : [])))];
      const selected = languages.includes(language) ? language : languages[0];
      const playable = { ...production, scenes: production.scenes.map(scene => ({ ...scene, audio: background ? [] :
        scene.audio.map(clip => clip.source.type === "narration" && clip.source.language !== selected ? { ...clip, enabled: false } : clip),
      })) };
      const r = instance = new ProductionRuntime(playable, undefined, { requireVisual: true });
      r.attachResources({ provider: ({ resourceId, revisionId }) =>
        read(preview && background ? "/admin/studio-api?" + new URLSearchParams({ resource: resourceId, revision: revisionId }) :
          productionUrl(entry, revisionId) + "?" + new URLSearchParams({ resource: resourceId }), abort.signal).then(value =>
          preview && background ? (value as { resource: unknown }).resource : value) });
      if (playable.scenes.some(scene => scene.audio.some(clip => clip.enabled))) {
        const signed: AssetUrlResolver = async (_source, asset) => (await read<{ url: string }>(
          productionUrl(entry, asset.revisionId) + "?" + new URLSearchParams({ resource: asset.id, asset: "" }), abort.signal)).url;
        r.attachAudio({ resolveResource: createRuntimeAudioResolver(r, signed), renderProcedural: waveformProcedural });
        applyMix(r.getAudioRuntime()!.mixer, readMix(production.properties.audioMixer));
      }
      unsubscribe = r.subscribe(value => { setSnapshot(value); position.current = value.clock.time; });
      lifecycle = r.subscribeLifecycle(value => {
        setReady(value.status === "ready");
        if (value.status === "error") setError("Playback is unavailable.");
      });
      const saved = start || Number(sessionStorage.getItem(positionKey) || position.current);
      r.seek(saved);
      setSnapshot(r.getSnapshot()); setRuntime(r);
      await r.prepare();
      if (!abort.signal.aborted) setPrepared(true);
    }).catch(() => { if (!abort.signal.aborted) setError("Playback is unavailable."); });
    return () => {
      abort.abort(); unsubscribe?.(); lifecycle?.();
      if (instance) sessionStorage.setItem(positionKey, String(position.current));
      instance?.dispose();
    };
  }, [entry, revision, attempt, language, background, background && motion, positionKey, start, preview, fitExploration, mode]);

  const fetchRevision = useCallback(async (resource: string, revision: string, signal?: AbortSignal) => {
    if (preview && background) return (await read<{ resource: Resource }>(
      "/admin/studio-api?" + new URLSearchParams({ resource, revision }), signal)).resource;
    return read<Resource>(productionUrl(entry, revision) + "?" + new URLSearchParams({ resource }), signal);
  }, [entry, preview, background]);

  const signedAsset = useCallback<AssetUrlResolver>(async (_source, asset) => {
    const response = await fetch(preview && background
      ? "/admin/studio-api?" + new URLSearchParams({ resource: asset.id, revision: asset.revisionId, asset: "" })
      : productionUrl(entry, asset.revisionId) + "?" + new URLSearchParams({ resource: asset.id, asset: "" }));
    if (!response.ok) throw Error("Published media is unavailable.");
    return (await response.json()).url;
  }, [entry, preview, background]);

  useEffect(() => {
    const mixer = runtime?.getAudioRuntime()?.mixer;
    if (!mixer) return;
    const mix = readMix(productionData?.properties.audioMixer);
    mixer.setMuted("master", muted || mix.master.muted);
    mixer.setVolume("master", volume * mix.master.volume);
  }, [runtime, muted, volume, productionData]);

  const shouldPlay = active && !interactiveExploration && !hidden && !blocked && (manual ?? (automatic && !motion));
  useEffect(() => {
    if (!runtime || !ready) return;
    if (shouldPlay && runtime.getSnapshot().clock.status !== "ended") {
      if (!muted && navigator.userActivation?.hasBeenActive) void runtime.unlockAudio().catch(() => {});
      void runtime.play({ silent: true }).catch(() => {});
    }
    else runtime.pause();

  }, [runtime, ready, shouldPlay, muted]);

  useEffect(() => {
    if (!background || !runtime || snapshot?.clock.status !== "ended" || !shouldPlay) return;
    runtime.seek(0);
    void runtime.play({ silent: true }).catch(() => {});
  }, [background, runtime, snapshot?.clock.status, shouldPlay]);

  useEffect(() => {
    if (!user || background || mode === "exploration" || !snapshot || !ready || snapshot.clock.time <= 0 ||
      (playing && Math.abs(snapshot.clock.time - historyAt.current) < 10)) return;
    if (snapshot.clock.time === historyAt.current) return;
    historyAt.current = snapshot.clock.time;
    const form = new URLSearchParams({ intent: "history", target: entry, revision, seconds: String(snapshot.clock.time),
      completed: snapshot.clock.status === "ended" ? "on" : "" });
    void fetch("/public-action", { method: "POST", body: form, keepalive: true }).catch(() => {});
  }, [entry, revision, background, mode, snapshot, playing, user, ready]);

  function showControls() {
    setControls(true);
    clearTimeout(timer.current);
    if (mode === "journey") timer.current = setTimeout(() => setControls(false), 2600);
  }

  function toggle() {
    if (!runtime || !ready || blocked || !active || interactiveExploration) return;
    const next = runtime.getSnapshot().clock.status !== "playing";
    if (next) {
      if (!muted) void runtime.unlockAudio().catch(() => {});
      if (runtime.getSnapshot().clock.status === "ended") runtime.seek(0);
      void runtime.play({ silent: true }).catch(() => {});
    } else runtime.pause();
    setManual(next);
    if (mode === "flow") sessionStorage.setItem(positionKey + "-manual", String(next));
    setIndicator(next ? "play" : "pause");
    clearTimeout(indicatorTimer.current);
    indicatorTimer.current = setTimeout(() => setIndicator(""), 600);
    showControls();
  }

  function audio() {
    if (muted && runtime) void runtime.unlockAudio().catch(() => {});
    setMuted(!muted);
    showControls();
  }

  const message = useCallback((event: unknown) => {
    const value = event as { type: string; id?: unknown; canvas?: boolean };
    if (value.type === "wisnip:surface-tap" && !background &&
      (!value.canvas || productionData?.settings.mode === "timeline")) toggle();
    if (value.type === "wisnip:library" && runtime && typeof value.id === "string" &&
      Array.isArray(productionData?.properties.libraryEntryIds) && productionData?.properties.libraryEntryIds.includes(value.id))
      open({ type: "library", id: value.id });
  }, [runtime, ready, blocked, muted, background, open, productionData, active, interactiveExploration]);

  const tracks = new Map(productionData?.scenes.flatMap(scene => scene.subtitles.map(track => [track.language, track.label] as const)));
  const narration = [...new Set(productionData?.scenes.flatMap(scene => scene.audio.flatMap(clip =>
    clip.source.type === "narration" ? [clip.source.language] : [])))];
  const subtitle = snapshot?.subtitles.find(item => item.language === (captions || tracks.keys().next().value));
  const subtitleTrack = snapshot?.scene?.scene.subtitles.find(track => track.id === subtitle?.trackId);
  const clock = snapshot?.clock;
  return <div ref={surface} className={`wp-player wp-player-${mode}${fitExploration ? " wp-player-fit-exploration" : ""}`} onPointerMove={showControls}
    style={mode === "exploration" && !fitExploration && productionData ? { aspectRatio: productionData.settings.width + " / " + productionData.settings.height } : undefined}>
    {runtime && prepared && <div className={videoActive ? "relative invisible h-full" : "relative h-full"}>
      <VisualPreview runtime={runtime} resources={runtime.getPreparedResources() ?? undefined}
        resolveAssetUrl={signedAsset} fitWidth={fitExploration} publicInteractions={!background} onResourceMessage={message} suspendRendering={!active || hidden || blocked || videoActive}/>
    </div>}
    {runtime && productionData && !fitExploration && <PrerenderedVideo production={productionData} snapshot={snapshot} onActive={setVideoActive}
      fetchRevision={fetchRevision} resolveAsset={signedAsset}/>}
    {videoActive && !background && !interactiveExploration && <div className="absolute inset-0" onClick={toggle}/>}
    {subtitle && <div className="wp-subtitle" style={subtitleStyle(subtitleTrack?.style ?? {})}>{subtitle.cue.text}</div>}
    {indicator && <div className="wp-play-indicator" aria-hidden="true">{indicator === "play" ? <Play/> : <Pause/>}</div>}
    {!ready && !error && !background && <Skeleton variant="flow" label="Loading playback"/>}
    {error && !background && <div className="wp-player-status" role="alert">{error} <button onClick={() => retry(attempt + 1)}>Retry</button></div>}
    {!background && !error && !interactiveExploration && (mode !== "exploration" || productionData) && <div className={`wp-player-controls ${mode === "journey" && playing && !controls ? "wp-controls-faded" : ""}`}>
      <input className="wp-seek" aria-label="Playback position" type="range" min="0" max={clock?.durationInSeconds ?? 1}
        step="0.05" value={clock?.time ?? 0} style={mode === "flow" && clock ? { backgroundSize: 100 * clock.time / clock.durationInSeconds + "% 2px, 100% 2px" } : undefined} disabled={!ready} onChange={event => runtime?.seek(Number(event.target.value))}/>
      <div className="wp-player-buttons">
        <button className={mode === "flow" ? "wp-flow-play" : undefined} aria-label={playing ? "Pause" : "Play"} onClick={toggle} disabled={!ready}>{playing ? <Pause size={18}/> : <Play size={18}/>}</button>
        {mode === "journey" && clock && <span>{Math.floor(clock.time / 60)}:{String(Math.floor(clock.time % 60)).padStart(2, "0")}</span>}
        <div className="wp-player-spacer"/>
        <button aria-label={muted ? "Enable audio" : "Mute audio"} onClick={audio}>{muted ? <VolumeX size={18}/> : <Volume2 size={18}/>}</button>
        {mode === "journey" && <>
          <input className="wp-volume" type="range" min="0" max="1" step="0.05" aria-label="Volume" value={volume} onChange={event => setVolume(Number(event.target.value))}/>
          {tracks.size > 0 && <select aria-label="Subtitles" value={captions || tracks.keys().next().value || "off"} onChange={event => setCaptions(event.target.value)}>
            <option value="off">Subtitles off</option>{[...tracks].map(([code, label]) => <option key={code} value={code}>{label || code}</option>)}</select>}
          {narration.length > 1 && <select aria-label="Narration language" value={language} onChange={event => setLanguage(event.target.value)}>
            <option value="">Default narration</option>{narration.map(code => <option key={code}>{code}</option>)}</select>}
          <button aria-label="Toggle fullscreen" onClick={() => {
            if (document.fullscreenElement) void document.exitFullscreen();
            else void surface.current?.requestFullscreen?.().then(() =>
              (screen.orientation as ScreenOrientation & { lock?: (mode: string) => Promise<void> }).lock?.("landscape")).catch(() => {});
          }}><Maximize size={18}/></button>
        </>}
      </div>
    </div>}
  </div>;
}
