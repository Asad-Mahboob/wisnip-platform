import type { AssetUrlResolver, Resource, ResourceProvider } from "../resources";

export type LibraryRevision = Pick<Resource,
  "id" | "revisionId" | "name" | "kind" | "createdAt" | "target" | "parameters"
> & { archived?: boolean; sourceType: Resource["source"]["type"]; mimeType: string | null };

async function request<T>(query: Record<string, string>, signal?: AbortSignal): Promise<T> {
  const response = await fetch("/admin/studio-api?" + new URLSearchParams(query), { signal });
  if (!response.headers.get("content-type")?.includes("application/json"))
    throw new Error("Studio authorization is required to read the Resource Library.");
  const body = await response.json();
  if (!response.ok) throw new Error(body.error ?? "Resource Library request failed.");
  return body;
}

export async function loadLibrary(signal: AbortSignal, history?: string): Promise<LibraryRevision[]> {
  const query: Record<string, string> = history ? { catalog: "", history } : { catalog: "" };
  return (await request<{ revisions: LibraryRevision[] }>(query, signal)).revisions;
}

export function resourceProvider(signal: AbortSignal): ResourceProvider {
  return async ({ resourceId, revisionId }) =>
    (await request<{ resource: unknown }>({ resource: resourceId, revision: revisionId }, signal)).resource;
}

export const resolveLibraryAsset: AssetUrlResolver = async (_source, resource) =>
  (await request<{ url: string }>({
    resource: resource.id, revision: resource.revisionId, asset: "",
  })).url;

export async function fetchLibraryRevision(resourceId: string, revisionId: string, signal?: AbortSignal): Promise<Resource> {
  return (await request<{ resource: Resource }>({ resource: resourceId, revision: revisionId }, signal)).resource;
}
