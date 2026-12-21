/** Match the clock's integral frame boundaries. Interactive restore may
 * subsequently clamp this hint to an earlier unanswered checkpoint. */
export function sceneAtTime(format: { fps: number; frames: number[] } | undefined, seconds: number) {
  if (!format || !Number.isFinite(seconds) || seconds <= 0) return 0;
  let frame = Math.floor(seconds * format.fps + 1e-8);
  for (const [index, count] of format.frames.entries()) {
    if (frame < count) return index;
    frame -= count;
  }
  return Math.max(0, format.frames.length - 1);
}
