import type { Route } from "./+types/catalogue-artwork";
import { requireAdmin } from "../../lib/admin.server";
import { artworkPath } from "../../catalogue/artwork";
import { MEDIA_BUCKET } from "../../resources/media.server";

export async function loader({ request, context }: Route.LoaderArgs) {
  const { supabase, headers } = await requireAdmin(request, context);
  const path = new URL(request.url).searchParams.get("path") ?? "";
  if (!artworkPath.test(path)) return new Response(null, { status: 400, headers });
  const { data, error } = await supabase.storage.from(MEDIA_BUCKET).createSignedUrl(path, 120);
  if (error || !data) return new Response(null, { status: 404, headers });
  headers.set("Cache-Control", "private, no-store");
  headers.set("Location", data.signedUrl);
  return new Response(null, { status: 302, headers });
}
