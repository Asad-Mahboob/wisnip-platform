import { describe, expect, it, vi } from "vitest";
import { createProduction } from "../app/production";
import { createResource } from "../app/resources";
import { ProductionRuntime } from "../app/runtime/production-runtime";
function fixture() {
  const resource = createResource("Ari", "character", {
    type: "data",
    data: { height: 1.75 },
  });
  const production = createProduction("Resource ownership test");
  production.resources = [
    {
      id: "ari",
      resourceId: resource.id,
      revisionId: resource.revisionId,
      parameters: {},
    },
  ];
  const provider = vi.fn(async () => resource);
  return { resource, production, provider };
}
describe("Production Runtime resource ownership", () => {
  it("prepares without resources", async () => {
    const r = new ProductionRuntime(createProduction());
    try {
      await r.prepare();
      expect(r.getLifecycle().status).toBe("ready");
      expect(r.getResourceState().status).toBe("ready");
    } finally {
      r.dispose();
    }
  });
  it("prepares attached resources", async () => {
    const { production, provider } = fixture();
    const r = new ProductionRuntime(production);
    try {
      r.attachResources({ provider });
      await r.prepare();
      expect(provider).toHaveBeenCalledTimes(1);
      expect(r.getPreparedResources()?.size).toBe(1);
      expect(r.getResourceState().prepared).toBe(1);
    } finally {
      r.dispose();
    }
  });
  it("rejects missing providers", async () => {
    const r = new ProductionRuntime(fixture().production);
    try {
      await expect(r.prepare()).rejects.toThrow("Resource Registry");
      expect(r.getLifecycle().status).toBe("error");
      expect(r.getResourceState().status).toBe("error");
    } finally {
      r.dispose();
    }
  });
  it("deduplicates concurrent preparation", async () => {
    const { production, provider } = fixture();
    const r = new ProductionRuntime(production);
    try {
      r.attachResources({ provider });
      await Promise.all([r.prepare(), r.prepare(), r.prepare()]);
      expect(provider).toHaveBeenCalledTimes(1);
    } finally {
      r.dispose();
    }
  });
  it("does not prepare twice", async () => {
    const { production, provider } = fixture();
    const r = new ProductionRuntime(production);
    try {
      r.attachResources({ provider });
      await r.prepare();
      await r.prepare();
      expect(provider).toHaveBeenCalledTimes(1);
    } finally {
      r.dispose();
    }
  });
  it("rejects duplicate attachment", () => {
    const { production, provider } = fixture();
    const r = new ProductionRuntime(production);
    try {
      r.attachResources({ provider });
      expect(() => r.attachResources({ provider })).toThrow("already attached");
    } finally {
      r.dispose();
    }
  });
  it("reports provider failure", async () => {
    const r = new ProductionRuntime(fixture().production);
    try {
      r.attachResources({
        provider: async () => {
          throw new Error("Resource unavailable");
        },
      });
      await expect(r.prepare()).rejects.toThrow("Resource unavailable");
      expect(r.getLifecycle().status).toBe("error");
      expect(r.getPreparedResources()).toBeNull();
    } finally {
      r.dispose();
    }
  });
  it("allows retry", async () => {
    const { production, resource } = fixture();
    const provider = vi
      .fn()
      .mockRejectedValueOnce(new Error("Temporary failure"))
      .mockResolvedValue(resource);
    const r = new ProductionRuntime(production);
    try {
      r.attachResources({ provider });
      await expect(r.prepare()).rejects.toThrow("Temporary failure");
      await r.prepare();
      expect(r.getLifecycle().status).toBe("ready");
      expect(provider).toHaveBeenCalledTimes(2);
    } finally {
      r.dispose();
    }
  });
  it("exposes diagnostics", async () => {
    const { production, provider } = fixture();
    const r = new ProductionRuntime(production);
    try {
      r.attachResources({ provider });
      await r.prepare();
      expect(r.getDiagnostics().resources.total).toBe(1);
      expect(r.getDiagnostics().resources.prepared).toBe(1);
      expect(r.getDiagnostics().resources.registry?.cachedResources).toBe(1);
    } finally {
      r.dispose();
    }
  });
  it("clears resources on disposal", async () => {
    const { production, provider } = fixture();
    const r = new ProductionRuntime(production);
    r.attachResources({ provider });
    await r.prepare();
    r.dispose();
    expect(r.getPreparedResources()).toBeNull();
    expect(r.getResourceState().status).toBe("disposed");
  });
  it("rejects preparation after disposal", async () => {
    const r = new ProductionRuntime(createProduction());
    r.dispose();
    await expect(r.prepare()).rejects.toThrow("disposed");
  });
  it("prevents early playback", async () => {
    const { production, provider } = fixture();
    const r = new ProductionRuntime(production);
    try {
      r.attachResources({ provider });
      await expect(r.play()).rejects.toThrow("Prepare");
    } finally {
      r.dispose();
    }
  });
  it("does not restore resources after disposal", async () => {
    const { production, resource } = fixture();
    let finish!: (value: unknown) => void;
    const pending = new Promise<unknown>((resolve) => {
      finish = resolve;
    });
    const r = new ProductionRuntime(production);
    r.attachResources({ provider: () => pending });
    const preparation = r.prepare();
    const assertion = expect(preparation).rejects.toThrow();
    await Promise.resolve();
    r.dispose();
    finish(resource);
    await assertion;
    expect(r.getPreparedResources()).toBeNull();
    expect(r.getResourceState().status).toBe("disposed");
  });
});
