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
  const width = Number(new URL(request.url).searchParams.get("w"));
  if ([480, 800, 1280, 1920].includes(width)) {
    const key = value + ":" + width;
    let pending = variants.get(key);
    if (!pending) {
      pending = (async () => {
        const [file, { default: sharp }] = await Promise.all([
          session.supabase.storage.from(MEDIA_BUCKET).download(value.slice(8)), import("sharp"),
        ]);
        if (!file.data) throw new Error("Missing artwork");
        const image = await sharp(await file.data.arrayBuffer(), { limitInputPixels: 32000000 })
          .resize({ width, height: width * 2, fit: "inside", withoutEnlargement: true })
          .webp({ quality: 82 }).toBuffer();
        return new Uint8Array(image);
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
      variants.delete(key); // Fall back to the original storage redirect.
    }
  }
  const result = await session.supabase.storage.from(MEDIA_BUCKET).createSignedUrl(value.slice(8), 120);
  if (!result.data) return new Response(null, { status: 404 });
  session.headers.set("Location", result.data.signedUrl);
  return new Response(null, { status: 302, headers: session.headers });
}
