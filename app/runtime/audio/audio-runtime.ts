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
  deferPreloadWhenMuted?: boolean;
  sharedAssetCache?: import("./buffer-cache").AudioBufferCache;
  onBuffering?: (buffering: boolean) => void;
  onState?: (state: string, detail?: string) => void;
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
  private readonly schedulerFps: number;
  private readonly onBuffering?: AudioRuntimeOptions["onBuffering"];
  private readonly loaded = new Map<string, AudioBuffer>();
  private windowBytes = 0;
  private readonly bufferUsers = new Map<AudioBuffer, number>();
  private readonly loading = new Set<string>();
  private readonly failed = new Set<string>();
  private readonly contextState: () => void;
  private outputEnabled = true;
  private readonly deferPreloadWhenMuted: boolean;
  private readonly onState?: AudioRuntimeOptions["onState"];
  private buffering = false;
  private blockedByFailure = false;
  private nextWindowTime = -Infinity;
  private previousTime = -Infinity;

  constructor(options: AudioRuntimeOptions) {
    this.runtime = options.runtime;
    this.deferPreloadWhenMuted = options.deferPreloadWhenMuted ?? false;

    this.onError = options.onError;
    this.onBuffering = options.onBuffering;
    this.onState = options.onState;
    this.onPreparedBuffer = options.onPreparedBuffer;

    const production = this.runtime.getProductionRef();

    this.mixer = new AudioMixer(options.context);

    this.sources = new AudioSourceManager({
      context: this.mixer.context,
      resources: production.resources,
      resolveResource: options.resolveResource,
      renderProcedural: options.renderProcedural,
      renderNarration: options.renderNarration,
      cacheBytes: options.cacheBytes,
      sharedAssetCache: options.sharedAssetCache,
      onState: options.onState,
    });

    this.schedulerFps = production.settings.fps;
    this.scheduler = new AudioScheduler(
      this.mixer,
      buildAudioTimeline(production),
      production.settings.fps,
    );

    this.contextState = () => {
      if (this.disposed) return;
      this.onState?.("context", this.mixer.context.state);
      this.syncOutput();
    };
    this.mixer.context.addEventListener?.("statechange", this.contextState);
    this.unsubscribe = this.runtime.subscribe((snapshot) => {
      if (!this.prepared || this.disposed) {
        return;
      }

      try {
        if (this.onBuffering) {
          const { time, playbackRate } = snapshot.clock;
          const jumped = time < this.previousTime || time - this.previousTime > .5;
          this.previousTime = time;
          if (jumped || time >= this.nextWindowTime) {
            this.nextWindowTime = time + .25;
            this.refreshWindow(time, playbackRate);
          }
          if (this.buffering || !this.outputEnabled) return;
        }
        const correction = this.scheduler.update(snapshot.clock);
        if (correction) this.runtime.clock.correct(correction);
      } catch (error) {
        this.scheduler.reset();

        this.onError?.(error);
      }
    });
  }

  private setBuffering(value: boolean): void {
    if (this.buffering === value) return;
    this.buffering = value;
    if (value) this.runtime.holdForBuffering();
    this.onBuffering?.(value);
    if (!value) this.runtime.resumeBuffered();
  }

  private refreshWindow(time: number, rate: number): void {
    const imminent = this.scheduler.getUpcoming(time, time + .5 * rate);
    const needsAudio = this.outputEnabled && this.mixer.context.state === "running";
    const blockedByFailure = needsAudio && imminent.some(item => this.failed.has(item.id));
    if (blockedByFailure !== this.blockedByFailure) {
      this.blockedByFailure = blockedByFailure;
      this.onState?.(blockedByFailure ? "required-clip-failed" : "required-clip-recovering");
    }
    this.setBuffering(needsAudio && imminent.some(item => !this.loaded.has(item.id)));

    if (!this.outputEnabled && this.deferPreloadWhenMuted) return;

    const window = this.scheduler.getUpcoming(Math.max(0, time - 1), time + 6 * rate);
    const retained = new Set(window.map(item => item.id));
    this.scheduler.retainBuffers(retained);
    for (const [id, buffer] of this.loaded) {
      if (!retained.has(id)) {
        this.loaded.delete(id);
        const users = this.bufferUsers.get(buffer)!;
        if (users === 1) {
          this.bufferUsers.delete(buffer);
          this.windowBytes -= this.bufferBytes(buffer);
        } else {
          this.bufferUsers.set(buffer, users - 1);
        }
      }
    }
    for (const id of this.failed) if (!retained.has(id)) this.failed.delete(id);
    for (const item of window) {
      if (this.loading.size >= 2) break;
      if (item.endTime <= time || this.loaded.has(item.id) || this.loading.has(item.id) || this.failed.has(item.id)) continue;
      this.loadClip(item);
    }
  }

  private loadClip(next: ReturnType<AudioScheduler["getUpcoming"]>[number]): void {
    this.loading.add(next.id);
    this.onState?.("clip-prepare", next.id);
    void this.sources.prepare([next.element], this.schedulerFps)
      .then(buffers => {
        if (this.disposed) return;
        const clock = this.runtime.clock.getSnapshot();
        if (next.endTime <= clock.time - 1 || next.startTime >= clock.time + 6 * clock.playbackRate) return;
        for (const [id, buffer] of buffers) {
          this.remember(id, buffer);
          this.scheduler.setBuffer(id, buffer);
          this.onPreparedBuffer?.(next.element, this.schedulerFps, buffer);
        }
        if (buffers.size) {
          this.onState?.("clip-ready", next.id);
        }
      })
      .catch(error => {
        if (!this.disposed) {
          this.failed.add(next.id);
          this.onState?.("clip-failed", next.id);
          this.onError?.(error);
        }
      }).finally(() => {
        this.loading.delete(next.id);
        if (this.disposed) return;
        const clock = this.runtime.clock.getSnapshot();
        this.refreshWindow(clock.time, clock.playbackRate);
      });
  }

  private bufferBytes(buffer: AudioBuffer) {
    return buffer.length * buffer.numberOfChannels * Float32Array.BYTES_PER_ELEMENT;
  }

  private remember(id: string, buffer: AudioBuffer) {
    const users = this.bufferUsers.get(buffer) ?? 0;
    const next = this.windowBytes + (users ? 0 : this.bufferBytes(buffer));
    if (next > 256 * 1024 * 1024) throw new Error("The active audio window exceeds the preparation memory limit.");
    this.windowBytes = next;
    this.loaded.set(id, buffer);
    this.bufferUsers.set(buffer, users + 1);
  }

  async prepare(): Promise<void> {
    if (this.disposed) {
      throw new Error("Audio Runtime has been disposed.");
    }

    if (this.prepared) return;

    if (this.preparation) {
      return this.preparation;
    }

    const clock = this.runtime.clock.getSnapshot();
    if (this.onBuffering) {
      this.prepared = true;
      this.onState?.("context", this.mixer.context.state);
      this.refreshWindow(clock.time, clock.playbackRate);
      return;
    }
    const production = this.runtime.getProductionRef();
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
          const current = this.runtime.clock.getSnapshot();
          if (!this.buffering) this.scheduler.update(current);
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

  setOutputEnabled(enabled: boolean): void {
    if (this.outputEnabled === enabled) return;
    this.outputEnabled = enabled;
    this.syncOutput();
  }

  private syncOutput(): void {
    if (!this.outputEnabled) this.scheduler.reset();
    this.mixer.setOutputConnected(this.outputEnabled);
    if (!this.prepared) return;
    const clock = this.runtime.clock.getSnapshot();
    if (this.onBuffering) this.refreshWindow(clock.time, clock.playbackRate);
    if (!this.buffering && this.outputEnabled) this.scheduler.update(this.runtime.clock.getSnapshot());
  }

  private interactionSounds = new Set<{ stop: () => void }>();
  private interactionSoundTimes: number[] = [];

  /**
   * Plays an interaction-only clip outside the timeline (Interactive Timeline ambience while a checkpoint
   * blocks, or a one-shot effect requested by production code). Bounded: at most 4 concurrent sounds and
   * 10 starts per second. Returns a stop function, or null when refused.
   */
  playInteractionSound(elementId: string, options: { loop?: boolean } = {}): (() => void) | null {
    if (this.disposed) return null;
    const production = this.runtime.getProductionRef();
    const element = production.scenes.flatMap((scene) => scene.audio).find((clip) => clip.id === elementId);
    if (!element || element.properties?.interactionOnly !== true) return null;
    const now = performance.now();
    this.interactionSoundTimes = this.interactionSoundTimes.filter((time) => now - time < 1000);
    if (this.interactionSounds.size >= 4 || this.interactionSoundTimes.length >= 10) return null;
    this.interactionSoundTimes.push(now);
    let stopped = false;
    let source: AudioBufferSourceNode | null = null;
    let gain: GainNode | null = null;
    const handle = {
      stop: () => {
        if (stopped) return;
        stopped = true;
        this.interactionSounds.delete(handle);
        try { source?.stop(); } catch { /* not started */ }
        source?.disconnect();
        gain?.disconnect();
      },
    };
    this.interactionSounds.add(handle);
    void this.sources.resolve(element, this.schedulerFps).then((buffer) => {
      if (stopped || this.disposed) return;
      const context = this.mixer.context;
      source = context.createBufferSource();
      source.buffer = buffer;
      source.loop = options.loop ?? element.loop;
      gain = context.createGain();
      gain.gain.value = Math.max(0, Math.min(4, element.volume));
      source.connect(gain).connect(this.mixer.getInput(element.category));
      source.onended = () => handle.stop();
      source.start();
    }).catch((error) => {
      handle.stop();
      this.onState?.("interaction-sound-failed", error instanceof Error ? error.message : String(error));
    });
    return handle.stop;
  }

  stopInteractionSounds(): void {
    for (const sound of [...this.interactionSounds]) sound.stop();
  }

  isBuffering(): boolean {
    return this.buffering;
  }

  resetForDiscontinuity(): void {
    this.nextWindowTime = -Infinity;
    this.scheduler.reset();
  }

  async unlock(retry = false): Promise<void> {
    if (this.disposed) {
      throw new Error("Audio Runtime has been disposed.");
    }

    if (retry && this.onBuffering) {
      this.failed.clear();
      const clock = this.runtime.clock.getSnapshot();
      if (this.prepared) this.refreshWindow(clock.time, clock.playbackRate);
    }
    await this.mixer.resume();

    if (this.disposed) return;

    this.syncOutput();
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
    this.stopInteractionSounds();
    if (this.disposed) return;

    this.disposed = true;

    this.prepared = false;

    this.unsubscribe?.();

    this.unsubscribe = null;

    this.mixer.context.removeEventListener?.("statechange", this.contextState);
    this.loaded.clear();
    this.bufferUsers.clear();
    this.scheduler.dispose();

    this.sources.dispose();

    await this.mixer.dispose();
  }
}
