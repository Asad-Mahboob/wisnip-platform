import type { Production, ResourceReference, JsonObject } from "../production";

import type { ResolvedResource } from "./types";

import type { ResourceRegistry } from "./registry";

import { resolveResourceParameters } from "./parameters";

export type PreparedResource = {
  reference: ResourceReference;

  resolved: ResolvedResource;

  parameters: JsonObject;
};

export type ResourcePreparationProgress = {
  completed: number;

  total: number;

  current: string | null;

  progress: number;
};

export type ResourcePreparationOptions = {
  signal?: AbortSignal;

  onProgress?: (progress: ResourcePreparationProgress) => void;
};

export class PreparedResources {
  private readonly resources: Map<string, PreparedResource>;

  constructor(resources: PreparedResource[]) {
    this.resources = new Map();

    for (const resource of resources) {
      const id = resource.reference.id;

      if (this.resources.has(id)) {
        throw new Error(`Duplicate prepared resource: ${id}`);
      }

      this.resources.set(id, structuredClone(resource));
    }
  }

  has(referenceId: string): boolean {
    return this.resources.has(referenceId);
  }

  get(referenceId: string): PreparedResource {
    const resource = this.resources.get(referenceId);

    if (!resource) {
      throw new Error(
        `Resource reference "${referenceId}" has not been prepared.`,
      );
    }

    return structuredClone(resource);
  }

  getAll(): PreparedResource[] {
    return Array.from(this.resources.values(), (resource) =>
      structuredClone(resource),
    );
  }

  get size(): number {
    return this.resources.size;
  }
}

export async function prepareResources(
  production: Production,

  registry: ResourceRegistry,

  options: ResourcePreparationOptions = {},
): Promise<PreparedResources> {
  const references = production.resources;

  const prepared: PreparedResource[] = [];

  const total = references.length;

  function assertAvailable(): void {
    options.signal?.throwIfAborted();
  }

  function report(
    completed: number,

    current: string | null,
  ): void {
    options.onProgress?.({
      completed,

      total,

      current,

      progress: total === 0 ? 100 : (completed / total) * 100,
    });
  }

  assertAvailable();

  report(0, null);

  // Match the public resource resolver's bounded batch capacity. Resolve a
  // complete batch concurrently rather than serializing groups of four.
  // Preserve ordering, cancellation and full validation before publication.
  const batchSize = 16;
  for (let index = 0; index < total; index += batchSize) {
    assertAvailable();
    let completed = prepared.length;
    const batch = await Promise.all(references.slice(index, index + batchSize).map(async reference => {
      const resolved = await registry.resolve({
        resourceId: reference.resourceId,
        revisionId: reference.revisionId,
      });
      assertAvailable();
      const parameters = resolveResourceParameters(resolved.resource, reference.parameters);
      report(++completed, reference.id);
      return { reference, resolved, parameters };
    }));
    prepared.push(...batch);
  }

  assertAvailable();
  report(total, null);

  return new PreparedResources(prepared);
}
