import { calculateChecksum, readAssetResponse } from "../../resources/asset-loader";
import { narrationKey, narrationSettings } from "./narration/prepared";
import type { AudioElement, ResourceReference } from "../../production/types";

import { AudioBufferCache } from "./buffer-cache";

export type ResolvedAudioResource = {
  url: string;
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

  constructor(options: AudioSourceOptions) {
    this.context = options.context;

    this.resolveResource = options.resolveResource;

    this.renderProcedural = options.renderProcedural;

    this.renderNarration = options.renderNarration;

    this.cache = new AudioBufferCache(options.cacheBytes);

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

    return this.cache.getOrLoad(key, async () => {
      const response = await fetch(resource.url, {
        signal: this.abortController.signal,
      });

      if (!response.ok) {
        throw new Error(`Audio loading failed: ${response.status}`);
      }

      const bytes = resource.byteSize === undefined ? await response.arrayBuffer()
        : await readAssetResponse(response, resource.byteSize, 64 * 1024 * 1024, () => this.assertAvailable());
      if (resource.checksum && await calculateChecksum(bytes) !== resource.checksum.toLowerCase())
        throw new Error("The saved audio asset failed checksum verification.");

      this.assertAvailable();

      const buffer = await this.context.decodeAudioData(bytes);

      this.assertAvailable();

      return buffer;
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
