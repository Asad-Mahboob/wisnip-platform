import type { FrameSample, FrameMetrics } from './types';
export class FrameMonitor {
  private samples: FrameSample[] = [];
  private next = 0;
  private ticks: number[] = [];
  constructor(private readonly capacity = 240) {
    if (!Number.isSafeInteger(capacity) || capacity < 2 || capacity > 10000) throw new RangeError('Invalid sample capacity');
  }
  record(sample: FrameSample): void {
    for (const value of Object.values(sample)) if (!Number.isFinite(value) || value < 0) throw new RangeError('Invalid frame sample');
    if (!Number.isSafeInteger(sample.replacedFrames)) throw new RangeError('Invalid replacement count');
    const previous = this.samples[(this.next + this.capacity - 1) % this.capacity];
    if (previous && sample.timestampMs < previous.timestampMs) throw new RangeError('Non-monotonic timestamp');
    this.samples[this.next] = { ...sample };
    this.next = (this.next + 1) % this.capacity;
  }
  /** Records a playback clock tick on the page (the cadence at which frames can be requested). */
  tick(now: number): void {
    if (!Number.isFinite(now)) return;
    const last = this.ticks[this.ticks.length - 1];
    if (last !== undefined && now < last) this.ticks = [];
    this.ticks.push(now);
    if (this.ticks.length > 120) this.ticks.shift();
  }
  snapshot(): FrameMetrics {
    const t = this.ticks;
    const hostTickFps = t.length > 1 && t[t.length - 1] > t[0] ? (t.length - 1) * 1000 / (t[t.length - 1] - t[0]) : null;
    const n = this.samples.length;
    const oldest = n === this.capacity ? this.next : 0;
    const newest = (this.next + this.capacity - 1) % this.capacity;
    const span = n > 1 ? this.samples[newest].timestampMs - this.samples[oldest].timestampMs : 0;
    const sorted = this.samples.map(s => s.roundTripMs).sort((a,b)=>a-b);
    return { samples:n, acknowledgementFps: span > 0 ? (n-1)*1000/span : null, meanRenderMs: n ? this.samples.reduce((a,s)=>a+s.renderTimeMs,0)/n : null, p95RoundTripMs: n ? sorted[Math.ceil(n*.95)-1] : null, replacedFrames: this.samples.reduce((a,s)=>a+s.replacedFrames,0), hostTickFps };
  }
  reset(): void { this.samples = []; this.next = 0; this.ticks = []; }
}
