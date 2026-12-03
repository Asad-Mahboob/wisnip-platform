import type { AudioElement } from "../../production";
import type { ProductionRuntime } from "../production-runtime";

import { AudioMixer } from "./mixer";
import { AudioSourceManager } from "./sources";

import type {
  AudioResourceResolver,
  ProceduralAudioRenderer,
  NarrationAudioRenderer,
} from "./sources";

import { buildAudioTimeline } from "./timeline";
import { AudioScheduler } from "./scheduler";

export type AudioRuntimeOptions = {
  runtime: ProductionRuntime;
  context?: AudioContext;
  resolveResource: AudioResourceResolver;
  renderProcedural?: ProceduralAudioRenderer;
  renderNarration?: NarrationAudioRenderer;
  cacheBytes?: number;
  onError?: (error: unknown) => void;
  onPreparedBuffer?: (element: AudioElement, fps: number, buffer: AudioBuffer) => void;
};

export class AudioRuntime {
  readonly mixer: AudioMixer;

  readonly sources: AudioSourceManager;

  readonly scheduler: AudioScheduler;

  private readonly runtime: ProductionRuntime;

  private readonly onPreparedBuffer?: AudioRuntimeOptions["onPreparedBuffer"];
  private readonly onError?: (error: unknown) => void;

  private unsubscribe: (() => void) | null = null;

  private preparation: Promise<void> | null = null;

  private prepared = false;

  private disposed = false;

  constructor(options: AudioRuntimeOptions) {
    this.runtime = options.runtime;

    this.onError = options.onError;
    this.onPreparedBuffer = options.onPreparedBuffer;

    const production = this.runtime.getProduction();

    this.mixer = new AudioMixer(options.context);

    this.sources = new AudioSourceManager({
      context: this.mixer.context,
      resources: production.resources,
      resolveResource: options.resolveResource,
      renderProcedural: options.renderProcedural,
      renderNarration: options.renderNarration,
      cacheBytes: options.cacheBytes,
    });

    this.scheduler = new AudioScheduler(
      this.mixer,
      buildAudioTimeline(production),
      production.settings.fps,
    );

    this.unsubscribe = this.runtime.subscribe((snapshot) => {
      if (!this.prepared || this.disposed) {
        return;
      }

      try {
        this.scheduler.update(snapshot.clock);
      } catch (error) {
        this.scheduler.reset();

        this.onError?.(error);
      }
    });
  }

  async prepare(): Promise<void> {
    if (this.disposed) {
      throw new Error("Audio Runtime has been disposed.");
    }

    if (this.prepared) return;

    if (this.preparation) {
      return this.preparation;
    }

    const production = this.runtime.getProduction();

    const elements = production.scenes.flatMap((scene) => scene.audio);

    this.preparation = this.sources
      .prepare(elements, production.settings.fps)
      .then((buffers) => {
        if (this.disposed) {
          throw new Error("Audio Runtime was disposed during preparation.");
        }

        this.scheduler.setBuffers(buffers);
        if (this.onPreparedBuffer) {
          for (const element of elements) {
            const buffer = buffers.get(element.id);
            if (buffer) this.onPreparedBuffer(element, production.settings.fps, buffer);
          }
        }

        this.prepared = true;

        try {
          this.scheduler.update(this.runtime.getSnapshot().clock);
        } catch (error) {
          this.prepared = false;

          this.scheduler.reset();

          throw error;
        }
      })
      .finally(() => {
        this.preparation = null;
      });

    return this.preparation;
  }

  async unlock(): Promise<void> {
    if (this.disposed) {
      throw new Error("Audio Runtime has been disposed.");
    }

    await this.mixer.resume();

    if (this.disposed) return;

    if (this.prepared) {
      this.scheduler.update(this.runtime.getSnapshot().clock);
    }
  }

  isPrepared(): boolean {
    return this.prepared;
  }

  getDiagnostics() {
    return {
      prepared: this.prepared,
      mixer: this.mixer.getSnapshot(),
      scheduler: this.scheduler.getMetrics(),
      cache: this.sources.cache.getMetrics(),
    };
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;

    this.disposed = true;

    this.prepared = false;

    this.unsubscribe?.();

    this.unsubscribe = null;

    this.scheduler.dispose();

    this.sources.dispose();

    await this.mixer.dispose();
  }
}
