type CacheEntry = {
  buffer: AudioBuffer;
  bytes: number;
};

export type AudioCacheMetrics = {
  entries: number;
  pending: number;
  usedBytes: number;
  maxBytes: number;
  hits: number;
  misses: number;
  evictions: number;
};

export class AudioBufferCache {
  private entries = new Map<string, CacheEntry>();

  private pending = new Map<string, Promise<AudioBuffer>>();

  private usedBytes = 0;

  private hits = 0;
  private misses = 0;
  private evictions = 0;

  private generation = 0;
  private disposed = false;

  readonly maxBytes: number;

  constructor(maxBytes = 128 * 1024 * 1024) {
    if (!Number.isFinite(maxBytes) || maxBytes <= 0) {
      throw new Error("Audio cache capacity must be positive.");
    }

    this.maxBytes = maxBytes;
  }

  private estimateBytes(buffer: AudioBuffer): number {
    return (
      buffer.length * buffer.numberOfChannels * Float32Array.BYTES_PER_ELEMENT
    );
  }

  get(key: string): AudioBuffer | undefined {
    const entry = this.entries.get(key);

    if (!entry) {
      this.misses++;
      return undefined;
    }

    this.hits++;

    this.entries.delete(key);
    this.entries.set(key, entry);

    return entry.buffer;
  }

  set(key: string, buffer: AudioBuffer): void {
    if (this.disposed) return;

    const bytes = this.estimateBytes(buffer);

    this.delete(key);

    if (bytes > this.maxBytes) {
      return;
    }

    while (this.usedBytes + bytes > this.maxBytes) {
      const oldest = this.entries.keys().next();

      if (oldest.done) break;

      this.delete(oldest.value);

      this.evictions++;
    }

    this.entries.set(key, {
      buffer,
      bytes,
    });

    this.usedBytes += bytes;
  }

  async getOrLoad(
    key: string,
    loader: () => Promise<AudioBuffer>,
  ): Promise<AudioBuffer> {
    if (this.disposed) {
      throw new Error("Audio cache has been disposed.");
    }

    const cached = this.get(key);

    if (cached) return cached;

    const existing = this.pending.get(key);

    if (existing) return existing;

    const generation = this.generation;

    const task = Promise.resolve()
      .then(loader)
      .then((buffer) => {
        if (!this.disposed && generation === this.generation) {
          this.set(key, buffer);
        }

        return buffer;
      })
      .finally(() => {
        if (this.pending.get(key) === task) {
          this.pending.delete(key);
        }
      });

    this.pending.set(key, task);

    return task;
  }

  delete(key: string): boolean {
    const entry = this.entries.get(key);

    if (!entry) return false;

    this.usedBytes -= entry.bytes;

    return this.entries.delete(key);
  }

  clear(): void {
    this.generation++;

    this.entries.clear();
    this.pending.clear();

    this.usedBytes = 0;
  }

  getMetrics(): AudioCacheMetrics {
    return {
      entries: this.entries.size,
      pending: this.pending.size,

      usedBytes: this.usedBytes,
      maxBytes: this.maxBytes,

      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
    };
  }

  dispose(): void {
    this.disposed = true;

    this.clear();
  }
}
