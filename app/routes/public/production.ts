import { requireAdmin } from "../../lib/admin.server";
import { editionPreview } from "../../public/preview.server";
import { validateProduction } from "../../production";
import { validateResource } from "../../resources/validation";
import { publicSession, uuid } from "../../public/data.server";
import type { Route } from "./+types/production";

export async function loader({ request, params }: Route.LoaderArgs) {
  const { entry, revision } = params;
  const session = await publicSession(request);
  if (!session || !uuid.safeParse(entry).success || !uuid.safeParse(revision).success) throw new Response(null, { status: 404 });
  const query = new URL(request.url).searchParams;
  if (query.has("preview")) {
    const { supabase, headers } = await requireAdmin(request);
    const edition = await editionPreview(request, entry);
    const link = "environment" in edition.metadata ? edition.metadata.environment : null;
    if (!link || link.revisionId !== revision) throw new Response(null, { status: 404, headers });
    const { data: row } = await supabase.from("production_revisions").select("snapshot")
      .eq("id", revision).eq("production_id", link.productionId).maybeSingle();
    const result = validateProduction(row?.snapshot);
    if (!result.success) throw new Response(null, { status: 404, headers });
    return Response.json(result.production, { headers });
  }
  const resource = query.get("resource");
  const { supabase, headers } = session;
  if (resource !== null) {
    if (!uuid.safeParse(resource).success) throw new Response(null, { status: 404 });
    const { data: document, error } = await supabase.rpc("public_production_resource", {
      p_entry: entry, p_resource: resource, p_revision: revision,
    });
    if (error) throw new Response(null, { status: 503 });
    const result = validateResource(document);
    if (!result.success || result.resource.id !== resource || result.resource.revisionId !== revision) throw new Response(null, { status: 404 });
    if (!query.has("asset")) return Response.json(result.resource, { headers });
    const source = result.resource.source;
    if (source.type !== "asset") throw new Response(null, { status: 404 });
    const signed = await supabase.storage.from(source.bucket).createSignedUrl(source.path, 300);
    if (!signed.data) throw new Response(null, { status: 404 });
    return Response.json({ url: signed.data.signedUrl }, { headers });
  }
  const { data: snapshot, error } = await supabase.rpc("public_production", { p_entry: entry, p_revision: revision });
  if (error) throw new Response(null, { status: 503 });
  const result = validateProduction(snapshot);
  if (!result.success) throw new Response(null, { status: 404 });
  return Response.json(result.production, { headers });
}
