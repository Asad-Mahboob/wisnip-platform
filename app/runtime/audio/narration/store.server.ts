// Prepared narration storage, shared by Studio (browser synthesis, uploaded WAV) and the AI (server
// synthesis): one identity per exact settings, Opus encoding with the measured duration, a private
// media asset and a resource revision. Identical narration is reused, never duplicated.
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createResource, validateResource, type Resource } from "../../../resources";
import { MEDIA_BUCKET } from "../../../resources/media.server";
import { saveResource } from "../../../resources/service.server";
import { encodePreparedNarration } from "./encode.server";
import { narrationKey, narrationResourceId, type NarrationSettings } from "./prepared";

export async function lookupPreparedNarration(db: SupabaseClient, key: string): Promise<Resource | null> {
  const response = await db.from("resource_revisions").select("document")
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

export function narrationEncoder(): string {
  const executable = process.env.WISNIP_EXPORT_FFMPEG?.trim() || (import.meta.env?.DEV ? "ffmpeg" : "");
  if (!executable) throw new Error("FFmpeg is required to prepare compressed narration.");
  return executable;
}

/** Encodes and stores narration WAV for exact settings; returns the resource and its measured duration. */
export async function storePreparedNarration(db: SupabaseClient, settings: NarrationSettings, wav: Buffer, signal: AbortSignal,
  options: { regenerate?: boolean } = {}): Promise<{ resource: Resource; key: string; duration: number; reused: boolean }> {
  const key = await narrationKey(settings);
  const existing = await lookupPreparedNarration(db, key);
  const durationOf = (resource: Resource) => Number((resource.metadata as { duration?: unknown }).duration) || 0;
  if (existing && !options.regenerate) return { resource: existing, key, duration: durationOf(existing), reused: true };
  const { compressed, duration } = await encodePreparedNarration(wav, narrationEncoder(), signal);
  const checksum = createHash("sha256").update(compressed).digest("hex");
  const path = checksum + ".ogg";
  const storage = db.storage.from(MEDIA_BUCKET);
  const upload = await storage.upload(path, compressed, { contentType: "audio/ogg", upsert: false });
  if (upload.error && !(await storage.exists(path)).data)
    throw new Error("Unable to store narration. Check the private media bucket and policies.");
  signal.throwIfAborted();
  const resource = createResource("Prepared narration · " + settings.voice, "audio", {
    type: "asset", bucket: MEDIA_BUCKET, path, byteSize: compressed.length, mimeType: "audio/ogg", checksum,
  });
  resource.id = narrationResourceId(key);
  resource.metadata = { assetScope: "production", narrationKey: key, duration };
  try {
    const saved = await saveResource(db, resource, !existing);
    // Identical regenerated narration reuses the stored revision instead of duplicating it.
    return { resource: saved.deduplicated ? { ...resource, revisionId: saved.revisionId } : resource, key, duration, reused: false };
  } catch {
    const recovered = await lookupPreparedNarration(db, key);
    if (recovered && !existing) return { resource: recovered, key, duration: durationOf(recovered), reused: true };
    throw new Error("The encoded asset could not be associated with a narration revision.");
  }
}
