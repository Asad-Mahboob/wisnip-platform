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
  prepared: PreparedResources,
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
      throw new Error(
        `Binary visual resource "${resource.name}" requires an asset loader.`,
      );
    }

    const dependencyImports: Record<string, string> = Object.create(null);

    for (const [alias, dependency] of Object.entries(resolved.dependencies)) {
      dependencyImports[`@wisnip/dependency/${alias}`] =
        compileResource(dependency);
    }

    let code: string;

    if (resource.source.type === "data" && !resource.authoring) {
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

    if (resource.target === "audio" || resource.source.type === "asset") {
      continue;
    }

    const moduleId = compileResource(entry.resolved);

    imports[`@wisnip/resource/${entry.reference.id}`] = moduleId;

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
