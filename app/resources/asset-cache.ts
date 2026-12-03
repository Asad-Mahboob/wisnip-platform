export type AssetCacheMetrics = {
  entries: number;
  bytes: number;
  maxBytes: number;
  hits: number;
  misses: number;
  pending: number;
  evictions: number;
};

export class AssetCache {
  private readonly entries = new Map<string, ArrayBuffer>();

  private readonly pending = new Map<string, Promise<ArrayBuffer>>();

  private bytes = 0;
  private hits = 0;
  private misses = 0;
  private evictions = 0;
  private generation = 0;
  private disposed = false;

  constructor(private readonly maxBytes = 128 * 1024 * 1024) {
    if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
      throw new Error("Invalid asset cache budget.");
    }
  }

  private assertAvailable(): void {
    if (this.disposed) {
      throw new Error("Asset cache has been disposed.");
    }
  }

  get(key: string): ArrayBuffer | undefined {
    this.assertAvailable();

    const buffer = this.entries.get(key);

    if (!buffer) return undefined;

    this.entries.delete(key);
    this.entries.set(key, buffer);

    return buffer.slice(0);
  }

  set(key: string, buffer: ArrayBuffer): void {
    this.assertAvailable();

    const previous = this.entries.get(key);

    if (previous) {
      this.bytes -= previous.byteLength;
      this.entries.delete(key);
    }

    if (buffer.byteLength > this.maxBytes) {
      return;
    }

    while (this.bytes + buffer.byteLength > this.maxBytes) {
      const oldest = this.entries.keys().next().value;

      if (oldest === undefined) break;

      const entry = this.entries.get(oldest)!;

      this.bytes -= entry.byteLength;
      this.entries.delete(oldest);
      this.evictions++;
    }

    const copy = buffer.slice(0);

    this.entries.set(key, copy);
    this.bytes += copy.byteLength;
  }

  async getOrLoad(
    key: string,
    loader: () => Promise<ArrayBuffer>,
  ): Promise<ArrayBuffer> {
    this.assertAvailable();

    const cached = this.get(key);

    if (cached) {
      this.hits++;
      return cached;
    }

    const existing = this.pending.get(key);

    if (existing) {
      this.hits++;
      return (await existing).slice(0);
    }

    this.misses++;

    const generation = this.generation;

    const task = Promise.resolve()
      .then(loader)
      .then((buffer) => {
        this.assertAvailable();

        if (generation !== this.generation) {
          throw new Error("Asset cache was cleared during loading.");
        }

        this.set(key, buffer);

        return buffer;
      })
      .finally(() => {
        if (this.pending.get(key) === task) {
          this.pending.delete(key);
        }
      });

    this.pending.set(key, task);

    return (await task).slice(0);
  }

  getMetrics(): AssetCacheMetrics {
    return {
      entries: this.entries.size,
      bytes: this.bytes,
      maxBytes: this.maxBytes,
      hits: this.hits,
      misses: this.misses,
      pending: this.pending.size,
      evictions: this.evictions,
    };
  }

  clear(): void {
    this.generation++;

    this.entries.clear();
    this.pending.clear();

    this.bytes = 0;
  }

  dispose(): void {
    if (this.disposed) return;

    this.disposed = true;

    this.clear();
  }
}
