import { z } from "zod";
import type { requireAdmin } from "../lib/admin.server";
import { validateProduction } from "../production";
import { drafts, editionActive, kinds, type Draft, type Kind } from "./model";

const snapshotSchema = z.strictObject({
  id: z.uuid(), kind: z.enum(kinds), slug: z.string(), parentId: z.uuid().nullable(), position: z.int().nonnegative(),
  metadata: z.unknown(),
  dependencies: z.strictObject({
    catalogue: z.array(z.strictObject({ entryId: z.uuid(), publicationId: z.uuid() })).default([]),
    productions: z.array(z.strictObject({ productionId: z.uuid(), revisionId: z.uuid() })),
    resources: z.array(z.strictObject({ resourceId: z.uuid(), revisionId: z.uuid() })),
  }),
});
export type Publication = Omit<z.infer<typeof snapshotSchema>, "metadata"> & { metadata: Draft };

export function parsePublication(value: unknown): Publication {
  const snapshot = snapshotSchema.parse(value);
  return { ...snapshot, metadata: drafts[snapshot.kind].parse(snapshot.metadata) };
}

type Database = Awaited<ReturnType<typeof requireAdmin>>["supabase"];

/** Internal retrieval boundary for future delivery handlers. Requires a trusted server database session. */
export async function readPublishedEntry(db: Database, kind: Kind, id: string, now = Date.now()) {
  const { data: entry, error } = await db.from("catalogue_entries").select("id,published_id")
    .eq("kind", kind).eq("id", id).is("archived_at", null).maybeSingle();
  if (error) throw new Error(error.message);
  if (!entry?.published_id) return null;
  const { data: row, error: failure } = await db.from("catalogue_publications").select("snapshot")
    .eq("entry_id", id).eq("id", entry.published_id).maybeSingle();
  if (failure) throw new Error(failure.message);
  if (!row) return null;
  const publication = parsePublication(row.snapshot);
  if (publication.id !== id || publication.kind !== kind) return null;
  if (publication.kind === "journey-item" && (!publication.parentId ||
      !await readPublishedEntry(db, "journey", publication.parentId, now))) return null;
  if ("visible" in publication.metadata && !publication.metadata.visible) return null;
  if ("releaseAt" in publication.metadata && publication.metadata.releaseAt && Date.parse(publication.metadata.releaseAt) > now) return null;
  return publication;
}

export async function readPublishedJourney(db: Database, id: string, now = Date.now()) {
  const journey = await readPublishedEntry(db, "journey", id, now);
  if (!journey) return null;
  const { data, error } = await db.from("catalogue_entries").select("id").eq("parent_id", id)
    .eq("kind", "journey-item").is("archived_at", null).not("published_id", "is", null);
  if (error) throw new Error(error.message);
  const items = (await Promise.all(data.map(({ id: childId }) => readPublishedEntry(db, "journey-item", childId, now))))
    .filter((item): item is Publication => item !== null && item.parentId === id)
    .sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
  return items.length ? { journey, items } : null;
}

/** Resolve an exact production only through the current publication that authorizes it. */
export async function readPublishedProduction(db: Database, kind: "flow" | "journey" | "journey-item",
  entryId: string, revisionId: string, now = Date.now()) {
  const publication = await readPublishedEntry(db, kind, entryId, now);
  const link = publication?.dependencies.productions.find((item) => item.revisionId === revisionId);
  if (!publication || !link) return null;
  const { data, error } = await db.from("production_revisions").select("snapshot")
    .eq("id", link.revisionId).eq("production_id", link.productionId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return null;
  const result = validateProduction(data.snapshot);
  if (!result.success || result.production.id !== link.productionId) return null;
  return { production: result.production, resourceRevisions: publication.dependencies.resources,
    contextualPublications: publication.dependencies.catalogue };
}

export async function readActiveEdition(db: Database, now = Date.now()) {
  const { data: settings, error } = await db.from("catalogue_entries").select("id")
    .eq("kind", "settings").eq("slug", "platform").maybeSingle();
  if (error) throw new Error(error.message);
  if (!settings) return null;
  const platform = await readPublishedEntry(db, "settings", settings.id, now);
  if (!platform || !("editionsEnabled" in platform.metadata) || !platform.metadata.editionsEnabled) return null;
  const { data: rows, error: failure } = await db.from("catalogue_entries").select("id")
    .eq("kind", "edition").is("archived_at", null).not("published_id", "is", null);
  if (failure) throw new Error(failure.message);
  const active = [];
  for (const { id } of rows) {
    const edition = await readPublishedEntry(db, "edition", id, now);
    if (!edition || !("startsAt" in edition.metadata) || !editionActive(edition.metadata, now)) continue;
    if (!await readPublishedJourney(db, edition.metadata.journey, now)) continue;
    active.push({ edition, start: edition.metadata.startsAt ?? "" });
  }
  active.sort((a, b) => b.start.localeCompare(a.start) ||
    a.edition.position - b.edition.position || a.edition.id.localeCompare(b.edition.id));
  return active[0]?.edition ?? null;
}
