import { validatedMutationOrigin } from "../../lib/request-origin.server";
import { createHash } from "node:crypto";
import { encodePreparedNarration } from "../../runtime/audio/narration/encode.server";
import type { Route } from "./+types/narration-api";
import { requireAdmin } from "../../lib/admin.server";
import { createResource, validateResource } from "../../resources";
import type { Resource } from "../../resources";
import { narrationKey, narrationResourceId, narrationSettingsSchema } from "../../runtime/audio/narration/prepared";
import { isVoiceCompatible } from "../../runtime/audio/narration/voices";
import { MEDIA_BUCKET, readBoundedUpload } from "../../resources/media.server";
import { saveResource } from "../../resources/service.server";

type Supabase = Awaited<ReturnType<typeof requireAdmin>>["supabase"];

async function lookup(supabase: Supabase, key: string): Promise<Resource | null> {
  const response = await supabase.from("resource_revisions").select("document")
    .eq("resource_id", narrationResourceId(key)).order("created_at", { ascending: false }).order("id")
    .limit(1).maybeSingle();
  if (response.error) throw new Error("Unable to check for prepared narration.");
  if (!response.data) return null;
  const parsed = validateResource(response.data.document);
  if (!parsed.success || parsed.resource.metadata.narrationKey !== key ||
      parsed.resource.source.type !== "asset" || parsed.resource.source.bucket !== MEDIA_BUCKET)
    throw new Error("Stored narration metadata is invalid.");
  return parsed.resource;
}

export async function loader({ request, context }: Route.LoaderArgs) {
  const { supabase, headers } = await requireAdmin(request, context);
  const key = new URL(request.url).searchParams.get("key") ?? "";
  if (!/^[0-9a-f]{64}$/.test(key))
    return Response.json({ error: "Invalid narration identity." }, { status: 400, headers });
  try {
    return Response.json({ resource: await lookup(supabase, key) }, { headers });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500, headers });
  }
}

export async function action({ request }: Route.ActionArgs) {
  const { supabase, headers } = await requireAdmin(request);
  if (!validatedMutationOrigin(request))
    return Response.json({ error: "Invalid origin." }, { status: 403, headers });
  try {
    if (request.method !== "POST") throw new Error("Invalid narration operation.");
    const executable = process.env.WISNIP_EXPORT_FFMPEG?.trim() || (import.meta.env.DEV ? "ffmpeg" : "");
    if (!executable) throw new Error("FFmpeg is required to prepare compressed narration.");
    const size = Number(request.headers.get("x-narration-settings-size"));
    if (!Number.isSafeInteger(size) || size < 2 || size > 100_000) throw new Error("Invalid narration settings.");
    const body = await readBoundedUpload(request, 20_100_000);
    const settings = narrationSettingsSchema.parse(JSON.parse(body.subarray(0, size).toString("utf8")));
    if (!isVoiceCompatible(settings.voice, settings.language)) throw new Error("Choose a supported narration voice.");
    const key = await narrationKey(settings);
    const existing = await lookup(supabase, key);
    if (existing && !new URL(request.url).searchParams.has("regenerate"))
      return Response.json({ resource: existing }, { headers });
    const wav = body.subarray(size);
    const { compressed, duration } = await encodePreparedNarration(wav, executable, request.signal);
    const checksum = createHash("sha256").update(compressed).digest("hex");
    const path = checksum + ".ogg";
    const storage = supabase.storage.from(MEDIA_BUCKET);
    const upload = await storage.upload(path, compressed, { contentType: "audio/ogg", upsert: false });
    if (upload.error && !(await storage.exists(path)).data)
      throw new Error("Unable to store narration. Check the private media bucket and policies.");
    request.signal.throwIfAborted();
    const resource = createResource("Prepared narration · " + settings.voice, "audio", {
      type: "asset", bucket: MEDIA_BUCKET, path, byteSize: compressed.length, mimeType: "audio/ogg", checksum,
    });
    resource.id = narrationResourceId(key);
    resource.metadata = { assetScope: "production", narrationKey: key, duration };
    try {
      const saved = await saveResource(supabase, resource, !existing);
      // Identical regenerated narration reuses the stored revision instead of duplicating it.
      return Response.json({ resource: saved.deduplicated ? { ...resource, revisionId: saved.revisionId } : resource }, { headers });
    } catch {
      const recovered = await lookup(supabase, key);
      if (recovered && !existing) return Response.json({ resource: recovered }, { headers });
      throw new Error("The encoded asset could not be associated with a narration revision.");
    }
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400, headers });
  }
}
