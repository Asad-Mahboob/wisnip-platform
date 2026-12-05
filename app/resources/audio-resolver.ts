import type { AudioResourceResolver, ResolvedAudioResource } from "../runtime/audio/sources";

import type { AssetResourceSource, Resource } from "./types";

import type { PreparedResources } from "./preparation";
import type { ResourceReference } from "../production";

export type AssetUrlResolver = (
  source: AssetResourceSource,

  resource: Resource,
  refresh?: boolean,
) => Promise<string>;

export function createAudioResourceResolver(
  prepared: PreparedResources,

  resolveAssetUrl: AssetUrlResolver,
  deferUrl = false,
): AudioResourceResolver {
  return reference => resolveAudioAsset(
    reference, prepared.get(reference.id).resolved.resource, resolveAssetUrl, deferUrl,
  );
}

export async function resolveAudioAsset(
  reference: ResourceReference,
  resource: Resource,
  resolveAssetUrl: AssetUrlResolver,
  deferUrl = false,
): Promise<ResolvedAudioResource> {
  if (resource.id !== reference.resourceId || resource.revisionId !== reference.revisionId) {
    throw new Error(`Prepared resource identity mismatch: ${reference.id}`);
  }
  if (resource.target !== "audio" && resource.target !== "shared") {
    throw new Error(`Resource "${resource.name}" does not support audio playback.`);
  }
  if (resource.source.type !== "asset") {
    throw new Error(`Audio resource "${resource.name}" must contain an audio asset.`);
  }
  const source = resource.source;
  if (!source.mimeType.startsWith("audio/")) {
    throw new Error(`Invalid audio MIME type: ${source.mimeType}`);
  }
  const url = async (refresh?: boolean) => {
    const value = await resolveAssetUrl(source, resource, refresh);
    if (!value) throw new Error("Unable to resolve audio asset.");
    return value;
  };
  return {
    ...(deferUrl ? { resolveUrl: url } : { url: await url() }),
    byteSize: source.byteSize,
    checksum: source.checksum,
    cacheKey: JSON.stringify([resource.id, resource.revisionId, source.bucket, source.path, source.checksum]),
  };
}
