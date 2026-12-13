import type {
  Resource,
  ResourceIdentity,
  ResourceProvider,
  ResolvedResource,
  ResourceRegistryMetrics,
} from "./types";

import { validateResource } from "./validation";

export type ResourceRegistryOptions = {
  maxCachedResources?: number;

  maxDependencyDepth?: number;

  maxDependencyNodes?: number;

  /**
   * The provider returns output of validateResource (for example from the
   * public validation worker). Identity checks still apply.
   */
  validated?: boolean;
};

function resourceKey(identity: ResourceIdentity): string {
  return JSON.stringify([identity.resourceId, identity.revisionId]);
}

export class ResourceRegistry {
  private readonly provider: ResourceProvider;

  private readonly maxCachedResources: number;

  private readonly maxDependencyDepth: number;

  private readonly maxDependencyNodes: number;

  private cache = new Map<string, Resource>();

  private pending = new Map<string, Promise<Resource>>();

  private cacheHits = 0;

  private cacheMisses = 0;

  private generation = 0;

  private disposed = false;

  private readonly validated: boolean;

  constructor(
    provider: ResourceProvider,

    options: ResourceRegistryOptions = {},
  ) {
    this.provider = provider;

    this.maxCachedResources = options.maxCachedResources ?? 256;

    this.maxDependencyDepth = options.maxDependencyDepth ?? 32;

    this.maxDependencyNodes = options.maxDependencyNodes ?? 1024;

    this.validated = options.validated ?? false;

    for (const value of [
      this.maxCachedResources,
      this.maxDependencyDepth,
      this.maxDependencyNodes,
    ]) {
      if (!Number.isSafeInteger(value) || value <= 0) {
        throw new Error("Invalid Resource Registry limit.");
      }
    }
  }

  private assertAvailable(): void {
    if (this.disposed) {
      throw new Error("Resource Registry has been disposed.");
    }
  }

  private store(
    key: string,

    resource: Resource,
  ): void {
    this.cache.delete(key);

    this.cache.set(key, resource);

    while (this.cache.size > this.maxCachedResources) {
      const oldest = this.cache.keys().next().value;

      if (oldest === undefined) break;

      this.cache.delete(oldest);
    }
  }

  async get(identity: ResourceIdentity): Promise<Resource> {
    this.assertAvailable();

    const requested = { ...identity };

    const key = resourceKey(requested);

    const cached = this.cache.get(key);

    if (cached) {
      this.cacheHits++;

      this.store(key, cached);

      return structuredClone(cached);
    }

    const existing = this.pending.get(key);

    if (existing) {
      return structuredClone(await existing);
    }

    this.cacheMisses++;

    const generation = this.generation;

    const task = Promise.resolve()
      .then(async () => {
        const input = await this.provider(requested);

        this.assertAvailable();

        if (generation !== this.generation) {
          throw new Error("Resource request was invalidated.");
        }

        const result = this.validated
          ? { success: true as const, resource: input as Resource }
          : validateResource(input);

        if (!result.success) {
          const message = result.issues
            .map((issue) => `${issue.path}: ${issue.message}`)
            .join("\n");

          throw new Error(`Invalid resource:\n${message}`);
        }

        const resource = result.resource;

        if (
          resource.id !== requested.resourceId ||
          resource.revisionId !== requested.revisionId
        ) {
          throw new Error("Resource provider returned an incorrect revision.");
        }

        this.store(key, resource);

        return resource;
      })
      .finally(() => {
        if (this.pending.get(key) === task) {
          this.pending.delete(key);
        }
      });

    this.pending.set(key, task);

    return structuredClone(await task);
  }

  async resolve(identity: ResourceIdentity): Promise<ResolvedResource> {
    this.assertAvailable();

    const generation = this.generation;

    let visitedNodes = 0;

    const visit = async (
      current: ResourceIdentity,

      ancestors: Set<string>,
    ): Promise<ResolvedResource> => {
      this.assertAvailable();

      if (generation !== this.generation) {
        throw new Error("Resource resolution was invalidated.");
      }

      const key = resourceKey(current);

      if (ancestors.has(key)) {
        throw new Error(`Circular resource dependency: ${key}`);
      }

      if (ancestors.size >= this.maxDependencyDepth) {
        throw new Error("Maximum resource dependency depth exceeded.");
      }

      visitedNodes++;

      if (visitedNodes > this.maxDependencyNodes) {
        throw new Error("Maximum resource dependency nodes exceeded.");
      }

      const resource = await this.get(current);

      const nextAncestors = new Set(ancestors);

      nextAncestors.add(key);

      const dependencies: Record<string, ResolvedResource> =
        Object.create(null);

      for (const dependency of resource.dependencies) {
        dependencies[dependency.alias] = await visit(
          {
            resourceId: dependency.resourceId,

            revisionId: dependency.revisionId,
          },

          nextAncestors,
        );
      }

      this.assertAvailable();

      if (generation !== this.generation) {
        throw new Error("Resource resolution was invalidated.");
      }

      return {
        resource,

        dependencies,
      };
    };

    return visit({ ...identity }, new Set<string>());
  }

  getMetrics(): ResourceRegistryMetrics {
    return {
      cachedResources: this.cache.size,

      pendingRequests: this.pending.size,

      cacheHits: this.cacheHits,

      cacheMisses: this.cacheMisses,
    };
  }

  clear(): void {
    this.generation++;

    this.cache.clear();

    this.pending.clear();
  }

  dispose(): void {
    if (this.disposed) return;

    this.disposed = true;

    this.clear();
  }
}
