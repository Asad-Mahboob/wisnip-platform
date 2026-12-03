import { catalogue, publicSession, uuid } from "../../public/data.server";
import { artworkPath } from "../../catalogue/artwork";
import { MEDIA_BUCKET } from "../../resources/media.server";
import type { Route } from "./+types/artwork";

export async function loader({ params, request }: Route.LoaderArgs) {
  const session = await publicSession(request);
  if (!session || !uuid.safeParse(params.id).success || !["banner", "artwork"].includes(params.field)) return new Response(null, { status: 404 });
  const [entry] = await catalogue(session.supabase, ["flow", "journey", "journey-item", "edition"], { entry: params.id });
  const value = (entry?.metadata as Record<string, unknown> | undefined)?.[params.field];
  if (typeof value !== "string" || !value.startsWith("storage:") || !artworkPath.test(value.slice(8))) return new Response(null, { status: 404 });
  const result = await session.supabase.storage.from(MEDIA_BUCKET).createSignedUrl(value.slice(8), 120);
  if (!result.data) return new Response(null, { status: 404 });
  session.headers.set("Location", result.data.signedUrl);
  return new Response(null, { status: 302, headers: session.headers });
}
