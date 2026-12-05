import type { Production } from "../production";
import type { ProductionRuntime, RuntimeSnapshot } from "../runtime/production-runtime";
import { read } from "./playback-request";

type Scene = Production["scenes"][number];
type SceneVisuals = Pick<Scene, "id" | "visuals" | "code">;

export function prepareSceneWindow(runtime: ProductionRuntime, production: Production, url: string,
  signal: AbortSignal, onBuffering: (buffering: boolean) => void, onError: (error: unknown) => void) {
  const loaded = new Set([0]);
  const failed = new Set<number>();
  const requests = new Map<number, AbortController>();
  const { fps } = production.settings;
  let current = -1;
  let buffering = false;

  function request(index: number, priority: RequestPriority) {
    if (loaded.has(index) || requests.has(index) || failed.has(index)) return;
    const controller = new AbortController();
    requests.set(index, controller);
    void read<SceneVisuals>(url + "?scene=" + index, controller.signal, priority, 15_000, signal).then(scene => {
      if (signal.aborted || controller.signal.aborted) return;
      if (scene.id !== production.scenes[index].id) throw new Error("Incorrect scene revision.");
      runtime.updateSceneVisuals(index, scene.visuals, scene.code);
      loaded.add(index);
      runtime.refreshSnapshot();
    }).catch(error => {
      if (signal.aborted || controller.signal.aborted) return;
      failed.add(index);
      if (index === current) onError(error);
    }).finally(() => {
      if (requests.get(index) === controller) requests.delete(index);
    });
  }

  function update(snapshot: RuntimeSnapshot) {
    if (!snapshot.scene) return;
    const { sceneIndex, endFrame } = snapshot.scene;
    if (current !== sceneIndex) {
      current = sceneIndex;
      failed.clear();
      for (const [index, controller] of requests) {
        if (index === current || index === current + 1) continue;
        requests.delete(index);
        controller.abort();
      }
      for (const index of loaded) {
        if (index >= current - 1 && index <= current + 1) continue;
        loaded.delete(index);
        runtime.updateSceneVisuals(index, []);
      }
    }
    const missing = !loaded.has(current);
    if (missing !== buffering) {
      buffering = missing;
      onBuffering(buffering);
    }
    if (missing) {
      request(current, "high");
      return;
    }
    if (current + 1 < production.scenes.length &&
      endFrame / fps - snapshot.clock.time <= 6 * snapshot.clock.playbackRate) {
      request(current + 1, "low");
    }
  }

  return { update, canRender: (snapshot: RuntimeSnapshot) => !snapshot.scene || loaded.has(snapshot.scene.sceneIndex) };
}
