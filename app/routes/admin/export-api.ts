import { validatedMutationOrigin } from "../../lib/request-origin.server";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { sceneFingerprint } from "../../production/prerender";
import { getSceneStartFrame } from "../../production/timing";
import { createResource } from "../../resources";
import { MEDIA_BUCKET } from "../../resources/media.server";
import { saveResource } from "../../resources/service.server";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";
import type { Route } from "./+types/export-api";
import { requireAdmin } from "../../lib/admin.server";
import { validateProduction } from "../../production";
import { ResourceRegistry, prepareResources, type ResolvedResource } from "../../resources";
import { renderMp4, type ExportArtifact, type ExportProgress } from "../../export/render.server";
import { exportOptionsSchema, planVideoExport } from "../../export/settings";

type Job = {
  owner: string;
  controller: AbortController;
  startedAt: number;
  progress: ExportProgress;
  artifact?: ExportArtifact;
  error?: string;
  cancelled?: boolean;
  association?: { sceneId: string; fingerprint: string };
};
const jobs = new Map<string, Job>();
let active = false;
const expiredAfterMs = 15 * 60_000;

export async function loader({ request, context }: Route.LoaderArgs) {
  const { headers, user } = await requireAdmin(request, context);
  const url = new URL(request.url);
  const id = url.searchParams.get("job");
  if (!id) return Response.json({ available: !!process.env.WISNIP_EXPORT_CHROMIUM && !!process.env.WISNIP_EXPORT_FFMPEG }, { headers });
  const job = jobs.get(id);
  if (!job || job.owner !== user.id) return Response.json({ error: "Export job expired or not found." }, { status: 404, headers });
  if (url.searchParams.has("download")) {
    if (!job.artifact) return Response.json({ error: "Export file is not ready." }, { status: 409, headers });
    const { path } = job.artifact;
    const details = await stat(path);
    headers.set("Content-Type", "video/mp4");
    headers.set("Content-Length", String(details.size));
    headers.set("Content-Disposition", 'attachment; filename="wisnip-production.mp4"');
    return new Response(Readable.toWeb(createReadStream(path)) as ReadableStream<Uint8Array>, { headers });
  }
  return Response.json({ ...job.progress, startedAt: job.startedAt, ready: !!job.artifact,
    error: job.error, cancelled: job.cancelled, association: job.association }, { headers });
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
  if (!process.env.WISNIP_EXPORT_CHROMIUM || !process.env.WISNIP_EXPORT_FFMPEG)
    return Response.json({ error: "This server has no configured MP4 encoder." }, { status: 503, headers });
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
    const registry = new ResourceRegistry(async ({ resourceId, revisionId }) => {
      const { data, error } = await supabase.from("resource_revisions").select("document")
        .eq("resource_id", resourceId).eq("id", revisionId).abortSignal(controller.signal).maybeSingle();
      if (error || !data) throw new Error(`Missing resource ${resourceId}, revision ${revisionId}.`);
      return data.document;
    });
    void (async () => {
      try {
        const prepared = await prepareResources(production, registry, { signal: controller.signal });
        const resources = new Map<string, ResolvedResource["resource"]>();
        const visit = (entry: ResolvedResource) => {
          if (resources.has(entry.resource.revisionId)) return;
          resources.set(entry.resource.revisionId, entry.resource);
          for (const dependency of Object.values(entry.dependencies)) visit(dependency);
        };
        for (const entry of prepared.getAll()) visit(entry.resolved);
        const urls: Record<string, string> = Object.create(null);
        for (const resource of resources.values()) {
          controller.signal.throwIfAborted();
          if (resource.source.type !== "asset") continue;
          const { bucket, path } = resource.source;
          const { data, error } = await supabase.storage.from(bucket).createSignedUrl(path, 900);
          if (error || !data) throw new Error(`Cannot access "${resource.name}".`);
          urls[resource.revisionId] = data.signedUrl;
        }
        job.artifact = await renderMp4(production, options, [...resources.values()], urls,
          controller.signal, (progress) => { job.progress = progress; });
      } catch (error) {
        if (controller.signal.aborted) job.cancelled = true;
        else job.error = error instanceof Error ? error.message : String(error);
      } finally {
        registry.dispose();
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
