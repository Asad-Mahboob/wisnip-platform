import { catalogue, uuid, type PublicDb } from "./data.server";
import { editionStyle } from "./theme";

export async function activeEdition(db: PublicDb) {
  return (await catalogue(db, ["edition"], { limit: 1 }))[0] ?? null;
}

export async function previewEditionStyle(db: PublicDb) {
  const edition = await activeEdition(db);
  return editionStyle(edition && "accent" in edition.metadata ? edition.metadata : undefined);
}

export async function hasLibraryPreview(db: PublicDb, id: string | undefined, requested: boolean) {
  if (requested) return true;
  if (!uuid.safeParse(id).success) return false;
  const { data, error } = await db.from("productions").select("library_private").eq("id", id).maybeSingle();
  return !error && data?.library_private === true;
}
