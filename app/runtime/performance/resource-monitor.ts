import type { ResourceMetrics } from './types';
export class ResourceMonitor {
  private latest: ResourceMetrics | null = null;
  record(value: ResourceMetrics): void {
    for (const n of Object.values(value)) if (!Number.isSafeInteger(n)||n<0) throw new RangeError('Invalid resource counter');
    this.latest = {...value};
  }
  snapshot() {
    if (!this.latest) return null;
    const {cacheHits,cacheMisses} = this.latest;
    return {...this.latest, cacheHitRate: cacheHits+cacheMisses ? cacheHits/(cacheHits+cacheMisses) : null};
  }
  reset(): void { this.latest = null; }
}
