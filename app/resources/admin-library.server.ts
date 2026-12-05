import type { requireAdmin } from "../lib/admin.server";
import type { LibraryRevision } from "../studio/resource-library";

type Database = Awaited<ReturnType<typeof requireAdmin>>["supabase"];

export async function listLibraryRevisions(db: Database, resource: string | null = null, signal?: AbortSignal) {
  const result: LibraryRevision[] = [];
  for (let offset = 0; ; offset += 200) {
    const query = db.rpc("admin_resource_revisions", { p_resource: resource }).range(offset, offset + 199);
    if (signal) query.abortSignal(signal);
    const { data, error } = await query;
    if (error) throw new Error(error.message);
    for (const row of data) result.push({
      id: row.id, revisionId: row.revision_id, createdAt: row.created_at, name: row.name, kind: row.kind,
      target: row.target, parameters: row.parameters ?? [], sourceType: row.source_type,
      mimeType: row.mime_type, archived: row.archived,
    });
    if (data.length < 200) return result;
  }
}
