// Resource persistence shared by Resources, Studio, narration, export and AI tools.
import type { SupabaseClient } from "@supabase/supabase-js";
import { ResourceRegistry } from "./registry";
import type { Resource } from "./types";

type Database = Pick<SupabaseClient, "from" | "rpc">;

export type SavedResource = { resourceId: string; revisionId: string; deduplicated: boolean };

const missingFunction = (code?: string) => code === "PGRST202" || code === "42883";

/**
 * Saves a resource revision. Identical content reuses the existing revision (and identical
 * production-scoped binary assets reuse their resource) once the revision lifecycle migration is
 * applied; before that, the original non-deduplicating RPC is used.
 */
export async function saveResource(db: Database, resource: Resource, isNew: boolean): Promise<SavedResource> {
  // Character and animation documents carry semantic rules beyond the generic resource schema.
  // The validator loads on demand so ordinary saves and server cold starts don't pay for it.
  if (resource.source.type === "data" && /^wisnip-(character|animation)$/.test(String((resource.source.data as { format?: unknown }).format))) {
    const { semanticResourceIssues } = await import("../character/document");
    const issues = semanticResourceIssues(resource);
    if (issues.length) throw new Error("Invalid " + resource.kind + " document: " + issues.slice(0, 6).map((issue) => `${issue.path}: ${issue.message}`).join("; "));
    const geometry = resource.source.data.geometry;
    if (resource.source.data.format === "wisnip-character" && geometry && typeof geometry === "object" && !Array.isArray(geometry)) {
      const pin = resource.dependencies.find(dep => dep.alias === geometry.dependency);
      if (!pin) throw new Error("Missing geometry module dependency.");
      const { validateResource } = await import("./validation");
      const parsed = validateResource(await loadResourceDocument(db, pin.resourceId, pin.revisionId));
      if (!parsed.success || parsed.resource.kind !== "module" || parsed.resource.source.type !== "code" || parsed.resource.target === "audio")
        throw new Error("The geometry dependency must be a visual code module.");
    }
  }
  const v2 = await db.rpc("studio_save_resource_v2", { p_document: resource, p_new: isNew });
  if (!v2.error) {
    const saved = v2.data as { resourceId: string; revisionId: string; deduplicated: boolean };
    return { resourceId: saved.resourceId, revisionId: saved.revisionId, deduplicated: !!saved.deduplicated };
  }
  if (!missingFunction(v2.error.code)) throw new Error(v2.error.message);
  const { error } = await db.rpc("studio_save_resource", { p_document: resource, p_new: isNew });
  if (error) throw new Error(error.message);
  return { resourceId: resource.id, revisionId: resource.revisionId, deduplicated: false };
}

export async function loadResourceDocument(db: Database, resourceId: string, revisionId: string): Promise<unknown> {
  const { data, error } = await db.from("resource_revisions").select("document")
    .eq("resource_id", resourceId).eq("id", revisionId).maybeSingle();
  if (error || !data) throw new Error(`Missing resource ${resourceId}, revision ${revisionId}.`);
  return data.document;
}

export function databaseResourceRegistry(db: Database, overlay?: Resource) {
  return new ResourceRegistry(async ({ resourceId, revisionId }) =>
    overlay && overlay.id === resourceId && overlay.revisionId === revisionId ? overlay : loadResourceDocument(db, resourceId, revisionId));
}
