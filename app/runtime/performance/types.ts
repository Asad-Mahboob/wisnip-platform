export type FrameSample = { timestampMs: number; renderTimeMs: number; roundTripMs: number; replacedFrames: number;
  /** Measured GPU time (timer queries); absent when unsupported. */ gpuTimeMs?: number; drawCalls?: number;
  /** Estimate: commit to the sandbox's next frame. */ presentDelayMs?: number };
export type FrameMetrics = { samples: number; acknowledgementFps: number | null; meanRenderMs: number | null; p95RoundTripMs: number | null; replacedFrames: number;
  /** Rate at which the page schedules frames (playback clock ticks). Below the target, the page's main thread — not the sandbox — limits the acknowledgement rate. */
  hostTickFps?: number | null;
  /** Acknowledgement interval percentiles (frame pacing, not averages) and frames later than 1.5x the previous median interval. */
  intervalP50Ms?: number | null; intervalP95Ms?: number | null; intervalP99Ms?: number | null; maxIntervalMs?: number | null;
  /** Measured GPU time per frame (null: timer queries unavailable). */
  gpuP50Ms?: number | null; gpuP95Ms?: number | null; drawCallsMean?: number | null;
  /** Estimate: commit to next sandbox frame, p95. */
  presentDelayP95Ms?: number | null };
export type AudioMetrics = { driftMs: number; resynchronizations: number; activeNodes: number; missingBuffers: number; clockCorrections?: number };
export type ResourceMetrics = { cachedResources: number; pendingRequests: number; cacheHits: number; cacheMisses: number; assetBytes?: number };
