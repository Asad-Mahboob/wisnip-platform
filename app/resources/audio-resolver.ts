import type { AudioResourceResolver } from "../runtime/audio/sources";

import type { AssetResourceSource, Resource } from "./types";

import type { PreparedResources } from "./preparation";

export type AssetUrlResolver = (
  source: AssetResourceSource,

  resource: Resource,
) => Promise<string>;

export function createAudioResourceResolver(
  prepared: PreparedResources,

  resolveAssetUrl: AssetUrlResolver,
): AudioResourceResolver {
  return async (reference) => {
    const entry = prepared.get(reference.id);

    const resource = entry.resolved.resource;

    if (
      resource.id !== reference.resourceId ||
      resource.revisionId !== reference.revisionId
    ) {
      throw new Error(`Prepared resource identity mismatch: ${reference.id}`);
    }

    if (resource.target !== "audio" && resource.target !== "shared") {
      throw new Error(
        `Resource "${resource.name}" does not support audio playback.`,
      );
    }

    if (resource.source.type !== "asset") {
      throw new Error(
        `Audio resource "${resource.name}" must contain an audio asset.`,
      );
    }

    if (!resource.source.mimeType.startsWith("audio/")) {
      throw new Error(`Invalid audio MIME type: ${resource.source.mimeType}`);
    }

    const url = await resolveAssetUrl(
      resource.source,

      resource,
    );

    if (!url) {
      throw new Error(`Unable to resolve audio asset "${resource.name}".`);
    }

    return {
      url,
      byteSize: resource.source.byteSize,
      checksum: resource.source.checksum,

      cacheKey: JSON.stringify([
        resource.id,

        resource.revisionId,

        resource.source.bucket,

        resource.source.path,

        resource.source.checksum,
      ]),
    };
  };
}
