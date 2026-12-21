import { calculateChecksum, readAssetResponse } from "../../resources/asset-loader";
import { narrationKey, narrationSettings } from "./narration/prepared";
import type { AudioElement, ResourceReference } from "../../production/types";

import { AudioBufferCache } from "./buffer-cache";

export type ResolvedAudioResource = ({ url: string } | { resolveUrl: (refresh?: boolean) => Promise<string> }) & {
  cacheKey: string;
  byteSize?: number;
  checksum?: string | null;
};

export type AudioResourceResolver = (
  reference: ResourceReference,
) => Promise<ResolvedAudioResource>;

export type ProceduralAudioRequest = {
  element: AudioElement;
  fps: number;
  sampleRate: number;
  signal?: AbortSignal;
};

export type ProceduralAudioRenderer = (
  request: ProceduralAudioRequest,
) => Promise<AudioBuffer>;

export type NarrationAudioRequest = {
  element: AudioElement;
  fps: number;
  context: BaseAudioContext;
};

export type NarrationAudioRenderer = (
  request: NarrationAudioRequest,
) => Promise<AudioBuffer>;

export type AudioSourceOptions = {
  context: BaseAudioContext;
  resources: ResourceReference[];
  resolveResource: AudioResourceResolver;
  renderProcedural?: ProceduralAudioRenderer;
  renderNarration?: NarrationAudioRenderer;
  cacheBytes?: number;
  sharedAssetCache?: AudioBufferCache;
  onState?: (state: string, detail?: string) => void;
};

export class AudioSourceManager {
  readonly cache: AudioBufferCache;

  private readonly context: BaseAudioContext;

  private readonly resources = new Map<string, ResourceReference>();

  private readonly resolveResource: AudioResourceResolver;

  private readonly renderProcedural?: ProceduralAudioRenderer;

  private readonly renderNarration?: NarrationAudioRenderer;

  private readonly abortController = new AbortController();

  private disposed = false;
  private readonly sharedAssetCache?: AudioBufferCache;
  private readonly onState?: AudioSourceOptions["onState"];

  constructor(options: AudioSourceOptions) {
    this.context = options.context;

    this.resolveResource = options.resolveResource;

    this.renderProcedural = options.renderProcedural;

    this.renderNarration = options.renderNarration;

    this.cache = new AudioBufferCache(options.cacheBytes);
    this.sharedAssetCache = options.sharedAssetCache;
    this.onState = options.onState;

    for (const resource of options.resources) {
      this.resources.set(resource.id, resource);
    }
  }

  private assertAvailable(): void {
    if (this.disposed) {
      throw new Error("Audio source manager has been disposed.");
    }
  }

  private async loadResource(referenceId: string): Promise<AudioBuffer> {
    this.assertAvailable();

    const reference = this.resources.get(referenceId);

    if (!reference) {
      throw new Error(`Unknown audio resource: ${referenceId}`);
    }

    const resource = await this.resolveResource(reference);

    this.assertAvailable();

    const key = JSON.stringify([
      "resource",
      reference.resourceId,
      reference.revisionId,
      resource.cacheKey,
      this.context.sampleRate,
    ]);

    const load = async () => {
      const transfer = new AbortController();
      const cancel = () => transfer.abort(this.abortController.signal.reason);
      this.assertAvailable();
      this.abortController.signal.addEventListener("abort", cancel, { once: true });
      let timer: ReturnType<typeof setTimeout> | undefined;
      const checkTransfer = () => {
        this.assertAvailable();
        clearTimeout(timer);
        timer = setTimeout(() => transfer.abort(new Error("Audio asset transfer stalled.")), 15_000);
      };
      let started: number;
      let bytes: ArrayBuffer;
      try {
        const url = "url" in resource ? resource.url : await resource.resolveUrl();
        this.assertAvailable();
        started = performance.now();
        checkTransfer();
        const download = (url: string) => fetch(url, {
          signal: transfer.signal, credentials: "omit", priority: this.onState ? "high" : "auto",
        });
        let response = await download(url);
        if (this.onState && "resolveUrl" in resource && [401, 403].includes(response.status)) {
          clearTimeout(timer);
          await response.body?.cancel();
          this.onState("url-refresh");
          const renewed = await resource.resolveUrl(true);
          started = performance.now();
          checkTransfer();
          response = await download(renewed);
        }
        if (!response.ok) throw new Error("Audio download failed (HTTP " + response.status + ").");
        const headersAt = performance.now();
        bytes = resource.byteSize === undefined ? await response.arrayBuffer()
          : await readAssetResponse(response, resource.byteSize, 64 * 1024 * 1024, checkTransfer);
        this.onState?.("transfer-timing", Math.round(headersAt - started) + " ms to headers, " +
          Math.round(performance.now() - headersAt) + " ms reading body");
      } finally {
        clearTimeout(timer);
        this.abortController.signal.removeEventListener("abort", cancel);
      }
      this.onState?.("download", bytes.byteLength + " bytes in " + Math.round(performance.now() - started) + " ms");

      if (resource.checksum && await calculateChecksum(bytes) !== resource.checksum.toLowerCase())
        throw new Error("The saved audio asset failed checksum verification.");

      this.assertAvailable();

      const decodeStart = performance.now();
      let decodeTimer: ReturnType<typeof setTimeout> | undefined;
      let buffer: AudioBuffer;
      try {
        const decoding = this.context.decodeAudioData(bytes);
        buffer = this.onState ? await Promise.race([
          decoding,
          new Promise<never>((_, reject) => {
            decodeTimer = setTimeout(() => reject(new Error("Audio decoding timed out.")), 10_000);
          }),
        ]) : await decoding;
      } catch (error) {
        throw new Error("Audio decoding failed.", { cause: error });
      } finally {
        clearTimeout(decodeTimer);
      }
      this.onState?.("decoded", Math.round(performance.now() - decodeStart) + " ms");

      this.assertAvailable();

      return buffer;
    };
    return this.cache.getOrLoad(key, async () => {
      const shared = this.sharedAssetCache;
      if (!shared) return load();
      const cached = shared.get(key);
      if (cached) { this.onState?.("cache-hit"); return cached; }
      const loadForPlayback = () => load().catch(error => {
        if (this.disposed) throw new DOMException("Audio preparation was cancelled.", "AbortError");
        throw error;
      });
      try {
        return await shared.getOrLoad(key, loadForPlayback);
      } catch (error) {
        // A nearby player can unmount while we are waiting for its transfer.
        this.assertAvailable();
        if (!(error instanceof DOMException) || error.name !== "AbortError") throw error;
        return shared.getOrLoad(key, loadForPlayback);
      }
    });
  }

  async resolve(element: AudioElement, fps: number): Promise<AudioBuffer> {
    this.assertAvailable();

    const source = element.source;

    switch (source.type) {
      case "resource":
        return this.loadResource(source.resourceRefId);

      case "narration": {
        if (source.preparedResourceRefId) {
          if (!source.preparedKey || source.preparedKey === await narrationKey(narrationSettings(element)))
            return this.loadResource(source.preparedResourceRefId);
          throw new Error(`Narration settings changed for "${element.name}". Prepare the clip again.`);
        }

        const render = this.renderNarration;

        if (!render) {
          throw new Error(`Narration "${element.name}" has not been prepared.`);
        }

        const key = JSON.stringify([
          "narration",
          source.text,
          source.voice,
          source.language,
          element.properties,
          this.context.sampleRate,
        ]);

        return this.cache.getOrLoad(key, async () => {
          const buffer = await render({
            element,
            fps,
            context: this.context,
          });

          this.assertAvailable();

          return buffer;
        });
      }

      case "code": {
        const render = this.renderProcedural;

        if (!render) {
          throw new Error("Procedural audio renderer is not configured.");
        }

        const key = JSON.stringify([
          "procedural",
          source.code,
          element.durationInFrames,
          element.properties,
          fps,
          this.context.sampleRate,
        ]);

        return this.cache.getOrLoad(key, async () => {
          const buffer = await render({
            element,
            fps,
            sampleRate: this.context.sampleRate,
            signal: this.abortController.signal,
          });

          this.assertAvailable();

          return buffer;
        });
      }
    }
  }

  private validateDuration(
    element: AudioElement,
    buffer: AudioBuffer,
    fps: number,
  ): void {
    if (element.source.type !== "narration") {
      return;
    }

    const available = element.durationInFrames / fps;

    const required = Math.max(0, buffer.duration - element.offsetInSeconds);

    const tolerance = 1 / fps;

    if (required > available + tolerance) {
      const requiredFrames = Math.ceil(required * fps);

      throw new Error(
        `Narration "${element.name}" requires ` +
          `${requiredFrames} frames but only ` +
          `${element.durationInFrames} are allocated. ` +
          `Extend the audio element or shorten the script.`,
      );
    }
  }

  async prepare(
    elements: AudioElement[],
    fps: number,
    maximumBytes = 256 * 1024 * 1024,
  ): Promise<Map<string, AudioBuffer>> {
    this.assertAvailable();

    const prepared = new Map<string, AudioBuffer>();
    const counted = new Set<AudioBuffer>();
    let bytes = 0;

    for (const element of elements) {
      this.assertAvailable();

      if (!element.enabled) continue;

      const buffer = await this.resolve(element, fps);

      this.assertAvailable();

      this.validateDuration(element, buffer, fps);
      if (!counted.has(buffer)) {
        counted.add(buffer);
        bytes += buffer.length * buffer.numberOfChannels * 4;
        if (bytes > maximumBytes) throw new Error("The decoded audio mix exceeds the preparation memory limit.");
      }

      prepared.set(element.id, buffer);
    }

    return prepared;
  }

  dispose(): void {
    if (this.disposed) return;

    this.disposed = true;

    this.abortController.abort();

    this.cache.dispose();

    this.resources.clear();
  }
}
