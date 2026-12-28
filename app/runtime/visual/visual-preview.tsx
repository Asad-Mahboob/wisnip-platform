import { createSandboxDocument, type InlineRuntime } from "./sandbox-document";
import type { FlowHost } from "../../public/flow-host";

import { detectInitialQuality, qualityTier, rememberQuality } from "../performance/device-quality";
import { sceneShaderPrograms, shaderWarmer, type ShaderProgram } from "./shader-warmup";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { ProductionRuntime, RuntimeSnapshot } from "../production-runtime";

import { AssetCache, AssetLoader } from "../../resources";

import type { PreparedResources, AssetUrlResolver } from "../../resources";

import { hasVisualBinary, prepareVisualModels, type PreparedVisualModels } from "./model-preparation";
import { loadExtension, requiredExtensions } from "./extensions";

import { compileVisualResources } from "./resource-compiler";
import { hasVisualTranspiler, loadVisualTranspiler, needsTranspiler, TranspilerUnavailableError } from "./compiler";
import type { Production, VisualElement } from "../../production";

import { buildRenderRequest } from "./frame-builder";
import { responsiveRange, stageSize, stageViewport, viewportKey, type SafeArea, type VisualViewport } from "./viewport";

import type { VisualRuntimeResponse, VisualRuntimeMessage } from "./types";

import { VisualTransport } from "./transport";
import { handleInteractionRequest, requestLimiter } from "../interaction/bridge";
import { visualRuntimeUrl } from "./runtime-url";
import { presentationTokens, type PresentationTheme } from "./presentation-theme";

import type { TransportMetrics } from "./transport";

function ignoreStatus() {}

const publicVisualAssets = new AssetCache(32 * 1024 * 1024);

// Studio prepares upcoming scenes' shaders as soon as the visible scene has
// drawn. Driver compilation of a large shader can take longer than the scene
// before it (39.5 s for one Death of a Star shader on Intel UHD), so a window
// of several scenes is prepared in timeline order, not only the next one.
// Increased from 4 to 8 to cover longer multi-scene productions without gaps.
const LOOKAHEAD_SCENES = 8;
const LOOKAHEAD_SECONDS = 300;

function visualsNeedTranspiler(visuals: VisualElement[]): boolean {
  return visuals.some(visual => (visual.code && needsTranspiler(visual.code)) || visualsNeedTranspiler(visual.children));
}

/** Published productions arrive precompiled; drafts and previews do not. */
function productionNeedsTranspiler(production: Production): boolean {
  return production.scenes.some(scene => (scene.code && needsTranspiler(scene.code)) || visualsNeedTranspiler(scene.visuals));
}
type VisualPreviewProps = {
  host?: FlowHost;
  runtime: ProductionRuntime;

  resources?: PreparedResources;

  resolveAssetUrl?: AssetUrlResolver;

  onMetrics?: (metrics: TransportMetrics) => void;

  onReady?: (ready: boolean) => void;
  onFrameRendered?: (frame: number) => void;
  canRender?: (snapshot: RuntimeSnapshot) => boolean;
  fixedQuality?: boolean;
  previewResolution?: VisualViewport["previewResolution"];
  inlineRuntime?: InlineRuntime;
  /** Extension sources supplied by the host (offline export), instead of downloading them. */
  extensionSources?: Record<string, string>;
  suspendRendering?: boolean;
  onResourceMessage?: (message: unknown) => void;
  /** Workspace state sent to resource preview code as a `wisnip:resource-input` window event. */
  resourceInput?: unknown;
  publicInteractions?: boolean;
  cachePublicAssets?: boolean;
  sharedAssetCache?: AssetCache;
  fitWidth?: boolean;
  inheritTheme?: boolean;
  selectedVisual?: string;
  onSelectVisual?: (id: string) => void;
  /** Public players show their own skeleton; hide the technical status text. */
  quietStatus?: boolean;
  /**
   * Insets of this preview, in CSS pixels, covered by the host's own overlays
   * (controls, captions). Passed to authored code as `ctx.viewport.safeArea`.
   */
  safeArea?: SafeArea;
};

export function VisualPreview(props: VisualPreviewProps) {
  const { runtime, resources, resolveAssetUrl, onMetrics, onReady, onFrameRendered, fixedQuality, inlineRuntime, extensionSources, onResourceMessage, suspendRendering, publicInteractions, cachePublicAssets, sharedAssetCache, fitWidth, inheritTheme } = props;

  const mount = useRef<HTMLDivElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);

  const wrapperRef = useRef<HTMLDivElement>(null);

  const studioSelection = !!props.onSelectVisual;
  const selection = useRef({ id: props.selectedVisual, onSelect: props.onSelectVisual });
  selection.current = { id: props.selectedVisual, onSelect: props.onSelectVisual };
  useEffect(() => {
    if (studioSelection) iframeRef.current?.contentWindow?.postMessage(
      { type: "wisnip:studio-selection", id: props.selectedVisual } satisfies VisualRuntimeMessage, "*");
  }, [studioSelection, props.selectedVisual]);

  const resourceInput = useRef(props.resourceInput);
  resourceInput.current = props.resourceInput;
  useEffect(() => {
    if (props.resourceInput !== undefined) iframeRef.current?.contentWindow?.postMessage(
      { type: "wisnip:resource-input", value: props.resourceInput } satisfies VisualRuntimeMessage, "*");
  }, [props.resourceInput]);

  const readyRef = useRef(false);

  const metricsCallback = useRef(onMetrics);

  const readyCallback = useRef(onReady);
  const frameCallback = useRef(onFrameRendered);
  const canRender = useRef(props.canRender);
  canRender.current = props.canRender;
  const suspended = useRef(false);
  const suspendRequested = useRef(false);
  const offscreen = useRef(false);
  const resumeRendering = useRef<(() => void) | null>(null);
  const suspendPreparation = useRef<(() => void) | null>(null);
  const announceActivity = useRef<(() => void) | null>(null);
  // Rendering pauses while the host asks for it or while the preview is
  // scrolled out of view. The clock (and audio) keep running, so resuming
  // renders the current frame and audio-visual sync is unaffected.
  const updateSuspension = useRef(() => {
    const next = suspendRequested.current || offscreen.current;
    if (next === suspended.current) return;
    suspended.current = next;
    announceActivity.current?.();
    if (next) suspendPreparation.current?.();
    else resumeRendering.current?.();
  });
  useEffect(() => {
    suspendRequested.current = !!suspendRendering;
    updateSuspension.current();
  }, [suspendRendering]);
  useEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      offscreen.current = !entries[entries.length - 1].isIntersecting;
      updateSuspension.current();
    }, { rootMargin: "200px" });
    observer.observe(wrapper);
    return () => { observer.disconnect(); offscreen.current = false; };
  }, []);
  const resourceCallback = useRef(onResourceMessage);
  useEffect(() => { resourceCallback.current = onResourceMessage; }, [onResourceMessage]);
  useEffect(() => { frameCallback.current = onFrameRendered; }, [onFrameRendered]);

  useEffect(() => {
    metricsCallback.current = onMetrics;
  }, [onMetrics]);

  useEffect(() => {
    readyCallback.current = onReady;
  }, [onReady]);

  const [sandboxDocument, setDocument] = useState("");

  const [sandboxVersion, setSandboxVersion] = useState(0);

  const [error, setError] = useState<string | null>(null);

  const [ready, setReady] = useState(false);

  const initialBox = useRef(props.host?.initialBox);
  const [box, setBox] = useState(initialBox.current);
  const displayScale = useRef(1);
  const [expandedHeight, setExpandedHeight] = useState<number>();

  const [status, updateStatus] = useState("Initializing Visual Runtime...");
  const setStatus = props.quietStatus ? ignoreStatus : updateStatus;

  // Read-only: the runtime's own validated production (a deep copy of a large definition per mount is avoidable work).
  const production = useMemo(() => runtime.getProductionRef() as Production, [runtime]);
  const [transpilerReady, setTranspilerReady] = useState(hasVisualTranspiler);
  // Keep one private, detached snapshot for the read-only visual passes.
  // AssetLoader still receives the registry with its defensive copy semantics.
  const visualResources = useMemo(() => {
    if (!resources) return;
    const entries = resources.getAll();
    return { getAll: () => entries };
  }, [resources]);
  const tier = useMemo(() => qualityTier(function* () {
    for (const scene of production.scenes) {
      if (scene.code) yield scene.code.source;
      const visit = function* (visuals: VisualElement[]): Generator<string> {
        for (const visual of visuals) {
          if (visual.code) yield visual.code.source;
          yield* visit(visual.children);
        }
      };
      yield* visit(scene.visuals);
    }
    for (const entry of visualResources?.getAll() ?? []) {
      const source = entry.resolved.resource.source;
      if (source.type === "code") yield source.code.source;
    }
  }()), [production, visualResources]);

  const compilation = useMemo(() => {
    try {
      return {
        resources: visualResources ? compileVisualResources(visualResources) : undefined,

        error: null,
        pending: false,
      };
    } catch (error) {
      if (error instanceof TranspilerUnavailableError) {
        return { resources: undefined, error: null, pending: true };
      }
      return {
        resources: undefined,

        error: error instanceof Error ? error.message : String(error),
        pending: false,
      };
    }
  }, [visualResources, production, transpilerReady]);

  useEffect(() => {
    if (!hasVisualTranspiler() && productionNeedsTranspiler(production))
      void loadVisualTranspiler().catch(() => undefined);
  }, [production]);

  useEffect(() => {
    if (!compilation.pending) return;
    let live = true;
    // Only unpublished drafts reach this path; published code is precompiled.
    void loadVisualTranspiler().then(
      () => { if (live) setTranspilerReady(true); },
      error => { if (live) runtime.reportVisualError(error); },
    );
    return () => { live = false; };
  }, [compilation.pending, runtime]);

  const { width, height } = production.settings;
  const responsive = !fitWidth && !!responsiveRange(production.settings);

  // Measure before the first paint: starting at scale 1 painted the production at its
  // authored pixel size for a frame, then shrank it (a large layout shift).
  useLayoutEffect(() => {
    const wrapper = wrapperRef.current;

    if (!wrapper) return;

    const fit = (rect: { width: number; height: number }) => {
      if (!(rect.width > 0)) return;
      const next = { width: Math.round(rect.width * 100) / 100, height: Math.round(rect.height * 100) / 100 };
      setBox(previous => previous && previous.width === next.width && previous.height === next.height ? previous : next);
    };

    if (!initialBox.current) fit({ width: wrapper.clientWidth, height: wrapper.clientHeight });

    const observer = new ResizeObserver((entries) => fit(entries[0].contentRect));

    observer.observe(wrapper);

    return () => observer.disconnect();
  }, []);

  // A responsive production renders a stage shaped like this preview; a fixed one its authored canvas.
  const stage = useMemo(() => stageSize(production.settings, responsive ? box : undefined),
    [production.settings, responsive, box?.width, box?.height]);
  const scale = !box ? 1 : fitWidth ? box.width / width : Math.min(box.width / stage.width, box.height / stage.height);
  displayScale.current = scale;
  const insets = props.safeArea;
  const viewport = useMemo(() => {
    return stageViewport(production.settings, stage, fitWidth ? undefined : box, insets, props.previewResolution);
  },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [props.previewResolution, production.settings, stage, fitWidth, box?.width, box?.height, insets?.top, insets?.right, insets?.bottom, insets?.left]);
  const viewportRef = useRef<VisualViewport>(viewport);
  viewportRef.current = viewport;
  const refreshViewport = useRef<(() => void) | null>(null);
  const viewKey = viewportKey(viewport);
  useEffect(() => {
    const frame = iframeRef.current;
    if (props.host && frame) {
      frame.width = String(viewport.width);
      frame.height = String(viewport.height);
    }
    refreshViewport.current?.();
  }, [viewKey, props.previewResolution]);

  useEffect(() => {
    readyRef.current = false;
    setExpandedHeight(undefined);
    runtime.setVisualReady(false);
    if (!fixedQuality) runtime.quality.initializeAuto(detectInitialQuality(tier));

    setReady(false);

    readyCallback.current?.(false);

    setError(compilation.error);

    setStatus("Initializing Visual Runtime...");

    if (compilation.pending) return;

    if (compilation.error) {
      runtime.reportVisualError(new Error(compilation.error));
      setDocument("");

      return;
    }

    let cancelled = false;

    let failed = false;

    let sandboxStarted = false;
    let firstFrameAcknowledged = false;
    let handoverFrame: number | undefined;
    let firstFrame: number | undefined;
    const startupStarted = performance.now();
    const startup = { sandboxReadyMs: null as number | null, assetsReadyMs: null as number | null,
      firstRenderedMs: null as number | null, firstAnimatedMs: null as number | null };
    runtime.performance.visualStartup = startup;

    let transport: VisualTransport | null = null;

    let assetLoader: AssetLoader | null = null;

    let sandboxWindow: Window | null = null;

    let lastFrameKey: { viewport: VisualViewport; frame: number; status: string; rate: number;
      quality: unknown; interaction: number } | null = null;
    let lastInteractionVersion = -2;
    const interactionLimit = requestLimiter(60);
    let measuringSince = 0;
    // Shader preparation: a scene is presented only once the programs it
    // links are compiled, so its own synchronous compile cannot freeze the
    // sandbox. Until then the previous frame stays on screen.
    const warmer = shaderWarmer();
    const sceneProgramCache = new WeakMap<object, ShaderProgram[]>();
    const programsFor = (scene: Parameters<typeof sceneShaderPrograms>[0]) => {
      const key = scene;
      let list = sceneProgramCache.get(key);
      if (!list) { list = sceneShaderPrograms(scene); sceneProgramCache.set(key, list); }
      return list;
    };
    let shaderRequest: { scene: object; controller: AbortController; priority: number } | undefined;
    const lookahead = new Map<number, AbortController>();
    /** Releases look-ahead demand outside the window after the scene at `current`. */
    function trimLookahead(current: number) {
      for (const [index, request] of lookahead) {
        if (index > current && index <= current + LOOKAHEAD_SCENES) continue;
        lookahead.delete(index);
        request.abort();
      }
    }
    /** Queues the upcoming scenes' programs, nearest first, within the look-ahead window. */
    function extendLookahead(scene: NonNullable<RuntimeSnapshot["scene"]>, clock: { frame: number; fps: number }) {
      let startsIn = (scene.endFrame - clock.frame) / clock.fps;
      for (let distance = 1; distance <= LOOKAHEAD_SCENES && startsIn <= LOOKAHEAD_SECONDS; distance++) {
        const index = scene.sceneIndex + distance;
        const next = production.scenes[index];
        if (!next) break;
        startsIn += next.durationInFrames / clock.fps;
        if (lookahead.has(index)) continue;
        const request = new AbortController();
        lookahead.set(index, request);
        const list = programsFor(next);
        if (list.length && !warmer.isReady(list))
          void warmer.prepare(list, distance, AbortSignal.any([controller.signal, request.signal]), runtime);
      }
    }
    let submittedScene: RuntimeSnapshot["scene"];
    let pausedForShaders = false;
    let lastAssessment = 0;
    // GPU-aware pacing. An acknowledgement means the sandbox committed a
    // frame, not that the GPU finished it. When measured GPU time per frame
    // exceeds the frame budget, submitting at the clock's rate keeps the GPU
    // queue full: the page's compositor and main thread then wait behind the
    // production (host frame p95 116 ms for 60-90 ms shaders). Frames are
    // therefore submitted no faster than the GPU completes them; the clock and
    // audio are unaffected and the latest frame is always the one drawn.
    let gpuEstimate = 0;
    let lastSubmittedAt = 0;
    let pacingTimer: number | undefined;
    function shadersReady(snapshot: RuntimeSnapshot): boolean {
      const scene = snapshot.scene;
      const list = scene ? programsFor(scene.scene) : [];
      if (!list.length || warmer.isReady(list)) {
        const wasPreparing = !!shaderRequest;
        shaderRequest?.controller.abort();
        shaderRequest = undefined;
        if (wasPreparing) manageDeadline();
        return true;
      }
      const priority = suspended.current ? 2 : -1;
      if (scene && (shaderRequest?.scene !== scene.scene || shaderRequest.priority !== priority)) {
        const previous = shaderRequest;
        const request = { scene: scene.scene, controller: new AbortController(), priority };
        shaderRequest = request;
        const scope = AbortSignal.any([controller.signal, request.controller.signal]);
        const task = warmer.prepare(list, priority, scope, runtime);
        previous?.controller.abort();
        manageDeadline();
        if (!firstFrameAcknowledged) setStatus("Preparing visuals…");
        // Mid-playback, the clock and audio wait with the picture (hosts that
        // require visuals); otherwise the previous frame is held.
        else if (snapshot.clock.status === "playing") { pausedForShaders = true; runtime.setVisualReady(false); }
        void task.then(() => {
          if (scope.aborted || shaderRequest !== request || failed) return;
          shaderRequest = undefined;
          // The wait was preparation, not rendering cost.
          measuringSince = performance.now();
          runtime.quality.resetWindow();
          manageDeadline();
          render(runtime.getSnapshot());
        });
      }
      return false;
    }

    let lastMetricsTime = 0;
    let lastReplacementCount = 0;
    let lastPlaybackFrame = -1;
    let lastPlaybackRate = 0;
    let wasPlaying = false;
    let lastSceneId: string | undefined;

    let timeout: number | undefined;
    let deadline: { reason: string; remaining: number; started: number } | undefined;

    const controller = new AbortController();

    function stopTimer() {
      if (timeout !== undefined) {
        window.clearTimeout(timeout);

        timeout = undefined;
      }
    }

    function clearTimeoutTimer() {
      stopTimer();
      deadline = undefined;
    }

    async function handshakeFailure(reason: string) {
      if (!studioSelection || sandboxStarted || inlineRuntime || !reason.startsWith("Visual Runtime")) {
        fail(new Error(reason));
        return;
      }
      const path = new URL(visualRuntimeUrl, window.location.origin).pathname;
      let detail = "Asset check was unavailable.";
      try {
        const response = await fetch(path, { method: "HEAD", cache: "no-store",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(3000)]) });
        detail = "Asset returned HTTP " + response.status + " (" + (response.headers.get("content-type") ?? "unknown type") + ").";
      } catch { /* The timeout still reports the sandbox phase and requested path. */ }
      if (!sandboxStarted) fail(new Error("Visual Runtime did not acknowledge the sandbox. " + path + " · " + detail));
    }

    function manageDeadline() {
      if (!deadline) return;
      // Shader preparation is progress, not a hang: it does not count against the deadline.
      if (document.hidden || shaderRequest) {
        if (timeout !== undefined) {
          deadline.remaining -= performance.now() - deadline.started;
          stopTimer();
        }
      } else if (timeout === undefined) {
        deadline.started = performance.now();
        const { reason, remaining } = deadline;
        timeout = window.setTimeout(() => { void handshakeFailure(reason); }, Math.max(0, remaining));
      }
    }

    function fail(error: unknown) {
      if (cancelled || failed) return;

      failed = true;

      clearTimeoutTimer();

      controller.abort();

      assetLoader?.dispose();

      transport?.dispose();

      readyRef.current = false;

      setReady(false);

      readyCallback.current?.(false);

      runtime.reportVisualError(error);
      setDocument("");

      setError(error instanceof Error ? error.message : String(error));
    }

    function startTimeout(message: string, duration: number) {
      clearTimeoutTimer();

      deadline = { reason: message, remaining: duration, started: 0 };
      manageDeadline();
    }

    function send(
      message: VisualRuntimeMessage,
      transfer: Transferable[] = [],
    ) {
      if (!sandboxWindow) {
        throw new Error("Visual sandbox is unavailable.");
      }

      sandboxWindow.postMessage(message, "*", transfer);
    }

    // Observe the host palette independently of the renderer lifecycle.
    const themeSurface = inheritTheme ? wrapperRef.current?.closest("[data-wisnip-theme-surface]") : null;
    let themeObserver: MutationObserver | undefined;
    let previousTheme = "";
    function syncTheme() {
      if (!themeSurface || cancelled || failed) return;
      const style = getComputedStyle(themeSurface);
      const theme: PresentationTheme = {
        scheme: style.colorScheme === "dark" ? "dark" : "light",
        surface: style.backgroundColor,
        tokens: Object.fromEntries(presentationTokens.map(token => [token, style.getPropertyValue(token).trim()])) as PresentationTheme["tokens"],
      };
      const nextTheme = JSON.stringify(theme);
      if (nextTheme === previousTheme) return;
      previousTheme = nextTheme;
      send({ type: "wisnip:presentation-theme", theme });
    }

    function publishMetrics(force = false) {
      if (!transport) return;

      const now = performance.now();

      if (!force && now - lastMetricsTime < 250) {
        return;
      }

      lastMetricsTime = now;

      metricsCallback.current?.(transport.getMetrics());
    }

    function render(snapshot: RuntimeSnapshot) {
      if (cancelled || failed || !readyRef.current || !transport || (suspended.current && firstFrameAcknowledged)) {
        return;
      }

      if (canRender.current && !canRender.current(snapshot)) return;
      if (!canRender.current) {
        // Promote the current scene to foreground before dropping look-ahead demand for it.
        const ready = shadersReady(snapshot);
        trimLookahead(snapshot.scene?.sceneIndex ?? -1);
        if (!ready) return;
      }
      const playing = snapshot.clock.status === "playing";
      if (
        playing &&
        (!wasPlaying ||
          snapshot.clock.frame < lastPlaybackFrame ||
          snapshot.clock.playbackRate !== lastPlaybackRate)
      ) {
        runtime.performance.frames.reset();
        runtime.quality.resetWindow();
      }
      const sceneId = snapshot.scene?.scene.id;
      if (sceneId !== lastSceneId) {
        // New scenes compile shaders and allocate GPU resources once; that
        // one-off cost must not be mistaken for a sustained stall.
        lastSceneId = sceneId;
        gpuEstimate = 0;
        runtime.quality.enterScene(performance.now());
      }
      wasPlaying = playing;
      lastPlaybackFrame = snapshot.clock.frame;
      lastPlaybackRate = snapshot.clock.playbackRate;
      // Interactive Timeline: publish every state change to the sandbox at once (independent of the
      // frame pipeline), and re-render the frame so render props carry the new state while paused.
      const interactionVersion = snapshot.interaction?.version ?? -1;
      if (interactionVersion !== lastInteractionVersion) {
        lastInteractionVersion = interactionVersion;
        send({ type: "wisnip:interaction", view: snapshot.interaction });
      }
      // The clock ticks at the display's rate; most ticks repeat the submitted frame. Compared
      // field by field (no key string per tick). The viewport object changes only with the viewport.
      const viewportNow = viewportRef.current;
      const qualityLevel = runtime.quality.getQuality().level;
      const last = lastFrameKey;
      if (last && last.viewport === viewportNow && last.frame === snapshot.clock.frame &&
          last.status === snapshot.clock.status && last.rate === snapshot.clock.playbackRate &&
          last.quality === qualityLevel && last.interaction === interactionVersion) {
        return;
      }

      if (playing && gpuEstimate > 1000 / (snapshot.clock.fps * snapshot.clock.playbackRate)) {
        const wait = lastSubmittedAt + gpuEstimate - performance.now();
        if (wait > 1) {
          if (pacingTimer === undefined) pacingTimer = window.setTimeout(() => {
            pacingTimer = undefined;
            render(runtime.getSnapshot());
          }, wait);
          return;
        }
      }

      try {
        const payload = buildRenderRequest(
          production,
          snapshot,
          compilation.resources,
          runtime.quality.getQuality(),
          viewportRef.current,
        );
        payload.displayScale = displayScale.current;
        payload.adaptive = !fixedQuality && runtime.quality.getMode() === "auto";
        submittedScene = snapshot.scene;
        transport.submit(payload, snapshot.clock.frame);
        lastSubmittedAt = performance.now();

        lastFrameKey = { viewport: viewportNow, frame: snapshot.clock.frame, status: snapshot.clock.status,
          rate: snapshot.clock.playbackRate, quality: qualityLevel, interaction: interactionVersion };

        publishMetrics();
      } catch (error) {
        if (error instanceof TranspilerUnavailableError) {
          // A later scene window delivered uncompiled code; load the compiler
          // once and render the current frame when it is available.
          void loadVisualTranspiler().then(() => render(runtime.getSnapshot()), fail);
          return;
        }
        fail(error);
      }
    }

    function finishPreparation() {
      if (cancelled || failed) return;

      clearTimeoutTimer();

      assetLoader?.dispose();

      assetLoader = null;

      transport?.dispose();

      transport = new VisualTransport((message) => send(message));
      runtime.performance.frames.reset();
      runtime.quality.resetWindow();
      lastReplacementCount = 0;

      lastFrameKey = null;
      lastInteractionVersion = -2;

      readyRef.current = true;
      startup.assetsReadyMs = performance.now() - startupStarted;

      setStatus("Waiting for first rendered frame...");
      startTimeout("First visual frame timed out.", 30000);

      setError(null);

      render(runtime.getSnapshot());

      if (failed) return;

      publishMetrics(true);
    }

    async function downloadModels(): Promise<PreparedVisualModels | null> {
      // Platform extensions (e.g. @wisnip/characters) download in parallel with binary assets.
      const needed = requiredExtensions(production, compilation.resources?.modules);
      const extensions = needed.length ? Promise.all(needed.map((name) => loadExtension(name, extensionSources))) : null;
      const binaries = await downloadBinaries();
      if (!extensions) return binaries;
      return { ...(binaries ?? { models: [], aliases: Object.create(null) as Record<string, string> }), extensions: await extensions };
    }

    async function downloadBinaries() {
      if (!resources || !visualResources || !hasVisualBinary(visualResources)) return null;
      if (!resolveAssetUrl) throw new Error("Binary visual resources require an asset URL resolver.");

      setStatus("Downloading visual assets...");
      assetLoader = new AssetLoader({
        resources,
        resolveUrl: resolveAssetUrl,
        sharedCache: sharedAssetCache ?? (cachePublicAssets ? publicVisualAssets : undefined),
        cacheBytes: cachePublicAssets ? 16 * 1024 * 1024 : undefined,
      });
      return prepareVisualModels(visualResources, assetLoader, controller.signal);
    }

    const models = downloadModels();
    void models.catch(fail);

    async function prepareModels() {
      startTimeout("Visual asset download timed out.", 120000);
      const prepared = await models;
      if (cancelled || failed) return;
      if (!prepared) {
        finishPreparation();
        return;
      }
      setStatus("Preparing visual assets...");
      startTimeout("Model preparation timed out.", 120000);
      send(
        { type: "wisnip:register-models", payload: prepared },
        [...prepared.models, ...(prepared.assets ?? [])].map(asset => asset.buffer),
      );
    }

    function handleMessage(event: MessageEvent<VisualRuntimeResponse | { type: "wisnip:content-height"; height: number }>) {
      if (
        cancelled ||
        failed ||
        event.origin !== "null" ||
        event.source !== iframeRef.current?.contentWindow
      ) {
        return;
      }

      const message = event.data;
      if (message?.type === "wisnip:content-height") {
        if (event.origin === "null" && fitWidth && Number.isFinite(message.height) && message.height >= height) {
          setExpandedHeight(Math.min(message.height, 10_000_000));
        }
        return;
      }
      if (event.origin === "null" && message && ["wisnip:resource-authoring", "wisnip:surface-tap", "wisnip:library", "wisnip:exploration-gesture"].includes(message.type))
        resourceCallback.current?.(message);

      if (message?.type === "wisnip:interaction-request") {
        if (!interactionLimit(performance.now())) {
          if (typeof message.id === "number") send({ type: "wisnip:interaction-result", id: message.id, ok: false, error: "Too many interaction requests." });
          return;
        }
        const reply = handleInteractionRequest(runtime, message, { allowPlayback: !suspended.current });
        if (reply) send(reply);
        return;
      }

      if (message?.type === "wisnip:studio-select" && studioSelection && typeof message.id === "string") {
        selection.current.onSelect?.(message.id);
        return;
      }
      if (message?.type === "wisnip:ready") {
        if (sandboxStarted) return;

        sandboxStarted = true;
        startup.sandboxReadyMs = performance.now() - startupStarted;

        sandboxWindow = iframeRef.current?.contentWindow ?? null;

        clearTimeoutTimer();
        if (studioSelection) send({ type: "wisnip:studio-selection", id: selection.current.id });
        if (resourceInput.current !== undefined) send({ type: "wisnip:resource-input", value: resourceInput.current });
        announceActivity.current?.();
        if (themeSurface) {
          syncTheme();
          window.addEventListener("resize", syncTheme);
          themeObserver = new MutationObserver(syncTheme);
          for (let element: Element | null = themeSurface; element; element = element.parentElement) {
            themeObserver.observe(element, { attributes: true, attributeFilter: ["class", "style", "data-theme", "data-preview-theme"] });
          }
        }

        void prepareModels().catch(fail);

        return;
      }

      if (message?.type === "wisnip:models-ready") {
        if (sandboxStarted && !readyRef.current) {
          finishPreparation();
        }

        return;
      }

      if (message?.type === "wisnip:models-error") {
        fail(new Error(message.message));

        return;
      }

      if (message?.type === "wisnip:rendered") {
        try {
          const frame = transport?.getFrameForSequence(message.sequence);
          const acknowledged = transport?.acknowledge(
            message.sequence,
            message.renderTimeMs,
          );
          if (acknowledged && transport) {
            const clock = runtime.clock.getSnapshot();
            if (frame !== undefined)
              runtime.performance.acknowledgeScene(frame, performance.now(), clock.status === "playing", !message.handover);
            if (pausedForShaders && frame === clock.frame && !shaderRequest) {
              pausedForShaders = false;
              runtime.setVisualReady(true);
            }
            if (!firstFrameAcknowledged) {
              firstFrame = frame;
              startup.firstRenderedMs = performance.now() - startupStarted;
            } else if (startup.firstAnimatedMs === null && frame !== undefined && frame !== firstFrame &&
              clock.status === "playing") {
              startup.firstAnimatedMs = performance.now() - startupStarted;
            }
            // A frame rendered during a scene handover is still behind the outgoing scene's
            // picture: it counts as rendered (on screen) only once the sandbox presents the
            // incoming scene. Export capture relies on this to never record the old scene.
            if (frame !== undefined) {
              if (message.handover) handoverFrame = frame;
              else { handoverFrame = undefined; frameCallback.current?.(frame); }
            }
            const metrics = transport.getMetrics();
            const replacedFrames = Math.max(
              0,
              metrics.replacedFrames - lastReplacementCount,
            );
            lastReplacementCount = metrics.replacedFrames;
            // A frame sent before a pause, a hidden tab or an off-screen
            // period was held by the browser (inactive iframes do not
            // render), not by rendering cost: it is not a measurement.
            const measurable = !document.hidden && !suspended.current &&
              performance.now() - metrics.lastRoundTripMs >= measuringSince;
            if (clock.status === "playing" && measurable) {
              // About once a second, decide whether reducing quality could help:
              // only when rendering itself (GPU or sandbox CPU) is the limit.
              const assessedAt = performance.now();
              if (assessedAt - lastAssessment > 1000) {
                lastAssessment = assessedAt;
                const f = runtime.performance.frames.snapshot();
                const budget = 1000 / (clock.fps * clock.playbackRate);
                const cheapCommit = f.samples >= 8 && f.meanRenderMs !== null && f.meanRenderMs < budget * 0.5;
                const cheapGpu = f.gpuP50Ms != null && f.gpuP50Ms < budget * 0.5;
                const slowHost = f.hostTickFps != null && f.hostTickFps < clock.fps * clock.playbackRate * .8;
                const hostLimited = cheapCommit && slowHost && (cheapGpu || tier === "standard");
                runtime.quality.holdReductions(hostLimited ? "host scheduling is below target" :
                  cheapCommit && cheapGpu ? "measured rendering is within budget" : null);
              }
              runtime.quality.observe(
                  performance.now(),
                  metrics.lastRoundTripMs,
                  replacedFrames,
                  clock.fps,
                  clock.playbackRate,
                );
              if (typeof message.gpuTimeMs === "number" && Number.isFinite(message.gpuTimeMs) && message.gpuTimeMs > 0)
                gpuEstimate = gpuEstimate ? gpuEstimate * 0.8 + Math.min(500, message.gpuTimeMs) * 0.2 : Math.min(500, message.gpuTimeMs);
              runtime.recordVisualFrame({
                timestampMs: performance.now(),
                renderTimeMs: Math.max(0, metrics.lastRenderTimeMs),
                roundTripMs: Math.max(0, metrics.lastRoundTripMs),
                replacedFrames,
                ...(typeof message.gpuTimeMs === "number" && Number.isFinite(message.gpuTimeMs) ? { gpuTimeMs: Math.max(0, message.gpuTimeMs) } : {}),
                ...(typeof message.drawCalls === "number" && Number.isFinite(message.drawCalls) ? { drawCalls: Math.max(0, Math.round(message.drawCalls)) } : {}),
                ...(typeof message.presentDelayMs === "number" && Number.isFinite(message.presentDelayMs) ? { presentDelayMs: Math.max(0, message.presentDelayMs) } : {}),
              });
            }
            // Look ahead once the visible scene has drawn, so its own context
            // creation and first draw are not competing with driver compiles.
            // Preparation continues while paused: a viewer who has not pressed
            // Play yet is time the upcoming shaders can use.
            const scene = submittedScene;
            if (!canRender.current && scene && frame !== undefined &&
              frame >= scene.startFrame && frame < scene.endFrame &&
              !shaderRequest && !suspended.current && !document.hidden)
              extendLookahead(scene, clock);
          }

          if (
            !firstFrameAcknowledged &&
            readyRef.current &&
            transport &&
            transport.getMetrics().renderedFrames > 0
          ) {
            firstFrameAcknowledged = true;
            clearTimeoutTimer();
            runtime.setVisualReady(true);
            setReady(true);
            readyCallback.current?.(true);
          }

          publishMetrics(runtime.clock.getSnapshot().status !== "playing");
        } catch (error) {
          fail(error);
        }

        return;
      }

      if (message?.type === "wisnip:scene-presented") {
        if (typeof message.waitedMs === "number" && Number.isFinite(message.waitedMs))
          runtime.performance.presentScene(performance.now(), Math.max(0, message.waitedMs));
        if (handoverFrame !== undefined) { const frame = handoverFrame; handoverFrame = undefined; frameCallback.current?.(frame); }
        return;
      }

      if (message?.type === "wisnip:error") {
        fail(new Error(message.message));
      }
    }

    window.addEventListener("message", handleMessage);

    announceActivity.current = () => {
      if (sandboxWindow && !cancelled) send({ type: "wisnip:activity", active: !suspended.current });
    };
    suspendPreparation.current = () => {
      trimLookahead(Number.MAX_SAFE_INTEGER);
      if (!firstFrameAcknowledged && shaderRequest) render(runtime.getSnapshot());
    };
    refreshViewport.current = () => render(runtime.getSnapshot());
    resumeRendering.current = () => {
      // The pause is not a rendering stall; measure afresh.
      measuringSince = performance.now();
      runtime.performance.frames.reset();
      runtime.quality.resetWindow();
      render(runtime.getSnapshot());
    };
    const unsubscribe = runtime.subscribe(render);
    const unsubscribeQuality = runtime.quality.subscribe(() => {
      // Persist automatic decisions so the next production starts at the
      // level this device actually sustained.
      if (!viewportRef.current.previewResolution && !fixedQuality && runtime.quality.getMode() === "auto") rememberQuality(tier, runtime.quality.getQuality().level);
      render(runtime.getSnapshot());
    });
    const resetQuality = () => {
      if (document.hidden) suspendPreparation.current?.();
      if (!document.hidden) { measuringSince = performance.now(); runtime.performance.frames.reset(); }
      runtime.quality.resetWindow();
      manageDeadline();
    };
    document.addEventListener("visibilitychange", resetQuality);

    // The opening scene's driver compilation is independent of sandbox
    // start-up and asset preparation, so it starts now and overlaps them.
    // Kick off warmer preparation immediately — before the sandbox iframe
    // is created — so the driver begins compiling while the page sets up.
    // For multi-scene productions, also prepare all scenes upfront to
    // reduce scene transition delays.
    if (!canRender.current) {
      const openingScene = runtime.getSnapshot().scene;
      if (openingScene) {
        const programs = programsFor(openingScene.scene);
        if (programs.length)
          void warmer.prepare(programs, -1, controller.signal, runtime);
      }
      // Prepare all scenes' shaders in background for multi-scene productions
      for (let i = 1; i < production.scenes.length; i++) {
        const scene = production.scenes[i];
        const programs = programsFor(scene);
        if (programs.length && !warmer.isReady(programs))
          void warmer.prepare(programs, i, controller.signal, runtime);
      }
      shadersReady(runtime.getSnapshot());
    }

    if (!props.host) setDocument(createSandboxDocument(window.location.origin, inlineRuntime, publicInteractions, fitWidth, studioSelection, inheritTheme));

    if (!props.host) setSandboxVersion((version) => version + 1);

    startTimeout("Visual Runtime failed to initialize.", 10000);

    const lease = props.host && mount.current ? props.host.attach(mount.current, viewportRef.current.width, viewportRef.current.height) : undefined;
    if (lease) {
      iframeRef.current = lease.frame;
      if (lease.ready) handleMessage(lease.ready);
    }

    return () => {
      cancelled = true;
      if (lease) { iframeRef.current = null; lease.release(); }

      clearTimeoutTimer();
      window.clearTimeout(pacingTimer);

      controller.abort();

      assetLoader?.dispose();

      resumeRendering.current = null;
      refreshViewport.current = null;
      suspendPreparation.current = null;
      announceActivity.current = null;
      unsubscribe();
      unsubscribeQuality();
      document.removeEventListener("visibilitychange", resetQuality);

      window.removeEventListener("message", handleMessage);
      window.removeEventListener("resize", syncTheme);
      themeObserver?.disconnect();

      transport?.dispose();

      if (sandboxWindow) {
        try {
          sandboxWindow.postMessage(
            {
              type: "wisnip:dispose",
            } satisfies VisualRuntimeMessage,
            "*",
          );
        } catch {
          // The iframe may already be removed.
        }
      }

      readyRef.current = false;
      runtime.setVisualReady(false);
    };
  }, [props.host, runtime, production, compilation, resources, visualResources, resolveAssetUrl, fixedQuality, inlineRuntime, extensionSources, publicInteractions, cachePublicAssets, sharedAssetCache, fitWidth, height, studioSelection, inheritTheme, tier]);

  return (
    <div
      ref={wrapperRef}
      className={(fitWidth
        ? "relative flex w-full overflow-hidden"
        : "relative flex h-full w-full items-center justify-center overflow-hidden") + (inheritTheme ? "" : " bg-black")}
      style={fitWidth ? { aspectRatio: width + " / " + (expandedHeight ?? height) } : undefined}
    >
      {(props.host || sandboxDocument) && (
        <div
          style={{
            width: stage.width * scale,
            height: (fitWidth ? expandedHeight ?? height : stage.height) * scale,
            position: fitWidth ? "absolute" : "relative",
            flexShrink: 0,
            backgroundColor: props.host ? "black" : undefined,
          }}
        >
          {props.host ? <div ref={mount} style={{ width: stage.width, height: stage.height, transform: `scale(${scale})`, transformOrigin: "top left" }}/> : <iframe
            key={sandboxVersion}
            ref={iframeRef}
            title="Wisnip production preview"
            sandbox="allow-scripts"
            srcDoc={sandboxDocument}
            style={{
              display: "block",
              position: "absolute",
              top: 0,
              left: 0,
              width: stage.width,
              height: fitWidth ? expandedHeight ?? height : stage.height,
              border: 0,
              transform: `scale(${scale})`,
              transformOrigin: "top left",
            }}
          />}
        </div>
      )}

      {!ready && !error && !props.quietStatus && (
        <div
          className={"absolute inset-0 flex items-center justify-center text-sm " +
            (inheritTheme ? "bg-transparent text-inherit" : "bg-black/80 text-white/60")}
        >
          {status}
        </div>
      )}

      {error && (
        <div
          className="
            absolute inset-x-3 bottom-3
            max-h-[50%] overflow-auto
            rounded-lg border
            border-red-500/30
            bg-black/90 p-3
            text-xs text-red-300
          "
        >
          <pre className="whitespace-pre-wrap">{error}</pre>
        </div>
      )}
    </div>
  );
}
