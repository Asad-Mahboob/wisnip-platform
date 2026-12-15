// Engine-managed drawing-buffer resolution for raw WebGL and Canvas 2D scenes
// that opt in by sizing their canvas from `context.resolution`. Scenes that
// ignore the prop keep their authored canvas size.

/**
 * The scale for the drawing buffer. In automatic quality the governor's
 * factor (quality level and display size) applies; at a fixed quality only
 * the level's render scale applies, so fixed high (1) keeps the authored
 * resolution. Quantised to 1/20 so small governor changes do not reallocate
 * buffers every frame.
 */
export function resolutionScale(adaptive: boolean, governorFactor: number, renderScale = 1): number {
  const scale = adaptive ? governorFactor : Math.min(2, Math.max(0.35, renderScale));
  return Math.round(scale * 20) / 20;
}

/** Drawing-buffer size for an authored size at a scale; framing is unchanged. */
export function scaledResolution(width: number, height: number, scale: number) {
  return { scale, width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export type PreviewResolution = "adaptive" | "standard" | "high" | "ultra";

/** Resource editor only. Convert the fitted CSS rectangle to physical pixels once.
 * Bound supersampling on fullscreen and high-density displays, preserving aspect. */
export function previewBufferScale(mode: PreviewResolution, width: number, height: number,
  displayScale: number, dpr: number, renderScale: number): number {
  const multiplier = mode === "adaptive" ? renderScale : mode === "ultra" ? 2 : mode === "high" ? 1.5 : 1;
  return Math.max(1 / Math.min(width, height), Math.min(displayScale * dpr * multiplier,
    4096 / Math.max(width, height), Math.sqrt(8_000_000 / (width * height))));
}
