import { requireAdmin } from "../../lib/admin.server";
import { editionPreview } from "../../public/preview.server";
import { validateProduction } from "../../production";
import type { Resource } from "../../resources/types";
import { validateResource } from "../../resources/validation";
import { anonymousSupabase, publicConfig, serverSupabase } from "../../lib/supabase.server";
import { catalogue, uuid, type PublicDb } from "../../public/data.server";
import type { Route } from "./+types/production";
import { readAuthorizedProduction, readAuthorizedPreparedProduction } from "../../public/production.server";
// Only code resources need the compiler (TypeScript); it loads on the first one an instance serves.
const prepareResource = async (resource: Resource) => resource.source.type === "code"
  ? (await import("../../runtime/visual/precompile.server")).precompileResource(resource) : resource;
import { appendServerTiming, recordFlag, timedSync } from "../../lib/server-timing.server";

export async function loader({ request, params }: Route.LoaderArgs) {
  const { entry, revision } = params;
  if (!publicConfig().configured || !uuid.safeParse(entry).success || !uuid.safeParse(revision).success) throw new Response(null, { status: 404 });
  const query = new URL(request.url).searchParams;
  if (query.has("preview")) {
    const { supabase, headers } = await requireAdmin(request);
    const edition = await editionPreview(request, entry);
    const link = "environment" in edition.metadata ? edition.metadata.environment : null;
    if (!link || link.revisionId !== revision) throw new Response(null, { status: 404, headers });
    const { data: row } = await supabase.from("production_revisions").select("snapshot")
      .eq("id", revision).eq("production_id", link.productionId).maybeSingle();
    const result = validateProduction(row?.snapshot);
    if (!result.success) throw new Response(null, { status: 404, headers });
    return Response.json(result.production, { headers });
  }
  const resource = query.get("resource");
  // Signed asset URLs are issued with the visitor's session. Revision documents depend only on
  // publication state (the RPCs are security definer and never consult the caller), so they are
  // read without the visitor's cookies: never personalised, never setting a cookie, and therefore
  // safe for Vercel's CDN to keep (see revisionResponse).
  const personal = query.has("resolve") || (resource !== null && query.has("asset"));
  const { supabase, headers } = personal ? serverSupabase(request) : anonymousSupabase();
  if (query.has("resolve")) return resolveResources(supabase, headers, entry, query);
  if (resource !== null) {
    if (!uuid.safeParse(resource).success) throw new Response(null, { status: 404 });
    const { data: document, error } = await supabase.rpc("public_production_resource", {
      p_entry: entry, p_resource: resource, p_revision: revision,
    });
    if (error) throw new Response(null, { status: 503 });
    const result = validateResource(document);
    if (!result.success || result.resource.id !== resource || result.resource.revisionId !== revision) throw new Response(null, { status: 404 });
    if (!query.has("asset")) return revisionResponse(request, headers, "resource", revision, () => prepareResource(result.resource));
    const source = result.resource.source;
    if (source.type !== "asset") throw new Response(null, { status: 404 });
    const signed = await supabase.storage.from(source.bucket).createSignedUrl(source.path, 300);
    if (!signed.data) throw new Response(null, { status: 404 });
    return Response.json({ url: signed.data.signedUrl }, { headers });
  }
  const sceneParam = query.get("scene");
  const scene = sceneParam === null ? null : Number(sceneParam);
  if (scene !== null && (!/^\d+$/.test(sceneParam!) || !Number.isSafeInteger(scene))) {
    throw new Response(null, { status: 404 });
  }
  const manifest = scene === null && query.has("manifest");
  const index = scene ?? Number(query.get("manifest") || 0);
  if (!Number.isSafeInteger(index) || index < 0) throw new Response(null, { status: 404 });
  const variant = scene !== null ? "scene-" + scene : manifest ? "manifest-" + index : "production";
  const production = manifest || scene !== null
    ? await (await readAuthorizedPreparedProduction(supabase, entry, revision.toLowerCase())).scene(index)
    : await readAuthorizedProduction(supabase, entry, revision.toLowerCase());
  return revisionResponse(request, headers, variant, revision, () => {
    if (scene !== null) {
      const item = production.scenes[scene];
      if (!item) throw new Response(null, { status: 404 });
      return { id: item.id, visuals: item.visuals, code: item.code };
    }
    if (manifest) {
      return { ...production, scenes: production.scenes.map((item, i) =>
        i === index ? item : { ...item, visuals: [], code: undefined }) };
    }
    return production;
  });
}

const resourceDocuments = new Map<string, { resource: Resource; bytes: number }>();
let resourceBytes = 0;
const resourceBudget = 8 * 1024 * 1024;
const publicAssetUrls = new Map<string, { url: string; expires: number }>();

async function resolveResources(db: PublicDb, headers: Headers, entry: string, query: URLSearchParams) {
  const started = performance.now();
  const keys = [...new Set((query.get("resolve") ?? "").toLowerCase().split(","))];
  const pairs = keys.map(key => key.split(":"));
  if (pairs.length > 16 || pairs.some(pair => pair.length !== 2 || pair.some(id => !uuid.safeParse(id).success))) {
    throw new Response(null, { status: 400, headers });
  }

  const documents = keys.map(key => resourceDocuments.get(key));
  const batch = await db.rpc("public_playback_resources", {
    p_entry: entry,
    p_resources: pairs.map(([resourceId]) => resourceId),
    p_revisions: pairs.map(([, revisionId]) => revisionId),
    p_known: documents.map(Boolean),
  });
  // Support rolling deployment against a project where the migration is still pending.
  const legacy = batch.error?.code === "PGRST202" || batch.error?.code === "42883";
  if (batch.error && !legacy) throw new Response(null, { status: 503, headers });
  const allowed = new Map<string, unknown>((batch.data ?? []).map((row: {
    resource_id: string; revision_id: string; document: unknown;
  }) => [row.resource_id + ":" + row.revision_id, row.document]));
  // Cached documents are usable only if the current publication authorizes the exact pair.
  const authorization = legacy && documents.some(Boolean)
    ? catalogue(db, ["flow", "journey", "journey-item", "edition"], { entry, limit: 1 })
      .then(([publication]) => new Set(publication?.dependencies.resources.map(link => link.resourceId + ":" + link.revisionId)))
    : Promise.resolve(new Set<string>());
  const results: Record<string, { value?: Resource | string; status?: number; signedUrl?: string }> = Object.create(null);
  const opening = new Set((query.get("sign") ?? "").toLowerCase().split(","));
  const assetOnly = query.has("asset");
  const deliverUrl = (key: string, url?: string) => {
    if (assetOnly) results[key] = url ? { value: url } : { status: 503 };
    else if (url) results[key].signedUrl = url;
  };
  const assets = new Map<string, Map<string, string[]>>();
  await Promise.all(pairs.map(async ([resourceId, revisionId], index) => {
    const key = keys[index];
    const cached = documents[index];
    try {
      if (!legacy && !allowed.has(key)) { results[key] = { status: 404 }; return; }
      let resource: Resource;
      if (cached) {
        if (legacy && !(await authorization).has(key)) { results[key] = { status: 404 }; return; }
        resource = cached.resource;
      } else {
        const { data: document, error } = legacy ? await db.rpc("public_production_resource", {
          p_entry: entry, p_resource: resourceId, p_revision: revisionId,
        }) : { data: allowed.get(key), error: null };
        if (error) { results[key] = { status: 503 }; return; }
        const validated = validateResource(document);
        if (!validated.success || validated.resource.id !== resourceId || validated.resource.revisionId !== revisionId) {
          results[key] = { status: 404 };
          return;
        }
        resource = await prepareResource(validated.resource);
        const bytes = Buffer.byteLength(JSON.stringify(resource));
        if (bytes <= resourceBudget && !resourceDocuments.has(key)) {
          while (resourceBytes + bytes > resourceBudget || resourceDocuments.size >= 96) {
            const oldest = resourceDocuments.keys().next().value!;
            resourceBytes -= resourceDocuments.get(oldest)!.bytes;
            resourceDocuments.delete(oldest);
          }
          resourceDocuments.set(key, { resource, bytes });
          resourceBytes += bytes;
        }
      }
      if (!assetOnly) results[key] = { value: resource };
      const { source } = resource;
      if (!assetOnly && (!opening.has(key) || source.type !== "asset" || !source.mimeType.startsWith("audio/"))) return;
      if (source.type !== "asset") { results[key] = { status: 404 }; return; }
      // The shared signing cache applies only to the bucket whose public media policy
      // grants the same published-object access to anon and authenticated callers.
      const signed = source.bucket === "wisnip-stage8-media" ? publicAssetUrls.get(source.path) : undefined;
      if (signed && signed.expires > Date.now()) { deliverUrl(key, signed.url); return; }
      const paths = assets.get(source.bucket) ?? new Map<string, string[]>();
      const matches = paths.get(source.path) ?? [];
      matches.push(key);
      paths.set(source.path, matches);
      assets.set(source.bucket, paths);
    } catch {
      results[key] = { status: 503 };
    }
  }));
  const signingStarted = performance.now();
  await Promise.all([...assets].map(async ([bucket, paths]) => {
    try {
      const { data } = await db.storage.from(bucket).createSignedUrls([...paths.keys()], 300);
      const signed = new Map(data?.map(item => [item.path, item.signedUrl]));
      for (const [path, matches] of paths) {
        const url = signed.get(path);
        if (url && bucket === "wisnip-stage8-media") {
          publicAssetUrls.delete(path);
          if (publicAssetUrls.size >= 128) publicAssetUrls.delete(publicAssetUrls.keys().next().value!);
          publicAssetUrls.set(path, { url, expires: Date.now() + 90_000 });
        }
        for (const key of matches) deliverUrl(key, url ?? undefined);
      }
    } catch {
      for (const matches of paths.values()) for (const key of matches) deliverUrl(key);
    }
  }));
  headers.set("Server-Timing", "authorize;dur=" + Math.round(signingStarted - started) +
    ", sign;dur=" + Math.round(performance.now() - signingStarted));
  return Response.json(results, { headers });
}

const revisions = new Map<string, { body: string; bytes: number }>();
const cacheBudget = 16 * 1024 * 1024;
let cachedBytes = 0;

// The RPC must authorize the revision before any cached body or validator is used.
async function revisionResponse(request: Request, headers: Headers, kind: string, revision: string, read: () => unknown) {
  const key = kind + "-" + revision.toLowerCase();
  const etag = 'W/"wisnip-v1-' + key + '"';
  let response = revisions.get(key);
  recordFlag("body", response ? "hit" : "miss");
  if (response) {
    revisions.delete(key);
    revisions.set(key, response);
  } else {
    const value = await read();
    const body = timedSync("serialize", () => JSON.stringify(value));
    const bytes = Buffer.byteLength(body);
    response = { body, bytes };
    if (bytes <= cacheBudget) {
      while (cachedBytes + bytes > cacheBudget || revisions.size >= 64) {
        const oldest = revisions.keys().next().value!;
        cachedBytes -= revisions.get(oldest)!.bytes;
        revisions.delete(oldest);
      }
      revisions.set(key, response);
      cachedBytes += bytes;
    }
  }
  // Revision bodies are immutable. The browser may reuse them for five
  // minutes (scene windows, replays, scrolling back) without a round trip;
  // after that the publication's authorization is checked again.
  headers.set("Cache-Control", "private, max-age=300");
  // Vercel's CDN may keep the same body for the same five minutes, so a cold function instance is
  // not needed to serve a revision another visitor has just loaded. Only anonymous reads reach here
  // (see loader): the body is identical for every caller. Errors (404 after unpublishing, 503) carry
  // no cache headers and are never stored. The header is consumed by Vercel and not forwarded.
  headers.set("Vercel-CDN-Cache-Control", "max-age=300");
  headers.set("ETag", etag);
  headers.set("Content-Type", "application/json");
  appendServerTiming(headers);
  const validators = request.headers.get("If-None-Match")?.split(",").map(value => value.trim().replace(/^W\//, ""));
  if (validators?.includes(etag.slice(2)) || validators?.includes("*")) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(response.body, { headers });
}
