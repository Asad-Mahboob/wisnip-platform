// Controlled browser rendering for AI evaluation. Generated code runs only inside the existing
// opaque-origin sandbox, in headless Chromium with no network access beyond a synthetic origin,
// per-frame deadlines, a capped viewport, a frame cap and one render at a time per process.
import type { SupabaseClient } from "@supabase/supabase-js";
import { captureFrames } from "../../export/render.server";
import { collectRenderResources } from "../../export/render-resources.server";
import { validateProduction, type Production } from "../../production";
import { loadWorkingProduction } from "../../production/service.server";
import type { FrameRenderer } from "../tools/registry";

let queue: Promise<unknown> = Promise.resolve();
function exclusive<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task);
  queue = run.catch(() => {});
  return run;
}

/** Representative frames: early and middle of each scene, capped. */
export function representativeFrames(production: Production, limit = 8): number[] {
  const frames: number[] = [];
  let start = 0;
  for (const scene of production.scenes) {
    const points = production.scenes.length <= 3 ? [0.2, 0.6] : [0.5];
    for (const point of points) frames.push(start + Math.min(scene.durationInFrames - 1, Math.round(scene.durationInFrames * point)));
    start += scene.durationInFrames;
  }
  if (frames.length <= limit) return frames;
  const step = frames.length / limit;
  return Array.from({ length: limit }, (_, i) => frames[Math.floor(i * step)]);
}

export function renderingAvailable() {
  return !!process.env.WISNIP_EXPORT_CHROMIUM;
}

export function createFrameRenderer(db: SupabaseClient, options: { timeoutMs?: number } = {}): FrameRenderer {
  return (input) => exclusive(async () => {
    if (!renderingAvailable()) throw new Error("Rendering is not configured. Set WISNIP_EXPORT_CHROMIUM to a Chrome or Chromium executable.");
    let production: Production;
    if (input.production) {
      const parsed = validateProduction(input.production);
      if (!parsed.success) throw new Error("The production to render is invalid.");
      production = parsed.production;
    } else if (input.productionId) {
      const working = await loadWorkingProduction(db, input.productionId);
      if (!working) throw new Error("Production not found.");
      production = working.production;
    } else throw new Error("Choose a production to render.");
    const signal = AbortSignal.any([input.signal, AbortSignal.timeout(options.timeoutMs ?? 180_000)]);
    const width = Math.max(160, Math.min(1280, Math.round(input.width ?? 640)));
    const height = Math.max(90, Math.round(width * production.settings.height / production.settings.width / 2) * 2);
    const { resources, signedAssets } = await collectRenderResources(db, production, signal);
    const frames = input.frames?.length ? input.frames : representativeFrames(production);
    const result = await captureFrames(production, frames, { width, height }, resources, signedAssets, signal, { format: "jpeg", quality: 72 });
    return {
      frames: result.frames.map((item) => ({ frame: item.frame, dataUrl: "data:image/jpeg;base64," + item.image.toString("base64") })),
      errors: result.errors,
      metrics: result.metrics,
    };
  });
}
