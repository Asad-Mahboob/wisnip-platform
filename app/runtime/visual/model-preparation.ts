import type { PreparedResources, AssetLoader, ResolvedResource, Resource } from "../../resources";
import type { ModelOverrides } from "../../resources/model-overrides";

export type PreparedVisualModel = {
  id: string;
  buffer: ArrayBuffer;
};

export type PreparedVisualAsset = PreparedVisualModel & { mimeType: string };

export type PreparedVisualModels = {
  models: PreparedVisualModel[];
  aliases: Record<string, string>;
  overrides?: Record<string, ModelOverrides>;
  assets?: PreparedVisualAsset[];
  /** Sandbox extension modules (see extensions.ts), evaluated once inside the sandbox. */
  extensions?: { name: string; code: string }[];
};

const blobTypes = new Set([
  "image/png", "image/jpeg", "image/webp", "image/ktx2", "image/vnd.radiance", "image/x-exr",
  "font/woff2", "font/ttf", "video/mp4",
]);

export function isVisualBinary(resource: Resource): boolean {
  return resource.target !== "audio" && resource.source.type === "asset" &&
    (resource.source.mimeType === "model/gltf-binary" || blobTypes.has(resource.source.mimeType));
}

export function visualAssetIdentity(resource: Resource): string {
  return JSON.stringify([resource.id, resource.revisionId]);
}

export function hasVisualBinary(resources: Pick<PreparedResources, "getAll">): boolean {
  function visit(entry: ResolvedResource): boolean {
    return isVisualBinary(entry.resource) || Object.values(entry.dependencies).some(visit);
  }
  return resources.getAll().some((entry) => visit(entry.resolved));
}

export async function prepareVisualModels(
  resources: Pick<PreparedResources, "getAll">,
  loader: AssetLoader,
  signal?: AbortSignal,
): Promise<PreparedVisualModels> {
  const models = new Map<string, PreparedVisualModel>();
  const assets = new Map<string, PreparedVisualAsset>();
  const aliases: Record<string, string> = Object.create(null);
  const overrides: Record<string, ModelOverrides> = Object.create(null);
  const visited = new Set<string>();
  let bytes = 0;

  const binaries: Resource[] = [];
  function visit(entry: ResolvedResource): void {
    signal?.throwIfAborted();
    const { resource } = entry;
    const id = visualAssetIdentity(resource);
    if (visited.has(id)) return;
    visited.add(id);
    if (isVisualBinary(resource) && resource.source.type === "asset") {
      bytes += resource.source.byteSize;
      if (bytes > 192 * 1024 * 1024) throw new Error("The production exceeds the visual asset memory limit.");
      binaries.push(resource);
    }
    for (const dependency of Object.values(entry.dependencies)) visit(dependency);
  }
  for (const entry of resources.getAll()) {
    visit(entry.resolved);
    const resource = entry.resolved.resource;
    if (!isVisualBinary(resource)) continue;
    aliases[entry.reference.id] = visualAssetIdentity(resource);
    if (resource.modelOverrides) overrides[entry.reference.id] = resource.modelOverrides;
  }
  // Bound concurrency without imposing a barrier between batches.
  let cursor = 0;
  let failed = false;
  async function worker(): Promise<void> {
    try {
      while (!failed && cursor < binaries.length) {
        signal?.throwIfAborted();
        const resource = binaries[cursor++];
        const loaded = await loader.loadResource(resource);
        signal?.throwIfAborted();
        const id = visualAssetIdentity(resource);
        aliases[id] = id;
        if (loaded.mimeType === "model/gltf-binary") {
          models.set(id, { id, buffer: loaded.buffer });
          if (resource.modelOverrides) overrides[id] = resource.modelOverrides;
        } else {
          assets.set(id, { id, buffer: loaded.buffer, mimeType: loaded.mimeType });
        }
      }
    } catch (error) {
      failed = true;
      throw error;
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, binaries.length) }, worker));

  return {
    models: binaries.flatMap(resource => { const model = models.get(visualAssetIdentity(resource)); return model ? [model] : []; }), aliases,
    ...(assets.size ? { assets: binaries.flatMap(resource => { const asset = assets.get(visualAssetIdentity(resource)); return asset ? [asset] : []; }) } : {}),
    ...(Object.keys(overrides).length ? { overrides } : {}),
  };
}
