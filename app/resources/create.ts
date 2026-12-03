import type {
  Resource,
  ResourceKind,
  ResourceSource,
  ResourceTarget,
  ResourceParameter,
} from "./types";

import type { JsonValue } from "../production";

export function getDefaultTarget(kind: ResourceKind): ResourceTarget {
  switch (kind) {
    case "audio":
      return "audio";

    case "module":
      return "shared";

    default:
      return "visual";
  }
}

export function createResource(
  name: string,
  kind: ResourceKind,
  source: ResourceSource,
): Resource {
  return {
    format: "wisnip-resource",

    version: 1,

    id: crypto.randomUUID(),

    revisionId: crypto.randomUUID(),

    name,

    description: "",

    kind,

    target: getDefaultTarget(kind),

    source: structuredClone(source),

    parameters: [],

    dependencies: [],

    tags: [],

    metadata: {},

    createdAt: new Date().toISOString(),
  };
}

export function createResourceRevision(resource: Resource): Resource {
  return {
    ...structuredClone(resource),

    revisionId: crypto.randomUUID(),

    createdAt: new Date().toISOString(),
  };
}

export function duplicateResource(
  resource: Resource,
  name = `${resource.name} Copy`,
): Resource {
  return {
    ...structuredClone(resource),

    id: crypto.randomUUID(),

    revisionId: crypto.randomUUID(),

    name,

    createdAt: new Date().toISOString(),
  };
}

export function createResourceParameter(
  name: string,

  type: ResourceParameter["type"],

  defaultValue: JsonValue,
): ResourceParameter {
  return {
    name,

    label: name,

    description: "",

    type,

    defaultValue,

    required: false,

    constraints: {},
  };
}
