import type { CodeModule, Production, VisualElement } from "../../production";
import type { Resource } from "../../resources/types";
import { sourceDigest } from "./compiler";
import { transpileVisual } from "./typescript-transpiler";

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

function visit(visuals: VisualElement[]): void {
  for (const visual of visuals) {
    attach(visual.code);
    visit(visual.children);
  }
}

export function precompileProduction(production: Production): Production {
  for (const scene of production.scenes) {
    attach(scene.code);
    visit(scene.visuals);
  }
  return production;
}

export function precompileResource(resource: Resource): Resource {
  if (resource.source.type === "code") attach(resource.source.code);
  return resource;
}
