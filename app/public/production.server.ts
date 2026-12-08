import { validateProduction, type Production } from "../production";
import { catalogue, type PublicDb } from "./data.server";
import type { Publication } from "../catalogue/published.server";
import { precompileProduction } from "../runtime/visual/precompile.server";

const productions = new Map<string, { production: Production; bytes: number }>();
const productionBudget = 12 * 1024 * 1024;
let productionBytes = 0;

export async function readAuthorizedProduction(db: PublicDb, entry: string, revision: string, currentFlow?: Publication) {
  const cached = productions.get(revision);
  if (cached) {
    const publication = currentFlow?.id === entry && currentFlow.kind === "flow" ? currentFlow :
      await catalogue(db, ["flow", "journey", "journey-item", "edition", "library"], { entry, limit: 1 })
        .then(rows => rows[0]).catch(() => { throw new Response(null, { status: 503 }); });
    if (!publication?.dependencies.productions.some(link =>
      link.revisionId === revision && link.productionId === cached.production.id)) {
      throw new Response(null, { status: 404 });
    }
    // Another request may have evicted this entry while authorization was in flight.
    if (productions.get(revision) === cached) {
      productions.delete(revision);
      productions.set(revision, cached);
    }
    return cached.production;
  }
  const { data: snapshot, error } = await db.rpc("public_production", { p_entry: entry, p_revision: revision });
  if (error) throw new Response(null, { status: 503 });
  const result = validateProduction(snapshot);
  if (!result.success) throw new Response(null, { status: 404 });
  // Cached per revision, so each published revision is transpiled once per instance.
  precompileProduction(result.production);
  const bytes = Buffer.byteLength(JSON.stringify(result.production));
  if (bytes <= productionBudget && !productions.has(revision)) {
    while (productionBytes + bytes > productionBudget || productions.size >= 24) {
      const oldest = productions.keys().next().value!;
      productionBytes -= productions.get(oldest)!.bytes;
      productions.delete(oldest);
    }
    productions.set(revision, { production: result.production, bytes });
    productionBytes += bytes;
  }
  return result.production;
}

