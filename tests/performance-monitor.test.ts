import { describe, expect, it } from 'vitest';
import { PerformanceMonitor, FrameMonitor, createPerformanceReport } from '../app/runtime/performance';
const sample = (timestampMs: number) => ({timestampMs, renderTimeMs: 5, roundTripMs: 10, replacedFrames: 1});
describe('Performance foundation', () => {
  it('reports missing measurements honestly', () => { const m = new PerformanceMonitor(); expect(m.snapshot().frames.acknowledgementFps).toBeNull(); expect(m.snapshot().audio).toBeNull(); });
  it('measures acknowledgement cadence', () => { const m = new FrameMonitor(); m.record(sample(0)); m.record(sample(40)); expect(m.snapshot().acknowledgementFps).toBe(25); });
  it('bounds history', () => { const m = new FrameMonitor(2); [0,40,80].forEach(t=>m.record(sample(t))); expect(m.snapshot().samples).toBe(2); expect(m.snapshot().replacedFrames).toBe(2); });
  it('computes latency percentile', () => { const m = new FrameMonitor(); m.record(sample(0)); m.record({...sample(40),roundTripMs:30}); expect(m.snapshot().p95RoundTripMs).toBe(30); });
  it('rejects invalid samples', () => { const m = new FrameMonitor(); expect(()=>m.record(sample(NaN))).toThrow(); });
  it('rejects backwards timestamps', () => { const m = new FrameMonitor(); m.record(sample(40)); expect(()=>m.record(sample(0))).toThrow(); });
  it('rejects invalid capacity', () => { expect(()=>new FrameMonitor(0)).toThrow(); });
  it('tracks signed audio drift', () => { const m = new PerformanceMonitor(); m.audio.record({driftMs:-10,resynchronizations:1,activeNodes:2,missingBuffers:0}); expect(m.snapshot().audio?.driftMs).toBe(-10); });
  it('rejects invalid audio counters', () => { const m = new PerformanceMonitor(); expect(()=>m.audio.record({driftMs:0,resynchronizations:-1,activeNodes:0,missingBuffers:0})).toThrow(); });
  it('computes cache hit rate', () => { const m = new PerformanceMonitor(); m.resources.record({cachedResources:2,pendingRequests:0,cacheHits:3,cacheMisses:1}); expect(m.snapshot().resources?.cacheHitRate).toBe(.75); });
  it('resets observations', () => { const m = new PerformanceMonitor(); m.frames.record(sample(0)); m.reset(); expect(m.snapshot().frames.samples).toBe(0); });
  it('creates serializable versioned reports', () => { const m = new PerformanceMonitor(); expect(JSON.parse(JSON.stringify(createPerformanceReport(m,'test'))).version).toBe(1); });
  it('includes the entry wait and counts only acknowledgements during playback', () => {
    const monitor = new PerformanceMonitor();
    monitor.enterScene('second', 'Second', 30, 100, 100);
    monitor.acknowledgeScene(29, 150, true);
    monitor.acknowledgeScene(30, 650, false);
    monitor.acknowledgeScene(31, 700, true);
    monitor.acknowledgeScene(32, 1200, true);
    monitor.acknowledgeScene(33, 3000, true);
    const [entry] = monitor.snapshot().sceneEntries;
    expect(entry.firstAckMs).toBe(550);
    expect(entry.windows.map(window => window.acknowledgedFrames)).toEqual([0, 1, 2, 3]);
  });
});
