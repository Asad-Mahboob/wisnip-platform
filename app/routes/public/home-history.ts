import { catalogueByIds, forClient, publicSession, uuid } from "../../public/data.server";

// Only needed for local history outside the bounded server-rendered shelves.
export async function loader({ request }: { request: Request }) {
  const ids = new URL(request.url).searchParams
    .getAll("id")
    .slice(0, 8)
    .filter((id) => uuid.safeParse(id).success);
  const session = await publicSession(request);
  if (!session || !ids.length) return [];
  const entries = await catalogueByIds(session.supabase, ids, ["flow", "journey-item"]);
  const parents = [...new Set(entries.flatMap((row) => (row.parentId ? [row.parentId] : [])))];
  const journeys = await catalogueByIds(session.supabase, parents, ["journey"]);
  return [...entries, ...journeys].map(forClient);
}
