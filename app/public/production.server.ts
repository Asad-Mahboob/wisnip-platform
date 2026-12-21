import { validateProduction, type Production } from "../production";
import { catalogue, type PublicDb } from "./data.server";
import type { Publication } from "../catalogue/published.server";
import type { ProductionText } from "./production-text.server";
import { recordFlag, recordSpan, responseStarted, timedSync } from "../lib/server-timing.server";

/**
 * Published production revisions prepared for public delivery.
 *
 * A revision is immutable, so its preparation is deterministic and done at most once per process:
 *   1. retrieval and authorization (the `public_production` RPC), then schema validation;
 *   2. text extraction (narration, subtitles, authored prose) from the authored source;
 *   3. compilation of its code modules to executable JavaScript, only when a caller needs the
 *      executable form (delivery). Text and metadata readers never wait for, or trigger, it.
 *
 * Concurrent requests for a revision share one preparation. Every caller is still authorized:
 * a request that performed the RPC was authorized by it; any other caller (a later request, or
 * a concurrent one for another entry) must find the revision in the current publication of the
 * entry it asked for, exactly as a cache hit always has been.
 */

// TypeScript (~9 MB, ~300 ms to evaluate on a cold instance) is needed only when a revision is
// prepared. Loading it here on demand keeps it out of every server cold start.
const textModule = () => import("./production-text.server");
const compilerModule = () => import("../runtime/visual/precompile.server");

type Executable = { production: Production; bytes: number };

export type PreparedProduction = {
  productionId: string;
  /** Authored properties (library links, audio mix). Not changed by compilation. */
  properties: Production["properties"];
  text: ProductionText;
  /** The production with its code modules compiled; prepared once per revision on first call. */
  scene(index: number): Promise<Production>;
  executable(): Promise<Executable>;
};

type Slot = { entry: string; settled: boolean; promise: Promise<PreparedProduction>; bytes: number };

const slots = new Map<string, Slot>();
const productionBudget = 12 * 1024 * 1024;
let productionBytes = 0;

function evict(revision: string, slot: Slot) {
  if (slots.get(revision) !== slot) return;
  slots.delete(revision);
  productionBytes -= slot.bytes;
}

function remember(revision: string, slot: Slot, bytes: number) {
  if (slots.get(revision) !== slot) return;
  // Compiled modules replace authored source and keep an executable copy: budget twice the authored size.
  slot.bytes = bytes * 2;
  if (slot.bytes > productionBudget) { slots.delete(revision); return; }
  productionBytes += slot.bytes;
  while (productionBytes > productionBudget || slots.size > 24) {
    const [oldest, candidate] = slots.entries().next().value!;
    if (candidate === slot) break;
    evict(oldest, candidate);
  }
}

async function prepare(db: PublicDb, entry: string, revision: string, deferred: boolean): Promise<{ prepared: PreparedProduction; bytes: number }> {
  // The download starts at once. A deferred caller (whose result streams after the first byte)
  // runs the CPU-bound part (parser load, validation, text) only once its response has started.
  const download = Promise.resolve(db.rpc("public_production", { p_entry: entry, p_revision: revision }));
  // Observed below; this only keeps a failure during the wait from being reported as unhandled.
  download.catch(() => {});
  if (deferred) await responseStarted();
  const [snapshot, text] = await Promise.all([download,
    // The parser loads while the revision downloads.
    textModule()]);
  if (snapshot.error) throw new Response(null, { status: 503 });
  const result = timedSync("validate", () => validateProduction(snapshot.data));
  if (!result.success) throw new Response(null, { status: 404 });
  const production = result.production;
  // Text is read from the authored source, before compilation replaces it with executable code.
  const extracted = timedSync("text", () => text.extractProductionText(production));
  const bytes = timedSync("measure", () => Buffer.byteLength(JSON.stringify(production)));
  let executable: Promise<Executable> | undefined;
  return {
    bytes,
    prepared: {
      productionId: production.id, properties: production.properties, text: extracted,
      async scene(index) {
        const scene = production.scenes[index];
        if (!scene) throw new Response(null, { status: 404 });
        // attach() memoizes compiled modules on the authorized revision.
        const { precompileProduction } = await compilerModule();
        await precompileProduction({ ...production, scenes: [scene] });
        return production;
      },
      executable: () => executable ??= (async () => {
        const { precompileProduction } = await compilerModule();
        const started = performance.now();
        // Compiles in place: the authored object is never handed to callers before this completes.
        await precompileProduction(production);
        recordSpan("compile", performance.now() - started);
        return { production, bytes: bytes * 2 };
      })().catch(error => { executable = undefined; throw error; }),
    },
  };
}

async function authorize(db: PublicDb, entry: string, revision: string, productionId: string, currentFlow?: Publication) {
  const publication = currentFlow?.id === entry && currentFlow.kind === "flow" ? currentFlow :
    await catalogue(db, ["flow", "journey", "journey-item", "edition", "library"], { entry, limit: 1 })
      .then(rows => rows[0]).catch(() => { throw new Response(null, { status: 503 }); });
  if (!publication?.dependencies.productions.some(link => link.revisionId === revision && link.productionId === productionId)) {
    throw new Response(null, { status: 404 });
  }
}

/**
 * Starts loading the text parser for a page that will render a production's text. Its evaluation
 * (~300 ms on a cold instance) then overlaps the page's database round trips instead of following
 * them. A no-op once loaded; any revision already prepared in this process has loaded it.
 */
export function preloadProductionText() {
  void textModule().catch(() => {});
}

/** Retrieves, authorizes, validates and extracts text from a published revision, without compiling it. */
export async function readAuthorizedPreparedProduction(db: PublicDb, entry: string, revision: string,
  currentFlow?: Publication, options: { deferred?: boolean } = {}): Promise<PreparedProduction> {
  const slot = slots.get(revision);
  if (slot) {
    // A concurrent request for the same entry shares the in-flight RPC's authorization and outcome.
    const joined = !slot.settled && slot.entry === entry;
    recordFlag("production", slot.settled ? "hit" : "joined");
    if (joined) return slot.promise;
    const prepared = await slot.promise.catch(() => null);
    // The other entry's request failed: this one is prepared on its own terms.
    if (!prepared) return readAuthorizedPreparedProduction(db, entry, revision, currentFlow, options);
    await authorize(db, entry, revision, prepared.productionId, currentFlow);
    if (slots.get(revision) === slot) { slots.delete(revision); slots.set(revision, slot); }
    return prepared;
  }
  recordFlag("production", "miss");
  const created: Slot = { entry, settled: false, bytes: 0, promise: null! };
  created.promise = prepare(db, entry, revision, !!options.deferred).then(({ prepared, bytes }) => {
    created.settled = true;
    remember(revision, created, bytes);
    return prepared;
  }, error => {
    created.settled = true;
    // Failures are never cached: authorization and availability are decided per request.
    if (slots.get(revision) === created) slots.delete(revision);
    throw error;
  });
  slots.set(revision, created);
  return created.promise;
}

/** The executable production, with the text equivalent. Used by delivery. */
export async function readAuthorizedProductionDetails(db: PublicDb, entry: string, revision: string, currentFlow?: Publication) {
  const prepared = await readAuthorizedPreparedProduction(db, entry, revision, currentFlow);
  const { production, bytes } = await prepared.executable();
  return { production, bytes, text: prepared.text };
}

export async function readAuthorizedProduction(db: PublicDb, entry: string, revision: string, currentFlow?: Publication) {
  return (await readAuthorizedProductionDetails(db, entry, revision, currentFlow)).production;
}

/** Accessible text equivalent (narration transcript and authored prose) of a published revision. */
export async function readAuthorizedText(db: PublicDb, entry: string, revision: string, currentFlow?: Publication) {
  return (await readAuthorizedPreparedProduction(db, entry, revision, currentFlow)).text;
}
