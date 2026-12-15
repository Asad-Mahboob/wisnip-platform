import { catalogue, type PublicDb } from "./data.server";
import { recordFlag, timed } from "../lib/server-timing.server";

export type IndexedEntry = {
  id: string; kind: string; slug: string; parentId: string | null; title: string; publishedAt: string | null;
  subject: string | null; topic: string | null;
};

const kinds = ["subject", "topic", "flow", "journey", "journey-item", "library"];
const FRESH_MS = 5 * 60_000;
type CatalogueIndex = { at: number; entries: IndexedEntry[]; byId: Map<string, IndexedEntry>; bySlug: Map<string, IndexedEntry> };
let index: CatalogueIndex | null = null;
let loading: Promise<CatalogueIndex> | null = null;

async function load(db: PublicDb): Promise<IndexedEntry[]> {
  const entries: IndexedEntry[] = [];
  // Preferred: the bounded index RPC (adds publication time for <lastmod>).
  let after: string | null = null;
  for (;;) {
    const { data, error } = await db.rpc("public_catalogue_index", { p_kinds: kinds, p_after: after, p_limit: 1000 });
    if (error) {
      // Rolling deployment: fall back to paged public catalogue reads.
      if (error.code === "PGRST202" || error.code === "42883") break;
      throw new Error(error.message);
    }
    const rows = (data ?? []) as { entry_id: string; kind: string; slug: string; parent_id: string | null; title: string;
      published_at: string; subject_id: string | null; topic_id: string | null }[];
    entries.push(...rows.map(row => ({ id: row.entry_id, kind: row.kind, slug: row.slug, parentId: row.parent_id, title: row.title ?? "",
      publishedAt: row.published_at, subject: row.subject_id ?? null, topic: row.topic_id ?? null })));
    if (rows.length < 1000) return entries;
    after = rows.at(-1)!.entry_id;
  }
  for (let offset = 0; ; offset += 100) {
    const page = await catalogue(db, kinds, { offset, limit: 100 });
    entries.push(...page.map(entry => {
      const metadata = entry.metadata as { subject?: string | null; topic?: string | null };
      return { id: entry.id, kind: entry.kind, slug: entry.slug, parentId: entry.parentId, title: entry.metadata.title,
        publishedAt: null, subject: metadata.subject ?? null, topic: metadata.topic ?? null };
    }));
    if (page.length < 100) return entries;
  }
}

/**
 * Cached index of published entries for slug URLs and the sitemap. It holds
 * only public catalogue data and is refreshed every few minutes; a failed
 * refresh keeps serving the previous index.
 */
export async function catalogueIndex(db: PublicDb): Promise<CatalogueIndex> {
  const current = index;
  if (current && Date.now() - current.at < FRESH_MS) return current;
  recordFlag("catalogue-index", current ? "stale" : loading ? "joined" : "miss");
  const pending = loading ??= timed("catalogue-index", load(db)).then(entries => {
    const next: CatalogueIndex = {
      at: Date.now(), entries,
      byId: new Map(entries.map(entry => [entry.id, entry])),
      bySlug: new Map(entries.filter(entry => entry.kind !== "journey-item").map(entry => [entry.kind + ":" + entry.slug, entry])),
    };
    index = next;
    return next;
  }).finally(() => { loading = null; });
  if (current) {
    // Serve the previous index while refreshing in the background.
    void pending.catch(() => {});
    return current;
  }
  return pending;
}

export async function resolveSlug(db: PublicDb, kind: string, slug: string) {
  const found = (await catalogueIndex(db)).bySlug.get(kind + ":" + slug);
  if (found) return found;
  // A newly published entry may not be in the cached index yet.
  const current = index;
  if (current && Date.now() - current.at > 30_000) {
    index = { ...current, at: 0 };
    void catalogueIndex(db);
    const refreshed = await loading?.catch(() => undefined);
    return refreshed?.bySlug.get(kind + ":" + slug);
  }
  return undefined;
}
