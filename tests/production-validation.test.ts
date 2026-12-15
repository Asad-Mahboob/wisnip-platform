import { afterEach, describe, expect, it, vi } from "vitest";
import { createProduction, validateProduction } from "../app/production";
import { createResource, ResourceRegistry, validateResource } from "../app/resources";
import { ProductionRuntime } from "../app/runtime/production-runtime";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("public validation client", () => {
  it("only returns worker-checked modules whose compiled output matches the source", async () => {
    const { sourceDigest, hasValidPrecompiled } = await import("../app/runtime/visual/precompiled");
    const { createScene, createVisual } = await import("../app/production");
    const production = createProduction("Bindings");
    const scene = createScene("Opening", 60);
    const source = { language: "javascript" as const, source: "return null" };
    scene.code = { ...source, compiled: { code: source.source, hash: sourceDigest(source) } };
    const visual = createVisual("Nested", 60);
    visual.code = { ...scene.code, source: "return 1" };
    scene.visuals = [visual];
    production.scenes = [scene];
    const postMessage = vi.fn();
    const worker = { postMessage, onmessage: undefined as unknown as (event: MessageEvent) => void };
    vi.stubGlobal("self", worker);
    await import("../app/public/production-validation.worker");
    worker.onmessage(new MessageEvent("message", { data: { id: 1, kind: "production", value: production } }));
    const response = structuredClone(postMessage.mock.calls[0][0]);
    expect(response.issues).toBeUndefined();
    expect(response.checked).toHaveLength(1);
    expect(response.checked[0]).toBe(response.value.scenes[0].code);
    const cache = await import("../app/runtime/visual/precompiled");
    const remember = vi.spyOn(cache, "rememberPrecompiledCheck");
    vi.stubGlobal("Worker", class {
      onmessage?: (event: MessageEvent) => void;
      postMessage() { this.onmessage?.(new MessageEvent("message", { data: response })); }
    });
    const client = await import("../app/public/production-validation");
    const received = await client.validateProductionOffThread(production);
    expect(remember).toHaveBeenCalledExactlyOnceWith(received.scenes[0].code, true);
    remember.mockRestore();
    expect(hasValidPrecompiled(response.checked[0])).toBe(true);
    response.checked[0].source = "changed";
    expect(hasValidPrecompiled(response.checked[0])).toBe(false);
  });

  it("applies the same schemas on this thread when workers are unavailable", async () => {
    vi.stubGlobal("Worker", undefined);
    const { validateProductionOffThread, validateResourceOffThread } = await import("../app/public/production-validation");
    const production = createProduction("Fallback");
    const expected = validateProduction(production);
    expect(expected.success).toBe(true);
    expect(await validateProductionOffThread(production)).toEqual(expected.success && expected.production);
    await expect(validateProductionOffThread({ ...production, format: "other" })).rejects.toThrow(/^Invalid production:\nformat/);
    const resource = createResource("Ari", "character", { type: "data", data: { rig: "humanoid" } });
    const validResource = validateResource(resource);
    expect(await validateResourceOffThread(resource)).toEqual(validResource.success && validResource.resource);
    await expect(validateResourceOffThread({ ...resource, kind: "unknown" })).rejects.toThrow(/^Invalid resource:/);
  });

  it("parses an unparsed response body where it validates it", async () => {
    const posted: unknown[] = [];
    vi.stubGlobal("Worker", class { postMessage(message: unknown) { posted.push(message); } terminate() {} });
    const client = await import("../app/public/production-validation");
    const { rawJson } = await import("../app/public/playback-request");
    const production = createProduction("Raw");
    void client.validateProductionOffThread(rawJson(JSON.stringify(production)));
    // The worker receives the text, not a cloned object.
    expect(posted).toEqual([{ id: 1, kind: "production", json: JSON.stringify(production) }]);
    vi.resetModules();
    vi.stubGlobal("Worker", undefined);
    const local = await import("../app/public/production-validation");
    const expected = validateProduction(production);
    expect(await local.validateProductionOffThread(rawJson(JSON.stringify(production)))).toEqual(expected.success && expected.production);
    await expect(local.validateProductionOffThread(rawJson("{"))).rejects.toThrow();
  });

  it("routes requests through a worker and falls back for pending work when it fails", async () => {
    const workers: FakeWorker[] = [];
    class FakeWorker {
      onmessage?: (event: MessageEvent) => void;
      onerror?: (event: Event) => void;
      onmessageerror?: () => void;
      posted: { id: number; kind: string; value: unknown }[] = [];
      terminated = false;
      constructor() { workers.push(this); }
      postMessage(message: { id: number; kind: string; value: unknown }) { this.posted.push(message); }
      terminate() { this.terminated = true; }
    }
    vi.stubGlobal("Worker", FakeWorker);
    const client = await import("../app/public/production-validation");
    const production = createProduction("Worker");
    const first = client.validateProductionOffThread(production);
    const second = client.validateProductionOffThread(production);
    const worker = workers[0];
    expect(workers).toHaveLength(1);
    expect(worker.posted.map(message => message.kind)).toEqual(["production", "production"]);
    worker.onmessage!({ data: { id: worker.posted[0].id, value: { marker: "from worker" } } } as MessageEvent);
    expect(await first).toEqual({ marker: "from worker" });
    worker.onerror!(Object.assign(new Event("error"), { preventDefault() {} }));
    const expected = validateProduction(production);
    expect(await second).toEqual(expected.success && expected.production);
    expect(worker.terminated).toBe(true);
    await expect(client.validateProductionOffThread({})).rejects.toThrow(/Invalid production/);
    expect(workers).toHaveLength(1);
  });
});

describe("validated inputs", () => {
  it("lets the runtime accept a validated production without parsing it again", () => {
    const production = createProduction("Validated");
    const runtime = new ProductionRuntime(production, undefined, { validated: true });
    expect(runtime.getProduction()).toEqual(production);
    runtime.dispose();
    expect(() => new ProductionRuntime({ ...production, version: 2 })).toThrow(/Invalid production/);
  });

  it("keeps identity checks for resources from a validating provider", async () => {
    const resource = createResource("Ari", "character", { type: "data", data: { rig: "humanoid" } });
    const registry = new ResourceRegistry(async () => resource, { validated: true });
    expect(await registry.get({ resourceId: resource.id, revisionId: resource.revisionId })).toEqual(resource);
    const other = new ResourceRegistry(async () => resource, { validated: true });
    await expect(other.get({ resourceId: resource.id, revisionId: "another" })).rejects.toThrow(/incorrect revision/);
  });
});
