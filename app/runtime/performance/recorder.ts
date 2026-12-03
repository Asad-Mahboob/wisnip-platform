export class PerformanceRecorder<T> {
  private samples: { elapsedMs: number; value: T }[] = [];
  private startedAt: number | null = null;
  private dropped = 0;
  constructor(private readonly capacity = 1200) {
    if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > 10000)
      throw new RangeError("Invalid capacity");
  }
  start(now: number) {
    if (!Number.isFinite(now)) throw new RangeError("Invalid timestamp");
    this.samples = [];
    this.dropped = 0;
    this.startedAt = now;
  }
  stop() {
    this.startedAt = null;
  }
  record(now: number, value: T) {
    if (this.startedAt === null) return;
    const elapsedMs = now - this.startedAt;
    if (
      !Number.isFinite(elapsedMs) ||
      elapsedMs < 0 ||
      elapsedMs < (this.samples.at(-1)?.elapsedMs ?? 0)
    )
      throw new RangeError("Invalid timestamp");
    this.samples.push({ elapsedMs, value: structuredClone(value) });
    if (this.samples.length > this.capacity) {
      this.samples.shift();
      this.dropped++;
    }
  }
  report() {
    return {
      format: "wisnip-performance-recording",
      version: 1,
      dropped: this.dropped,
      samples: structuredClone(this.samples),
    };
  }
}
