import type { SupabaseClient } from "@supabase/supabase-js";
import type { Production } from "../production";
import { prepareResources, type ResolvedResource, type Resource } from "../resources";
import { databaseResourceRegistry } from "../resources/service.server";

/** Resolves every resource a production pins (with dependencies) and signs its stored assets. */
export async function collectRenderResources(db: SupabaseClient, production: Production, signal: AbortSignal, ttlSeconds = 900) {
  const registry = databaseResourceRegistry(db);
  try {
    const prepared = await prepareResources(production, registry, { signal });
    const resources = new Map<string, Resource>();
    const visit = (entry: ResolvedResource) => {
      if (resources.has(entry.resource.revisionId)) return;
      resources.set(entry.resource.revisionId, entry.resource);
      for (const dependency of Object.values(entry.dependencies)) visit(dependency);
    };
    for (const entry of prepared.getAll()) visit(entry.resolved);
    const signedAssets: Record<string, string> = Object.create(null);
    for (const resource of resources.values()) {
      signal.throwIfAborted();
      if (resource.source.type !== "asset") continue;
      const { data, error } = await db.storage.from(resource.source.bucket).createSignedUrl(resource.source.path, ttlSeconds);
      if (error || !data) throw new Error(`Cannot access "${resource.name}".`);
      signedAssets[resource.revisionId] = data.signedUrl;
    }
    return { resources: [...resources.values()], signedAssets };
  } finally {
    registry.dispose();
  }
}
