// Still-image export through the same headless runtime as MP4 export and AI inspection: single
// frames, frame ranges, evenly spaced sequences, contact sheets and interactive states, as PNG,
// JPEG, WebP or (only for genuinely vector frames) SVG. Multiple files are delivered as a ZIP.
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { createResource, type Resource } from "../resources";
import { MEDIA_BUCKET } from "../resources/media.server";
import { saveResource } from "../resources/service.server";
import { createZip } from "../lib/zip.server";
import type { Production } from "../production";
import { captureFrames, type CaptureAction, type CapturedFrame } from "./render.server";

const action = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("click"), selector: z.string().max(200) }),
  z.strictObject({ type: z.literal("fill"), selector: z.string().max(200), value: z.string().max(200) }),
  z.strictObject({ type: z.literal("press"), selector: z.string().max(200), key: z.string().max(40) }),
  z.strictObject({ type: z.literal("wait"), ms: z.int().min(0).max(5000) }),
]);

export const imageExportSchema = z.strictObject({
  kind: z.enum(["frame", "range", "sequence", "contact-sheet", "states"]),
  frame: z.int().min(0).default(0),
  start: z.int().min(0).optional(),
  end: z.int().min(1).optional(),
  /** range: every Nth frame; sequence/contact sheet: number of evenly spaced frames. */
  every: z.int().min(1).max(600).default(1),
  count: z.int().min(2).max(120).default(12),
  format: z.enum(["png", "jpeg", "webp", "svg"]).default("png"),
  quality: z.int().min(1).max(100).default(92),
  /** Output size relative to the production's size (1 = native), limited to 4096 px on the long edge. */
  scale: z.number().min(0.1).max(4).default(1),
  transparent: z.boolean().default(false),
  background: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  subtitles: z.string().max(50).nullable().default(null),
  colorScheme: z.enum(["light", "dark"]).optional(),
  columns: z.int().min(1).max(12).optional(),
  /** Interactive states: each is captured after its actions run from the initial state. */
  states: z.array(z.strictObject({ label: z.string().trim().min(1).max(80), actions: z.array(action).max(20) })).max(12).optional(),
});
export type ImageExportOptions = z.infer<typeof imageExportSchema>;

export const MAX_EXPORT_FRAMES = 600;

export function planImageExport(production: Production, options: ImageExportOptions) {
  const total = production.scenes.reduce((sum, scene) => sum + scene.durationInFrames, 0);
  if (options.transparent && options.format === "jpeg") throw new Error("JPEG has no transparency; choose PNG or WebP.");
  if (options.format === "svg" && options.kind === "contact-sheet")
    throw new Error("A contact sheet is a raster image; choose PNG, JPEG or WebP.");
  const { width, height } = production.settings;
  const long = Math.max(width, height) * options.scale;
  const scale = long > 4096 ? 4096 / Math.max(width, height) : options.scale;
  // Render at up to 1920 px CSS width and reach the target with the device pixel ratio (crisp text and vectors).
  const cssScale = Math.min(1, 1920 / Math.max(width, height), scale);
  const viewport = { width: Math.max(16, Math.round(width * cssScale)), height: Math.max(16, Math.round(height * cssScale)) };
  const deviceScaleFactor = Math.max(0.1, scale / cssScale);
  const output = { width: Math.round(viewport.width * deviceScaleFactor), height: Math.round(viewport.height * deviceScaleFactor) };
  const clamp = (frame: number) => Math.max(0, Math.min(total - 1, Math.round(frame)));
  let frames: number[];
  switch (options.kind) {
    case "frame": case "states": frames = [clamp(options.frame)]; break;
    case "range": {
      const start = clamp(options.start ?? 0), end = Math.min(total, options.end ?? total);
      if (end <= start) throw new Error("The range must end after it starts.");
      frames = [];
      for (let f = start; f < end; f += options.every) frames.push(f);
      break;
    }
    case "sequence": case "contact-sheet": {
      const start = clamp(options.start ?? 0), end = Math.min(total, options.end ?? total);
      const n = Math.min(options.count, Math.max(1, end - start));
      frames = Array.from({ length: n }, (_, i) => clamp(start + (n === 1 ? 0 : i * (end - 1 - start) / (n - 1))));
      break;
    }
  }
  frames = [...new Set(frames)];
  if (frames.length > MAX_EXPORT_FRAMES) throw new Error(`That is ${frames.length} frames; export at most ${MAX_EXPORT_FRAMES} at once (increase "every").`);
  return { frames, viewport, deviceScaleFactor, output, total };
}

export type ExportedFile = { name: string; data: Buffer; mimeType: string };
export type ImageExportResult = { files: ExportedFile[]; archive: ExportedFile | null; errors: string[]; notVector: string[];
  metrics: { frames: number; totalMs: number; averageFrameMs: number } };

const pad = (n: number, width: number) => String(n).padStart(width, "0");
const slug = (value: string) => value.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "production";

export async function exportImages(production: Production, options: ImageExportOptions, resources: Resource[], signedAssets: Record<string, string>,
  signal: AbortSignal, progress?: (done: number, total: number) => void): Promise<ImageExportResult> {
  const plan = planImageExport(production, options);
  const started = Date.now();
  const raster = options.format === "svg" ? "png" : options.format;
  const capture = (frames: number[], actions?: CaptureAction[], contactSheet = false) => captureFrames(production, frames, plan.viewport, resources, signedAssets, signal, {
    format: raster, quality: options.quality, transparent: options.transparent, background: options.background, colorScheme: options.colorScheme,
    subtitles: options.subtitles, deviceScaleFactor: plan.deviceScaleFactor, actions, svg: options.format === "svg", maxFrames: MAX_EXPORT_FRAMES,
    contactSheet: contactSheet ? { columns: options.columns, labels: frames.map((f) => `frame ${f} · ${(f / production.settings.fps).toFixed(2)} s`) } : false,
    frameTimeoutMs: 30_000 });
  const base = slug(production.title);
  const width = String(plan.total).length;
  const files: ExportedFile[] = [];
  const errors: string[] = [];
  const notVector: string[] = [];
  const add = (frame: CapturedFrame, label: string) => {
    if (options.format === "svg") {
      if (frame.svg?.ok) files.push({ name: `${label}.svg`, data: Buffer.from(frame.svg.markup, "utf8"), mimeType: "image/svg+xml" });
      else notVector.push(`Frame ${frame.frame}: ${frame.svg?.reason ?? "not vector"}`);
    } else files.push({ name: `${label}.${options.format === "jpeg" ? "jpg" : options.format}`, data: frame.image, mimeType: frame.mimeType });
  };
  if (options.kind === "states") {
    const states = options.states?.length ? options.states : [{ label: "initial", actions: [] }];
    for (const [i, state] of states.entries()) {
      const result = await capture(plan.frames, state.actions);
      errors.push(...result.errors);
      if (result.frames[0]) add(result.frames[0], `${base}-state-${pad(i + 1, 2)}-${slug(state.label)}`);
      progress?.(i + 1, states.length);
    }
  } else {
    // Long ranges are captured in batches so progress is reported and a failure loses little work.
    const batch = options.kind === "contact-sheet" ? plan.frames.length : 60;
    for (let i = 0; i < plan.frames.length; i += batch) {
      signal.throwIfAborted();
      const chunk = plan.frames.slice(i, i + batch);
      const result = await capture(chunk, undefined, options.kind === "contact-sheet");
      errors.push(...result.errors);
      if (options.kind === "contact-sheet") {
        if (result.contactSheet) files.push({ name: `${base}-contact-sheet.jpg`, data: result.contactSheet, mimeType: "image/jpeg" });
      } else for (const frame of result.frames) add(frame, `${base}-f${pad(frame.frame, width)}`);
      progress?.(Math.min(plan.frames.length, i + batch), plan.frames.length);
    }
  }
  if (options.format === "svg" && !files.length)
    throw new Error("SVG is only available for pure vector frames. " + (notVector[0] ?? "") + " Export PNG or WebP instead.");
  const archive = files.length > 1 ? { name: `${base}-${options.kind}.zip`, data: createZip(files.map((f) => ({ path: f.name, data: f.data }))), mimeType: "application/zip" } : null;
  return { files, archive, errors: [...new Set(errors)].slice(0, 20), notVector,
    metrics: { frames: files.length, totalMs: Date.now() - started, averageFrameMs: files.length ? Math.round((Date.now() - started) / files.length) : 0 } };
}

/** Stores an exported raster image as an asset Resource (deduplicated by checksum). SVG is not stored: it is not an allowed asset type. */
export async function saveImageResource(db: SupabaseClient, file: ExportedFile, name: string, metadata: Record<string, unknown>) {
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.mimeType)) throw new Error("Only PNG, JPEG and WebP images can be saved as resources.");
  if (file.data.length > 32 * 1024 * 1024) throw new Error("The image exceeds 32 MiB.");
  const checksum = createHash("sha256").update(file.data).digest("hex");
  const path = `${checksum}.${file.mimeType === "image/jpeg" ? "jpg" : file.mimeType.split("/")[1]}`;
  const storage = db.storage.from(MEDIA_BUCKET);
  const upload = await storage.upload(path, file.data, { contentType: file.mimeType, upsert: false });
  if (upload.error && !(await storage.exists(path)).data) throw new Error("Unable to store the image.");
  const resource = createResource(name.slice(0, 120), "object", { type: "asset", bucket: MEDIA_BUCKET, path, mimeType: file.mimeType, checksum, byteSize: file.data.length });
  resource.tags = ["export"];
  resource.metadata = { ...metadata, origin: "export" };
  return saveResource(db, resource, true);
}
