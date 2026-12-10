import type { PerformanceMonitor } from "./performance-monitor";

export type PerformanceFinding = { code: string; message: string };
export function detectBottlenecks(metrics: ReturnType<PerformanceMonitor["snapshot"]>, fps: number, playbackRate = 1): PerformanceFinding[] {
  const findings: PerformanceFinding[] = [];
  if (!Number.isFinite(fps) || fps <= 0 || !Number.isFinite(playbackRate) || playbackRate <= 0) return findings;
  const target = Math.min(fps * playbackRate, 60);
  const budget = 1000 / target;
  const f = metrics.frames;
  if (f.hostTickFps != null && f.hostTickFps < target * 0.8)
    findings.push({code:"host-scheduling",message:"The page schedules frames below the target rate: other main-thread work on the page, not sandbox rendering, limits the acknowledgement rate."});
  if (f.samples >= 10) {
    if (f.acknowledgementFps !== null && f.acknowledgementFps < target * 0.8) findings.push({code:"low-ack-rate",message:"Acknowledgement rate is below the reference playback target."});
    if (f.meanRenderMs !== null && f.meanRenderMs > budget) findings.push({code:"render-cost",message:"Mean render commit time exceeds the reference frame budget."});
    if (f.p95RoundTripMs !== null && f.p95RoundTripMs > budget * 2) findings.push({code:"transport-latency",message:"High frame round-trip latency."});
    if (f.replacedFrames > 0) findings.push({code:"frame-replacement",message:"Pending render requests were replaced before submission."});
  }
  if (metrics.audio && Math.abs(metrics.audio.driftMs) > 80) findings.push({code:"audio-drift",message:"Audio scheduling drift exceeds 80 ms."});
  if (metrics.audio && metrics.audio.missingBuffers > 0) findings.push({code:"missing-audio",message:"Audio scheduler reports missing buffers."});
  return findings;
}
