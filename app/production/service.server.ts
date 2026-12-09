// Production persistence shared by Unified Studio and AI tools.
import type { SupabaseClient } from "@supabase/supabase-js";
import { prepareResources } from "../resources";
import { databaseResourceRegistry } from "../resources/service.server";
import type { Production } from "./types";
import { validateProduction } from "./validation";

type Database = Pick<SupabaseClient, "from" | "rpc">;

export type RevisionKind = "named" | "checkpoint" | "ai";
export type SavedProduction = { version: number; revision: string | null; deduplicated: boolean; unchanged: boolean };
export type WorkingProduction = { production: Production; version: number; publishedRevision: string | null;
  versions: { id: string; name: string; description: string; createdAt: string }[] };

const missingFunction = (code?: string) => code === "PGRST202" || code === "42883";

/** Checks that every pinned resource revision and prerender exists and is consistent. */
export async function verifyProductionResources(db: Database, production: Production, signal?: AbortSignal) {
  const registry = databaseResourceRegistry(db);
  try {
    await prepareResources(production, registry, { signal });
    for (const scene of production.scenes) {
      if (!scene.prerender) continue;
      const resource = await registry.get(scene.prerender);
      if (resource.source.type !== "asset" || resource.source.mimeType !== "video/mp4" ||
          resource.metadata.sceneFingerprint !== scene.prerender.fingerprint)
        throw new Error(`Invalid prerender asset for "${scene.name}".`);
    }
  } finally {
    registry.dispose();
  }
}

/**
 * Saves the working draft and optionally records a revision. Identical content never creates a
 * duplicate revision and an unchanged draft is not rewritten (revision lifecycle migration);
 * without that migration the original save function is used.
 */
export async function saveProduction(db: Database, production: Production, expected: number,
  revision?: { label: string; kind?: RevisionKind; description?: string }): Promise<SavedProduction> {
  const v2 = await db.rpc("studio_save_v2", { p_document: production, p_expected: expected, p_label: revision?.label ?? null,
    p_kind: revision?.kind ?? "named", p_description: revision?.description ?? "" });
  if (!v2.error) {
    const saved = v2.data as SavedProduction;
    return { version: Number(saved.version), revision: saved.revision ?? null, deduplicated: !!saved.deduplicated, unchanged: !!saved.unchanged };
  }
  if (!missingFunction(v2.error.code)) throw new Error(v2.error.message);
  const { data: version, error } = await db.rpc("studio_save", { p_document: production, p_expected: expected, p_label: revision?.label ?? null });
  if (error) throw new Error(error.message);
  const saved = revision ? await db.from("production_revisions").select("id")
    .eq("production_id", production.id).eq("version", version).maybeSingle() : null;
  return { version: Number(version), revision: saved?.data?.id ?? null, deduplicated: false, unchanged: false };
}

export async function loadWorkingProduction(db: Database, id: string): Promise<WorkingProduction | null> {
  const { data, error } = await db.rpc("studio_load_working", { p_id: id });
  if (error) throw new Error(error.message);
  if (!data) return null;
  const archive = data as { production: unknown; version: number; publishedRevision: string | null; versions: WorkingProduction["versions"] };
  const parsed = validateProduction(archive.production);
  if (!parsed.success) throw new Error("The working production is invalid: " + parsed.issues.map((issue) => issue.message).join("; "));
  if (parsed.production.id !== id) return null;
  return { production: parsed.production, version: Number(archive.version), publishedRevision: archive.publishedRevision ?? null,
    versions: archive.versions ?? [] };
}

export async function loadProductionRevision(db: Database, id: string, revision: string): Promise<Production | null> {
  const { data } = await db.from("production_revisions").select("snapshot").eq("production_id", id).eq("id", revision).maybeSingle();
  const parsed = validateProduction(data?.snapshot);
  return parsed.success ? parsed.production : null;
}

export async function publishProductionRevision(db: Database, id: string, revision: string): Promise<string> {
  const { data, error } = await db.from("productions").update({ published_revision_id: revision }).eq("id", id).is("archived_at", null)
    .select("published_revision_id").maybeSingle();
  if (error || !data) throw new Error("Choose a saved revision of an active production.");
  return data.published_revision_id as string;
}

export async function autosaveProduction(db: Database, production: Production, baseVersion: number): Promise<{ saved: boolean; updatedAt: string | null }> {
  const { data, error } = await db.rpc("studio_autosave", { p_id: production.id, p_document: production, p_base_version: baseVersion });
  if (error) throw new Error(missingFunction(error.code) ? "Autosave requires the revision lifecycle migration." : error.message);
  return data as { saved: boolean; updatedAt: string | null };
}
