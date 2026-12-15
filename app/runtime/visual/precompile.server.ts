import type { CodeModule, Production, VisualElement } from "../../production";
import type { Resource } from "../../resources/types";
import { sourceDigest } from "./compiler";
import { transpileVisual } from "./typescript-transpiler";
import { setImmediate } from "node:timers/promises";

// Published documents are immutable per revision, so transpiling once on the
// server lets public players skip the multi-megabyte TypeScript compiler.
function attach(module: CodeModule | undefined): void {
  if (!module) return;
  if (module.compiled?.hash === sourceDigest(module)) return;
  const result = transpileVisual(module);
  // Failed compilation is left to the client so authors still see diagnostics.
  if (!result.success) {
    delete module.compiled;
    return;
  }
  // Publish the executable form as the module source. `compiled.code` is the
  // same string, so serialisers that deduplicate strings (turbo-stream) and
  // gzip send it once instead of shipping both authored and compiled code.
  module.language = "javascript";
  module.source = result.code;
  module.compiled = { hash: sourceDigest(module), code: result.code };
}

function* visualModules(visuals: VisualElement[]): Generator<CodeModule> {
  for (const visual of visuals) {
    if (visual.code) yield visual.code;
    yield* visualModules(visual.children);
  }
}

function* productionModules(production: Production) {
  for (const scene of production.scenes) {
    if (scene.code) yield scene.code;
    yield* visualModules(scene.visuals);
  }
}

// A cache miss can require many synchronous TypeScript compilations while
// the browser is requesting player chunks from the same Node event loop.
export async function precompileProduction(production: Production): Promise<Production> {
  let start = performance.now();
  for (const module of productionModules(production)) {
    if (performance.now() - start >= 8) {
      await setImmediate();
      start = performance.now();
    }
    attach(module);
  }
  return production;
}

export function precompileResource(resource: Resource): Resource {
  if (resource.source.type === "code") attach(resource.source.code);
  return resource;
}
