import type { ModelOverrides } from "./model-overrides";
import type { ResourceAuthoring } from "./authoring";
import type { JsonObject, JsonValue, CodeModule } from "../production";

export const RESOURCE_KINDS = [
  "character",
  "animation",
  "environment",
  "object",
  "model",
  "material",
  "shader",
  "texture",
  "image",
  "audio",
  "font",
  "module",
] as const;

export type ResourceKind = (typeof RESOURCE_KINDS)[number];

export type ResourceTarget = "visual" | "audio" | "shared";

export type ResourceDependency = {
  resourceId: string;
  revisionId: string;
  alias: string;
};

export type ResourceParameter = {
  name: string;

  label: string;

  description: string;

  type:
    "number" | "boolean" | "string" | "color" | "vector2" | "vector3" | "json";

  defaultValue: JsonValue;

  required: boolean;

  constraints: JsonObject;
};

export type ExecutableResourceSource = {
  type: "code";

  code: CodeModule;

  entryPoint: string;
};

export type AssetResourceSource = {
  type: "asset";

  bucket: string;

  path: string;

  mimeType: string;

  byteSize: number;

  checksum: string | null;
};

export type DataResourceSource = {
  type: "data";

  data: JsonObject;
};

export type ResourceSource =
  ExecutableResourceSource | AssetResourceSource | DataResourceSource;

export type Resource = {
  format: "wisnip-resource";

  version: 1;

  id: string;

  revisionId: string;

  name: string;

  description: string;

  kind: ResourceKind;

  target: ResourceTarget;

  source: ResourceSource;

  parameters: ResourceParameter[];

  dependencies: ResourceDependency[];

  tags: string[];

  metadata: JsonObject;

  authoring?: ResourceAuthoring;

  modelOverrides?: ModelOverrides;

  createdAt: string;
};

export type ResourceIdentity = {
  resourceId: string;

  revisionId: string;
};

export type ResourceProvider = (identity: ResourceIdentity) => Promise<unknown>;

export type ResolvedResource = {
  resource: Resource;

  dependencies: Record<string, ResolvedResource>;
};

export type ResourceRegistryMetrics = {
  cachedResources: number;

  pendingRequests: number;

  cacheHits: number;

  cacheMisses: number;
};
