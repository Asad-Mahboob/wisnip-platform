import { describe, expect, it, vi } from "vitest";

import {
  createResource,
  createResourceRevision,
  duplicateResource,
  createResourceParameter,
  validateResource,
  parseResource,
  ResourceRegistry,
} from "../app/resources";

import type { Resource, ResourceIdentity } from "../app/resources";

function makeResource(name = "Ari") {
  return createResource(name, "character", {
    type: "data",

    data: {
      height: 1.75,

      rig: "humanoid",
    },
  });
}

function identity(resource: Resource): ResourceIdentity {
  return {
    resourceId: resource.id,

    revisionId: resource.revisionId,
  };
}

function makeRegistry(resources: Resource[]) {
  const provider = vi.fn(async (request: ResourceIdentity) => {
    const resource = resources.find(
      (item) =>
        item.id === request.resourceId &&
        item.revisionId === request.revisionId,
    );

    if (!resource) {
      throw new Error("Resource not found.");
    }

    return resource;
  });

  return {
    provider,

    registry: new ResourceRegistry(provider),
  };
}

describe("Resource creation", () => {
  it("creates a valid resource", () => {
    const resource = makeResource();

    expect(validateResource(resource).success).toBe(true);

    expect(resource.version).toBe(1);
  });

  it("creates an independent revision", () => {
    const original = makeResource();

    const revision = createResourceRevision(original);

    expect(revision.id).toBe(original.id);

    expect(revision.revisionId).not.toBe(original.revisionId);

    revision.metadata.test = true;

    expect(original.metadata.test).toBeUndefined();
  });

  it("duplicates with a new identity", () => {
    const original = makeResource();

    const copy = duplicateResource(original);

    expect(copy.id).not.toBe(original.id);

    expect(copy.revisionId).not.toBe(original.revisionId);
  });

  it("assigns the audio target", () => {
    const resource = createResource("Soundtrack", "audio", {
      type: "data",

      data: {},
    });

    expect(resource.target).toBe("audio");
  });
});

describe("Resource validation", () => {
  it("parses valid resource JSON", () => {
    expect(parseResource(JSON.stringify(makeResource())).success).toBe(true);
  });

  it("rejects invalid JSON", () => {
    expect(parseResource("{invalid").success).toBe(false);
  });

  it("rejects invalid format versions", () => {
    expect(
      validateResource({
        ...makeResource(),

        version: 99,
      }).success,
    ).toBe(false);
  });

  it("accepts vector parameters", () => {
    const resource = makeResource();

    resource.parameters.push(
      createResourceParameter("position", "vector3", [0, 0, 0]),
    );

    expect(validateResource(resource).success).toBe(true);
  });

  it("rejects invalid parameter defaults", () => {
    const resource = makeResource();

    resource.parameters.push(
      createResourceParameter("height", "number", "invalid"),
    );

    expect(validateResource(resource).success).toBe(false);
  });

  it("rejects duplicate parameter names", () => {
    const resource = makeResource();

    resource.parameters.push(
      createResourceParameter("speed", "number", 1),

      createResourceParameter("speed", "number", 2),
    );

    expect(validateResource(resource).success).toBe(false);
  });

  it("rejects direct self-dependencies", () => {
    const resource = makeResource();

    resource.dependencies.push({
      ...identity(resource),

      alias: "self",
    });

    expect(validateResource(resource).success).toBe(false);
  });
});

describe("Resource Registry", () => {
  it("loads the requested resource", async () => {
    const resource = makeResource();

    const { registry } = makeRegistry([resource]);

    const result = await registry.get(identity(resource));

    expect(result).toEqual(resource);
  });

  it("caches resource revisions", async () => {
    const resource = makeResource();

    const { registry, provider } = makeRegistry([resource]);

    await registry.get(identity(resource));

    await registry.get(identity(resource));

    expect(provider).toHaveBeenCalledTimes(1);

    expect(registry.getMetrics().cacheHits).toBe(1);
  });

  it("deduplicates concurrent requests", async () => {
    const resource = makeResource();

    const { registry, provider } = makeRegistry([resource]);

    await Promise.all([
      registry.get(identity(resource)),
      registry.get(identity(resource)),
      registry.get(identity(resource)),
    ]);

    expect(provider).toHaveBeenCalledTimes(1);
  });

  it("keeps different revisions separate", async () => {
    const original = makeResource();

    const revision = createResourceRevision(original);

    const { registry, provider } = makeRegistry([original, revision]);

    await registry.get(identity(original));

    await registry.get(identity(revision));

    expect(provider).toHaveBeenCalledTimes(2);

    expect(registry.getMetrics().cachedResources).toBe(2);
  });

  it("protects cached resources from mutation", async () => {
    const resource = makeResource();

    const { registry } = makeRegistry([resource]);

    const result = await registry.get(identity(resource));

    result.name = "Changed";

    const cached = await registry.get(identity(resource));

    expect(cached.name).toBe(resource.name);
  });

  it("resolves nested dependencies", async () => {
    const character = makeResource("Ari");

    const rig = makeResource("Humanoid Rig");

    const material = makeResource("Skin");

    character.dependencies.push({
      ...identity(rig),

      alias: "rig",
    });

    rig.dependencies.push({
      ...identity(material),

      alias: "material",
    });

    const { registry } = makeRegistry([character, rig, material]);

    const result = await registry.resolve(identity(character));

    expect(result.dependencies.rig.dependencies.material.resource.id).toBe(
      material.id,
    );
  });

  it("detects circular dependencies", async () => {
    const a = makeResource("A");

    const b = makeResource("B");

    a.dependencies.push({
      ...identity(b),

      alias: "b",
    });

    b.dependencies.push({
      ...identity(a),

      alias: "a",
    });

    const { registry } = makeRegistry([a, b]);

    await expect(registry.resolve(identity(a))).rejects.toThrow(
      "Circular resource dependency",
    );
  });

  it("rejects incorrect provider revisions", async () => {
    const resource = makeResource();

    const registry = new ResourceRegistry(async () => resource);

    await expect(
      registry.get({
        resourceId: resource.id,

        revisionId: "wrong-revision",
      }),
    ).rejects.toThrow("incorrect revision");
  });

  it("rejects missing resources", async () => {
    const { registry } = makeRegistry([]);

    await expect(
      registry.get({
        resourceId: "missing",

        revisionId: "missing",
      }),
    ).rejects.toThrow("Resource not found");
  });

  it("evicts the least recently used resource", async () => {
    const a = makeResource("A");

    const b = makeResource("B");

    const provider = vi.fn(async (request: ResourceIdentity) =>
      request.resourceId === a.id ? a : b,
    );

    const registry = new ResourceRegistry(
      provider,

      {
        maxCachedResources: 1,
      },
    );

    await registry.get(identity(a));

    await registry.get(identity(b));

    await registry.get(identity(a));

    expect(provider).toHaveBeenCalledTimes(3);

    expect(registry.getMetrics().cachedResources).toBe(1);
  });

  it("clears cached resources", async () => {
    const resource = makeResource();

    const { registry } = makeRegistry([resource]);

    await registry.get(identity(resource));

    registry.clear();

    expect(registry.getMetrics().cachedResources).toBe(0);
  });

  it("rejects requests after disposal", async () => {
    const resource = makeResource();

    const { registry } = makeRegistry([resource]);

    registry.dispose();

    await expect(registry.get(identity(resource))).rejects.toThrow("disposed");
  });
});
