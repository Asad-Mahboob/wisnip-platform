import { requireAdmin } from "../lib/admin.server";
import { drafts } from "../catalogue/model";
import type { Publication } from "../catalogue/published.server";
import { uuid } from "./data.server";

export async function editionPreview(request: Request, id: string): Promise<Publication> {
  if (!uuid.safeParse(id).success) throw new Response(null, { status: 404 });
  const { supabase, headers } = await requireAdmin(request);
  const { data: row } = await supabase.from("catalogue_entries").select("draft, slug, position")
    .eq("kind", "edition").eq("id", id).maybeSingle();
  if (!row) throw new Response(null, { status: 404, headers });
  return { id, kind: "edition", slug: row.slug, parentId: null, position: row.position,
    metadata: drafts.edition.parse(row.draft), dependencies: { catalogue: [], productions: [], resources: [] } };
}
