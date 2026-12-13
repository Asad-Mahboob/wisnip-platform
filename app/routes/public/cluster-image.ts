import { publicSession, uuid } from "../../public/data.server";
import { clusterImages } from "../../public/cluster-media";
import type { Route } from "./+types/cluster-image";
import { requireClusters } from "../../public/features";

export async function loader({ request, params }: Route.LoaderArgs) {
  requireClusters();
  const session = await publicSession(request);
  if (!session || !uuid.safeParse(params.id).success) throw new Response(null, { status: 404 });
  const { supabase, headers } = session;
  const { data: post } = await supabase.from("wisnip_posts").select("image_path").eq("id", params.id).maybeSingle();
  if (!post?.image_path) return new Response(null, { status: 404, headers });
  const signed = await supabase.storage.from(clusterImages).createSignedUrl(post.image_path, 120);
  if (!signed.data) return new Response(null, { status: 404, headers });
  headers.set("Location", signed.data.signedUrl);
  return new Response(null, { status: 302, headers });
}
