import { validatedMutationOrigin } from "../../lib/request-origin.server";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { sceneFingerprint } from "../../production/prerender";
import { getSceneStartFrame } from "../../production/timing";
import { createResource } from "../../resources";
import { MEDIA_BUCKET } from "../../resources/media.server";
import { saveResource } from "../../resources/service.server";
import { collectRenderResources } from "../../export/render-resources.server";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";
import type { Route } from "./+types/export-api";
import { requireAdmin } from "../../lib/admin.server";
import { validateProduction } from "../../production";
import type { ExportArtifact, ExportProgress } from "../../export/render.server";
import { exportOptionsSchema, planVideoExport } from "../../export/settings";
import type { ExportedFile } from "../../export/image-export.server";
// The renderers (Playwright, headless Chromium control) load on the first export, never during
// a public cold start.
const imageExport = () => import("../../export/image-export.server");
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Job = {
  owner: string;
  controller: AbortController;
  startedAt: number;
  progress: ExportProgress;
  artifact?: ExportArtifact;
  error?: string;
  cancelled?: boolean;
  association?: { sceneId: string; fingerprint: string };
  /** Image jobs: the delivered file (single image or ZIP) and the individual images, kept for saving as resources. */
  file?: { name: string; mimeType: string };
  images?: ExportedFile[];
  notes?: string[];
  productionTitle?: string;
  savedResources?: { name: string; resourceId: string; revisionId: string }[];
};
const jobs = new Map<string, Job>();
let active = false;
const expiredAfterMs = 15 * 60_000;

export async function loader({ request, context }: Route.LoaderArgs) {
  const { headers, user } = await requireAdmin(request, context);
  const url = new URL(request.url);
  const id = url.searchParams.get("job");
  if (!id) return Response.json({ available: !!process.env.WISNIP_EXPORT_CHROMIUM && !!process.env.WISNIP_EXPORT_FFMPEG,
    images: !!process.env.WISNIP_EXPORT_CHROMIUM }, { headers });
  const job = jobs.get(id);
  if (!job || job.owner !== user.id) return Response.json({ error: "Export job expired or not found." }, { status: 404, headers });
  if (url.searchParams.has("download")) {
    if (!job.artifact) return Response.json({ error: "Export file is not ready." }, { status: 409, headers });
    const { path } = job.artifact;
    const details = await stat(path);
    const filename = (job.file?.name ?? "wisnip-production.mp4").replace(/[^\w.-]+/g, "-");
    headers.set("Content-Type", job.file?.mimeType ?? "video/mp4");
    headers.set("Content-Length", String(details.size));
    headers.set("Content-Disposition", `attachment; filename="${filename}"`);
    return new Response(Readable.toWeb(createReadStream(path)) as ReadableStream<Uint8Array>, { headers });
  }
  return Response.json({ ...job.progress, startedAt: job.startedAt, ready: !!job.artifact,
    error: job.error, cancelled: job.cancelled, association: job.association, file: job.file,
    images: job.images?.map((image) => ({ name: image.name, mimeType: image.mimeType, bytes: image.data.length })),
    notes: job.notes, savedResources: job.savedResources }, { headers });
}

export async function action({ request }: Route.ActionArgs) {
  const { user, headers, supabase } = await requireAdmin(request);
  const url = new URL(request.url);
  if (!validatedMutationOrigin(request))
    return Response.json({ error: "Invalid origin." }, { status: 403, headers });
  if (request.method === "DELETE") {
    const job = jobs.get(url.searchParams.get("job") ?? "");
    if (!job || job.owner !== user.id) return Response.json({ error: "Export job not found." }, { status: 404, headers });
    if (!job.artifact && !job.error) job.controller.abort();
    return Response.json({ ok: true }, { headers });
  }
  if (request.method === "PUT" && url.searchParams.get("save") === "resources") {
    // Saves exported raster images as asset Resources (drafts in the Resource Library; nothing is published).
    const job = jobs.get(url.searchParams.get("job") ?? "");
    if (!job || job.owner !== user.id || !job.images?.length) return Response.json({ error: "No exported images to save." }, { status: 409, headers });
    const raster = job.images.filter((image) => image.mimeType !== "image/svg+xml").slice(0, 24);
    if (!raster.length) return Response.json({ error: "SVG files cannot be stored as asset resources; export PNG, JPEG or WebP." }, { status: 409, headers });
    try {
      const saved = [];
      for (const image of raster) {
        const result = await (await imageExport()).saveImageResource(supabase, image, `${job.productionTitle ?? "Export"} — ${image.name.replace(/\.[a-z]+$/, "")}`,
          { exportedFrom: job.productionTitle ?? null });
        saved.push({ name: image.name, resourceId: result.resourceId, revisionId: result.revisionId });
      }
      job.savedResources = saved;
      return Response.json({ saved, skipped: job.images.length - raster.length }, { headers });
    } catch (error) {
      return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400, headers });
    }
  }
  if (request.method === "PUT") {
    const job = jobs.get(url.searchParams.get("job") ?? "");
    if (!job || job.owner !== user.id || !job.artifact || !job.association)
      return Response.json({ error: "Export a complete scene without burned-in subtitles to attach prerendered video." }, { status: 409, headers });
    try {
      const details = await stat(job.artifact.path);
      if (details.size > 64 * 1024 * 1024) throw new Error("The exported scene exceeds the 64 MiB upload limit.");
      const bytes = await readFile(job.artifact.path);
      const checksum = createHash("sha256").update(bytes).digest("hex");
      const path = checksum + ".mp4";
      const storage = supabase.storage.from(MEDIA_BUCKET);
      const upload = await storage.upload(path, bytes, { contentType: "video/mp4", upsert: false });
      if (upload.error && !(await storage.exists(path)).data)
        throw new Error("Unable to store the prerendered scene.");
      const resource = createResource("Prerendered scene", "object", {
        type: "asset", bucket: MEDIA_BUCKET, path, mimeType: "video/mp4", checksum, byteSize: bytes.length,
      });
      resource.metadata = { assetScope: "production", sceneFingerprint: job.association.fingerprint };
      const saved = await saveResource(supabase, resource, true).catch(() => {
        throw new Error("Unable to save the video asset revision.");
      });
      // Attaching a byte-identical export reuses the existing prerender resource.
      return Response.json({ sceneId: job.association.sceneId, prerender: {
        resourceId: saved.resourceId, revisionId: saved.revisionId, fingerprint: job.association.fingerprint, mode: "coded",
      } }, { headers });
    } catch (error) {
      return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400, headers });
    }
  }
  if (request.method !== "POST") return new Response(null, { status: 405, headers });
  if (!process.env.WISNIP_EXPORT_CHROMIUM)
    return Response.json({ error: "This server has no configured export renderer." }, { status: 503, headers });
  if (active) return Response.json({ error: "The export worker is busy." }, { status: 409, headers });
  try {
    const limit = 8 * 1024 * 1024;
    const reader = request.body?.getReader();
    if (!reader) throw new Error("Missing export request.");
    let size = 0;
    const decoder = new TextDecoder();
    let text = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > limit) throw new Error("The export snapshot exceeds 8 MB.");
        text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
    } finally {
      await reader.cancel().catch(() => {});
    }
    const body = JSON.parse(text);
    const result = validateProduction(body.production);
    if (!result.success) throw new Error("The export snapshot is invalid.");
    if (body.type === "images") {
      const images = await imageExport();
      return startImageJob(images, user.id, supabase, result.production, images.imageExportSchema.parse(body.options), headers);
    }
    if (!process.env.WISNIP_EXPORT_FFMPEG) throw new Error("This server has no configured MP4 encoder.");
    const options = exportOptionsSchema.parse(body.options);
    const production = result.production;
    const plan = planVideoExport(production, options);
    const scene = options.subtitles === null ? production.scenes.find((candidate, index) => {
      const start = getSceneStartFrame(production, index);
      return start === options.start && start + candidate.durationInFrames === options.end;
    }) : undefined;
    const association = scene ? { sceneId: scene.id, fingerprint: await sceneFingerprint(production, scene) } : undefined;
    if (active) return Response.json({ error: "The export worker is busy." }, { status: 409, headers });
    if (jobs.size >= 12) return Response.json({ error: "Export storage is busy. Try again after earlier jobs expire." }, { status: 409, headers });
    active = true;
    const id = crypto.randomUUID();
    const controller = new AbortController();
    const job: Job = { owner: user.id, controller, startedAt: Date.now(),
      progress: { phase: "preparing", rendered: 0, total: plan.frames }, association };
    jobs.set(id, job);
    const timeout = setTimeout(() => controller.abort(), 45 * 60_000);
    timeout.unref();
    void (async () => {
      try {
        const { resources, signedAssets } = await collectRenderResources(supabase, production, controller.signal);
        const { renderMp4 } = await import("../../export/render.server");
        job.artifact = await renderMp4(production, options, resources, signedAssets,
          controller.signal, (progress) => { job.progress = progress; });
      } catch (error) {
        if (controller.signal.aborted) job.cancelled = true;
        else job.error = error instanceof Error ? error.message : String(error);
      } finally {
        clearTimeout(timeout);
        active = false;
        setTimeout(() => {
          jobs.delete(id);
          void job.artifact?.dispose().catch(() => {});
        }, expiredAfterMs).unref();
      }
    })();
    return Response.json({ id }, { status: 202, headers });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400, headers });
  }
}

/** Image exports share the single render worker, job store, progress, cancellation and expiry with MP4 export. */
function startImageJob(images: Awaited<ReturnType<typeof imageExport>>, owner: string, supabase: Parameters<typeof collectRenderResources>[0], production: import("../../production").Production,
  options: import("../../export/image-export.server").ImageExportOptions, headers: Headers) {
  const plan = images.planImageExport(production, options);
  if (active) return Response.json({ error: "The export worker is busy." }, { status: 409, headers });
  if (jobs.size >= 12) return Response.json({ error: "Export storage is busy. Try again after earlier jobs expire." }, { status: 409, headers });
  active = true;
  const id = crypto.randomUUID();
  const controller = new AbortController();
  const total = options.kind === "states" ? Math.max(1, options.states?.length ?? 1) : plan.frames.length;
  const job: Job = { owner, controller, startedAt: Date.now(), progress: { phase: "preparing", rendered: 0, total }, productionTitle: production.title };
  jobs.set(id, job);
  const timeout = setTimeout(() => controller.abort(), 30 * 60_000);
  timeout.unref();
  void (async () => {
    let directory: string | undefined;
    try {
      const { resources, signedAssets } = await collectRenderResources(supabase, production, controller.signal);
      const result = await images.exportImages(production, options, resources, signedAssets, controller.signal,
        (done, of) => { job.progress = { phase: "rendering", rendered: done, total: of, metrics: { averageFrameMs: done ? Math.round((Date.now() - job.startedAt) / done) : undefined } }; });
      const delivered = result.archive ?? result.files[0];
      if (!delivered) throw new Error(result.errors[0] ?? "No images were captured.");
      directory = await mkdtemp(join(tmpdir(), "wisnip-images-"));
      const path = join(directory, "export.bin");
      await writeFile(path, delivered.data);
      const dir = directory;
      job.file = { name: delivered.name, mimeType: delivered.mimeType };
      job.images = result.files.reduce((sum, f) => sum + f.data.length, 0) <= 96 * 1024 * 1024 ? result.files : result.files.slice(0, 24);
      job.notes = [...result.errors, ...result.notVector.slice(0, 5),
        `${result.metrics.frames} file(s) in ${(result.metrics.totalMs / 1000).toFixed(1)} s (${result.metrics.averageFrameMs} ms each).`];
      job.artifact = { path, dispose: () => rm(dir, { recursive: true, force: true }) };
    } catch (error) {
      if (directory) await rm(directory, { recursive: true, force: true }).catch(() => {});
      if (controller.signal.aborted) job.cancelled = true;
      else job.error = error instanceof Error ? error.message : String(error);
    } finally {
      clearTimeout(timeout);
      active = false;
      setTimeout(() => {
        jobs.delete(id);
        job.images = undefined;
        void job.artifact?.dispose().catch(() => {});
      }, expiredAfterMs).unref();
    }
  })();
  return Response.json({ id, frames: plan.frames.length, output: plan.output }, { status: 202, headers });
}
