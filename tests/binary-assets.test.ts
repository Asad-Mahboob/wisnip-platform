import { describe, expect, it, vi } from "vitest";

import {
  AssetCache,
  AssetLoader,
  ResourceRegistry,
  createResource,
  prepareResources,
  calculateChecksum,
  detectAssetFormat,
  getAssetFormatInfo,
  createRuntimeAudioResolver,
} from "../app/resources";

import { createProduction } from "../app/production";

import { ProductionRuntime } from "../app/runtime/production-runtime";

function bytes(...values: number[]) {
  return new Uint8Array(values).buffer;
}

async function fixture(checksum: string | null = null) {
  const resource = createResource("Test audio asset", "audio", {
    type: "asset",
    bucket: "resources",
    path: "test/audio.wav",
    mimeType: "audio/wav",
    byteSize: 4,
    checksum,
  });

  const production = createProduction();

  production.resources = [
    {
      id: "asset-one",
      resourceId: resource.id,
      revisionId: resource.revisionId,
      parameters: {},
    },
    {
      id: "asset-two",
      resourceId: resource.id,
      revisionId: resource.revisionId,
      parameters: {},
    },
  ];

  const registry = new ResourceRegistry(async () => resource);

  try {
    const resources = await prepareResources(production, registry);

    return {
      resource,
      production,
      resources,
    };
  } finally {
    registry.dispose();
  }
}

describe("Binary asset cache", () => {
  it("stores binary data", () => {
    const cache = new AssetCache(32);

    cache.set("a", bytes(1, 2, 3));

    expect(new Uint8Array(cache.get("a")!)).toEqual(new Uint8Array([1, 2, 3]));

    expect(cache.getMetrics().bytes).toBe(3);

    cache.dispose();
  });

  it("protects cached data from mutation", () => {
    const cache = new AssetCache(32);

    cache.set("a", bytes(1, 2, 3));

    const copy = new Uint8Array(cache.get("a")!);

    copy[0] = 99;

    expect(new Uint8Array(cache.get("a")!)[0]).toBe(1);

    cache.dispose();
  });

  it("evicts the least recently used entry", () => {
    const cache = new AssetCache(8);

    cache.set("a", bytes(1, 2, 3, 4));
    cache.set("b", bytes(1, 2, 3, 4));

    cache.get("a");

    cache.set("c", bytes(1, 2, 3, 4));

    expect(cache.get("a")).toBeDefined();
    expect(cache.get("b")).toBeUndefined();
    expect(cache.get("c")).toBeDefined();

    expect(cache.getMetrics().evictions).toBe(1);

    cache.dispose();
  });

  it("does not cache oversized assets", () => {
    const cache = new AssetCache(2);

    cache.set("a", bytes(1, 2, 3));

    expect(cache.get("a")).toBeUndefined();

    cache.dispose();
  });

  it("deduplicates simultaneous loads", async () => {
    const cache = new AssetCache(32);

    const load = vi.fn(async () => bytes(1, 2, 3));

    await Promise.all([
      cache.getOrLoad("a", load),
      cache.getOrLoad("a", load),
      cache.getOrLoad("a", load),
    ]);

    expect(load).toHaveBeenCalledTimes(1);

    cache.dispose();
  });

  it("retries failed loads", async () => {
    const cache = new AssetCache(32);

    const load = vi
      .fn()
      .mockRejectedValueOnce(new Error("Download failed"))
      .mockResolvedValue(bytes(1, 2));

    await expect(cache.getOrLoad("a", load)).rejects.toThrow("Download failed");

    await cache.getOrLoad("a", load);

    expect(load).toHaveBeenCalledTimes(2);

    cache.dispose();
  });

  it("clears memory", () => {
    const cache = new AssetCache(32);

    cache.set("a", bytes(1, 2, 3));

    cache.clear();

    expect(cache.getMetrics().bytes).toBe(0);
    expect(cache.getMetrics().entries).toBe(0);

    cache.dispose();
  });

  it("rejects loading after disposal", async () => {
    const cache = new AssetCache();

    cache.dispose();

    await expect(cache.getOrLoad("a", async () => bytes(1))).rejects.toThrow(
      "disposed",
    );
  });
});

describe("Binary asset loader", () => {
  it("downloads a prepared asset", async () => {
    const { resources } = await fixture();

    const loader = new AssetLoader({
      resources,

      resolveUrl: async () => "https://example.test/audio.wav",

      fetcher: vi.fn(async () => new Response(bytes(1, 2, 3, 4))),
    });

    try {
      const asset = await loader.load("asset-one");

      expect(asset.byteSize).toBe(4);
      expect(asset.mimeType).toBe("audio/wav");
    } finally {
      loader.dispose();
    }
  });

  it("shares downloads across resource references", async () => {
    const { resources } = await fixture();

    const fetcher = vi.fn(async () => new Response(bytes(1, 2, 3, 4)));

    const loader = new AssetLoader({
      resources,
      fetcher,

      resolveUrl: async () => "https://example.test/audio.wav",
    });

    try {
      await Promise.all([loader.load("asset-one"), loader.load("asset-two")]);

      expect(fetcher).toHaveBeenCalledTimes(1);
    } finally {
      loader.dispose();
    }
  });

  it("rejects incorrect byte sizes", async () => {
    const { resources } = await fixture();

    const loader = new AssetLoader({
      resources,

      resolveUrl: async () => "https://example.test/audio.wav",

      fetcher: vi.fn(async () => new Response(bytes(1, 2))),
    });

    try {
      await expect(loader.load("asset-one")).rejects.toThrow("size mismatch");
    } finally {
      loader.dispose();
    }
  });

  it("rejects oversized responses", async () => {
    const { resources } = await fixture();

    const loader = new AssetLoader({
      resources,

      resolveUrl: async () => "https://example.test/audio.wav",

      fetcher: vi.fn(async () => new Response(bytes(1, 2, 3, 4, 5))),
    });

    try {
      await expect(loader.load("asset-one")).rejects.toThrow(
        "declared byte size",
      );
    } finally {
      loader.dispose();
    }
  });

  it("enforces the asset size limit", async () => {
    const { resources } = await fixture();

    const fetcher = vi.fn(async () => new Response(bytes(1, 2, 3, 4)));

    const loader = new AssetLoader({
      resources,
      fetcher,
      maxAssetBytes: 2,

      resolveUrl: async () => "https://example.test/audio.wav",
    });

    try {
      await expect(loader.load("asset-one")).rejects.toThrow("size limit");

      expect(fetcher).not.toHaveBeenCalled();
    } finally {
      loader.dispose();
    }
  });

  it("verifies SHA-256 checksums", async () => {
    const data = bytes(1, 2, 3, 4);

    const checksum = await calculateChecksum(data);

    const { resources } = await fixture(checksum);

    const loader = new AssetLoader({
      resources,

      resolveUrl: async () => "https://example.test/audio.wav",

      fetcher: vi.fn(async () => new Response(data)),
    });

    try {
      await expect(loader.load("asset-one")).resolves.toMatchObject({
        byteSize: 4,
      });
    } finally {
      loader.dispose();
    }
  });

  it("rejects checksum mismatches", async () => {
    const { resources } = await fixture("0".repeat(64));

    const loader = new AssetLoader({
      resources,

      resolveUrl: async () => "https://example.test/audio.wav",

      fetcher: vi.fn(async () => new Response(bytes(1, 2, 3, 4))),
    });

    try {
      await expect(loader.load("asset-one")).rejects.toThrow(
        "Checksum mismatch",
      );
    } finally {
      loader.dispose();
    }
  });

  it("reports HTTP errors", async () => {
    const { resources } = await fixture();

    const loader = new AssetLoader({
      resources,

      resolveUrl: async () => "https://example.test/audio.wav",

      fetcher: vi.fn(
        async () =>
          new Response(null, {
            status: 404,
          }),
      ),
    });

    try {
      await expect(loader.load("asset-one")).rejects.toThrow("HTTP 404");
    } finally {
      loader.dispose();
    }
  });

  it("rejects loading after disposal", async () => {
    const { resources } = await fixture();

    const loader = new AssetLoader({
      resources,

      resolveUrl: async () => "https://example.test/audio.wav",
    });

    loader.dispose();

    await expect(loader.load("asset-one")).rejects.toThrow("disposed");
  });
});

describe("Asset formats", () => {
  it("recognizes GLB models", () => {
    expect(detectAssetFormat("character.glb")).toBe("glb");
  });

  it("handles uppercase extensions", () => {
    expect(detectAssetFormat("character.GLB")).toBe("glb");
  });

  it("recognizes texture formats", () => {
    expect(getAssetFormatInfo("texture.ktx2")?.category).toBe("texture");
  });

  it("recognizes audio formats", () => {
    expect(getAssetFormatInfo("sound.wav")?.mimeType).toBe("audio/wav");
  });

  it("rejects unsupported extensions", () => {
    expect(detectAssetFormat("program.exe")).toBeNull();
  });

  it("handles URL query strings", () => {
    expect(detectAssetFormat("model.glb?token=example")).toBe("glb");
  });
});

describe("Runtime audio resource resolution", () => {
  it("resolves prepared audio resources", async () => {
    const { production, resource } = await fixture();

    const runtime = new ProductionRuntime(production);

    try {
      runtime.attachResources({
        provider: async () => resource,
      });

      await runtime.prepare();

      const resolver = createRuntimeAudioResolver(
        runtime,

        async () => "https://example.test/audio.wav",
      );

      const result = await resolver(production.resources[0]);

      expect(result.url).toBe("https://example.test/audio.wav");

      expect(result.cacheKey).toContain(resource.revisionId);
    } finally {
      runtime.dispose();
    }
  });

  it("rejects resolution before preparation", async () => {
    const { production } = await fixture();

    const runtime = new ProductionRuntime(production);

    try {
      const resolver = createRuntimeAudioResolver(
        runtime,

        async () => "https://example.test/audio.wav",
      );

      await expect(resolver(production.resources[0])).rejects.toThrow(
        "not been prepared",
      );
    } finally {
      runtime.dispose();
    }
  });
});
