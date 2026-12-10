import { evaluateProperties } from "../production/keyframes";
import { QualityController } from "./performance/quality-controller";
import { ResourceRegistry, prepareResources } from "../resources";
import type { ResourceProvider, PreparedResources } from "../resources";
import {
  validateProduction,
  framesToSeconds,
  getSceneStartFrame,
} from "../production";

import type {
  Production,
  SceneTiming,
  VisualElement,
  AudioElement,
  SubtitleCue,
} from "../production";

import { PerformanceMonitor, createPerformanceReport } from "./performance";
import type { FrameSample } from "./performance";

import { MasterClock } from "./clock";

import type { ClockSnapshot, ClockDriver } from "./clock";

import { AudioRuntime } from "./audio/audio-runtime";

import type { AudioRuntimeOptions } from "./audio/audio-runtime";

export type ActiveVisual = {
  element: VisualElement;
  localFrame: number;
  children: ActiveVisual[];
};

export type ActiveAudio = {
  element: AudioElement;
  localFrame: number;
};

export type ActiveSubtitle = {
  trackId: string;
  language: string;
  cue: SubtitleCue;
};

export type RuntimeSnapshot = {
  clock: ClockSnapshot;
  scene: SceneTiming | null;
  visuals: ActiveVisual[];
  audio: ActiveAudio[];
  subtitles: ActiveSubtitle[];
};

export type RuntimeListener = (snapshot: RuntimeSnapshot) => void;

export type ProductionStatus =
  "idle" | "preparing" | "ready" | "error" | "disposed";

export type ProductionLifecycle = {
  status: ProductionStatus;
  error: string | null;
  preparationTimeMs: number | null;
};

export type ProductionRuntimeOptions = {
  audioRequired?: boolean;
  requireVisual?: boolean;
};
export type VisualPreparationState =
  "not-required" | "waiting" | "ready" | "error";

export type ProductionAudioOptions = Omit<AudioRuntimeOptions, "runtime">;

export type ProductionResourceOptions = { provider: ResourceProvider; prepared?: PreparedResources };
export type ResourcePreparationStatus =
  "idle" | "preparing" | "ready" | "error" | "disposed";
export type ResourcePreparationState = {
  status: ResourcePreparationStatus;
  total: number;
  prepared: number;
  preparationTimeMs: number | null;
  error: string | null;
};

function isActive(
  frame: number,
  startFrame: number,
  durationInFrames: number,
): boolean {
  return frame >= startFrame && frame < startFrame + durationInFrames;
}

function resolveVisuals(
  visuals: VisualElement[],
  parentFrame: number,
): ActiveVisual[] {
  const active: ActiveVisual[] = [];

  for (const element of visuals) {
    if (
      !element.enabled ||
      !isActive(parentFrame, element.startFrame, element.durationInFrames)
    ) {
      continue;
    }

    const localFrame = parentFrame - element.startFrame;

    active.push({
      element: {
        ...element,
        properties: evaluateProperties(element.properties, localFrame),
      },
      localFrame,
      children: resolveVisuals(element.children, localFrame),
    });
  }

  return active;
}

export class ProductionRuntime {
  private readonly production: Production;
  private readonly sceneEnds: number[] = [];

  readonly clock: MasterClock;
  readonly performance = new PerformanceMonitor();
  readonly quality = new QualityController();

  recordVisualFrame(sample: FrameSample): void {
    if (!this.disposed) this.performance.frames.record(sample);
  }

  getPerformanceSnapshot() {
    const audio = this.audioRuntime?.scheduler.getMetrics();
    if (audio)
      this.performance.audio.record({
        driftMs: audio.driftMs,
        resynchronizations: audio.resynchronizations,
        activeNodes: audio.activeNodes,
        missingBuffers: audio.missingBuffers,
      });
    const resources = this.resourceRegistry?.getMetrics();
    if (resources) this.performance.resources.record(resources);
    return this.performance.snapshot();
  }

  getPerformanceReport() {
    this.getPerformanceSnapshot();
    return createPerformanceReport(this.performance, this.production.id);
  }

  private resourceRegistry: ResourceRegistry | null = null;
  private preparedResources: PreparedResources | null = null;
  private reusableResources: PreparedResources | undefined;
  private resourceState: ResourcePreparationState = {
    status: "idle",
    total: 0,
    prepared: 0,
    preparationTimeMs: null,
    error: null,
  };

  private audioRuntime: AudioRuntime | null = null;
  private onOptionalAudioError?: (error: unknown) => void;

  private listeners = new Set<RuntimeListener>();
  private snapshotVersion = 0;
  private sceneBuffering = false;

  private lifecycleListeners = new Set<(state: ProductionLifecycle) => void>();

  private unsubscribeClock: () => void;

  private preparation: Promise<void> | null = null;

  private playbackRequest = 0;
  // Playback was requested (or was running) when scene or audio buffering
  // held the clock: it resumes as soon as buffering ends, unless paused
  // meanwhile. Hosts need not observe the (possibly instantaneous) buffering
  // transition to restart playback.
  private resumeAfterBuffering = false;

  private disposed = false;
  private readonly requireVisual: boolean;
  private readonly audioRequired: boolean;
  private visualState: VisualPreparationState;
  private corePrepared = false;
  private preparationStartedAt = 0;
  private preparationController: AbortController | null = null;

  private lifecycle: ProductionLifecycle = {
    status: "idle",
    error: null,
    preparationTimeMs: null,
  };

  constructor(
    input: unknown,
    driver?: ClockDriver,
    options: ProductionRuntimeOptions = {},
  ) {
    const result = validateProduction(input);

    if (!result.success) {
      const message = result.issues
        .map((issue) => `${issue.path || "production"}: ${issue.message}`)
        .join("\n");

      throw new Error(`Invalid production:\n${message}`);
    }

    this.production = result.production;
    let endFrame = 0;
    for (const scene of this.production.scenes) {
      endFrame += scene.durationInFrames;
      this.sceneEnds.push(endFrame);
    }
    this.requireVisual = options.requireVisual ?? false;
    this.audioRequired = options.audioRequired ?? true;
    this.visualState = this.requireVisual ? "waiting" : "not-required";

    this.clock = new MasterClock(
      this.production.settings.fps,
      endFrame,
      driver,
    );
    if (this.requireVisual) {
      this.clock.setPlaybackGuard(() => this.lifecycle.status === "ready");
    }

    this.unsubscribeClock = this.clock.subscribe((clock) => {
      if (clock.status === "playing" && typeof performance !== "undefined") this.performance.frames.tick(performance.now());
      this.emit(clock);
    });
  }

  private assertAvailable(): void {
    if (this.disposed) {
      throw new Error("Production Runtime has been disposed.");
    }
  }

  getVisualState(): VisualPreparationState {
    return this.visualState;
  }

  private finishReadiness(): void {
    if (
      this.disposed ||
      !this.corePrepared ||
      this.lifecycle.status === "error"
    )
      return;
    if (this.requireVisual && this.visualState !== "ready") return;
    this.updateLifecycle({
      status: "ready",
      error: null,
      preparationTimeMs: performance.now() - this.preparationStartedAt,
    });
  }

  setVisualReady(ready: boolean): void {
    if (this.disposed || !this.requireVisual) return;
    this.visualState = ready ? "ready" : "waiting";
    if (!ready) {
      this.pause();
      if (this.lifecycle.status === "ready") {
        this.updateLifecycle({ status: "preparing", preparationTimeMs: null });
      }
    } else {
      this.finishReadiness();
    }
  }

  reportVisualError(error: unknown): void {
    if (this.disposed) return;
    this.visualState = "error";
    this.handleError(error);
  }

  attachResources(options: ProductionResourceOptions): void {
    this.assertAvailable();
    if (this.resourceRegistry)
      throw new Error("A Resource Registry is already attached.");
    if (
      this.lifecycle.status === "preparing" ||
      this.clock.getSnapshot().status === "playing"
    ) {
      throw new Error(
        "Cannot attach resources during preparation or playback.",
      );
    }
    this.corePrepared = false;
    this.resourceRegistry = new ResourceRegistry(options.provider);
    this.reusableResources = options.prepared;
    this.preparedResources = null;
    this.resourceState = {
      status: "idle",
      total: this.production.resources.length,
      prepared: 0,
      preparationTimeMs: null,
      error: null,
    };
    this.playbackRequest++;
    this.updateLifecycle({
      status: "idle",
      error: null,
      preparationTimeMs: null,
    });
  }

  getPreparedResources(): PreparedResources | null {
    return this.preparedResources;
  }

  async resolveResourceRevision(reference: { resourceId: string; revisionId: string }) {
    this.assertAvailable();
    if (!this.resourceRegistry) throw new Error("No Resource Registry is attached.");
    return (await this.resourceRegistry.resolve(reference)).resource;
  }
  getResourceState(): ResourcePreparationState {
    return { ...this.resourceState };
  }

  private async prepareProductionResources(): Promise<void> {
    this.assertAvailable();
    if (this.resourceState.status === "ready") return;
    const total = this.production.resources.length;
    const startedAt = performance.now();
    this.resourceState = {
      status: "preparing",
      total,
      prepared: 0,
      preparationTimeMs: null,
      error: null,
    };
    try {
      if (total === 0) {
        this.resourceState = {
          status: "ready",
          total,
          prepared: 0,
          preparationTimeMs: 0,
          error: null,
        };
        return;
      }
      if (!this.resourceRegistry)
        throw new Error(
          "Production contains resources but no Resource Registry is attached.",
        );
      const prepared = this.reusableResources ?? await prepareResources(
        this.production,
        this.resourceRegistry,
        {
          signal: this.preparationController?.signal,
          onProgress: (progress) => {
            if (!this.disposed)
              this.resourceState.prepared = progress.completed;
          },
        },
      );
      this.assertAvailable();
      this.preparedResources = prepared;
      this.resourceState = {
        status: "ready",
        total,
        prepared: prepared.size,
        preparationTimeMs: performance.now() - startedAt,
        error: null,
      };
    } catch (error) {
      if (!this.disposed) {
        this.preparedResources = null;
        this.resourceState = {
          status: "error",
          total,
          prepared: 0,
          preparationTimeMs: performance.now() - startedAt,
          error: error instanceof Error ? error.message : String(error),
        };
      }
      throw error;
    }
  }

  getProduction(): Production {
    return structuredClone(this.production);
  }

  getLifecycle(): ProductionLifecycle {
    return { ...this.lifecycle };
  }

  getAudioRuntime(): AudioRuntime | null {
    return this.audioRuntime;
  }

  subscribeLifecycle(
    listener: (state: ProductionLifecycle) => void,
  ): () => void {
    this.assertAvailable();

    this.lifecycleListeners.add(listener);

    listener(this.getLifecycle());

    return () => {
      this.lifecycleListeners.delete(listener);
    };
  }

  private updateLifecycle(changes: Partial<ProductionLifecycle>): void {
    this.lifecycle = {
      ...this.lifecycle,
      ...changes,
    };

    for (const listener of [...this.lifecycleListeners]) {
      try {
        listener(this.getLifecycle());
      } catch (error) {
        console.error("Production lifecycle listener failed:", error);
      }
    }
  }

  private handleError(error: unknown): void {
    if (this.disposed) return;

    this.playbackRequest++;

    const message = error instanceof Error ? error.message : String(error);

    if (this.lifecycle.status === "error") {
      return;
    }

    this.updateLifecycle({
      status: "error",
      error: message,
    });

    this.audioRuntime?.scheduler.reset();

    this.clock.pause();
  }

  attachAudio(options: ProductionAudioOptions): AudioRuntime {
    this.assertAvailable();

    if (this.audioRuntime) {
      throw new Error("An Audio Runtime is already attached.");
    }

    if (
      this.lifecycle.status === "preparing" ||
      this.clock.getSnapshot().status === "playing"
    ) {
      throw new Error("Cannot attach audio during preparation or playback.");
    }

    this.corePrepared = false;
    if (!this.audioRequired) this.onOptionalAudioError = options.onError;
    this.audioRuntime = new AudioRuntime({
      ...options,

      runtime: this,

      onError: (error) => {
        if (this.audioRequired) this.handleError(error);
        options.onError?.(error);
      },
    });

    this.updateLifecycle({
      status: "idle",
      error: null,
      preparationTimeMs: null,
    });

    return this.audioRuntime;
  }

  private resolveSnapshot(clock: ClockSnapshot): RuntimeSnapshot {
    let low = 0;
    let high = this.sceneEnds.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (clock.frame >= this.sceneEnds[middle]) low = middle + 1;
      else high = middle;
    }
    const item = this.production.scenes[low];
    if (!item) {
      return {
        clock,
        scene: null,
        visuals: [],
        audio: [],
        subtitles: [],
      };
    }

    const startFrame = this.sceneEnds[low - 1] ?? 0;
    const frame = clock.frame - startFrame;
    const scene = {
      scene: item, sceneIndex: low, startFrame, endFrame: this.sceneEnds[low],
      localFrame: frame, localTime: framesToSeconds(frame, this.production.settings.fps),
    };

    const visuals = resolveVisuals(scene.scene.visuals, frame);

    const audio = scene.scene.audio
      .filter(
        (element) =>
          element.enabled &&
          isActive(frame, element.startFrame, element.durationInFrames),
      )
      .map((element) => ({
        element,
        localFrame: frame - element.startFrame,
      }));

    const subtitles: ActiveSubtitle[] = [];

    for (const track of scene.scene.subtitles) {
      for (const cue of track.cues) {
        if (isActive(frame, cue.startFrame, cue.durationInFrames)) {
          subtitles.push({
            trackId: track.id,
            language: track.language,
            cue,
          });
        }
      }
    }

    return {
      clock,
      scene,
      visuals,
      audio,
      subtitles,
    };
  }

  updateSceneVisuals(index: number, visuals: Production["scenes"][number]["visuals"],
    code?: Production["scenes"][number]["code"]): void {
    this.assertAvailable();
    const scene = this.production.scenes[index];
    if (!scene) throw new RangeError("Invalid scene index.");
    scene.visuals = visuals;
    scene.code = code;
  }

  refreshSnapshot(): void {
    this.emit(this.clock.getSnapshot());
  }

  setSceneBuffering(buffering: boolean): void {
    this.sceneBuffering = buffering;
    if (buffering) this.holdForBuffering();
    else this.resumeBuffered();
  }

  /** Pauses for buffering, remembering whether playback should resume. */
  holdForBuffering(): void {
    this.assertAvailable();
    const resume = this.resumeAfterBuffering || this.clock.getSnapshot().status === "playing";
    this.pause();
    this.resumeAfterBuffering = resume;
  }

  /** Resumes playback held by buffering once nothing is buffering. */
  resumeBuffered(): void {
    if (this.disposed || !this.resumeAfterBuffering || this.sceneBuffering || this.audioRuntime?.isBuffering()) return;
    if (this.lifecycle.status !== "ready" || this.clock.getSnapshot().status === "ended") return;
    this.resumeAfterBuffering = false;
    this.clock.play();
  }

  getSnapshot(): RuntimeSnapshot {
    return this.resolveSnapshot(this.clock.getSnapshot());
  }

  subscribe(listener: RuntimeListener): () => void {
    this.assertAvailable();

    this.listeners.add(listener);

    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(clock: ClockSnapshot): void {
    const version = ++this.snapshotVersion;
    const snapshot = this.resolveSnapshot(clock);
    const scene = snapshot.scene;
    if (this.requireVisual && clock.status === "playing" && scene)
      this.performance.enterScene(scene.scene.id, scene.scene.name, scene.startFrame, scene.endFrame);

    for (const listener of [...this.listeners]) {
      if (version !== this.snapshotVersion) break;
      try {
        listener(snapshot);
      } catch (error) {
        console.error("Runtime subscriber failed:", error);
      }
    }
  }

  async prepare(onResourcesReady?: () => void): Promise<void> {
    this.assertAvailable();

    if (this.preparation) {
      return this.preparation;
    }

    if (this.lifecycle.status === "ready") {
      return;
    }

    const hasAudio = this.production.scenes.some((scene) =>
      scene.audio.some((element) => element.enabled),
    );

    if (hasAudio && this.audioRequired && !this.audioRuntime) {
      const error = new Error(
        "Production contains audio but no Audio Runtime is attached.",
      );

      this.handleError(error);

      throw error;
    }

    if (this.corePrepared && this.lifecycle.status !== "error") return;
    const startedAt = performance.now();
    this.preparationStartedAt = startedAt;
    this.corePrepared = false;
    this.preparationController = new AbortController();
    if (this.requireVisual && this.visualState === "error")
      this.visualState = "waiting";

    this.playbackRequest++;

    this.clock.pause();

    const task = Promise.resolve()
      .then(async () => {
        this.assertAvailable();
        if (!this.audioRequired) void this.audioRuntime?.prepare().catch(error => this.onOptionalAudioError?.(error));
        await this.prepareProductionResources();
        this.assertAvailable();
        onResourcesReady?.();
        if (this.audioRequired) await this.audioRuntime?.prepare();

        this.assertAvailable();

        if (this.lifecycle.status === "error") {
          throw new Error(this.lifecycle.error ?? "Preparation failed.");
        }
        this.corePrepared = true;
        this.finishReadiness();
      })
      .catch((error) => {
        this.handleError(error);

        throw error;
      })
      .finally(() => {
        this.preparation = null;
        this.preparationController = null;
      });

    this.preparation = task;

    this.updateLifecycle({
      status: "preparing",
      error: null,
      preparationTimeMs: null,
    });

    return task;
  }

  async unlockAudio(retry = false): Promise<void> {
    this.assertAvailable();

    await this.audioRuntime?.unlock(retry);

    this.assertAvailable();
  }

  async play(options: { silent?: boolean } = {}): Promise<void> {
    this.assertAvailable();

    if (this.lifecycle.status !== "ready") {
      throw new Error("Prepare the production before playback.");
    }

    const request = ++this.playbackRequest;

    try {
      if (!options.silent) await this.unlockAudio();

      if (this.disposed || request !== this.playbackRequest) {
        return;
      }

      if (this.lifecycle.status !== "ready") {
        return;
      }

      if (
        !options.silent && this.audioRuntime &&
        this.audioRuntime.mixer.context.state !== "running"
      ) {
        throw new Error("Audio context could not be started.");
      }

      if (!this.sceneBuffering && !this.audioRuntime?.isBuffering()) this.clock.play();
      else this.resumeAfterBuffering = true;
    } catch (error) {
      if (!this.disposed && request === this.playbackRequest) {
        this.handleError(error);
      }

      throw error;
    }
  }

  pause(): void {
    this.assertAvailable();

    this.resumeAfterBuffering = false;

    this.playbackRequest++;

    this.clock.pause();

    this.audioRuntime?.scheduler.reset();
  }

  async toggle(): Promise<void> {
    this.assertAvailable();

    if (this.clock.getSnapshot().status === "playing") {
      this.pause();
    } else {
      await this.play();
    }
  }

  seek(seconds: number): void {
    this.assertAvailable();

    this.audioRuntime?.resetForDiscontinuity();
    this.quality.resetWindow();

    this.clock.seek(seconds);
  }

  seekFrame(frame: number): void {
    this.assertAvailable();

    this.audioRuntime?.resetForDiscontinuity();
    this.quality.resetWindow();

    this.clock.seekFrame(frame);
  }

  seekScene(sceneId: string): void {
    this.assertAvailable();

    const index = this.production.scenes.findIndex(
      (scene) => scene.id === sceneId,
    );

    if (index === -1) {
      throw new Error(`Unknown scene: ${sceneId}`);
    }

    this.seekFrame(getSceneStartFrame(this.production, index));
  }

  setPlaybackRate(rate: number): void {
    this.assertAvailable();

    if (!Number.isFinite(rate) || rate <= 0 || rate > 16) {
      throw new Error("Invalid playback rate.");
    }

    this.audioRuntime?.resetForDiscontinuity();
    this.clock.setPlaybackRate(rate);
  }

  stop(): void {
    this.assertAvailable();

    this.playbackRequest++;

    this.clock.stop();

    this.audioRuntime?.scheduler.reset();
  }

  getDiagnostics() {
    return {
      performance: this.getPerformanceSnapshot(),
      lifecycle: this.getLifecycle(),
      visual: this.getVisualState(),
      corePrepared: this.corePrepared,

      clock: this.clock.getSnapshot(),

      resources: {
        ...this.getResourceState(),
        registry: this.resourceRegistry?.getMetrics() ?? null,
      },
      audio: this.audioRuntime?.getDiagnostics() ?? null,
    };
  }

  dispose(): void {
    if (this.disposed) return;

    this.disposed = true;
    this.preparationController?.abort();
    this.corePrepared = false;

    this.playbackRequest++;

    this.unsubscribeClock();

    const audio = this.audioRuntime;

    this.audioRuntime = null;

    if (audio) {
      void audio.dispose().catch((error) => {
        console.error("Audio Runtime disposal failed:", error);
      });
    }

    this.resourceRegistry?.dispose();
    this.resourceRegistry = null;
    this.preparedResources = null;
    this.reusableResources = undefined;
    this.resourceState = {
      ...this.resourceState,
      status: "disposed",
      prepared: 0,
    };
    this.clock.dispose();

    this.listeners.clear();

    this.updateLifecycle({
      status: "disposed",
    });

    this.lifecycleListeners.clear();
  }
}
