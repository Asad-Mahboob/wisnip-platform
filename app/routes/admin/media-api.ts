import { validatedMutationOrigin } from "../../lib/request-origin.server";
import { createHash } from "node:crypto";
import type { Route } from "./+types/media-api";
import { requireAdmin } from "../../lib/admin.server";
import { MEDIA_BUCKET, readBoundedUpload } from "../../resources/media.server";
import { inspectBinaryAsset } from "../../resources/binary-validation";
import type { AssetResourceSource } from "../../resources";

export async function action({ request }: Route.ActionArgs) {
  const { supabase, headers } = await requireAdmin(request);
  if (request.method !== "POST") return new Response(null, { status: 405, headers });
  if (!validatedMutationOrigin(request))
    return Response.json({ error: "Invalid origin." }, { status: 403, headers });
  try {
    const filename = new URL(request.url).searchParams.get("filename") ?? "";
    if (!filename || filename.length > 255) throw new Error("Invalid file name.");
    const artwork = new URL(request.url).searchParams.get("use") === "artwork";
    const bytes = await readBoundedUpload(request, (artwork ? 12 : 64) * 1024 * 1024);
    const { format, mimeType, category } = inspectBinaryAsset(filename,
      request.headers.get("content-type") ?? "", bytes);
    if (artwork && !["image/jpeg", "image/png", "image/webp"].includes(mimeType))
      throw new Error("Choose a PNG, JPEG or WebP image.");
    const checksum = createHash("sha256").update(bytes).digest("hex");
    const path = checksum + "." + format;
    const storage = supabase.storage.from(MEDIA_BUCKET);
    const upload = await storage.upload(path, bytes, { upsert: false, contentType: mimeType });
    if (upload.error && !(await storage.exists(path)).data) {
      throw new Error("Upload failed. Verify private media storage is configured.");
    }
    const source: AssetResourceSource = { type: "asset", bucket: MEDIA_BUCKET, path,
      mimeType, byteSize: bytes.length, checksum };
    return Response.json({ source, category }, { headers });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400, headers });
  }
}
