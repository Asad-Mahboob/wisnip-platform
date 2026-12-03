export type FrameSample = { timestampMs: number; renderTimeMs: number; roundTripMs: number; replacedFrames: number };
export type FrameMetrics = { samples: number; acknowledgementFps: number | null; meanRenderMs: number | null; p95RoundTripMs: number | null; replacedFrames: number };
export type AudioMetrics = { driftMs: number; resynchronizations: number; activeNodes: number; missingBuffers: number };
export type ResourceMetrics = { cachedResources: number; pendingRequests: number; cacheHits: number; cacheMisses: number; assetBytes?: number };
