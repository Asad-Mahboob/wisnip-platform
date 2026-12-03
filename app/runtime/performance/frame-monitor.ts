import type { FrameSample, FrameMetrics } from './types';
export class FrameMonitor {
  private samples: FrameSample[] = [];
  constructor(private readonly capacity = 240) {
    if (!Number.isSafeInteger(capacity) || capacity < 2 || capacity > 10000) throw new RangeError('Invalid sample capacity');
  }
  record(sample: FrameSample): void {
    for (const value of Object.values(sample)) if (!Number.isFinite(value) || value < 0) throw new RangeError('Invalid frame sample');
    if (!Number.isSafeInteger(sample.replacedFrames)) throw new RangeError('Invalid replacement count');
    const previous = this.samples[this.samples.length - 1];
    if (previous && sample.timestampMs < previous.timestampMs) throw new RangeError('Non-monotonic timestamp');
    this.samples.push({...sample});
    if (this.samples.length > this.capacity) this.samples.shift();
  }
  snapshot(): FrameMetrics {
    const n = this.samples.length;
    const span = n > 1 ? this.samples[n-1].timestampMs - this.samples[0].timestampMs : 0;
    const sorted = this.samples.map(s => s.roundTripMs).sort((a,b)=>a-b);
    return { samples:n, acknowledgementFps: span > 0 ? (n-1)*1000/span : null, meanRenderMs: n ? this.samples.reduce((a,s)=>a+s.renderTimeMs,0)/n : null, p95RoundTripMs: n ? sorted[Math.ceil(n*.95)-1] : null, replacedFrames: this.samples.reduce((a,s)=>a+s.replacedFrames,0) };
  }
  reset(): void { this.samples = []; }
}
