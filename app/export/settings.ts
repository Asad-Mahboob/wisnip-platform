import { z } from "zod";
import type { Production } from "../production";
import { getProductionDuration } from "../production/timing";

export const exportOptionsSchema = z.strictObject({
  start: z.number().int().nonnegative(),
  end: z.number().int().positive(),
  fps: z.number().int().min(1).max(240),
  resolution: z.enum(["original", "720", "1080", "2160"]),
  crf: z.number().int().min(16).max(32),
  audio: z.boolean(),
  subtitles: z.string().max(50).nullable(),
});
export type ExportOptions = z.infer<typeof exportOptionsSchema>;

export function planVideoExport(production: Production, options: ExportOptions) {
  if (options.end <= options.start || options.end > getProductionDuration(production))
    throw new Error("The frame range must be inside the production.");
  const { width, height, fps } = production.settings;
  const shortEdge = options.resolution === "original" ? Math.min(width, height) : Number(options.resolution);
  const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);
  const outputWidth = even(width * shortEdge / Math.min(width, height));
  const outputHeight = even(height * shortEdge / Math.min(width, height));
  if (outputWidth > 4096 || outputHeight > 4096)
    throw new Error("Export dimensions must fit within 4096 × 4096.");
  const frames = Math.ceil((options.end - options.start) * options.fps / fps);
  if (frames > options.fps * 600) throw new Error("Choose a range of ten minutes or less.");
  return {
    frames, width: outputWidth, height: outputHeight,
    duration: frames / options.fps,
    sourceFrame(index: number) {
      if (!Number.isInteger(index) || index < 0 || index >= frames)
        throw new RangeError("Output frame is out of range.");
      return options.start + Math.floor(index * fps / options.fps);
    },
  };
}
