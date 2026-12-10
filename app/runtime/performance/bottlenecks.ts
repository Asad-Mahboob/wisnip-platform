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
  if (f.gpuP50Ms != null && f.gpuP50Ms > budget * 0.85)
    findings.push({code:"gpu-bound",message:`Measured GPU time per frame (median ${f.gpuP50Ms.toFixed(1)} ms) uses most of the ${budget.toFixed(1)} ms budget: shader/fill cost limits the frame rate.`});
  if (f.maxIntervalMs != null && f.maxIntervalMs > 500)
    findings.push({code:"stall",message:`A frame took ${(f.maxIntervalMs / 1000).toFixed(2)} s to arrive (shader compilation, resource loading or a blocked sandbox).`});
  if (f.presentDelayP95Ms != null && f.presentDelayP95Ms > budget * 2)
    findings.push({code:"presentation-delay",message:"Estimated presentation delay is high: the compositor or GPU is behind."});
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
