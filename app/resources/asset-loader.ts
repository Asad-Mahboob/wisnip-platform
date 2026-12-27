import type { Resource, AssetResourceSource } from "./types";

import type { PreparedResources } from "./preparation";

import type { AssetUrlResolver } from "./audio-resolver";

import { AssetCache } from "./asset-cache";

export type AssetLoaderOptions = {
  resources: PreparedResources;
  resolveUrl: AssetUrlResolver;
  cacheBytes?: number;
  sharedCache?: AssetCache;
  maxAssetBytes?: number;
  fetcher?: typeof fetch;
};

export type LoadedAsset = {
  resourceId: string;
  revisionId: string;
  mimeType: string;
  byteSize: number;
  buffer: ArrayBuffer;
};

export function getAssetCacheKey(
  resource: Resource,
  source: AssetResourceSource,
): string {
  return JSON.stringify([
    resource.id,
    resource.revisionId,
    source.bucket,
    source.path,
    source.checksum,
  ]);
}

export async function calculateChecksum(buffer: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", buffer);

  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export async function readAssetResponse(
  response: Response,
  expectedBytes: number,
  maxAssetBytes: number,
  assertAvailable: () => void = () => {},
): Promise<ArrayBuffer> {
  if (!Number.isSafeInteger(expectedBytes) || expectedBytes < 0 || expectedBytes > maxAssetBytes) {
    await response.body?.cancel();
    throw new Error("Invalid declared asset size.");
  }
  const length = response.headers.get("content-length");

  if (length !== null && Number(length) > maxAssetBytes) {
    await response.body?.cancel();

    throw new Error("Asset exceeds maximum permitted size.");
  }

  if (!response.body) {
    throw new Error("Asset response has no body.");
  }

  const reader = response.body.getReader();

  const result = new Uint8Array(expectedBytes);

  let received = 0;

  try {
    while (true) {
      assertAvailable();

      const { done, value } = await reader.read();

      if (done) break;

      if (received + value.byteLength > expectedBytes) {
        throw new Error("Asset exceeds its declared byte size.");
      }

      result.set(value, received);

      received += value.byteLength;
    }

    if (received !== expectedBytes) {
      throw new Error(
        `Asset size mismatch: expected ${expectedBytes}, received ${received}.`,
      );
    }

    return result.buffer;
  } catch (error) {
    await reader.cancel().catch(() => {});

    throw error;
  } finally {
    reader.releaseLock();
  }
}

export class AssetLoader {
  readonly cache: AssetCache;

  private readonly ownsCache: boolean;

  private readonly controller = new AbortController();

  private readonly maxAssetBytes: number;

  private readonly fetcher: typeof fetch;

  private disposed = false;

  constructor(private readonly options: AssetLoaderOptions) {
    // Use the shared cache directly when one is provided so that hit/miss
    // tracking is accurate and the cache survives across AssetLoader
    // instances (e.g. scene transitions). Only dispose it when we own it.
    this.cache = options.sharedCache ?? new AssetCache(options.cacheBytes);

    this.ownsCache = !options.sharedCache;

    this.maxAssetBytes = options.maxAssetBytes ?? 128 * 1024 * 1024;

    if (!Number.isSafeInteger(this.maxAssetBytes) || this.maxAssetBytes <= 0) {
      throw new Error("Invalid maximum asset size.");
    }

    this.fetcher = options.fetcher ?? fetch.bind(globalThis);
  }

  private assertAvailable(): void {
    if (this.disposed) {
      throw new Error("Asset loader has been disposed.");
    }

    this.controller.signal.throwIfAborted();
  }

  async load(referenceId: string): Promise<LoadedAsset> {
    this.assertAvailable();

    const prepared = this.options.resources.get(referenceId);

    return this.loadResource(prepared.resolved.resource);
  }

  async loadResource(resource: Resource): Promise<LoadedAsset> {
    this.assertAvailable();

    if (resource.source.type !== "asset") {
      throw new Error(`Resource "${resource.name}" is not a binary asset.`);
    }

    const source = resource.source;

    if (source.byteSize > this.maxAssetBytes) {
      throw new Error(
        `Resource "${resource.name}" exceeds the asset size limit.`,
      );
    }

    const key = getAssetCacheKey(resource, source);

    const buffer = await this.cache.getOrLoad(
      key,

      async () => {
        const shared = this.options.sharedCache?.get(key);
        if (shared) return shared;
        const url = await this.options.resolveUrl(source, resource);

        this.assertAvailable();

        if (!url) {
          throw new Error("Asset URL could not be resolved.");
        }

        const response = await this.fetcher(url, {
          signal: this.controller.signal,
          credentials: "omit",
        });

        if (!response.ok) {
          await response.body?.cancel();

          throw new Error(`Asset download failed: HTTP ${response.status}`);
        }

        const data = await readAssetResponse(response, source.byteSize, this.maxAssetBytes, () => this.assertAvailable());

        this.assertAvailable();

        if (source.checksum) {
          const actual = await calculateChecksum(data);

          if (actual.toLowerCase() !== source.checksum.toLowerCase()) {
            throw new Error(`Checksum mismatch for "${resource.name}".`);
          }
        }

        this.assertAvailable();

        this.options.sharedCache?.set(key, data);
        return data;
      },
    );

    this.assertAvailable();

    return {
      resourceId: resource.id,
      revisionId: resource.revisionId,
      mimeType: source.mimeType,
      byteSize: buffer.byteLength,
      buffer,
    };
  }

  getDiagnostics() {
    return {
      disposed: this.disposed,
      maxAssetBytes: this.maxAssetBytes,
      cache: this.cache.getMetrics(),
    };
  }

  dispose(): void {
    if (this.disposed) return;

    this.disposed = true;

    this.controller.abort();

    if (this.ownsCache) this.cache.dispose();
  }
}
