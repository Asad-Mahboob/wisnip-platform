import { audioContext, sharedPlaybackContext } from "./playback-context";
import type { SafeArea } from "../runtime/visual/viewport";
import { FlowHost } from "./flow-host";
import { samplePlayback, viewingLevel, type PlaybackSample } from "./flow-history";
import { Skeleton } from "./skeleton";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Captions, Maximize, Pause, Play, Volume2, VolumeX } from "lucide-react";
import type { JsonObject, Production } from "../production";
import { ProductionRuntime, prepareRuntimeServices, type RuntimeSnapshot } from "../runtime/production-runtime";
import { AudioBufferCache } from "../runtime/audio/buffer-cache";
import type { AssetUrlResolver, Resource } from "../resources";
import { resolveAudioAsset } from "../resources/audio-resolver";
import { applyMix, readMix } from "../studio/studio-mixer";
import { subtitleStyle } from "../studio/subtitle-designer";
import { usePlatform } from "../routes/public/layout";
import { productionUrl } from "./links";

import { rawJson, read, readText, type RawJson } from "./playback-request";
import { prepareSceneWindow } from "./scene-window";
import { playbackResources } from "./playback-resources";
import { playbackDiagnostic, playbackError } from "./playback-diagnostics";
import { InteractionOverlay } from "./interaction-overlay";
import { prepareProductionValidation, validateProductionOffThread, validateResourceOffThread } from "./production-validation";
import { yieldToMain } from "../runtime/yield";
import {
  playbackInteractionKey,
  playbackManualKey,
  playbackPositionKey,
  readJson,
  readSessionValue,
  removeLocalValue,
  writeJson,
  writeSessionValue,
} from "./playback-session";

const loadVisualPreview = () => import("../runtime/visual/visual-preview");
// Fetch the visual runtime module with the player instead of after the
// production has been fetched and validated (removes a request waterfall).
if (typeof window !== "undefined") {
  void loadVisualPreview().catch(() => {});
  prepareProductionValidation();
}
const PrerenderedVideo = lazy(() => import("../studio/prerendered-video")
  .then(module => ({ default: module.PrerenderedVideo }))
  .catch(error => {
    playbackDiagnostic("video-module-failed", { detail: playbackError(error) });
    return { default: () => <></> };
  }));
const usedOpeningSnapshots = new WeakSet<Promise<unknown>>();
const publicAudioAssets = new AudioBufferCache(32 * 1024 * 1024);
let rejectedHistoryViewer: string | undefined;

/**
 * Authored subtitle styling, with a platform floor on size: authored sizes are relative to the
 * production, so on a phone they could shrink below comfortable reading size.
 */
function readableSubtitle(style: JsonObject): CSSProperties {
  const authored = subtitleStyle(style);
  return { ...authored, fontSize: `max(var(--wp-subtitle-min, 1rem), ${authored.fontSize})` };
}

export default function Player({ host: suppliedHost, runtimeSource, entry, revision, active, playbackEnabled = true, mode, opening, initialScene = 0, audioOnly, playOnMount = false, start = 0, onPlayingChange, onPlayIntent, onPreparedChange, onFormat, reveal = true, fitExploration = false, onLibrary, inheritTheme, safeArea }: {
  host?: FlowHost;
  runtimeSource?: FlowHost["runtimeSource"];
  entry: string; revision: string; active: boolean; playbackEnabled?: boolean; mode: "flow" | "journey" | "background" | "exploration";
  /** The opening production's definition as JSON text, streamed with the page (see flow.server.ts). */
  initialScene?: number; audioOnly?: string[]; playOnMount?: boolean;
  opening?: Promise<string | null>; start?: number; onPlayingChange?: (playing: boolean) => void; onPlayIntent?: (play: boolean) => void; onPreparedChange?: (ready: boolean) => void; reveal?: boolean; fitExploration?: boolean;
  onLibrary?: (id: string) => void;
  inheritTheme?: boolean;
  /** Reports the production's authored frame size once its definition is validated. */
  onFormat?: (width: number, height: number) => void;
  /** Insets covered by the host's overlays (CSS pixels), for responsive productions. */
  safeArea?: SafeArea;
}) {
  const [localHost] = useState(() => new FlowHost());
  // The warmed Summary document has fixed dimensions and its own theme.
  // Exploration and Library need the preview's content-height and theme
  // handshake. Reuse verified bytes when available, never a mismatched realm.
  const host = fitExploration || inheritTheme ? undefined : suppliedHost ?? localHost;
  useEffect(() => () => localHost.dispose(), [localHost]);
  const { blocked: platformBlocked, muted, setMuted, open, user, preferences, preview, flowHistory } = usePlatform();
  const inLibrary = !!onLibrary;
  const blocked = platformBlocked && !inLibrary;
  const mutedPreference = useRef(muted);
  mutedPreference.current = muted;
  const [VisualPreview, setVisualPreview] = useState<Awaited<ReturnType<typeof loadVisualPreview>>["VisualPreview"]>();
  const visualModuleFailed = useRef(false);
  const resourceLoader = useRef<ReturnType<typeof playbackResources>>(undefined);
  const [audioError, setAudioError] = useState(false);
  const [audioContextState, setAudioContextState] = useState<string>();
  const [productionData, setProductionData] = useState<Production | null>(null);
  const [runtime, setRuntime] = useState<ProductionRuntime | null>(null);
  const [snapshot, setSnapshot] = useState<RuntimeSnapshot | null>(null);
  const [sceneBuffering, setSceneBuffering] = useState(false);
  const sceneWindow = useRef<ReturnType<typeof prepareSceneWindow>>(undefined);
  const [buffering, setBuffering] = useState(false);
  const [firstFrame, setFirstFrame] = useState(false);
  const [prepared, setPrepared] = useState(false);
  const [videoActive, setVideoActive] = useState(false);
  const firstAudio = useRef<ProductionRuntime | null>(null);
  const acknowledgedFrame = useRef<number | undefined>(undefined);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  const [manual, setManual] = useState<boolean | null>(playOnMount ? true : null);
  const [volume, setVolume] = useState(1);
  const [indicator, setIndicator] = useState("");
  const [controls, setControls] = useState(true);
  const [captions, setCaptions] = useState(() => preferences?.subtitleVisibility === false ? "off"
    : preferences?.subtitleVisibility === true ? (preferences.subtitles === "off" ? "" : preferences.subtitles ?? "")
    : preferences?.subtitles ?? "off");
  const [language, setLanguage] = useState(preferences?.narration ?? "");
  const [motion, setMotion] = useState(false);
  const [hidden, setHidden] = useState(false);
  const surface = useRef<HTMLDivElement>(null);
  const seek = useRef<HTMLInputElement>(null);
  const seekPainted = useRef<{ input: HTMLInputElement | null; time: number; duration: number }>({ input: null, time: -1, duration: -1 });
  /** Writes the clock to the seek bar (uncontrolled), at most every 0.1 s of media time. */
  const paintSeek = useCallback((clock: RuntimeSnapshot["clock"], force = false) => {
    const input = seek.current;
    const painted = seekPainted.current;
    if (!input || (!force && painted.input === input && painted.duration === clock.durationInSeconds &&
      Math.abs(clock.time - painted.time) < .1)) return;
    painted.input = input;
    painted.time = clock.time;
    painted.duration = clock.durationInSeconds;
    input.value = String(clock.time);
    if (input.classList.contains("wp-seek-progress") && clock.durationInSeconds > 0)
      input.style.backgroundSize = 100 * clock.time / clock.durationInSeconds + "% 3px, 100% 3px";
  }, []);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const indicatorTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const flowSample = useRef<PlaybackSample>(undefined);
  const recordedLevel = useRef(0);
  const historyAt = useRef<{ time: number; position: number; completed: boolean }>(undefined);
  const flowOwner = mode === "flow" || mode === "exploration" ? (user?.id ?? "guest") + "-" : user ? user.id + "-" : "";
  const positionKey = playbackPositionKey(flowOwner, entry, revision);
  const manualKey = playbackManualKey(flowOwner, entry, revision);
  const interactionKey = playbackInteractionKey(user?.id ?? "guest", entry, revision);
  const deferredAudio = useMemo(() => new Set(audioOnly), [audioOnly]);
  const position = useRef(start);
  const openingSnapshot = useRef(opening);
  openingSnapshot.current = opening;
  useEffect(() => {
    if (mode === "flow") {
      const saved = readSessionValue(manualKey);
      setManual(saved === null ? null : saved === "true");
    }
  }, [mode, manualKey]);
  const playing = snapshot?.clock.status === "playing";
  const background = mode === "background";
  const interactiveExploration = mode === "exploration" && productionData?.settings.mode === "interactive";
  const playingCallback = useRef(onPlayingChange);
  playingCallback.current = onPlayingChange;
  const playIntentCallback = useRef(onPlayIntent);
  playIntentCallback.current = onPlayIntent;
  useEffect(() => {
    playingCallback.current?.(playing);
    return () => { if (playing) playingCallback.current?.(false); };
  }, [playing]);
  useEffect(() => {
    if (snapshot?.clock.status !== "ended" || !playIntentCallback.current) return;
    setManual(false);
    playIntentCallback.current(false);
  }, [snapshot?.clock.status]);
  const formatCallback = useRef(onFormat);
  formatCallback.current = onFormat;
  useEffect(() => {
    if (productionData) formatCallback.current?.(productionData.settings.width, productionData.settings.height);
  }, [productionData]);
  const preparedCallback = useRef(onPreparedChange);
  preparedCallback.current = onPreparedChange;
  const settled = firstFrame || videoActive || !!error;
  useEffect(() => {
    preparedCallback.current?.(settled);
    return () => preparedCallback.current?.(false);
  }, [settled]);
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
    const resumeTime = position.current;
    const abort = new AbortController();
    let instance: ProductionRuntime | undefined;
    let unsubscribe: (() => void) | undefined;
    let lifecycle: (() => void) | undefined;
    let interactionSaving: (() => void) | undefined;
    // A reload or tab close never runs the cleanup below: keep the position for resuming then too.
    const keepPosition = () => {
      if (!instance || inLibrary) return;
      writeSessionValue(positionKey, String(position.current));
      if (mode === "journey" && !user && !preview && position.current > 0) {
        flowHistory.record({ entry, revision, journey: true, updatedAt: Date.now(),
          seconds: Math.min(86400, position.current), completed: instance.getSnapshot().clock.status === "ended" });
      }
    };
    const onHidden = () => { if (document.hidden) keepPosition(); };
    document.addEventListener("visibilitychange", onHidden);
    window.addEventListener("pagehide", keepPosition);
    setError(""); setAudioError(false); setAudioContextState(undefined); setSnapshot(null); setSceneBuffering(false); setBuffering(false); setFirstFrame(false); setPrepared(false); setReady(false); setVideoActive(false); setRuntime(null); setProductionData(null);
    acknowledgedFrame.current = undefined;
    const url = productionUrl(entry, revision) + (preview && background ? "?preview=1" : "");
    // Unparsed: the validation worker parses the definition (see production-validation.ts).
    const requestUrl = mode === "journey" ? url + "?manifest=" + initialScene : url;
    const fetchProduction = () => readText(requestUrl, abort.signal, "high").then(rawJson);
    host?.warm();
    // Creating the shared AudioContext is a measurable synchronous cost on phones. Pay it in its own
    // task while the definition downloads, instead of inside the initialization task below.
    const earlyAudio = !background && !audioContext ? setTimeout(() => {
      if (!abort.signal.aborted) try { sharedPlaybackContext(); } catch { /* attachAudio reports it */ }
    }, 0) : undefined;
    const taken = host?.take(requestUrl, abort.signal);
    const candidate = taken ?? openingSnapshot.current;
    const fresh = attempt === 0 && candidate && !usedOpeningSnapshots.has(candidate);
    if (fresh) usedOpeningSnapshots.add(candidate);
    const streamed: Promise<RawJson | null> | undefined = !fresh ? undefined
      : taken ?? openingSnapshot.current!.then(json => typeof json === "string" ? rawJson(json) : null);
    const request = streamed ? streamed.catch(() => null).then(production => production ?? fetchProduction()) : fetchProduction();
    // Allocate the independent engine services during delivery, not after validation.
    const services = prepareRuntimeServices();
    const diagnostic = (event: string, detail?: string) => {
      if (!abort.signal.aborted) playbackDiagnostic(event, { mode, entry, revision, attempt, detail });
    };
    const fail = (phase: string, error: unknown) => {
      if (abort.signal.aborted) return;
      diagnostic(phase, playbackError(error));
      setError("Playback is unavailable.");
    };
    visualModuleFailed.current = false;
    const moduleFailed = (error: unknown) => {
      if (abort.signal.aborted) return;
      visualModuleFailed.current = true;
      fail("visual-module-failed", error);
      abort.abort();
    };
    const moduleTimer = setTimeout(() => moduleFailed(new Error("Visual runtime module timed out.")), 15_000);
    void loadVisualPreview().then(module => {
      if (abort.signal.aborted) return;
      setVisualPreview(() => module.VisualPreview);
      diagnostic("visual-module-ready");
    }).catch(moduleFailed).finally(() => clearTimeout(moduleTimer));
    resourceLoader.current = preview && background ? undefined : playbackResources(url, abort.signal);
    const loader = resourceLoader.current;
    diagnostic("initializing");
    diagnostic("engine-services-ready");
    void request.then(validateProductionOffThread).then(async production => {
      if (abort.signal.aborted) return;
      diagnostic("production-ready");
      setProductionData(production);
      const languages = [...new Set(production.scenes.flatMap(scene => scene.audio.flatMap(clip =>
        clip.enabled && clip.source.type === "narration" ? [clip.source.language] : [])))];
      const selected = languages.includes(language) ? language : languages[0];
      const playable = { ...production, scenes: production.scenes.map(scene => ({ ...scene, audio: background ? [] :
        scene.audio.map(clip => clip.source.type === "narration" && clip.source.language !== selected ? { ...clip, enabled: false } : clip),
      })) };
      const r = instance = new ProductionRuntime(playable, host?.activate(), { requireVisual: true, audioRequired: false, validated: true, services });
      diagnostic("runtime-created");

      r.attachResources({ audioOnly: deferredAudio, validated: true, provider: ({ resourceId, revisionId }) => (loader ? loader.document({ resourceId, revisionId }) :
        read(preview && background ? "/admin/studio-api?" + new URLSearchParams({ resource: resourceId, revision: revisionId }) :
          productionUrl(entry, revisionId) + "?" + new URLSearchParams({ resource: resourceId }), abort.signal).then(value =>
          preview && background ? (value as { resource: unknown }).resource : value)).then(validateResourceOffThread) });
      if (playable.scenes.some(scene => scene.audio.some(clip => clip.enabled))) {
        // Building the audio graph is its own unit of work, apart from the runtime above.
        await yieldToMain();
        if (abort.signal.aborted) return;
        const signed: AssetUrlResolver = async (_source, asset, refresh) => loader && !refresh ? loader.asset(asset) : (await read<{ url: string }>(
          productionUrl(entry, asset.revisionId) + "?" + new URLSearchParams({ resource: asset.id, asset: "" }), abort.signal)).url;
        try {
          const audio = r.attachAudio({
            context: sharedPlaybackContext(),
            resolveResource: async reference => resolveAudioAsset(reference, await r.resolveResourceRevision(reference), signed, true),
            renderProcedural: request => import("../runtime/audio/procedural-renderer").then(module => module.renderProceduralAudio(request)),
            deferPreloadWhenMuted: mode === "flow" || mode === "exploration",
            sharedAssetCache: publicAudioAssets, cacheBytes: 48 * 1024 * 1024,
            onBuffering: setBuffering,
            onState: (state, detail) => {
              diagnostic("audio-" + state, detail);
              if (state === "context" && !abort.signal.aborted) setAudioContextState(detail);
              if (state === "required-clip-failed") setAudioError(true);
              if (state === "required-clip-recovering") setAudioError(false);
            },
            onError: error => {
              diagnostic("audio-failed", playbackError(error));
            },
          });
          audio.setOutputEnabled(false);
          applyMix(audio.mixer, readMix(production.properties.audioMixer));
        } catch (error) {
          diagnostic("audio-init-failed", playbackError(error));
          setAudioError(true);
        }
      }
      // Let input and rendering run between building the runtime and wiring it to the interface.
      await yieldToMain();
      if (abort.signal.aborted) return;
      let lastPublished: RuntimeSnapshot | undefined;
      unsubscribe = r.subscribe(value => {
        sceneWindow.current?.update(value);
        position.current = value.clock.time;
        // The seek bar follows the clock at about 10 Hz without rendering the player.
        paintSeek(value.clock);
        const previous = lastPublished;
        // While playing, the interface re-renders on discrete changes (status, scene, subtitles,
        // interaction) and on each half second of the clock (the Journey time display, history
        // sampling), not on every clock tick.
        if (previous && value.clock.status === "playing" && previous.clock.status === "playing" &&
          value.interaction?.version === previous.interaction?.version &&
          Math.floor(value.clock.time * 2) === Math.floor(previous.clock.time * 2) &&
          value.scene?.scene.id === previous.scene?.scene.id &&
          value.subtitles.length === previous.subtitles.length &&
          value.subtitles.every((subtitle, i) => subtitle.cue === previous.subtitles[i].cue)) return;
        lastPublished = value;
        setSnapshot(value);
      });
      lifecycle = r.subscribeLifecycle(value => {
        setReady(value.status === "ready");
        diagnostic("lifecycle-" + value.status, value.error ? playbackError(value.error) : undefined);
        if (value.status === "error") setError("Playback is unavailable.");
      });
      // A resumed Interactive Timeline restores its state before the position, so completed checkpoints and
      // chosen branches are kept; without a matching session the seek is clamped to the first open checkpoint.
      if (r.interaction && !background && !inLibrary) {
        const stored = readJson<unknown>(interactionKey);
        if (stored) {
          try { if (!r.restoreInteraction(stored)) removeLocalValue(interactionKey); }
          catch { removeLocalValue(interactionKey); }
        }
        const interaction = r.interaction;
        interactionSaving = interaction.subscribe(() => writeJson(interactionKey, interaction.serialize()));
      }
      const saved = mode === "journey" ? resumeTime : start || (inLibrary ? 0 : Number(readSessionValue(positionKey) || position.current));
      r.seek(Number.isFinite(saved) ? saved : 0);
      if (mode === "journey") {
        sceneWindow.current = prepareSceneWindow(r, production, url, abort.signal, value => {
          r.setSceneBuffering(value);
          setSceneBuffering(value);
        },
          error => { diagnostic("scene-failed", playbackError(error)); setError("This scene is unavailable."); }, initialScene);
        sceneWindow.current.update(r.getSnapshot());
      }
      if (loader) {
        const time = r.clock.getSnapshot().time;
        const references = new Map(playable.resources.map(reference => [reference.id, reference]));
        const opening = new Map<string, typeof playable.resources[number]>();
        for (const clip of r.getAudioRuntime()?.scheduler.getUpcoming(time, time + .5) ?? []) {
          if (opening.size >= 2) break;
          const source = clip.element.source;
          const id = source.type === "narration" ? source.preparedResourceRefId :
            source.type === "resource" ? source.resourceRefId : undefined;
          const reference = id && references.get(id);
          if (reference) opening.set(reference.resourceId + ":" + reference.revisionId, reference);
        }
        const first = [...opening.values()];
        const sign = mode !== "flow" && mode !== "exploration" && !mutedPreference.current && r.getAudioRuntime()?.mixer.context.state === "running" ? first : [];
        loader.prime([...first, ...playable.resources.filter(reference =>
          !deferredAudio.has(reference.id) && !opening.has(reference.resourceId + ":" + reference.revisionId))], sign);
      }
      setSnapshot(r.getSnapshot()); setRuntime(r);
      await r.prepare(() => { if (!abort.signal.aborted) { diagnostic("resources-ready"); setPrepared(true); } });
    }).catch(error => fail("initialization-failed", error));
    return () => {
      clearTimeout(moduleTimer);
      clearTimeout(earlyAudio);
      abort.abort(); unsubscribe?.(); lifecycle?.(); interactionSaving?.();
      window.removeEventListener("pagehide", keepPosition);
      sceneWindow.current = undefined;
      resourceLoader.current = undefined;
      document.removeEventListener("visibilitychange", onHidden);
      keepPosition();
      instance?.dispose();
    };
  }, [host, entry, revision, attempt, language, background, background && motion, positionKey, interactionKey, start, initialScene, preview, fitExploration, mode, inLibrary]);

  const fetchRevision = useCallback(async (resource: string, revision: string, signal?: AbortSignal) => {
    if (preview && background) return (await read<{ resource: Resource }>(
      "/admin/studio-api?" + new URLSearchParams({ resource, revision }), signal)).resource;
    if (resourceLoader.current) return resourceLoader.current.document({ resourceId: resource, revisionId: revision });
    return read<Resource>(productionUrl(entry, revision) + "?" + new URLSearchParams({ resource }), signal);
  }, [entry, preview, background]);

  const signedAsset = useCallback<AssetUrlResolver>(async (_source, asset) => {
    if (resourceLoader.current) return resourceLoader.current.asset(asset);
    const response = await read<{ url: string }>(preview && background
      ? "/admin/studio-api?" + new URLSearchParams({ resource: asset.id, revision: asset.revisionId, asset: "" })
      : productionUrl(entry, asset.revisionId) + "?" + new URLSearchParams({ resource: asset.id, asset: "" }));
    return response.url;
  }, [entry, preview, background]);

  useEffect(() => {
    const mixer = runtime?.getAudioRuntime()?.mixer;
    if (!mixer) return;
    const mix = readMix(productionData?.properties.audioMixer);
    runtime?.getAudioRuntime()?.setOutputEnabled(active && !hidden && !blocked &&
      !muted && !mix.master.muted && mix.master.volume > 0 && volume > 0);
    mixer.setMuted("master", muted || mix.master.muted);
    mixer.setVolume("master", volume * mix.master.volume);
  }, [runtime, muted, volume, productionData, active, hidden, blocked]);

  useEffect(() => {
    if (!runtime) return;
    let seen = runtime.quality.getTransitions().length;
    return runtime.quality.subscribe(() => {
      const transitions = runtime.quality.getTransitions();
      for (const change of transitions.slice(seen)) {
        playbackDiagnostic("quality-change", { mode, entry, from: change.from, to: change.to, reason: change.reason });
      }
      seen = transitions.length;
    });
  }, [runtime, mode, entry]);
  const waiting = buffering || sceneBuffering;
  const activationPending = !muted && !!audioContextState && audioContextState !== "running" && audioContextState !== "closed";
  const audioFailed = audioError || audioContextState === "closed";
  const audioUnavailable = !muted && audioFailed && !sceneBuffering &&
    (buffering || !runtime?.getAudioRuntime() || audioContextState === "closed");
  useEffect(() => {
    if (!runtime?.getAudioRuntime()) return;
    playbackDiagnostic("audio-output-policy", { mode, entry, muted, activationPending, context: audioContextState });
  }, [runtime, mode, entry, muted, activationPending, audioContextState]);

  useEffect(() => {
    if (!runtime || !playing || !active || hidden) return;
    const audio = runtime.getAudioRuntime();
    let nextSample = performance.now() + 2000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Polls at 10 Hz only until the first audible output is detected; afterwards it wakes for
    // the two-second samples alone.
    const schedule = () => {
      const waiting = !!audio && !muted && firstAudio.current !== runtime;
      timer = setTimeout(check, waiting ? 100 : Math.max(100, nextSample - performance.now()));
    };
    const check = () => {
      try { sample(); } finally { schedule(); }
    };
    const sample = () => {
      const clock = runtime.clock.getSnapshot();
      if (clock.status !== "playing") return;
      const scheduler = audio?.scheduler.getMetrics();
      const now = performance.now();
      if (audio && firstAudio.current !== runtime && scheduler?.activeNodes &&
          audio.mixer.getBusMetrics("master").peak > 0.0001) {
        firstAudio.current = runtime;
        playbackDiagnostic("audio-output-signal", { mode, entry, position: clock.time, driftMs: scheduler.driftMs });
      }
      if (now < nextSample) return;
      nextSample = now + 2000;
      const frames = runtime.performance.frames.snapshot();
      const cache = audio?.sources.cache.getMetrics();
      playbackDiagnostic("playback-sample", {
        mode, entry, position: clock.time, renderer: videoActive ? "video" : "coded",
        fps: frames.acknowledgementFps ?? undefined, replacedFrames: frames.replacedFrames,
        p95RenderRoundTripMs: frames.p95RoundTripMs ?? undefined,
        visualAckLagMs: videoActive || acknowledgedFrame.current === undefined ? undefined :
          (clock.time - acknowledgedFrame.current / clock.fps) * 1000,
        driftMs: scheduler?.driftMs, nodes: scheduler?.activeNodes, resynchronizations: scheduler?.resynchronizations,
        clockCorrections: scheduler?.clockCorrections, audioStalled: scheduler?.stalled,
        quality: runtime.quality.getQuality().level, qualityMode: runtime.quality.getMode(),
        audioCacheBytes: cache?.usedBytes, audioCacheHits: cache?.hits, audioCacheMisses: cache?.misses,
        audioCacheEvictions: cache?.evictions, outputLatencyMs: audio ? audio.mixer.context.outputLatency * 1000 : undefined,
      });
    };
    schedule();
    return () => clearTimeout(timer);
  }, [runtime, playing, active, hidden, videoActive, mode, entry, muted]);
  useEffect(() => {
    if (!waiting) return;
    const started = performance.now();
    const kind = sceneBuffering ? "scene" : "audio";
    playbackDiagnostic("buffering-start", { kind, mode, entry });
    return () => playbackDiagnostic("buffering-end", { kind, mode, entry, ms: Math.round(performance.now() - started) });
  }, [waiting, sceneBuffering, mode, entry]);

  const unlock = useCallback((retryAudio = false) => {
    if (!runtime?.getAudioRuntime()) return;
    void runtime.unlockAudio(retryAudio).catch(error =>
      playbackDiagnostic("audio-resume-failed", { detail: playbackError(error), mode, entry }));
  }, [runtime, mode, entry]);
  useEffect(() => {
    if (!active || muted || blocked || background || hidden || audioContextState === "running") return;
    const onGesture = (event: Event) => {
      if (!event.isTrusted || (navigator.userActivation && !navigator.userActivation.isActive)) return;
      if (runtime?.getAudioRuntime()) unlock();
      else if (!runtime) {
        const failed = (error: unknown) =>
          playbackDiagnostic("audio-resume-failed", { detail: playbackError(error), mode, entry });
        try { void sharedPlaybackContext().resume().catch(failed); }
        catch (error) { failed(error); }
      }
    };
    document.addEventListener("click", onGesture, true);
    document.addEventListener("keydown", onGesture, true);
    return () => {
      document.removeEventListener("click", onGesture, true);
      document.removeEventListener("keydown", onGesture, true);
    };
  }, [active, muted, blocked, background, hidden, audioContextState, runtime, unlock, mode, entry]);
  const shouldPlay = active && playbackEnabled && !interactiveExploration && !hidden && !blocked && (manual ?? (automatic && !motion));
  useEffect(() => {
    if (!runtime || !ready) return;
    if (shouldPlay && !waiting && runtime.getSnapshot().clock.status !== "ended") {
      void runtime.play({ silent: true }).catch(error => playbackDiagnostic("play-rejected", { mode, entry, detail: playbackError(error) }));
    }
    else runtime.pause();

  }, [runtime, ready, shouldPlay, waiting]);

  useEffect(() => {
    if (!background || !runtime || snapshot?.clock.status !== "ended" || !shouldPlay) return;
    runtime.seek(0);
    void runtime.play({ silent: true }).catch(() => {});
  }, [background, runtime, snapshot?.clock.status, shouldPlay]);

  useEffect(() => {
    historyAt.current = undefined;
    flowSample.current = undefined;
    recordedLevel.current = 0;
  }, [entry, revision, user?.id]);

  useEffect(() => {
    if (recordedLevel.current >= (mode === "flow" ? 3 : 2)) return;
    if (inLibrary || preview || (mode !== "flow" && mode !== "exploration") || !ready || (!firstFrame && !videoActive) || !active || hidden || blocked ||
        waiting || !playbackEnabled || !snapshot || document.visibilityState !== "visible") {
      if (flowSample.current) flowSample.current.status = "paused";
      return;
    }
    const { time, durationInSeconds, status } = snapshot.clock;
    const sample = samplePlayback(flowSample.current, time, performance.now(), status);
    flowSample.current = sample;
    const level = viewingLevel(sample, durationInSeconds);
    if (level <= recordedLevel.current) return;
    recordedLevel.current = level;
    flowHistory.record({ entry, revision, seconds: mode === "exploration" ? 0 : Math.min(86400, Math.max(1, Math.floor(time))),
      completed: mode === "flow" && level === 3 });
  }, [mode, ready, firstFrame, videoActive, active, hidden, blocked, waiting, playbackEnabled, snapshot, flowHistory, entry, revision, preview, inLibrary]);

  function recordExploration() {
    if (inLibrary || preview || !interactiveExploration || !firstFrame || !active || hidden || blocked || recordedLevel.current ||
        document.visibilityState !== "visible") return;
    recordedLevel.current = 1;
    flowHistory.record({ entry, revision, seconds: 0, completed: false });
  }
  const persistHistory = useCallback((value: RuntimeSnapshot, immediate = false) => {
    if ((user && user.id === rejectedHistoryViewer) || preview || inLibrary || mode !== "journey" || value.clock.time <= 0) return;
    const completed = value.clock.status === "ended";
    const previous = historyAt.current;
    const now = performance.now();
    if (!immediate && !completed && !previous && value.clock.time < 1) return;
    if (previous && (previous.completed === completed && Math.abs(previous.position - value.clock.time) < 1 ||
        !immediate && !completed && now - previous.time < 10_000)) return;
    historyAt.current = { time: now, position: value.clock.time, completed };
    if (!user) {
      flowHistory.record({ entry, revision, journey: true, updatedAt: Date.now(),
        seconds: Math.min(86400, value.clock.time), completed });
      return;
    }
    const form = new URLSearchParams({ intent: "history", target: entry, revision, seconds: String(value.clock.time),
      completed: completed ? "on" : "" });
    void fetch("/public-action", { method: "POST", body: form, keepalive: true }).then(response => {
      // Invalid origin is permanent for this document. Avoid retrying on every progress tick.
      if (response.status === 403) rejectedHistoryViewer = user.id;
      playbackDiagnostic("history-write", { status: response.status, entry, completed });
    }).catch(() => playbackDiagnostic("history-write-failed", { entry }));
  }, [entry, revision, mode, user, flowHistory, preview, inLibrary]);
  useEffect(() => {
    if (ready && snapshot && (playing || snapshot.clock.status === "ended")) persistHistory(snapshot);
  }, [snapshot, playing, ready, persistHistory]);

  function showControls() {
    setControls(true);
    clearTimeout(timer.current);
    if (mode === "journey") timer.current = setTimeout(() => setControls(false), 2600);
  }

  useEffect(() => {
    if (mode === "journey" && playing) showControls();
  }, [mode, playing]);

  useEffect(() => {
    if (playOnMount && ready) surface.current?.focus({ preventScroll: true });
  }, [playOnMount, ready]);

  function toggle() {
    if (!runtime || !ready || blocked || !active || interactiveExploration) return;
    const next = waiting ? !shouldPlay : runtime.getSnapshot().clock.status !== "playing";
    if (next) {
      if (!muted) unlock(true);
      if (runtime.getSnapshot().clock.status === "ended") {
        flowSample.current = undefined;
        runtime.seek(0);
      }
      if (!waiting && !playIntentCallback.current) void runtime.play({ silent: true }).catch(() => {});
    } else { runtime.pause(); persistHistory(runtime.getSnapshot(), true); }
    setManual(next);
    playIntentCallback.current?.(next);
    if (mode === "flow") writeSessionValue(manualKey, String(next));
    setIndicator(next ? "play" : "pause");
    clearTimeout(indicatorTimer.current);
    indicatorTimer.current = setTimeout(() => setIndicator(""), 600);
    showControls();
  }

  function audio() {
    const audioRuntime = runtime?.getAudioRuntime();
    if (audioFailed && (!audioRuntime || audioRuntime.mixer.context.state === "closed")) retry(value => value + 1);
    else if (muted || audioFailed || activationPending) unlock(true);
    if (muted || (!audioFailed && !activationPending)) setMuted(!muted);
    showControls();
  }

  const openLibrary = useCallback((id: string) => {
    if (!runtime || !active || blocked || background) return;
    runtime.pause();
    if (onLibrary) onLibrary(id);
    else open({ type: "library", id });
  }, [runtime, active, blocked, background, open, onLibrary]);

  const message = useCallback((event: unknown) => {
    if (!event || typeof event !== "object") return;
    const value = event as { type?: unknown; id?: unknown; canvas?: boolean };
    if (value.type === "wisnip:exploration-gesture") recordExploration();
    const interacting = !!runtime && (runtime.isBlocked() || !!runtime.getSnapshot().interaction?.region);
    // Canvas taps toggle playback (and reveal the controls) for timeline
    // productions and throughout Journey playback; in Flow explorations an
    // interactive canvas belongs to the experience and stays tap-transparent.
    if (value.type === "wisnip:surface-tap" && !background && !interacting &&
      (!value.canvas || productionData?.settings.mode === "timeline" || mode === "journey")) toggle();
    if (value.type === "wisnip:library" && runtime && typeof value.id === "string" &&
      Array.isArray(productionData?.properties.libraryEntryIds) && productionData?.properties.libraryEntryIds.includes(value.id))
      openLibrary(value.id);
  }, [runtime, ready, blocked, muted, background, openLibrary, productionData, active, interactiveExploration, waiting, shouldPlay, unlock, persistHistory, firstFrame, hidden, flowHistory, entry, revision, preview]);

  const tracks = useMemo(() => new Map(productionData?.scenes.flatMap(scene =>
    scene.subtitles.map(track => [track.language, track.label] as const))), [productionData]);
  const narration = useMemo(() => [...new Set(productionData?.scenes.flatMap(scene => scene.audio.flatMap(clip =>
    clip.source.type === "narration" ? [clip.source.language] : [])))], [productionData]);
  const captionLanguage = captions === "off" ? "off" : tracks.has(captions) ? captions : tracks.keys().next().value ?? "off";
  const subtitle = captionLanguage === "off" ? undefined : snapshot?.subtitles.find(item => item.language === captionLanguage);
  const subtitleTrack = snapshot?.scene?.scene.subtitles.find(track => track.id === subtitle?.trackId);
  const subtitleCue = subtitle?.cue;
  const subtitleContent = useMemo(() => {
    if (!subtitleCue?.libraryReferences?.length) return subtitleCue?.text;
    let end = 0;
    const parts = subtitleCue.libraryReferences.map(reference => {
      const before = subtitleCue.text.slice(end, reference.start);
      end = reference.end;
      return <span key={reference.start}>{before}<button type="button" className="wp-library-term"
        aria-haspopup="dialog" onClick={() => openLibrary(reference.entryId)}>
        {subtitleCue.text.slice(reference.start, end)}
      </button></span>;
    });
    return <>{parts}{subtitleCue.text.slice(end)}</>;
  }, [subtitleCue, openLibrary]);
  const clock = snapshot?.clock;
  // After each render (its max may have changed, or the bar remounted), show the published position.
  // The live clock is read: the published snapshot can trail it by up to half a second.
  useLayoutEffect(() => {
    const live = runtime && snapshot ? runtime.clock.getSnapshot() : clock;
    if (live) paintSeek(live, true);
  });
  // While a Journey scene buffers, the prerendered video holds its last frame, paused, instead of being
  // dropped (which revealed a stale or blank coded canvas). The clock is paused then, so sync is unchanged.
  const heldSnapshot = useRef<RuntimeSnapshot | null>(null);
  if (!sceneBuffering) heldSnapshot.current = snapshot;
  const held = heldSnapshot.current;
  const videoSnapshot = useMemo(() => !sceneBuffering ? snapshot : held && { ...held, clock: { ...held.clock, status: "paused" as const } },
    [sceneBuffering, snapshot, held]);
  // Brief stalls (seeks, scene look-ahead) resolve without an indicator, so it never flickers.
  const stalled = settled && reveal && active && (!ready || waiting) && !audioUnavailable && !error && !background;
  const [stallVisible, setStallVisible] = useState(false);
  useEffect(() => {
    if (!stalled) { setStallVisible(false); return; }
    const timer = setTimeout(() => setStallVisible(true), 450);
    return () => clearTimeout(timer);
  }, [stalled]);
  const audioLabel = muted ? "Enable audio" : audioFailed ? "Retry audio" : activationPending ? "Activate audio" : "Mute audio";
  const flowPaused = mode === "flow" && ready && active && !background && !error && !interactiveExploration &&
    !playing && !(waiting && shouldPlay);
  return <div ref={surface} className={`wp-player wp-player-${mode}${fitExploration ? " wp-player-fit-exploration" : ""}${inheritTheme ? " wp-player-inherited-theme" : ""}`} onPointerMove={showControls}
    tabIndex={mode === "journey" ? 0 : undefined}
    onKeyDown={event => {
      if (mode !== "journey" || event.target !== event.currentTarget || !runtime || !ready || blocked) return;
      if (event.key === " " || event.key === "k") toggle();
      else if (event.key === "ArrowLeft" || event.key === "ArrowRight")
        runtime.seek(runtime.clock.getSnapshot().time + (event.key === "ArrowLeft" ? -5 : 5));
      else return;
      event.preventDefault();
      showControls();
    }}
    style={mode === "exploration" && !fitExploration && productionData ? { aspectRatio: productionData.settings.width + " / " + productionData.settings.height } : undefined}>
    {runtime && prepared && VisualPreview && <div className={videoActive || !reveal ? "relative invisible h-full" : "relative h-full"}>
      <VisualPreview inlineRuntime={runtimeSource} host={host} runtime={runtime} resources={runtime.getPreparedResources() ?? undefined}
        onFrameRendered={frame => { acknowledgedFrame.current = frame; }}
        resolveAssetUrl={signedAsset} onReady={value => { setFirstFrame(value); playbackDiagnostic(value ? "visual-first-frame" : "visual-waiting", { mode, entry }); }}
        canRender={sceneWindow.current?.canRender} fitWidth={fitExploration} safeArea={safeArea} quietStatus inheritTheme={inheritTheme} cachePublicAssets={!preview} publicInteractions={!background} onResourceMessage={message} suspendRendering={!active || hidden || blocked || videoActive}/>
    </div>}
    {mode === "flow" && <div className="wp-flow-scrim" aria-hidden="true"/>}
    {runtime && productionData && !fitExploration && snapshot?.scene?.scene.prerender?.mode === "video" &&
      <div className={reveal ? undefined : "invisible"}>
        <Suspense fallback={null}>
          <PrerenderedVideo production={productionData} runtime={runtime} snapshot={videoSnapshot}
            onActive={setVideoActive} onBuffering={value => playbackDiagnostic(value ? "video-fallback" : "video-recovered", { mode, entry })}
            fetchRevision={fetchRevision} resolveAsset={signedAsset}/>
        </Suspense>
      </div>}
    {videoActive && !background && !interactiveExploration && <div className="absolute inset-0" onClick={toggle}/>}
    {subtitle && <div className="wp-subtitle-layer"><div className="wp-subtitle" style={mode !== "flow" && typeof subtitleTrack?.style?.bottom === "number"
      ? { bottom: Math.max(0, Math.min(90, subtitleTrack.style.bottom)) + "%" } : undefined}>
      <span style={readableSubtitle(subtitleTrack?.style ?? {})}>{subtitleContent}</span>
    </div></div>}
    {runtime && ready && !background && !error && snapshot?.interaction && <InteractionOverlay runtime={runtime} view={snapshot.interaction}
      onContinue={() => { if (!muted) unlock(true); showControls(); }} onActivity={showControls}/>}
    {/* Phones, while paused: the audio control above a central play button. Toggling audio here
        never resumes playback. The play glyph repeats the accessible Play button below, so it is
        hidden from assistive technology. Desktop keeps its audio control in the caption row. */}
    {mode === "flow" && flowPaused && <div className="wp-flow-paused">
      <button type="button" className="wp-flow-paused-audio" aria-label={audioLabel} onClick={audio}>
        {muted ? <VolumeX size={20}/> : <Volume2 size={20}/>}</button>
      <button type="button" className="wp-flow-paused-play" aria-hidden="true" tabIndex={-1} onClick={toggle}>
        <Play size={26}/></button>
    </div>}
    {indicator && <div className="wp-play-indicator" aria-hidden="true">{indicator === "play" ? <Play/> : <Pause/>}</div>}
    {(!settled || !reveal) && !error && !background &&
      <Skeleton variant={mode === "exploration" && !prepared ? "exploration" : "flow"} label="Loading playback"/>}
    {stalled && stallVisible && <div className="wp-player-buffering" role="status">
      <span className="wp-buffering-ring" aria-hidden="true"/><span className="sr-only">Buffering</span>
    </div>}
    {audioUnavailable && !error && !background &&
      <div className="wp-player-status" role="alert">Audio is unavailable. <button onClick={audio}>Retry audio</button>
        <button onClick={() => setMuted(true)}>Continue muted</button></div>}
    {error && !background && <div className="wp-player-status" role="alert">{error} <button onClick={() => visualModuleFailed.current ? window.location.reload() : retry(value => value + 1)}>Retry</button></div>}
    {!background && !error && !interactiveExploration && (mode !== "exploration" || productionData) && <div className={`wp-player-controls ${mode === "journey" && (playing || !!snapshot?.interaction?.checkpoint) && !controls ? "wp-controls-faded" : ""}`}>
      {/* Uncontrolled: paintSeek writes the position from the runtime subscription. */}
      <input ref={seek} className={mode === "flow" ? "wp-seek wp-seek-progress" : "wp-seek"} aria-label="Playback position" type="range" min="0" max={clock?.durationInSeconds ?? 1}
        step="0.05" defaultValue={0} disabled={!ready} onChange={event => {
          if (!runtime) return;
          flowSample.current = undefined;
          runtime.seek(Number(event.target.value));
          setSnapshot(runtime.getSnapshot());
        }}/>
      <div className="wp-player-buttons">
        <button className={mode === "flow" ? "wp-flow-play" : undefined} aria-label={mode === "journey" && clock?.status === "ended" ? "Watch again" : playing || (waiting && shouldPlay) ? "Pause" : "Play"} onClick={toggle} disabled={!ready}>{playing || (waiting && shouldPlay) ? <Pause size={18}/> : <Play size={18}/>}</button>
        {mode === "journey" && clock && <span>{Math.floor(clock.time / 60)}:{String(Math.floor(clock.time % 60)).padStart(2, "0")}</span>}
        <div className="wp-player-spacer"/>
        <button className={mode === "flow" ? "wp-flow-audio" : undefined} aria-label={audioLabel} onClick={audio}>{muted ? <VolumeX size={18}/> : <Volume2 size={18}/>}</button>
        {mode === "journey" && <>
          <input className="wp-volume" type="range" min="0" max="1" step="0.05" aria-label="Volume" value={volume} onChange={event => setVolume(Number(event.target.value))}/>
          {tracks.size === 1 && <button type="button" aria-label="Subtitles" aria-pressed={captionLanguage !== "off"}
            onClick={() => setCaptions(captionLanguage === "off" ? "" : "off")}><Captions size={18}/></button>}
          {tracks.size > 1 && <select aria-label="Subtitles" value={captionLanguage} onChange={event => setCaptions(event.target.value)}>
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
