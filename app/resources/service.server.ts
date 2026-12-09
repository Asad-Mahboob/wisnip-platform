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
