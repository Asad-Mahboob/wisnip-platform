import { describe, expect, it, vi } from "vitest";

import { createProduction } from "../app/production";

import {
  createResource,
  createResourceParameter,
  ResourceRegistry,
  resolveResourceParameters,
  prepareResources,
  createAudioResourceResolver,
} from "../app/resources";

import type { Resource } from "../app/resources";

function createCharacter() {
  const character = createResource("Ari", "character", {
    type: "data",

    data: {
      rig: "humanoid",
    },
  });

  character.parameters = [
    {
      ...createResourceParameter("height", "number", 1.75),

      constraints: {
        min: 0.5,
        max: 3,
      },
    },

    createResourceParameter("position", "vector3", [0, 0, 0]),

    createResourceParameter("visible", "boolean", true),
  ];

  return character;
}

function reference(
  resource: Resource,

  id = "character",
) {
  return {
    id,

    resourceId: resource.id,

    revisionId: resource.revisionId,

    parameters: {},
  };
}

describe("Resource parameters", () => {
  it("resolves default parameters", () => {
    const character = createCharacter();

    const result = resolveResourceParameters(character);

    expect(result.height).toBe(1.75);

    expect(result.position).toEqual([0, 0, 0]);

    expect(result.visible).toBe(true);
  });

  it("applies parameter overrides", () => {
    const result = resolveResourceParameters(
      createCharacter(),

      {
        height: 2,

        position: [1, 2, 3],
      },
    );

    expect(result.height).toBe(2);

    expect(result.position).toEqual([1, 2, 3]);
  });

  it("rejects unknown parameters", () => {
    expect(() =>
      resolveResourceParameters(
        createCharacter(),

        {
          unknown: true,
        },
      ),
    ).toThrow("Unknown parameter");
  });

  it("rejects incorrect parameter types", () => {
    expect(() =>
      resolveResourceParameters(
        createCharacter(),

        {
          height: "tall",
        },
      ),
    ).toThrow("finite number");
  });

  it("rejects invalid vectors", () => {
    expect(() =>
      resolveResourceParameters(
        createCharacter(),

        {
          position: [1, 2],
        },
      ),
    ).toThrow("vector");
  });

  it("enforces minimum values", () => {
    expect(() =>
      resolveResourceParameters(
        createCharacter(),

        {
          height: 0.1,
        },
      ),
    ).toThrow("Minimum");
  });

  it("enforces maximum values", () => {
    expect(() =>
      resolveResourceParameters(
        createCharacter(),

        {
          height: 5,
        },
      ),
    ).toThrow("Maximum");
  });

  it("keeps default values independent", () => {
    const character = createCharacter();

    const result = resolveResourceParameters(character);

    (result.position as number[])[0] = 99;

    expect(resolveResourceParameters(character).position).toEqual([0, 0, 0]);
  });
});

describe("Resource preparation", () => {
  it("prepares an empty resource collection", async () => {
    const production = createProduction();

    const registry = new ResourceRegistry(async () => {
      throw new Error("Unexpected provider request.");
    });

    const result = await prepareResources(
      production,

      registry,
    );

    expect(result.size).toBe(0);
  });

  it("prepares production references", async () => {
    const character = createCharacter();

    const production = createProduction();

    production.resources = [reference(character)];

    const registry = new ResourceRegistry(async () => character);

    const result = await prepareResources(
      production,

      registry,
    );

    expect(result.size).toBe(1);

    expect(result.get("character").parameters.height).toBe(1.75);
  });

  it("supports independent resource instances", async () => {
    const character = createCharacter();

    const production = createProduction();

    production.resources = [
      {
        ...reference(character, "ari-one"),

        parameters: {
          position: [-3, 0, 0],
        },
      },

      {
        ...reference(character, "ari-two"),

        parameters: {
          position: [3, 0, 0],
        },
      },
    ];

    const provider = vi.fn(async () => character);

    const registry = new ResourceRegistry(provider);

    const result = await prepareResources(
      production,

      registry,
    );

    expect(result.size).toBe(2);

    expect(provider).toHaveBeenCalledTimes(1);

    expect(result.get("ari-one").parameters.position).toEqual([-3, 0, 0]);

    expect(result.get("ari-two").parameters.position).toEqual([3, 0, 0]);
  });

  it("protects prepared resource state", async () => {
    const character = createCharacter();

    const production = createProduction();

    production.resources = [reference(character)];

    const registry = new ResourceRegistry(async () => character);

    const result = await prepareResources(
      production,

      registry,
    );

    const entry = result.get("character");

    entry.parameters.height = 99;

    expect(result.get("character").parameters.height).toBe(1.75);
  });

  it("reports preparation progress", async () => {
    const character = createCharacter();

    const production = createProduction();

    production.resources = [reference(character)];

    const registry = new ResourceRegistry(async () => character);

    const onProgress = vi.fn();

    await prepareResources(
      production,

      registry,

      { onProgress },
    );

    expect(onProgress).toHaveBeenLastCalledWith({
      completed: 1,

      total: 1,

      current: null,

      progress: 100,
    });
  });

  it("rejects cancelled preparation", async () => {
    const controller = new AbortController();

    controller.abort();

    const registry = new ResourceRegistry(async () => createCharacter());

    await expect(
      prepareResources(
        createProduction(),

        registry,

        {
          signal: controller.signal,
        },
      ),
    ).rejects.toThrow();
  });

  it("rejects missing prepared references", async () => {
    const registry = new ResourceRegistry(async () => createCharacter());

    const result = await prepareResources(
      createProduction(),

      registry,
    );

    expect(() => result.get("missing")).toThrow("has not been prepared");
  });
});

describe("Audio resource resolution", () => {
  it("resolves an audio asset", async () => {
    const resource = createResource(
      "Soundtrack",

      "audio",

      {
        type: "asset",

        bucket: "resources",

        path: "audio/score.wav",

        mimeType: "audio/wav",

        byteSize: 1024,

        checksum: null,
      },
    );

    const production = createProduction();

    const ref = reference(resource, "score");

    production.resources = [ref];

    const registry = new ResourceRegistry(async () => resource);

    const prepared = await prepareResources(
      production,

      registry,
    );

    const resolver = createAudioResourceResolver(
      prepared,

      async () => "https://example.com/score.wav",
    );

    const result = await resolver(ref);

    expect(result.url).toBe("https://example.com/score.wav");

    expect(result.cacheKey).toContain(resource.revisionId);
  });

  it("rejects visual-only resources", async () => {
    const character = createCharacter();

    const production = createProduction();

    const ref = reference(character);

    production.resources = [ref];

    const registry = new ResourceRegistry(async () => character);

    const prepared = await prepareResources(
      production,

      registry,
    );

    const resolver = createAudioResourceResolver(
      prepared,

      async () => "unused",
    );

    await expect(resolver(ref)).rejects.toThrow("does not support audio");
  });
});
