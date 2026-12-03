import type { PreparedResources, AssetLoader } from "../../resources";

export type PreparedVisualModel = {
  id: string;

  buffer: ArrayBuffer;
};

export type PreparedVisualModels = {
  models: PreparedVisualModel[];

  aliases: Record<string, string>;
};

export async function prepareVisualModels(
  resources: PreparedResources,

  loader: AssetLoader,

  signal?: AbortSignal,
): Promise<PreparedVisualModels> {
  const models = new Map<string, PreparedVisualModel>();

  const aliases: Record<string, string> = Object.create(null);

  for (const entry of resources.getAll()) {
    signal?.throwIfAborted();

    const resource = entry.resolved.resource;

    if (resource.target === "audio" || resource.source.type !== "asset") {
      continue;
    }

    const source = resource.source;

    if (source.mimeType !== "model/gltf-binary") {
      continue;
    }

    const id = JSON.stringify([resource.id, resource.revisionId]);

    if (!models.has(id)) {
      const asset = await loader.load(entry.reference.id);

      signal?.throwIfAborted();

      models.set(id, {
        id,
        buffer: asset.buffer,
      });
    }

    aliases[entry.reference.id] = id;
  }

  return {
    models: Array.from(models.values()),
    aliases,
  };
}
