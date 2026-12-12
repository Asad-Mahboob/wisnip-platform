// Controlled browser rendering for AI inspection and administrator image export. Generated code runs
// only inside the existing opaque-origin sandbox, in headless Chromium with no network access beyond
// a synthetic origin, per-frame deadlines, a capped viewport, a frame cap and one render at a time.
// This is the same capture path as MP4 export, so what the AI inspects is what viewers see.
import { diagnoseFrame, explainRuntimeError } from "../../export/frame-diagnosis";
import type { SupabaseClient } from "@supabase/supabase-js";
import { captureFrames, type CaptureAction } from "../../export/render.server";
import { collectRenderResources } from "../../export/render-resources.server";
import { validateProduction, type Production } from "../../production";
import { loadWorkingProduction } from "../../production/service.server";
import type { FrameRenderer, RenderRequest, RenderedFrame } from "../tools/registry";
import { ObservationCache, observationKey } from "./observation-cache";
import { productionDigest } from "../workspace/workspace";

type FrameResult = Awaited<ReturnType<FrameRenderer>>;
/** Rendered observations by draft digest and exact request (see observation-cache.ts). */
export const frameCache = new ObservationCache<FrameResult>(16, 64 * 1024 * 1024);

let queue: Promise<unknown> = Promise.resolve();
/** One headless render at a time per process (frames, execution sessions, offline audio). */
export function exclusiveRender<T>(task: () => Promise<T>): Promise<T> { return exclusive(task); }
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

export type SceneSpan = { index: number; id: string; name: string; start: number; end: number };

export function sceneSpans(production: Production): SceneSpan[] {
  let start = 0;
  return production.scenes.map((scene, index) => {
    const span = { index, id: scene.id, name: scene.name, start, end: start + scene.durationInFrames };
    start = span.end;
    return span;
  });
}

export function sceneAt(spans: SceneSpan[], frame: number): SceneSpan {
  return spans.find((span) => frame >= span.start && frame < span.end) ?? spans[spans.length - 1];
}

/**
 * Plans which global frames to capture.
 * - representative: early/middle of each scene (capped)
 * - scenes: `perScene` evenly spaced frames inside each selected scene (first, …, last)
 * - transitions: the last frame of each scene and the first frames of the next
 * - sequence: `count` consecutive frames every `step` frames from `start`
 */
export function planFrames(production: Production, request: Pick<RenderRequest, "frames" | "plan" | "sceneIds" | "perScene" | "sequence">, limit = 24): number[] {
  const spans = sceneSpans(production);
  const total = spans.at(-1)!.end;
  const clamp = (frame: number) => Math.max(0, Math.min(total - 1, Math.round(frame)));
  const unique = (frames: number[]) => [...new Set(frames.map(clamp))].sort((a, b) => a - b).slice(0, limit);
  if (request.frames?.length) return unique(request.frames);
  const selected = request.sceneIds?.length ? spans.filter((span) => request.sceneIds!.includes(span.id)) : spans;
  switch (request.plan ?? "representative") {
    case "scenes": {
      const per = Math.max(1, Math.min(6, request.perScene ?? 3));
      return unique(selected.flatMap((span) => Array.from({ length: per }, (_, i) =>
        per === 1 ? span.start + (span.end - span.start) / 2 : span.start + Math.min(span.end - span.start - 1, ((span.end - span.start - 1) * i) / (per - 1)))));
    }
    case "transitions":
      return unique(spans.slice(0, -1).filter((span) => !request.sceneIds?.length || request.sceneIds.includes(span.id)
        || request.sceneIds.includes(spans[span.index + 1].id)).flatMap((span) => [span.end - 1, span.end, span.end + 6]));
    case "sequence": {
      const { start = 0, count = 8, step = 3 } = request.sequence ?? {};
      return unique(Array.from({ length: Math.max(1, Math.min(limit, count)) }, (_, i) => start + i * Math.max(1, step)));
    }
    default: {
      const frames = selected.flatMap((span) => {
        const length = span.end - span.start;
        const points = selected.length <= 3 ? [0.2, 0.6] : [0.5];
        return points.map((point) => span.start + Math.min(length - 1, Math.round(length * point)));
      });
      const cap = Math.min(limit, 8);
      if (frames.length <= cap) return unique(frames);
      const step = frames.length / cap;
      return unique(Array.from({ length: cap }, (_, i) => frames[Math.floor(i * step)]));
    }
  }
}

export function renderingAvailable() {
  return !!process.env.WISNIP_EXPORT_CHROMIUM;
}

/** Viewport for a capture. Interactive content reflows to the viewport; timeline content keeps its aspect. */
export function captureViewport(production: Production, request: Pick<RenderRequest, "width" | "height" | "viewport">) {
  const aspect = production.settings.height / production.settings.width;
  const fits = production.settings.mode !== "timeline";
  if (request.viewport === "mobile") {
    return fits ? { width: 390, height: 844 } : { width: 390, height: Math.max(90, Math.round(390 * aspect / 2) * 2) };
  }
  const width = Math.max(160, Math.min(request.viewport === "desktop" ? 1440 : 3840, Math.round(request.width ?? (request.viewport === "desktop" ? 1280 : 640))));
  const height = request.height ? Math.max(90, Math.min(3840, Math.round(request.height)))
    : request.viewport === "desktop" && fits ? 900 : Math.max(90, Math.round(width * aspect / 2) * 2);
  return { width, height };
}

export function createFrameRenderer(db: SupabaseClient, options: { timeoutMs?: number } = {}): FrameRenderer {
  return createFrameRendererWith({
    async load(id) { return (await loadWorkingProduction(db, id))?.production ?? null; },
    collect: (production, signal) => collectRenderResources(db, production, signal),
  }, options);
}

/** The renderer with pluggable production loading and resource collection (used by tests and offline runs). */
export function createFrameRendererWith(source: {
  load(id: string): Promise<Production | null>;
  collect(production: Production, signal: AbortSignal): Promise<{ resources: import("../../resources").Resource[]; signedAssets: Record<string, string> }>;
}, options: { timeoutMs?: number } = {}): FrameRenderer {
  return (input) => exclusive(async () => {
    if (!renderingAvailable()) throw new Error("Rendering is not configured. Set WISNIP_EXPORT_CHROMIUM to a Chrome or Chromium executable.");
    let production: Production;
    if (input.production) {
      const parsed = validateProduction(input.production);
      if (!parsed.success) throw new Error("The production to render is invalid.");
      production = parsed.production;
    } else if (input.productionId) {
      const loaded = await source.load(input.productionId);
      if (!loaded) throw new Error("Production not found.");
      production = loaded;
    } else throw new Error("Choose a production to render.");
    const signal = AbortSignal.any([input.signal, AbortSignal.timeout(options.timeoutMs ?? 240_000)]);
    const viewport = captureViewport(production, input);
    const spans = sceneSpans(production);
    const frames = planFrames(production, input, input.maxFrames ?? 24);
    const key = observationKey(productionDigest(production), { frames, viewport, format: input.format ?? "jpeg", quality: input.quality,
      analyze: input.analyze ?? true, transparent: input.transparent, colorScheme: input.colorScheme, subtitles: input.subtitles ?? null,
      actions: input.actions, contactSheet: input.contactSheet });
    const cached = frameCache.get(key);
    if (cached) return { ...cached, metrics: { ...cached.metrics, cached: 1 } };
    const { resources, signedAssets } = await source.collect(production, signal);
    const result = await captureFrames(production, frames, viewport, resources, signedAssets, signal, {
      format: input.format ?? "jpeg", quality: input.quality ?? (input.format === "png" ? undefined : 72), analyze: input.analyze ?? true,
      transparent: input.transparent, colorScheme: input.colorScheme, subtitles: input.subtitles ?? null,
      actions: input.actions as CaptureAction[] | undefined, maxFrames: input.maxFrames ?? 24,
      contactSheet: input.contactSheet ? { columns: input.contactSheet === true ? undefined : input.contactSheet.columns,
        labels: frames.map((frame) => { const span = sceneAt(spans, frame); return `${span.index + 1}. ${span.name} · f${frame - span.start}`; }) } : false,
    });
    const rendered: RenderedFrame[] = result.frames.map((item) => {
      const span = sceneAt(spans, item.frame);
      return { frame: item.frame, dataUrl: `data:${item.mimeType};base64,` + item.image.toString("base64"), mimeType: item.mimeType,
        scene: { index: span.index, id: span.id, name: span.name, frame: item.frame - span.start }, stats: item.stats,
        runtime: item.runtime, diagnosis: diagnoseFrame(item.stats, item.runtime, result.errors) };
    });
    const value: FrameResult = {
      frames: rendered,
      contactSheet: result.contactSheet ? "data:image/jpeg;base64," + result.contactSheet.toString("base64") : undefined,
      // Explained and de-duplicated ("page.evaluate: Error: X" and "Error: X" are the same failure).
      errors: [...new Set(result.errors.map((e) => explainRuntimeError(e.replace(/^page\.evaluate: /, ""))))],
      metrics: { ...result.metrics, width: viewport.width, height: viewport.height },
    };
    // Only clean, complete renders are reused; failures are always re-attempted.
    if (!value.errors.length) frameCache.set(key, value, rendered.reduce((n, f) => n + f.dataUrl.length, 0) + (value.contactSheet?.length ?? 0));
    return value;
  });
}
