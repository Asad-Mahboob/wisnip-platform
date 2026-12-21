import { prepareArtwork } from "./variants.server";
// Catalogue mutations shared by the catalogue workspace and AI tools. Validation is identical for
// both callers: relationships, artwork, production pins and publication manifests.
import type { requireAdmin } from "../lib/admin.server";
import { drafts, type Draft, type Entry, type Kind } from "./model";
import { publicationManifest, readCatalogue, validateArtwork, validateProductionChoices, validateRelationships } from "./store.server";

type Database = Awaited<ReturnType<typeof requireAdmin>>["supabase"];

export type CatalogueInput = { kind: Kind; draft: Draft; slug: string; parent_id: string | null; position: number };

function current(entries: Entry[], id: string, kind?: Kind, expectedVersion?: number) {
  const entry = entries.find((row) => row.id === id && (!kind || row.kind === kind));
  if (!entry || (expectedVersion !== undefined && entry.version !== expectedVersion))
    throw new Error("This entry changed. Reload the page before editing it.");
  return entry;
}

export async function saveCatalogueEntry(db: Database, input: CatalogueInput, existing?: { id: string; version: number },
  entries?: Entry[]): Promise<{ id: string }> {
  const all = entries ?? await readCatalogue(db);
  const previous = existing ? current(all, existing.id, input.kind, existing.version) : undefined;
  if (previous?.archived_at) throw new Error("Restore the entry before editing it.");
  const draft = drafts[input.kind].parse(input.draft);
  const next = { draft, slug: input.slug, parent_id: input.parent_id, position: input.position };
  validateRelationships({ ...next, kind: input.kind, id: previous?.id }, all);
  await Promise.all([validateArtwork(db, draft), validateProductionChoices(db, draft, previous?.draft)]);
  const saved = previous
    ? await db.from("catalogue_entries").update({ ...next, updated_at: new Date().toISOString(), version: previous.version + 1 })
      .eq("id", previous.id).eq("version", previous.version).select("id").maybeSingle()
    : await db.from("catalogue_entries").insert({ ...next, kind: input.kind }).select("id").single();
  if (saved.error || !saved.data)
    throw new Error(saved.error?.code === "23505" ? "That slug is already in use." : saved.error?.message ?? "The entry changed. Reload before retrying.");
  return { id: saved.data.id as string };
}

export async function publishCatalogueEntry(db: Database, id: string, expectedVersion?: number, entries?: Entry[]): Promise<void> {
  const all = entries ?? await readCatalogue(db);
  const entry = current(all, id, undefined, expectedVersion);
  if (entry.archived_at) throw new Error("Restore the entry before publishing it.");
  const previous = entry.published_id && entry.kind !== "edition" ? await db.from("catalogue_publications")
    .select("metadata:snapshot->metadata").eq("entry_id", entry.id).eq("id", entry.published_id).maybeSingle() : null;
  if (previous?.error) throw previous.error;
  await validateProductionChoices(db, entry.draft, previous?.data?.metadata as Draft | undefined);
  const manifest = await publicationManifest(db, entry, all);
  await prepareArtwork(db, entry.draft);
  const { error } = await db.rpc("catalogue_publish", { p_id: entry.id, p_expected: entry.version, p_manifest: manifest });
  if (error) throw new Error(error.message);
}

export async function changeCatalogueState(db: Database, id: string, intent: "unpublish" | "archive" | "restore",
  expectedVersion?: number, entries?: Entry[]): Promise<void> {
  const all = entries ?? await readCatalogue(db);
  const entry = current(all, id, undefined, expectedVersion);
  if (intent === "archive" && (entry.kind === "subject" || entry.kind === "topic") &&
      all.some((row) => !row.archived_at && (row.parent_id === entry.id || ("subject" in row.draft && row.draft.subject === entry.id))))
    throw new Error("Move or archive the entries associated with this subject or topic first.");
  const update = intent === "unpublish" ? { published_id: null } :
    intent === "archive" ? { archived_at: new Date().toISOString(), published_id: null } : { archived_at: null };
  const { data: row, error } = await db.from("catalogue_entries")
    .update({ ...update, version: entry.version + 1, updated_at: new Date().toISOString() })
    .eq("id", entry.id).eq("version", entry.version).select("id").maybeSingle();
  if (error || !row) throw new Error(error?.message ?? "The entry changed. Reload before retrying.");
}
