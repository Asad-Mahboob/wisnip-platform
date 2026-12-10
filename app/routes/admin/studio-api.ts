import { validatedMutationOrigin } from "../../lib/request-origin.server";
import type { Route } from "./+types/studio-api";
import { requireProductionStaff, requireStaffCapability } from "../../lib/admin.server";
import { validateProduction } from "../../production/validation";
import { validateResource } from "../../resources/validation";
import { z } from "zod";
import { listLibraryRevisions } from "../../resources/admin-library.server";
import { autosaveProduction, publishProductionRevision, saveProduction, verifyProductionResources } from "../../production/service.server";
export async function loader({ request, context }: Route.LoaderArgs) {
  const { headers, supabase, superAdmin } = await requireProductionStaff(request, context);
  const url = new URL(request.url);
  headers.set("Cache-Control", "private, no-store");
  const resourceId = url.searchParams.get("resource");
  if (resourceId !== null) {
    if (!superAdmin) throw new Response("Access denied.", { status: 403, headers });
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
    if (!superAdmin) throw new Response("Access denied.", { status: 403, headers });
    const history = url.searchParams.get("history");
    if (history !== null && !z.uuid().safeParse(history).success)
      return Response.json({ error: "Invalid resource." }, { headers, status: 400 });
    try {
      return Response.json({ revisions: await listLibraryRevisions(supabase, history, request.signal) }, { headers });
    } catch {
      return Response.json({ error: "Unable to load the Resource Library." }, { headers, status: 500 });
    }
  }
  const productionId = url.searchParams.get("id");
  if (url.searchParams.has("autosave")) {
    if (!z.uuid().safeParse(productionId).success) return Response.json({ error: "Invalid production." }, { headers, status: 400 });
    const { data: row, error } = await supabase.from("studio_autosaves").select("document,base_version,updated_at")
      .eq("production_id", productionId!).maybeSingle();
    // Without the lifecycle migration there is simply nothing to restore.
    if (error) return Response.json({ autosave: null }, { headers });
    return Response.json({ autosave: row ? { production: row.document, baseVersion: Number(row.base_version), updatedAt: row.updated_at } : null }, { headers });
  }
  const revision = url.searchParams.get("productionRevision");
  if (revision) {
    if (!z.uuid().safeParse(productionId).success || !z.uuid().safeParse(revision).success)
      return Response.json({ error: "Invalid production revision." }, { headers, status: 400 });
    const { data, error } = await supabase.from("production_revisions").select("snapshot")
      .eq("production_id", productionId).eq("id", revision).maybeSingle();
    const result = validateProduction(data?.snapshot);
    return result.success ? Response.json({ production: result.production }, { headers }) :
      Response.json({ error: "Production revision is unavailable." }, { headers, status: error ? 503 : 404 });
  }
  const { data: archive, error } = await supabase.rpc("studio_load_working", {
    p_id: productionId || null,
  });
  return Response.json(error ? { error: error.message } : { archive }, {
    headers,
    status: error ? 500 : 200,
  });
}
export async function action({ request }: Route.ActionArgs) {
  const session = await requireProductionStaff(request);
  const { headers, supabase } = session;
  if (!validatedMutationOrigin(request))
    return Response.json({ error: "Invalid origin" }, { headers, status: 403 });
  try {
    const body = await request.json();
    if (body.intent === "publish-revision") {
      requireStaffCapability(session, "publish");
      const id = z.uuid().parse(body.id);
      const revision = z.uuid().parse(body.revision);
      try {
        return Response.json({ publishedRevision: await publishProductionRevision(supabase, id, revision) }, { headers });
      } catch (error) {
        return Response.json({ error: error instanceof Error ? error.message : String(error) }, { headers, status: 409 });
      }
    }
    requireStaffCapability(session, "edit");
    if (body.intent === "autosave") {
      const result = validateProduction(body.production);
      if (!result.success || !Number.isSafeInteger(body.baseVersion) || body.baseVersion < 1)
        return Response.json({ error: "Invalid autosave request" }, { headers, status: 400 });
      try {
        return Response.json(await autosaveProduction(supabase, result.production, body.baseVersion), { headers });
      } catch (error) {
        return Response.json({ error: error instanceof Error ? error.message : String(error) }, { headers, status: 409 });
      }
    }
    if (body.intent === "discard-autosave") {
      const id = z.uuid().parse(body.id);
      await supabase.from("studio_autosaves").delete().eq("production_id", id).eq("user_id", session.user.id);
      return Response.json({ ok: true }, { headers });
    }
    const result = validateProduction(body.production);
    if (
      !result.success ||
      !Number.isSafeInteger(body.expected) ||
      body.expected < 0 ||
      (body.label !== null && typeof body.label !== "string") ||
      (body.description !== undefined && typeof body.description !== "string") ||
      (body.kind !== undefined && body.kind !== "named" && body.kind !== "checkpoint")
    )
      return Response.json(
        { error: "Invalid save request" },
        { headers, status: 400 },
      );
    try {
      await verifyProductionResources(supabase, result.production, request.signal);
    } catch (error) {
      return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 422, headers });
    }
    try {
      const saved = await saveProduction(supabase, result.production, body.expected,
        body.label === null ? undefined : { label: body.label.slice(0, 200), kind: body.kind ?? "named", description: body.description ?? "" });
      if (saved.revision && !saved.deduplicated)
        void supabase.from("studio_autosaves").delete().eq("production_id", result.production.id).eq("user_id", session.user.id).then(() => {});
      return Response.json(saved, { headers });
    } catch (error) {
      return Response.json({ error: error instanceof Error ? error.message : String(error) }, { headers, status: 409 });
    }
  } catch (error) {
    if (error instanceof Response) throw error;
    return Response.json(
      { error: "Invalid request" },
      { headers, status: 400 },
    );
  }
}
