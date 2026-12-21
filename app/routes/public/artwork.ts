import { variantPath, widths } from "../../catalogue/artwork-sizes";
import { catalogue, publicSession, uuid } from "../../public/data.server";
import { artworkPath } from "../../catalogue/artwork";
import { MEDIA_BUCKET } from "../../resources/media.server";
import type { Route } from "./+types/artwork";

// Cache only resized bytes, never the authorization or the publication lookup.
const variants = new Map<string, Promise<Uint8Array<ArrayBuffer>>>();
export async function loader({ params, request }: Route.LoaderArgs) {
  const session = await publicSession(request);
  if (!session || !uuid.safeParse(params.id).success || !["banner", "artwork"].includes(params.field)) return new Response(null, { status: 404 });
  const [entry] = await catalogue(session.supabase, ["flow", "journey", "journey-item", "edition"], { entry: params.id });
  const value = (entry?.metadata as Record<string, unknown> | undefined)?.[params.field];
  if (typeof value !== "string" || !value.startsWith("storage:") || !artworkPath.test(value.slice(8))) return new Response(null, { status: 404 });
  const paramsUrl = new URL(request.url).searchParams;
  const version = paramsUrl.get("v");
  if (version && version !== value.slice(8, 24)) return new Response(null, {status: 404});
  const width = Number(paramsUrl.get("w"));
  if (widths.includes(width)) {
    const key = value + ":" + width;
    let pending = variants.get(key);
    if (!pending) {
      pending = (async () => {
        const bucket = session.supabase.storage.from(MEDIA_BUCKET);
        const prepared = await bucket.download(variantPath(value.slice(8), width));
        if (!prepared.data) throw new Error("Variant unavailable");
        return new Uint8Array(await prepared.data.arrayBuffer());
      })();
      if (variants.size >= 32) variants.delete(variants.keys().next().value!);
      variants.set(key, pending);
    }
    try {
      const bytes = await pending;
      session.headers.set("Content-Type", "image/webp");
      session.headers.set("Cache-Control", "private, max-age=3600");
      return new Response(bytes, { headers: session.headers });
    } catch {
      if (variants.get(key) === pending) variants.delete(key); // Legacy publication or storage error.
    }
  }
  const result = await session.supabase.storage.from(MEDIA_BUCKET).createSignedUrl(value.slice(8), 120);
  if (!result.data) return new Response(null, { status: 404 });
  session.headers.set("Cache-Control", "private, no-store");
  session.headers.set("Location", result.data.signedUrl);
  return new Response(null, { status: 302, headers: session.headers });
}
