import type { AssetUrlResolver, Resource, ResourceProvider } from "../resources";

export type LibraryRevision = Pick<Resource,
  "id" | "revisionId" | "name" | "kind" | "createdAt" | "target" | "parameters"
> & { sourceType: Resource["source"]["type"]; mimeType: string | null };

async function request<T>(query: Record<string, string>, signal?: AbortSignal): Promise<T> {
  const response = await fetch("/admin/studio-api?" + new URLSearchParams(query), { signal });
  if (!response.headers.get("content-type")?.includes("application/json"))
    throw new Error("Studio authorization is required to read the Resource Library.");
  const body = await response.json();
  if (!response.ok) throw new Error(body.error ?? "Resource Library request failed.");
  return body;
}

export async function loadLibrary(signal: AbortSignal): Promise<LibraryRevision[]> {
  return (await request<{ revisions: LibraryRevision[] }>({ catalog: "" }, signal)).revisions;
}

export function resourceProvider(signal: AbortSignal): ResourceProvider {
  return async ({ resourceId, revisionId }) =>
    (await request<{ resource: unknown }>({ resource: resourceId, revision: revisionId }, signal)).resource;
}

export const resolveLibraryAsset: AssetUrlResolver = async (_source, resource) =>
  (await request<{ url: string }>({
    resource: resource.id, revision: resource.revisionId, asset: "",
  })).url;
