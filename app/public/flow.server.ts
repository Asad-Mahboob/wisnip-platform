import { pageSize } from "./pagination";
import { data } from "react-router";
import { catalogue, filters, interactions, publicSession, uuid } from "./data.server";
import type { Publication } from "../catalogue/published.server";

async function loadTaxonomy(db: Parameters<typeof catalogue>[0]) {
  const records: Publication[] = [];
  const limit = 100;
  for (let offset = 0; ; offset += limit) {
    const page = await catalogue(db, ["subject", "topic"], { offset, limit });
    records.push(...page);
    if (page.length < limit) return records;
  }
}

export async function loadFlow(request: Request) {
  const session = await publicSession(request);
  const url = new URL(request.url);
  const filter = filters(url);
  const firstId = uuid.safeParse(url.searchParams.get("entry")).data;
  const offset = Math.min(20_000, Math.max(0, Number.parseInt(url.searchParams.get("offset") ?? "", 10) || 0));
  if (!session) return { entries: [] as Publication[], taxonomy: [] as Publication[], reactions: [], more: false, filter, offset };
  const { supabase, user, headers } = session;
  const options = { ...filter, offset, limit: pageSize + 1 };
  const [list, pinned, taxonomy] = await Promise.all([
    catalogue(supabase, ["flow"], options),
    firstId && !offset ? catalogue(supabase, ["flow"], { ...filter, entry: firstId, limit: 1 }) : [],
    offset ? [] : loadTaxonomy(supabase),
  ]);
  const entries = [...pinned, ...list.slice(0, pageSize).filter(entry => !pinned.some(item => item.id === entry.id))];
  return data({ entries, taxonomy, more: list.length > pageSize, filter, offset,
    reactions: user ? await interactions(supabase, entries.map(entry => entry.id)) : [] }, { headers });
}
