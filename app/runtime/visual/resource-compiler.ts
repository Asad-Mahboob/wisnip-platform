import { isVisualBinary, visualAssetIdentity } from "./model-preparation";
import { structuredResourceSource } from "./structured-resource";
import type { PreparedResources, ResolvedResource } from "../../resources";

import type { JsonObject } from "../../production";

import { compileVisual } from "./compiler";

export type ExecutableVisualModule = {
  id: string;

  code: string;

  imports: Record<string, string>;
};

export type ExecutableVisualReference = {
  moduleId: string;

  entryPoint: string;

  parameters: JsonObject;
};

export type CompiledVisualResources = {
  modules: ExecutableVisualModule[];

  imports: Record<string, string>;

  references: Map<string, ExecutableVisualReference>;
};

function getModuleId(
  resourceId: string,

  revisionId: string,
): string {
  return `resource:${JSON.stringify([resourceId, revisionId])}`;
}

export function compileVisualResources(
  prepared: Pick<PreparedResources, "getAll">,
): CompiledVisualResources {
  const modules = new Map<string, ExecutableVisualModule>();

  const imports: Record<string, string> = Object.create(null);

  const references = new Map<string, ExecutableVisualReference>();

  function compileResource(resolved: ResolvedResource): string {
    const resource = resolved.resource;

    const moduleId = getModuleId(
      resource.id,

      resource.revisionId,
    );

    if (modules.has(moduleId)) {
      return moduleId;
    }

    if (resource.target === "audio") {
      throw new Error(
        `Audio resource "${resource.name}" cannot execute inside the Visual Runtime.`,
      );
    }

    if (resource.source.type === "asset") {
      if (!isVisualBinary(resource)) throw new Error(`Unsupported binary dependency "${resource.name}".`);
      const identity = JSON.stringify(visualAssetIdentity(resource));
      const code = resource.source.mimeType === "model/gltf-binary"
        ? `module.exports = { __esModule: true, default: ${identity}, instantiate: () => require("@wisnip/models").instantiateModel(${identity}) };`
        : `module.exports = { __esModule: true, default: require("@wisnip/assets").getAssetUrl(${identity}) };`;
      modules.set(moduleId, { id: moduleId, code, imports: {} });
      return moduleId;
    }

    const dependencyImports: Record<string, string> = Object.create(null);

    for (const [alias, dependency] of Object.entries(resolved.dependencies)) {
      dependencyImports[`@wisnip/dependency/${alias}`] =
        compileResource(dependency);
    }

    let code: string;
    const format = resource.source.type === "data" ? resource.source.data.format : undefined;

    if (resource.source.type === "data" && format === "wisnip-animation") {
      // A reusable clip: `import walk from "@wisnip/resource/<ref>"` gives the clip data.
      code = "var data = JSON.parse(" + JSON.stringify(JSON.stringify(resource.source.data)) + ");" +
        "module.exports = { __esModule: true, default: data.clip, clip: data.clip, document: data };";
    } else if (resource.source.type === "data" && format === "wisnip-character") {
      // A character: the default export is a ready-to-use stage component; `create(options)` makes
      // instances for authored scenes. Animation dependencies become the character's clips.
      const geometry = resource.source.data.geometry;
      let factory = "undefined";
      if (geometry !== undefined) {
        const alias = geometry && typeof geometry === "object" && !Array.isArray(geometry) && geometry.dependency;
        const module = typeof alias === "string" && Object.hasOwn(resolved.dependencies, alias)
          ? resolved.dependencies[alias].resource : null;
        if (!module || module.kind !== "module" || module.source.type !== "code" || module.target === "audio")
          throw new Error("Expected a pinned executable geometry module for " + resource.name);
        factory = "require(" + JSON.stringify("@wisnip/dependency/" + alias) + ")[" + JSON.stringify(module.source.entryPoint) + "]";
      }
      const clipImports = Object.entries(resolved.dependencies)
        .filter(([, dependency]) => dependency.resource.source.type === "data" && dependency.resource.source.data.format === "wisnip-animation")
        .map(([alias]) => `@wisnip/dependency/${alias}`);
      code = [
        'var characters = require("@wisnip/characters");',
        "var document = JSON.parse(" + JSON.stringify(JSON.stringify(resource.source.data)) + ");",
        "var clips = {};",
        ...clipImports.map((name) => `(function (m) { var clip = m.clip; clips[clip.name] = clip; })(require(${JSON.stringify(name)}));`),
        "var geometry = " + factory + ";",
        'if (document.geometry && typeof geometry !== "function") throw new Error("Missing character geometry factory export.");',
        "var Stage = characters.bindStage(document, clips, geometry);",
        "module.exports = { __esModule: true, default: Stage, Stage: Stage, document: document, clips: clips,",
        "  create: function (options) { options = options || {}; return characters.createCharacter(document, Object.assign({}, options, { geometry: geometry, clips: Object.assign({}, clips, options.clips) })); } };",
      ].join("\n");
    } else if (resource.source.type === "data" && !resource.authoring) {
      code =
        "module.exports = { " +
        "__esModule: true, default: JSON.parse(" +
        JSON.stringify(JSON.stringify(resource.source.data)) +
        ") };";
    } else {
      const result = compileVisual(resource.source.type === "code" ? resource.source.code : {
        language: "javascript", source: structuredResourceSource(resource.authoring!),
      });

      if (!result.success) {
        throw new Error(
          `Unable to compile resource "${resource.name}":\n` +
            result.errors.join("\n"),
        );
      }

      code = result.code;
    }

    modules.set(moduleId, {
      id: moduleId,

      code,

      imports: dependencyImports,
    });

    return moduleId;
  }

  for (const entry of prepared.getAll()) {
    const resource = entry.resolved.resource;

    if (resource.target === "audio" || (resource.source.type === "asset" && !isVisualBinary(resource))) {
      continue;
    }

    const moduleId = compileResource(entry.resolved);

    imports[`@wisnip/resource/${entry.reference.id}`] = moduleId;

    if (resource.source.type === "asset") continue;
    references.set(entry.reference.id, {
      moduleId,

      entryPoint:
        resource.source.type === "code"
          ? resource.source.entryPoint
          : "default",

      parameters: entry.parameters,
    });
  }

  return {
    modules: Array.from(modules.values()),

    imports,

    references,
  };
}
