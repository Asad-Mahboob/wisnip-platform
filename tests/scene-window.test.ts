import { expect, it, vi } from "vitest";
import { createProduction, createScene } from "../app/production";
import { prepareSceneWindow } from "../app/public/scene-window";
import { read } from "../app/public/playback-request";
import { ProductionRuntime } from "../app/runtime/production-runtime";
import { shaderWarmer } from "../app/runtime/visual/shader-warmup";

vi.mock("../app/public/playback-request", () => ({ read: vi.fn() }));
vi.mock("../app/runtime/visual/shader-warmup", async (importOriginal) => ({
  ...await importOriginal<typeof import("../app/runtime/visual/shader-warmup")>(),
  shaderWarmer: vi.fn(() => ({ isReady: vi.fn(() => false), prepare: vi.fn() })),
}));

it("warms shaders from the fetched scene before presenting a seek into a manifest", async () => {
  const production = createProduction("Window");
  production.scenes.push(createScene("Later"));
  const runtime = new ProductionRuntime(production);
  const scope = new AbortController();
  const source = 'canvas.getContext("webgl"); const vs = "attribute vec2 pos;void main(){gl_Position=vec4(pos,0.,1.);}"; const fs = "precision mediump float;void main(){gl_FragColor=vec4(1.);}";';
  vi.mocked(read).mockResolvedValue({
    id: production.scenes[1].id,
    visuals: [],
    code: { language: "jsx", source },
  });
  const warmer = shaderWarmer();
  vi.mocked(shaderWarmer).mockReturnValue(warmer);
  let finish!: () => void;
  vi.mocked(warmer.prepare).mockReturnValue(new Promise<void>(resolve => { finish = resolve; }));
  const buffering = vi.fn();
  const sceneWindow = prepareSceneWindow(runtime, production, "/fixture", scope.signal, buffering, vi.fn());
  const unsubscribe = runtime.subscribe(sceneWindow.update);
  try {
    runtime.seekFrame(production.scenes[0].durationInFrames);
    await vi.waitFor(() => expect(warmer.prepare).toHaveBeenCalledWith(
      [expect.objectContaining({ version: 1, fragment: expect.stringContaining("gl_FragColor") })],
      -1,
      expect.any(AbortSignal),
      runtime,
    ));
    expect(sceneWindow.canRender(runtime.getSnapshot())).toBe(false);
    finish();
    await vi.waitFor(() => expect(buffering).toHaveBeenLastCalledWith(false));
    expect(sceneWindow.canRender(runtime.getSnapshot())).toBe(true);
  } finally {
    unsubscribe();
    scope.abort();
    runtime.dispose();
  }
});
