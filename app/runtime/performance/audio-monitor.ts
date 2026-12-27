import type { AudioMetrics } from './types';
export class AudioMonitor {
  private latest: AudioMetrics | null = null;
  record(value: AudioMetrics): void {
    if (!Number.isFinite(value.driftMs)) throw new RangeError('Invalid drift');
    for (const n of [value.resynchronizations,value.activeNodes,value.missingBuffers]) if (!Number.isSafeInteger(n)||n<0) throw new RangeError('Invalid audio counter');
    if (value.clockCorrections !== undefined && !Number.isSafeInteger(value.clockCorrections)) throw new RangeError('Invalid clock corrections counter');
    this.latest = {...value};
  }
  snapshot(): AudioMetrics | null { return this.latest ? {...this.latest} : null; }
  reset(): void { this.latest = null; }
}
