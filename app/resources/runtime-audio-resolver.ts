import type { ProductionRuntime } from "../runtime/production-runtime";

import type { AudioResourceResolver } from "../runtime/audio/sources";

import { createAudioResourceResolver } from "./audio-resolver";

import type { AssetUrlResolver } from "./audio-resolver";

export function createRuntimeAudioResolver(
  runtime: ProductionRuntime,
  resolveAssetUrl: AssetUrlResolver,
  deferUrl = false,
): AudioResourceResolver {
  return async (reference) => {
    const prepared = runtime.getPreparedResources();

    if (!prepared) {
      throw new Error("Production resources have not been prepared.");
    }

    const resolve = createAudioResourceResolver(prepared, resolveAssetUrl, deferUrl);

    return resolve(reference);
  };
}
