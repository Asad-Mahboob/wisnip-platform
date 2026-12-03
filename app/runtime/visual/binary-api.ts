import type { PreparedVisualAsset } from "./model-preparation";

const urls = new Map<string, string>();
let aliases: Record<string, string> = Object.create(null);

export function registerVisualAssets(assets: PreparedVisualAsset[], names: Record<string, string>) {
  aliases = Object.assign(Object.create(null), names);
  for (const { id, buffer, mimeType } of assets) {
    if (urls.has(id)) throw new Error("Duplicate visual asset.");
    urls.set(id, URL.createObjectURL(new Blob([buffer], { type: mimeType })));
  }
}

export function getAssetUrl(referenceId: string): string {
  const url = urls.get(aliases[referenceId]);
  if (!url) throw new Error(`Unknown binary visual reference: ${referenceId}`);
  return url;
}

export function disposeVisualAssets() {
  for (const url of urls.values()) URL.revokeObjectURL(url);
  urls.clear();
  aliases = Object.create(null);
}
