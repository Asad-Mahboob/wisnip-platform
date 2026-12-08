import "../app/runtime/visual/typescript-transpiler";
import { afterEach, expect, it, vi } from "vitest";
import { createProduction, createScene, createVisual } from "../app/production";
import { playbackResources } from "../app/public/playback-resources";
import { compileVisual } from "../app/runtime/visual/compiler";
import { read } from "../app/public/playback-request";
import { prepareSceneWindow } from "../app/public/scene-window";
import { ProductionRuntime } from "../app/runtime/production-runtime";

afterEach(() => vi.unstubAllGlobals());

it("uses the opening signed URL returned alongside its authorized document", async () => {
  const document = { id: "audio", revisionId: "one" };
  const reference = { resourceId: document.id, revisionId: document.revisionId };
  const fetcher = vi.fn<typeof fetch>(async url => {
    const query = new URL(String(url), "https://test.invalid").searchParams;
    expect(query.get("sign")).toBe("audio:one");
    return Response.json({ "audio:one": { value: document, signedUrl: "https://media.test/speech" } });
  });
  vi.stubGlobal("fetch", fetcher);
  const resources = playbackResources("/published", new AbortController().signal);
  resources.prime([reference], [reference]);
  const authorized = await resources.document(reference);
  await expect(resources.asset(authorized)).resolves.toBe("https://media.test/speech");
  expect(fetcher).toHaveBeenCalledOnce();
});

it("shares requests while letting each consumer cancel independently", async () => {
  let finish!: (value: Response) => void;
  const fetcher = vi.fn<typeof fetch>(() => new Promise(resolve => { finish = resolve; }));
  vi.stubGlobal("fetch", fetcher);

  const abort = new AbortController();
  const prefetch = read("/public-production/example/revision", abort.signal, "low");
  const visible = read("/public-production/example/revision");
  abort.abort();
  await expect(prefetch).rejects.toMatchObject({ name: "AbortError" });
  expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(false);

  finish(Response.json({ title: "Published production" }));
  await expect(visible).resolves.toEqual({ title: "Published production" });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("prioritizes a distant seek and keeps its empty scene from rendering while it loads", async () => {
  const production = createProduction();
  production.scenes.push(createScene("Second"), createScene("Third"), createScene("Destination"));
  const runtime = new ProductionRuntime(production, { now: () => 0, request: () => 1, cancel: () => {} });
  const abort = new AbortController();
  const changes = vi.fn();
  const error = vi.fn();
  const destination = createVisual("Destination visual");
  const requests: { url: string; options?: RequestInit; finish: (value: Response) => void }[] = [];

  vi.stubGlobal("fetch", vi.fn<typeof fetch>((url, options) =>
    new Promise(resolve => { requests.push({ url: String(url), options, finish: resolve }); })));
  const window = prepareSceneWindow(runtime, production, "/published", abort.signal, buffering => {
    changes(buffering);
    runtime.setSceneBuffering(buffering);
  }, error);
  const unsubscribe = runtime.subscribe(window.update);
  try {
    window.update(runtime.getSnapshot());
    expect(requests).toHaveLength(0);
    await runtime.prepare();
    await runtime.play();

    runtime.seek(5);
    expect(requests[0].url).toBe("/published?scene=1");
    expect(requests[0].options?.priority).toBe("low");

    runtime.seek(30);
    expect(runtime.clock.getSnapshot()).toMatchObject({ status: "paused", time: 30 });
    expect(window.canRender(runtime.getSnapshot())).toBe(false);
    await vi.waitFor(() => expect(requests[0].options?.signal?.aborted).toBe(true));
    expect(requests[1].url).toBe("/published?scene=3");
    expect(requests[1].options?.priority).toBe("high");

    requests[1].finish(Response.json({ id: production.scenes[3].id, visuals: [destination] }));
    await vi.waitFor(() => expect(window.canRender(runtime.getSnapshot())).toBe(true));
    expect(runtime.getSnapshot().visuals[0]?.element.id).toBe(destination.id);
    await runtime.play();
    expect(runtime.clock.getSnapshot()).toMatchObject({ status: "playing", time: 30 });
    expect(changes.mock.calls).toEqual([[true], [false]]);
    expect(error).not.toHaveBeenCalled();
  } finally {
    abort.abort();
    unsubscribe();
    runtime.dispose();
  }
});

it("groups simultaneous resource resolutions and deduplicates identities", async () => {
  const fetcher = vi.fn<typeof fetch>(async url => {
    const keys = new URL(String(url), "https://test.invalid").searchParams.get("resolve")!.split(",");
    return Response.json(Object.fromEntries(keys.map(key => [key, { value: { key } }])));
  });
  vi.stubGlobal("fetch", fetcher);
  const loader = playbackResources("/published", new AbortController().signal);
  const x = { resourceId: "a", revisionId: "one" };
  const y = { resourceId: "b", revisionId: "two" };
  const values = await Promise.all([loader.document(x), loader.document(y), loader.document(x)]);
  expect(values).toEqual([{ key: "a:one" }, { key: "b:two" }, { key: "a:one" }]);
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("times out a stuck playback request and lets retry start a fresh transfer", async () => {
  const url = "/published/retry";
  const fetcher = vi.fn<typeof fetch>()
    .mockImplementationOnce(() => new Promise(() => {}))
    .mockResolvedValueOnce(Response.json({ ready: true }));
  vi.stubGlobal("fetch", fetcher);
  await expect(read(url, undefined, "high", 5)).rejects.toThrow("timed out");
  expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
  await expect(read(url)).resolves.toEqual({ ready: true });
});

it("reuses the compiled module for identical code authored in two productions", () => {
  const code = { language: "tsx" as const, source: "export default () => <div>shared</div>" };
  expect(compileVisual({ ...code })).toBe(compileVisual({ ...code }));
});
