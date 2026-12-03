import { ResourceRegistry, prepareResources } from "../../resources";
import type { Route } from "./+types/studio-api";
import { requireAdmin } from "../../lib/admin.server";
import { validateProduction } from "../../production/validation";
import { validateResource } from "../../resources/validation";
export async function loader({ request }: Route.LoaderArgs) {
  const { headers, supabase } = await requireAdmin(request);
  const url = new URL(request.url);
  headers.set("Cache-Control", "private, no-store");
  const resourceId = url.searchParams.get("resource");
  if (resourceId !== null) {
    const revisionId = url.searchParams.get("revision");
    if (!resourceId || !revisionId)
      return Response.json({ error: "Resource and revision are required." }, { headers, status: 400 });
    const { data: row, error } = await supabase.from("resource_revisions")
      .select("document").eq("resource_id", resourceId).eq("id", revisionId).maybeSingle();
    if (error || !row)
      return Response.json({ error: `Cannot load resource ${resourceId}, revision ${revisionId}.` }, { headers, status: error ? 500 : 404 });
    const result = validateResource(row.document);
    if (!result.success || result.resource.id !== resourceId || result.resource.revisionId !== revisionId)
      return Response.json({ error: "Invalid saved resource revision." }, { headers, status: 422 });
    const resource = result.resource;
    if (!url.searchParams.has("asset")) return Response.json({ resource }, { headers });
    if (resource.source.type !== "asset")
      return Response.json({ error: "This resource has no stored asset." }, { headers, status: 422 });
    const signed = await supabase.storage.from(resource.source.bucket)
      .createSignedUrl(resource.source.path, 300);
    if (signed.error)
      return Response.json({ error: `Unable to access the asset for "${resource.name}".` }, { headers, status: 404 });
    return Response.json({ url: signed.data.signedUrl }, { headers });
  }
  if (url.searchParams.has("catalog")) {
    const revisions = [];
    const pageSize = 100;
    for (let offset = 0; ; offset += pageSize) {
      const { data: rows, error } = await supabase.from("resource_revisions")
        .select("document, resources!inner(archived_at)")
        .order("created_at", { ascending: false }).order("id")
        .range(offset, offset + pageSize - 1);
      if (error) return Response.json({ error: "Unable to load the Resource Library." }, { headers, status: 500 });
      for (const row of rows) {
        const parsed = validateResource(row.document);
        if (parsed.success) {
          const { id, revisionId, name, kind, createdAt, target, parameters, source } = parsed.resource;
          revisions.push({ id, revisionId, name, kind, createdAt, target, parameters,
            archived: !!(row.resources as unknown as { archived_at?: string }).archived_at,
            sourceType: source.type, mimeType: source.type === "asset" ? source.mimeType : null });
        }
      }
      if (rows.length < pageSize) break;
    }
    return Response.json({ revisions }, { headers });
  }
  const { data: archive, error } = await supabase.rpc("studio_load", {
    p_id: url.searchParams.get("id") || null,
  });
  return Response.json(error ? { error: error.message } : { archive }, {
    headers,
    status: error ? 500 : 200,
  });
}
export async function action({ request }: Route.ActionArgs) {
  const { headers, supabase } = await requireAdmin(request);
  if (request.headers.get("origin") !== new URL(request.url).origin)
    return Response.json({ error: "Invalid origin" }, { headers, status: 403 });
  try {
    const body = await request.json();
    const result = validateProduction(body.production);
    if (
      !result.success ||
      !Number.isSafeInteger(body.expected) ||
      body.expected < 0 ||
      (body.label !== null && typeof body.label !== "string")
    )
      return Response.json(
        { error: "Invalid save request" },
        { headers, status: 400 },
      );
    const registry = new ResourceRegistry(async ({ resourceId, revisionId }) => {
      const { data, error } = await supabase.from("resource_revisions").select("document")
        .eq("resource_id", resourceId).eq("id", revisionId).maybeSingle();
      if (error || !data) throw new Error(`Missing resource ${resourceId}, revision ${revisionId}.`);
      return data.document;
    });
    try {
      await prepareResources(result.production, registry, { signal: request.signal });
      for (const scene of result.production.scenes) {
        if (!scene.prerender) continue;
        const resource = await registry.get(scene.prerender);
        if (resource.source.type !== "asset" || resource.source.mimeType !== "video/mp4" ||
            resource.metadata.sceneFingerprint !== scene.prerender.fingerprint)
          throw new Error(`Invalid prerender asset for "${scene.name}".`);
      }
    } catch (error) {
      return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 422, headers });
    } finally {
      registry.dispose();
    }
    const { data: version, error } = await supabase.rpc("studio_save", {
      p_document: result.production,
      p_expected: body.expected,
      p_label: body.label,
    });
    return Response.json(error ? { error: error.message } : { version }, {
      headers,
      status: error ? 409 : 200,
    });
  } catch {
    return Response.json(
      { error: "Invalid request" },
      { headers, status: 400 },
    );
  }
}
