import { registerVisualAssets, getAssetUrl, disposeVisualAssets } from "./binary-api";
import { presentationTokens } from "./presentation-theme";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import React, { useEffect, useSyncExternalStore } from "react";
import type { InteractionView } from "../interaction/controller";

import * as JSXRuntime from "react/jsx-runtime";
import * as JSXDevRuntime from "react/jsx-dev-runtime";

import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";

import * as THREE from "three";
import { previewBufferScale, resolutionScale, scaledResolution } from "./resolution";

import {
  registerModels,
  instantiateModel,
  hasModel,
  getModelDiagnostics,
  disposeModels,
} from "./model-api";

import type {
  RegisteredVisual,
  VisualContext,
  VisualRuntimeMessage,
  VisualRuntimeResponse,
  VisualModuleRegistration,
} from "./types";

// ---------------------------------------------------------------------------
// Rendering governor
//
// Authored productions create their own three.js renderers and frequently
// ignore the quality context. The governor applies the platform's adaptive
// quality to every renderer an authored module creates, without changing the
// authored scene: the drawing buffer follows the quality render scale and the
// displayed size, multisampling is disabled on the low profile, and WebGL
// contexts are released when a scene is disposed (mobile browsers limit the
// number of live contexts and silently lose the oldest ones). High and ultra
// profiles on a full-size display keep the authored output unchanged.
// Authors can opt out per renderer with `{ wisnipQuality: false }`.
// ---------------------------------------------------------------------------
type GovernorQuality = { renderScale: number; effects: boolean };
let governorQuality: GovernorQuality | undefined;
let displayScale = 1;
let governorFactor = 1;
let authoringPreview = false;
type GovernedEntry = { renderer: THREE.WebGLRenderer; apply: () => void; detachedAt: number | null; connected: boolean };
const governedRenderers = new Set<GovernedEntry>();
const disposedRenderers = new WeakSet<THREE.WebGLRenderer>();

/** Opt-in drawing-buffer scale for authored canvases, in steps of 1/20 to avoid reallocation churn. */
function assignResolution(visuals: RegisteredVisual[], resolution: NonNullable<VisualContext["resolution"]>): void {
  for (const visual of visuals) {
    visual.context.resolution = resolution;
    assignResolution(visual.children, resolution);
  }
}

function computeGovernorFactor(): number {
  const display = Math.min(1, Math.max(0.25, displayScale * (window.devicePixelRatio || 1)));
  const scale = governorQuality?.renderScale ?? 1;
  return Math.round(Math.min(2, Math.max(0.35, scale * display)) * 100) / 100;
}

// ---------------------------------------------------------------------------
// WebGL context instrumentation (every context an authored module creates,
// including raw contexts that bypass three.js):
// - contexts whose canvas was on screen and then stayed detached are released,
//   so long sessions cannot exhaust the browser's live-context limit;
// - draw calls are counted per frame;
// - GPU execution time is measured with timer queries where supported.
// Rendering itself is untouched.
// ---------------------------------------------------------------------------
type TimerExtension = { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number; QUERY_RESULT_EXT?: number; QUERY_RESULT_AVAILABLE_EXT?: number;
  createQueryEXT?: () => WebGLQuery; beginQueryEXT?: (target: number, query: WebGLQuery) => void; endQueryEXT?: (target: number) => void;
  getQueryObjectEXT?: (query: WebGLQuery, pname: number) => unknown; deleteQueryEXT?: (query: WebGLQuery) => void };
type TrackedContext = { canvas: HTMLCanvasElement; gl: WebGLRenderingContext; webgl2: boolean; connected: boolean; detachedAt: number | null;
  timer: TimerExtension | null; active: WebGLQuery | null; pending: WebGLQuery[]; draws: number; totalDraws: number };
const trackedContexts = new Set<TrackedContext>();
const trackedByContext = new WeakMap<object, TrackedContext>();
let lastGpuTimeMs: number | undefined;
let gpuTimingFrame = 0;

function trackContext(canvas: HTMLCanvasElement, gl: WebGLRenderingContext, webgl2: boolean) {
  const entry: TrackedContext = { canvas, gl, webgl2, connected: canvas.isConnected, detachedAt: null, timer: null, active: null, pending: [], draws: 0, totalDraws: 0 };
  try {
    entry.timer = gl.getExtension(webgl2 ? "EXT_disjoint_timer_query_webgl2" : "EXT_disjoint_timer_query") as TimerExtension | null;
  } catch { entry.timer = null; }
  const target = gl as unknown as Record<string, unknown>;
  for (const name of ["drawArrays", "drawElements", "drawArraysInstanced", "drawElementsInstanced", "drawRangeElements"]) {
    const original = target[name];
    if (typeof original !== "function") continue;
    // Fixed arity (the longest draw call takes six arguments; WebGL ignores trailing undefined):
    // a rest parameter would allocate an array on every draw call of every frame.
    const draw = original as (this: unknown, a: unknown, b: unknown, c: unknown, d: unknown, e: unknown, f: unknown) => unknown;
    target[name] = function (this: unknown, a: unknown, b: unknown, c: unknown, d: unknown, e: unknown, f: unknown) {
      entry.draws++; entry.totalDraws++;
      return draw.call(this, a, b, c, d, e, f);
    };
  }
  trackedContexts.add(entry);
  trackedByContext.set(gl, entry);
  canvas.addEventListener("webglcontextlost", () => { entry.active = null; entry.pending = []; }, { once: false });
}

// ---------------------------------------------------------------------------
// Dormancy. While the host suspends this preview (an inactive Flow card, an
// off-screen or hidden player), animation-frame callbacks requested by
// authored code are deferred, so self-driven loops (three.js animation loops,
// particle systems) stop rendering instead of competing with the active
// production. They resume with the next frame when the preview is active
// again. The sandbox's own scheduling uses the native functions.
// ---------------------------------------------------------------------------
const hostFrame = window.requestAnimationFrame.bind(window);
const cancelHostFrame = window.cancelAnimationFrame.bind(window);
let dormant = false;
const deferredFrames = new Map<number, FrameRequestCallback>();
let nextDeferredFrame = -1;
window.requestAnimationFrame = (callback: FrameRequestCallback) => {
  if (!dormant) return hostFrame(callback);
  const id = nextDeferredFrame--;
  deferredFrames.set(id, callback);
  return id;
};
window.cancelAnimationFrame = (id: number) => {
  if (id < 0) deferredFrames.delete(id);
  else cancelHostFrame(id);
};
function setDormant(value: boolean) {
  if (value === dormant) return;
  dormant = value;
  if (dormant) return;
  const callbacks = [...deferredFrames.values()];
  deferredFrames.clear();
  for (const callback of callbacks) hostFrame(callback);
}

const nativeGetContext = HTMLCanvasElement.prototype.getContext;
HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, options?: unknown) {
  const context = (nativeGetContext as (this: HTMLCanvasElement, type: string, options?: unknown) => unknown).call(this, type, options);
  if (context && (type === "webgl" || type === "webgl2" || type === "experimental-webgl") && !trackedByContext.has(context as object))
    trackContext(this, context as WebGLRenderingContext, type === "webgl2");
  return context;
} as typeof HTMLCanvasElement.prototype.getContext;

function queryApi(entry: TrackedContext) {
  const gl = entry.gl as unknown as WebGL2RenderingContext, ext = entry.timer!;
  return entry.webgl2
    ? { create: () => gl.createQuery(), begin: (q: WebGLQuery) => gl.beginQuery(ext.TIME_ELAPSED_EXT, q), end: () => gl.endQuery(ext.TIME_ELAPSED_EXT),
        available: (q: WebGLQuery) => !!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE), result: (q: WebGLQuery) => Number(gl.getQueryParameter(q, gl.QUERY_RESULT)),
        remove: (q: WebGLQuery) => gl.deleteQuery(q) }
    : { create: () => ext.createQueryEXT!(), begin: (q: WebGLQuery) => ext.beginQueryEXT!(ext.TIME_ELAPSED_EXT, q), end: () => ext.endQueryEXT!(ext.TIME_ELAPSED_EXT),
        available: (q: WebGLQuery) => !!ext.getQueryObjectEXT!(q, ext.QUERY_RESULT_AVAILABLE_EXT!), result: (q: WebGLQuery) => Number(ext.getQueryObjectEXT!(q, ext.QUERY_RESULT_EXT!)),
        remove: (q: WebGLQuery) => ext.deleteQueryEXT!(q) };
}

/** Starts a GPU timing window on every live context and collects finished ones. */
function beginFrameMeasurement() {
  const sampleGpu = gpuTimingFrame++ % 4 === 0;
  let total = 0, measured = false;
  for (const entry of trackedContexts) {
    entry.draws = 0;
    if (!sampleGpu || !entry.timer || !entry.canvas.isConnected || entry.gl.isContextLost()) continue;
    try {
      const api = queryApi(entry);
      if (entry.pending.length && api.available(entry.pending[0])) {
        const disjoint = !!entry.gl.getParameter(entry.timer.GPU_DISJOINT_EXT);
        if (disjoint) {
          for (const query of entry.pending) api.remove(query);
          entry.pending.length = 0;
        } else {
          const query = entry.pending.shift()!;
          total += api.result(query) / 1e6;
          measured = true;
          api.remove(query);
        }
      }
      if (!entry.active && entry.pending.length < 4) {
        const query = api.create();
        if (query) {
          api.begin(query);
          entry.active = query;
        }
      }
    } catch { entry.timer = null; }
  }
  if (measured) lastGpuTimeMs = total;
}

function endFrameMeasurement(): { gpuTimeMs?: number; drawCalls: number } {
  let drawCalls = 0;
  for (const entry of trackedContexts) {
    drawCalls += entry.draws;
    if (!entry.active || !entry.timer) continue;
    try { queryApi(entry).end(); entry.pending.push(entry.active); } catch { entry.timer = null; }
    entry.active = null;
  }
  const gpuTimeMs = lastGpuTimeMs;
  lastGpuTimeMs = undefined;
  return { gpuTimeMs, drawCalls };
}

/** Releases contexts whose canvas left the page (an unmounted scene) a few seconds ago. */
function releaseDetachedContexts(now: number) {
  for (const entry of trackedContexts) {
    if (entry.gl.isContextLost()) { trackedContexts.delete(entry); continue; }
    if (entry.canvas.isConnected) { entry.connected = true; entry.detachedAt = null; continue; }
    if (!entry.connected) continue; // never on screen: an off-screen helper the module may still use
    entry.detachedAt ??= now;
    if (now - entry.detachedAt > 3000) {
      trackedContexts.delete(entry);
      try { entry.gl.getExtension("WEBGL_lose_context")?.loseContext(); } catch { /* already gone */ }
    }
  }
}

function updateGovernor(quality: GovernorQuality | undefined, scale: number | undefined, viewport: VisualContext["viewport"]): void {
  if (quality) governorQuality = quality;
  if (typeof scale === "number" && Number.isFinite(scale) && scale > 0) displayScale = scale;
  const preview = viewport?.previewResolution;
  authoringPreview = !!preview;
  const next = preview ? previewBufferScale(preview.mode, viewport.width, viewport.height, displayScale,
    preview.dpr, quality?.renderScale ?? 1) : computeGovernorFactor();
  const now = performance.now();
  releaseDetachedContexts(now);
  for (const entry of governedRenderers) {
    const canvas = entry.renderer.domElement;
    if (canvas.isConnected) {
      entry.connected = true;
      entry.detachedAt = null;
    } else if (entry.connected) {
      // A scene unmounted without disposing its renderer; release the
      // context once it has stayed detached for a few seconds.
      entry.detachedAt ??= now;
      if (now - entry.detachedAt > 3000) entry.renderer.dispose();
    }
  }
  if (next === governorFactor) return;
  governorFactor = next;
  for (const entry of governedRenderers) entry.apply();
}

type GovernedParameters = THREE.WebGLRendererParameters & { wisnipQuality?: boolean };
const pendingVisibleDraws = new Map<THREE.WebGLRenderer, Promise<void>>();

class GovernedWebGLRenderer extends THREE.WebGLRenderer {
  constructor(parameters: GovernedParameters = {}) {
    const { wisnipQuality, ...options } = parameters;
    const governed = wisnipQuality !== false;
    super({
      ...options,
      // MSAA is immutable. Honour the preview renderers' request from the first
      // context, including adaptive mode, so switching scales preserves orbit and pose.
      antialias: !!options.antialias && !(governed && !authoringPreview && governorQuality && !governorQuality.effects),
    });
    if (!governed) return;
    const setPixelRatio = this.setPixelRatio;
    const dispose = this.dispose;
    let cancelFirstDraw: (() => void) | undefined;
    let requested = this.getPixelRatio();
    // The editor already accounts for DPR, including stages which request their own.
    const ratioForDisplay = () => authoringPreview ? governorFactor : requested * governorFactor;
    const entry: GovernedEntry = {
      renderer: this,
      apply: () => {
        const ratio = ratioForDisplay();
        if (this.getPixelRatio() !== ratio) setPixelRatio.call(this, ratio);
      },
      detachedAt: null,
      connected: false,
    };
    this.setPixelRatio = (value: number) => {
      if (value === undefined) return;
      requested = value;
      setPixelRatio.call(this, ratioForDisplay());
    };
    this.dispose = () => {
      governedRenderers.delete(entry);
      disposedRenderers.add(this);
      cancelFirstDraw?.();
      dispose.call(this);
      // Release the GPU context immediately when the canvas is gone, rather
      // than waiting for garbage collection.
      setTimeout(() => {
        if (this.domElement.isConnected) return;
        try { this.forceContextLoss(); } catch { /* Context may already be lost. */ }
      }, 0);
    };
    governedRenderers.add(entry);
    entry.apply();

    // Non-blocking first compilation. three.js compiles a scene's shaders on
    // the first render() and then blocks on LINK_STATUS until the GPU is done;
    // full-screen ray-marching shaders can take hundreds of milliseconds, and
    // on mobile the sandbox usually shares the page's main thread. Where the
    // GPU supports parallel compilation, the first on-screen render compiles
    // asynchronously and draws the latest frame as soon as it is ready.
    // Output is identical; without the extension behaviour is unchanged.
    if (this.extensions.has("KHR_parallel_shader_compile")) {
      const render = this.render;
      let state: "initial" | "compiling" | "ready" = "initial";
      let latest: [THREE.Object3D, THREE.Camera] | null = null;
      this.render = (scene: THREE.Object3D, camera: THREE.Camera) => {
        if (state === "ready" || this.getRenderTarget() !== null) {
          render.call(this, scene, camera);
          return;
        }
        latest = [scene, camera];
        if (state === "compiling") return;
        state = "compiling";
        const cancellation = new Promise<void>(resolve => { cancelFirstDraw = resolve; });
        const onContextLost = () => { latest = null; cancelFirstDraw?.(); };
        this.domElement.addEventListener("webglcontextlost", onContextLost, { once: true });
        const drawing = this.compileAsync(scene, camera).catch(() => undefined).then(() => {
          if (latest && !disposedRenderers.has(this)) render.call(this, ...latest);
        });
        const draw = Promise.race([drawing, cancellation]).finally(() => {
          state = "ready";
          latest = null;
          cancelFirstDraw = undefined;
          this.domElement.removeEventListener("webglcontextlost", onContextLost);
          pendingVisibleDraws.delete(this);
        });
        pendingVisibleDraws.set(this, draw);
        void draw.catch(error => send({ type: "wisnip:error", message: error instanceof Error ? error.message : String(error) }));
      };
    }
  }
}

const GovernedTHREE = Object.freeze(Object.assign(Object.create(null) as Record<string, unknown>, THREE, {
  WebGLRenderer: GovernedWebGLRenderer,
}));

// ---------------------------------------------------------------------------
// @wisnip/interaction — the typed bridge between production code and the host
// production runtime (Interactive Timeline). Requests are posted to the parent
// and validated there (runtime/interaction/bridge.ts); this side holds only the
// latest view the host published. No other host capability is exposed.
// ---------------------------------------------------------------------------
type InteractionOutcome = { ok: boolean; error?: string };
let interactionView: InteractionView | null = null;
const interactionListeners = new Set<() => void>();
const interactionPending = new Map<number, { resolve: (value: InteractionOutcome) => void; timer: ReturnType<typeof setTimeout> }>();
let nextInteractionRequest = 1;

function publishInteraction(view: InteractionView | null) {
  interactionView = view;
  for (const listener of [...interactionListeners]) {
    try { listener(); } catch (error) { console.error(error); }
  }
}

function interactionRequest(action: "set" | "submit" | "pause" | "play" | "sound", fields: Record<string, unknown> = {}): Promise<InteractionOutcome> {
  if (!interactionView) return Promise.resolve({ ok: false, error: "This production is not an Interactive Timeline." });
  const id = nextInteractionRequest++;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      interactionPending.delete(id);
      resolve({ ok: false, error: "The host did not answer." });
    }, 5000);
    interactionPending.set(id, { resolve, timer });
    window.parent.postMessage({ type: "wisnip:interaction-request", id, action, ...fields }, "*");
  });
}

const subscribeInteraction = (listener: () => void) => {
  interactionListeners.add(listener);
  return () => { interactionListeners.delete(listener); };
};
const getInteractionView = () => interactionView;

function interactionApi(view: InteractionView | null) {
  return {
    available: !!view,
    state: view?.state ?? {},
    checkpoint: view?.checkpoint ?? null,
    region: view?.region ?? null,
    completed: view?.completed ?? [],
    outcomes: view?.outcomes ?? {},
    /** Whether the viewer may change `key` right now (an active checkpoint or a region listing it). */
    canSet: (key: string) => !!view && (view.policy === "author" || !!view.checkpoint || !!view.region?.keys.includes(key)),
    set: (values: Record<string, string | number | boolean>) => interactionRequest("set", { values }),
    submit: (options: { values?: Record<string, string | number | boolean>; skip?: boolean } = {}) => interactionRequest("submit", options),
    pause: () => interactionRequest("pause"),
    play: () => interactionRequest("play"),
    playSound: (sound: string) => interactionRequest("sound", { sound }),
  };
}

const interactionModule = Object.freeze({
  /** React hook: the current Interactive Timeline view and actions; re-renders on every state change. */
  useInteraction() {
    return interactionApi(useSyncExternalStore(subscribeInteraction, getInteractionView, getInteractionView));
  },
  /** Non-React access (e.g. inside a three.js animation loop). */
  getInteraction: () => interactionApi(interactionView),
  subscribeInteraction,
});

const allowedModules: Record<string, unknown> = {
  react: React,
  "react/jsx-runtime": JSXRuntime,
  "react/jsx-dev-runtime": JSXDevRuntime,
  three: GovernedTHREE,
  "@wisnip/assets": Object.freeze({ getAssetUrl }),
  "@wisnip/authoring": Object.freeze({ OrbitControls, TransformControls }),
  "@wisnip/interaction": interactionModule,

  "@wisnip/models": Object.freeze({
    instantiateModel,
    hasModel,
    getModelDiagnostics,
  }),
};

// ---------------------------------------------------------------------------
// Extensions (runtime/visual/extensions.ts): platform modules the host sends only to sandboxes
// whose production uses them. Each is evaluated once, with a require limited to the base
// platform modules, and stays cached for the sandbox's lifetime (unlike authored modules, which
// are evicted when no visible scene uses them).
// ---------------------------------------------------------------------------
const KNOWN_EXTENSIONS = new Set(["@wisnip/characters"]);
const extensionCode = new Map<string, string>();
const extensionCache = new Map<string, unknown>();

function loadExtensionModule(name: string): unknown {
  if (extensionCache.has(name)) return extensionCache.get(name);
  const code = extensionCode.get(name)!;
  const module: { exports: unknown } = { exports: {} };
  const baseRequire = (dependency: string) => {
    if (dependency === "react" || dependency === "react/jsx-runtime" || dependency === "three") return allowedModules[dependency];
    throw new Error(`Extension ${name} cannot import ${dependency}.`);
  };
  new Function("require", "module", "exports", `"use strict";\n${code}`)(baseRequire, module, module.exports);
  extensionCache.set(name, Object.freeze(module.exports));
  return module.exports;
}

type VisualProps = VisualContext & {
  children?: React.ReactNode;
};

type VisualComponent = React.ComponentType<VisualProps>;

const registeredModules = new Map<string, VisualModuleRegistration>();

const moduleCache = new Map<string, unknown>();

const loadingModules = new Set<string>();

function loadModule(moduleId: string): unknown {
  if (moduleCache.has(moduleId)) {
    return moduleCache.get(moduleId);
  }

  if (loadingModules.has(moduleId)) {
    throw new Error(`Circular executable dependency: ${moduleId}`);
  }

  const definition = registeredModules.get(moduleId);

  if (!definition) {
    throw new Error(`Unknown visual module: ${moduleId}`);
  }

  const module: {
    exports: unknown;
  } = {
    exports: {},
  };

  function runtimeRequire(name: string): unknown {
    if (Object.prototype.hasOwnProperty.call(allowedModules, name)) {
      return allowedModules[name];
    }

    const imports = definition?.imports ?? {};

    if (Object.prototype.hasOwnProperty.call(imports, name)) {
      return loadModule(imports[name]);
    }

    if (extensionCode.has(name)) return loadExtensionModule(name);

    throw new Error(`Unsupported runtime import: ${name}`);
  }

  loadingModules.add(moduleId);

  try {
    const execute = new Function(
      "require",
      "module",
      "exports",
      `"use strict";\n${definition.code}`,
    );

    execute(runtimeRequire, module, module.exports);

    moduleCache.set(moduleId, module.exports);

    return module.exports;
  } finally {
    loadingModules.delete(moduleId);
  }
}

function loadVisual(moduleId: string, entryPoint = "default"): VisualComponent {
  const exports = loadModule(moduleId);

  const namespace = exports as Record<string, unknown> | null | undefined;

  const exported =
    entryPoint === "default"
      ? (namespace?.default ?? exports)
      : namespace?.[entryPoint];

  const valid =
    typeof exported === "function" ||
    (typeof exported === "object" &&
      exported !== null &&
      "$$typeof" in exported);

  if (!valid) {
    throw new Error(
      `Module "${moduleId}" does not export a React component named "${entryPoint}".`,
    );
  }

  return exported as VisualComponent;
}

function send(message: VisualRuntimeResponse): void {
  window.parent.postMessage(message, "*");
}

class VisualErrorBoundary extends React.Component<
  {
    children: React.ReactNode;
    /** Structure of the visuals; a change clears a displayed error without remounting healthy visuals. */
    signature: string;
  },
  {
    error: string | null;
    signature: string;
  }
> {
  state = {
    error: null as string | null,
    signature: this.props.signature,
  };

  static getDerivedStateFromError(error: Error) {
    return {
      error: error.message,
    };
  }

  static getDerivedStateFromProps(props: { signature: string }, state: { signature: string }) {
    return props.signature === state.signature ? null : { error: null, signature: props.signature };
  }

  componentDidCatch(error: Error) {
    send({
      type: "wisnip:error",
      message: error.message,
    });
  }

  render() {
    if (this.state.error) {
      return (
        <div
          style={{
            padding: 24,
            color: "#fca5a5",
            background: "#181818",
            fontFamily: "monospace",
            whiteSpace: "pre-wrap",
          }}
        >
          {this.state.error}
        </div>
      );
    }

    return this.props.children;
  }
}

const studioSelection = document.body.hasAttribute("data-wisnip-studio-selection");
let selectedVisual: string | undefined;

function VisualNode({ visual }: { visual: RegisteredVisual }) {
  const children = visual.children.map((child) => (
    <VisualNode key={child.id} visual={child} />
  ));

  const Component = visual.moduleId ? loadVisual(visual.moduleId, visual.entryPoint) : null;
  const content = Component ? <Component {...visual.context}>{children}</Component> : <>{children}</>;
  return studioSelection ? <div style={{ display: "contents" }} data-wisnip-visual-id={visual.id}
    data-wisnip-visual-selected={visual.id === selectedVisual ? "" : undefined}>{content}</div> : content;
}

function RenderAcknowledgement({
  sequence,
  startedAt,
}: {
  sequence: number;
  startedAt: number;
}) {
  // A passive effect: it runs after the visuals' own effects, which is where
  // authored scenes issue their WebGL draws, so the round trip includes the
  // real rendering cost that adaptive quality needs to observe.
  useEffect(() => {
    const committedAt = performance.now();
    const { gpuTimeMs, drawCalls } = endFrameMeasurement();
    const acknowledge = () => {
      if (disposed) return;
      send({
        type: "wisnip:rendered",
        sequence,
        renderTimeMs: committedAt - startedAt,
        gpuTimeMs,
        drawCalls,
        presentDelayMs: lastPresentDelayMs,
        ...(incoming ? { handover: true } : {}),
      });
      // Delay to the next rAF is a scheduling proxy for presentation.
      const readyAt = performance.now();
      hostFrame(() => { lastPresentDelayMs = performance.now() - readyAt; });
    };
    if (current && !incoming) current.presented = true;
    if (incoming) scheduleHandoverCheck();
    // During a handover the incoming scene's asynchronous first draw happens
    // behind the outgoing picture; frames are acknowledged meanwhile so the
    // incoming scene keeps advancing with the clock.
    const waiting = incoming ? [...pendingVisibleDraws].filter(([renderer]) => !layerElement(incoming!)?.contains(renderer.domElement)) : [...pendingVisibleDraws];
    if (waiting.length) {
      void Promise.all(waiting.map(([, draw]) => draw)).then(acknowledge, () => undefined);
    } else acknowledge();
  }, [sequence, startedAt]);

  return null;
}

let lastPresentDelayMs: number | undefined;

function getVisualSignature(visuals: RegisteredVisual[]): unknown[] {
  return visuals.map((visual) => [
    visual.id,
    visual.moduleId,
    visual.entryPoint,
    getVisualSignature(visual.children),
  ]);
}

function collectModule(moduleId: string, active: Set<string>): void {
  if (active.has(moduleId)) return;

  active.add(moduleId);

  const module = registeredModules.get(moduleId);

  if (!module) return;

  for (const dependency of Object.values(module.imports ?? {})) {
    collectModule(dependency, active);
  }
}

function collectActiveModules(
  visuals: RegisteredVisual[],
  active: Set<string>,
): void {
  for (const visual of visuals) {
    if (visual.moduleId) {
      collectModule(visual.moduleId, active);
    }

    collectActiveModules(visual.children, active);
  }
}

const container = document.getElementById("root");

if (!container) {
  throw new Error("Visual runtime root is missing.");
}

const root = createRoot(container);
const fitWidth = document.body.hasAttribute("data-wisnip-fit-width");

if (fitWidth) {
  const canvasRoot = container;
  let frame = 0;
  let lastHeight = 0;
  let canvas: Element | null = null;
  let measuredChildren = new Set<Element>();
  const resize = new ResizeObserver(scheduleMeasurement);

  function scheduleMeasurement() {
    if (frame) return;
    frame = hostFrame(() => {
      frame = 0;
      const current = canvasRoot.firstElementChild;
      if (!(current instanceof HTMLElement)) return;
      if (current !== canvas) {
        resize.disconnect();
        resize.observe(current);
        canvas = current;
        measuredChildren = new Set();
      }
      const children = new Set(current.children);
      for (const child of measuredChildren) if (!children.has(child)) resize.unobserve(child);
      for (const child of children) if (!measuredChildren.has(child)) resize.observe(child);
      measuredChildren = children;
      const height = current.scrollHeight;
      if (height > 0 && height !== lastHeight) {
        lastHeight = height;
        window.parent.postMessage({ type: "wisnip:content-height", height }, "*");
      }
    });
  }

  const mutations = new MutationObserver(scheduleMeasurement);
  mutations.observe(container, { subtree: true, childList: true, attributes: true, characterData: true });
  window.addEventListener("pagehide", () => {
    mutations.disconnect();
    resize.disconnect();
    cancelHostFrame(frame);
  }, { once: true });
}

// ---------------------------------------------------------------------------
// Scene layers and atomic handover
//
// Each scene renders inside its own layer, keyed by scene, so a visual that
// appears or leaves within a scene no longer remounts the scene's other
// visuals (and their canvases, contexts and shaders). When the scene changes,
// the incoming scene mounts behind the outgoing one, which stays on screen
// frozen at its last frame. The layers swap in one commit once the incoming
// scene has produced a presentable frame: its effects ran, its asynchronous
// three.js first draws finished, every WebGL canvas it created has issued a
// draw (or a bounded wait elapsed), and one animation frame passed so
// requestAnimationFrame-driven scenes have painted. The host background is
// therefore never exposed between scenes, and authored black or white frames
// are shown exactly as drawn.
// ---------------------------------------------------------------------------
type Layer = { key: string; visuals: RegisteredVisual[]; signature: string; presented: boolean };
let current: Layer | null = null;
let incoming: Layer | null = null;
let handoverStartedAt = 0;
let handoverFramed = false;
let handoverFrame = 0;
let lastCommit: { sequence: number; startedAt: number; width: number; height: number } | null = null;
/** A WebGL canvas that never draws (an unused helper) must not hold the outgoing scene indefinitely. */
const UNDRAWN_CANVAS_WAIT_MS = 1500;

const layerStyle: React.CSSProperties = { position: "absolute", inset: 0 };
// The incoming layer stays composited (a 1 px clip underneath the outgoing
// layer) so WebGL canvases present normally; hiding it entirely could let the
// browser skip presenting their first frame.
const incomingStyle: React.CSSProperties = { position: "absolute", inset: 0, pointerEvents: "none",
  clipPath: "inset(0 calc(100% - 1px) calc(100% - 1px) 0)" };

const SceneLayer = React.memo(function SceneLayer({ layer, hidden }: { layer: Layer; hidden: boolean }) {
  return (
    <div data-wisnip-scene-layer={layer.key} aria-hidden={hidden || undefined} style={hidden ? incomingStyle : layerStyle}>
      <VisualErrorBoundary signature={layer.signature}>
        {layer.visuals.map((visual) => (
          <VisualNode key={visual.id} visual={visual} />
        ))}
      </VisualErrorBoundary>
    </div>
  );
}, (previous, next) => previous.layer.visuals === next.layer.visuals && previous.hidden === next.hidden &&
  previous.layer.signature === next.layer.signature);

function layerElement(layer: Layer): Element | null {
  return container!.querySelector(`[data-wisnip-scene-layer="${CSS.escape(layer.key)}"]`);
}

function commitLayers(): void {
  if (!lastCommit) return;
  const { sequence, startedAt, width, height } = lastCommit;
  const layers = fitWidth ? [] : incoming && current ? [incoming, current] : current ? [current] : [];
  root.render(
    <div
      style={{
        position: "relative",
        width,
        height,
        overflow: fitWidth ? "visible" : "hidden",
        background: "transparent",
      }}
    >
      {fitWidth && current ? (
        // Fit-width documents grow with their content; they keep a single
        // in-flow tree (no scene boundaries are animated there).
        <VisualErrorBoundary key={current.key} signature={current.signature}>
          {current.visuals.map((visual) => (
            <VisualNode key={visual.id} visual={visual} />
          ))}
        </VisualErrorBoundary>
      ) : layers.map((layer) => <SceneLayer key={layer.key} layer={layer} hidden={layer === incoming} />)}

      <RenderAcknowledgement sequence={sequence} startedAt={startedAt} />
    </div>,
  );
}

function scheduleHandoverCheck(): void {
  if (handoverFrame || disposed) return;
  handoverFrame = hostFrame(() => {
    handoverFrame = 0;
    checkHandover();
  });
}

/** Reveals the incoming scene once it has produced a presentable frame. */
function checkHandover(): void {
  const layer = incoming;
  if (!layer || disposed) return;
  const element = layerElement(layer);
  if (!element) { scheduleHandoverCheck(); return; }
  for (const [renderer, draw] of pendingVisibleDraws) {
    if (!element.contains(renderer.domElement)) continue;
    void draw.then(scheduleHandoverCheck, scheduleHandoverCheck);
    return;
  }
  const waited = performance.now() - handoverStartedAt;
  let undrawn = false;
  for (const entry of trackedContexts) {
    if (entry.totalDraws === 0 && element.contains(entry.canvas) && !entry.gl.isContextLost()) { undrawn = true; break; }
  }
  if (undrawn && waited < UNDRAWN_CANVAS_WAIT_MS) { scheduleHandoverCheck(); return; }
  if (!handoverFramed) {
    handoverFramed = true;
    scheduleHandoverCheck();
    return;
  }
  incoming = null;
  current = { ...layer, presented: true };
  flushSync(commitLayers);
  send({ type: "wisnip:scene-presented", scene: layer.key || undefined, waitedMs: Math.round(waited), forced: undrawn });
}

/** Places a frame's visuals in the visible layer or the incoming layer. */
function placeFrame(key: string, visuals: RegisteredVisual[]): void {
  const signature = JSON.stringify(getVisualSignature(visuals));
  if (fitWidth || !current || !current.presented) {
    current = { key, visuals, signature, presented: current?.key === key && current.presented };
    incoming = null;
    return;
  }
  if (key === current.key) {
    // Seeking back into the visible scene abandons an unfinished handover.
    current = { key, visuals, signature, presented: true };
    incoming = null;
    return;
  }
  if (incoming?.key !== key) {
    handoverStartedAt = performance.now();
    handoverFramed = false;
  }
  incoming = { key, visuals, signature, presented: false };
}

let disposed = false;
const themeRoot = document.documentElement.hasAttribute("data-wisnip-inherited-theme") ? document.documentElement : null;

let modelStatus: "idle" | "loading" | "ready" | "error" = "idle";

function disposeSandbox() {
  if (disposed) return;
  disposed = true;
  cancelHostFrame(handoverFrame);
  current = incoming = null;

  try {
    root.unmount();
  } finally {
    if (authoringPreview) {
      for (const { gl } of trackedContexts) {
        try { if (!gl.isContextLost()) gl.getExtension("WEBGL_lose_context")?.loseContext(); } catch { /* already gone */ }
      }
      trackedContexts.clear();
    }
    disposeModels();
    disposeVisualAssets();

    registeredModules.clear();
    moduleCache.clear();
    extensionCode.clear();
    extensionCache.clear();
    loadingModules.clear();

    window.removeEventListener("message", handleMessage);
  }
}

// Removing an iframe can discard its queued dispose message before delivery.
window.addEventListener("pagehide", event => {
  if (authoringPreview && !event.persisted) disposeSandbox();
});

function handleMessage(event: MessageEvent<VisualRuntimeMessage>): void {
  if (event.source !== window.parent || disposed) {
    return;
  }

  const message = event.data;

  if (message?.type === "wisnip:presentation-theme" && themeRoot) {
    const { scheme, surface, tokens } = message.theme;
    themeRoot.style.setProperty("--wisnip-runtime-scheme", scheme === "dark" ? "dark" : "light");
    if (CSS.supports("color", surface)) themeRoot.style.setProperty("--wisnip-runtime-surface", surface);
    for (const token of presentationTokens) {
      const value = tokens[token];
      if (CSS.supports("color", value)) themeRoot.style.setProperty(token, value);
    }
    return;
  }

  if (message?.type === "wisnip:interaction") {
    publishInteraction(message.view ?? null);
    return;
  }

  if (message?.type === "wisnip:interaction-result") {
    const pending = interactionPending.get(message.id);
    if (pending) {
      clearTimeout(pending.timer);
      interactionPending.delete(message.id);
      pending.resolve({ ok: !!message.ok, ...(message.error ? { error: String(message.error) } : {}) });
    }
    return;
  }

  if (message?.type === "wisnip:activity") {
    setDormant(!message.active);
    return;
  }

  if (message?.type === "wisnip:resource-input") {
    // Plain data only (structured clone from the host); exposed to preview code as an event.
    (globalThis as { wisnipResourceInput?: unknown }).wisnipResourceInput = message.value;
    window.dispatchEvent(new CustomEvent("wisnip:resource-input", { detail: message.value }));
    return;
  }

  if (message?.type === "wisnip:studio-selection" && studioSelection) {
    selectedVisual = message.id;
    document.getElementById("root")?.querySelectorAll<HTMLElement>("[data-wisnip-visual-id]").forEach(node =>
      node.toggleAttribute("data-wisnip-visual-selected", node.dataset.wisnipVisualId === selectedVisual));
    return;
  }

  if (message?.type === "wisnip:dispose") {
    disposeSandbox();

    return;
  }

  if (message?.type === "wisnip:register-models") {
    if (modelStatus !== "idle") {
      send({
        type: "wisnip:models-error",
        message: "Models have already been registered.",
      });

      return;
    }

    modelStatus = "loading";

    for (const extension of message.payload.extensions ?? []) {
      if (KNOWN_EXTENSIONS.has(extension.name) && typeof extension.code === "string") extensionCode.set(extension.name, extension.code);
    }

    void registerModels(message.payload)
      .then(() => {
        if (!disposed) registerVisualAssets(message.payload.assets ?? [], message.payload.aliases);
        if (disposed) return;

        modelStatus = "ready";

        send({
          type: "wisnip:models-ready",
          diagnostics: getModelDiagnostics(),
        });
      })
      .catch((error: unknown) => {
        if (disposed) return;

        modelStatus = "error";

        disposeModels();
      disposeVisualAssets();

        send({
          type: "wisnip:models-error",
          message: error instanceof Error ? error.message : String(error),
        });
      });

    return;
  }

  if (message?.type === "wisnip:register") {
    for (const module of message.modules) {
      registeredModules.set(module.id, module);
    }

    return;
  }

  if (message?.type !== "wisnip:render") {
    return;
  }

  const startedAt = performance.now();
  beginFrameMeasurement();

  const { sequence, width, height, visuals } = message.payload;
  const frameView = visuals[0]?.context.interaction;
  if (frameView && (!interactionView || frameView.version !== interactionView.version)) publishInteraction(frameView);
  updateGovernor(visuals[0]?.context.quality, message.payload.displayScale, visuals[0]?.context.viewport);

  try {
    if (modelStatus === "loading" || modelStatus === "error") {
      throw new Error("Visual models are not ready.");
    }

    assignResolution(visuals, scaledResolution(width, height,
      authoringPreview ? governorFactor : resolutionScale(!!message.payload.adaptive, governorFactor, governorQuality?.renderScale)));
    placeFrame(message.payload.scene ?? "", visuals);
    const active = new Set<string>();

    // The outgoing scene's modules stay loaded while it is still displayed:
    // re-evaluating them would remount it with a new component identity.
    if (current) collectActiveModules(current.visuals, active);
    if (incoming) collectActiveModules(incoming.visuals, active);

    for (const moduleId of moduleCache.keys()) {
      if (!active.has(moduleId)) {
        moduleCache.delete(moduleId);
      }
    }

    lastCommit = { sequence, startedAt, width, height };
    commitLayers();
  } catch (error) {
    send({
      type: "wisnip:error",
      message: error instanceof Error ? error.message : String(error),
    });

    endFrameMeasurement();
    send({
      type: "wisnip:rendered",
      sequence,
      renderTimeMs: performance.now() - startedAt,
    });
  }
}

window.addEventListener("message", handleMessage);
if (studioSelection) {
  document.addEventListener("click", event => {
    if (!event.isTrusted || !(event.target instanceof Element)) return;
    const id = event.target.closest<HTMLElement>("[data-wisnip-visual-id]")?.dataset.wisnipVisualId;
    if (id) send({ type: "wisnip:studio-select", id });
  }, { capture: true });
}

window.addEventListener("error", (event) => {
  send({
    type: "wisnip:error",
    message: event.message || "Visual execution failed.",
  });
});

window.addEventListener("unhandledrejection", (event) => {
  send({
    type: "wisnip:error",
    message: String(event.reason),
  });
});

send({
  type: "wisnip:ready",
});

window.addEventListener("click", (event) => {
  if (!document.body.hasAttribute("data-wisnip-public-interactions")) return;
  if (event.isTrusted) window.parent.postMessage({ type: "wisnip:exploration-gesture" }, "*");
  const target = event.target instanceof Element ? event.target : null;
  const term = target?.closest("[data-library-id]");
  const libraryId = term?.getAttribute("data-library-id");
  if (libraryId && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(libraryId)) {
    event.preventDefault();
    window.parent.postMessage({ type: "wisnip:library", id: libraryId }, "*");
    return;
  }
  if (!target || event.defaultPrevented || target.closest(
    'button,a,input,textarea,select,label,summary,[contenteditable],[role="button"],[role="slider"],[data-wisnip-interactive]'
  )) return;
  window.parent.postMessage({ type: "wisnip:surface-tap", canvas: !!target.closest("canvas") }, "*");
});
