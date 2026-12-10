import type { Production } from "../production";
import type { ProductionRuntime, RuntimeSnapshot } from "../runtime/production-runtime";
import { sceneShaderPrograms, shaderWarmer, type ShaderProgram } from "../runtime/visual/shader-warmup";
import { read } from "./playback-request";

type Scene = Production["scenes"][number];
type SceneVisuals = Pick<Scene, "id" | "visuals" | "code">;

// Upcoming scenes are fetched and prepared (shaders compiled) well before
// their boundary, because preparation can take far longer than the 6 s that
// fetching alone needs. The look-ahead is bounded by time, count and bytes.
const LOOKAHEAD_SECONDS = 180;
const LOOKAHEAD_SCENES = 4;
const LOOKAHEAD_BYTES = 2 * 1024 * 1024;
const FETCH_AHEAD_SECONDS = 6;

export function prepareSceneWindow(runtime: ProductionRuntime, production: Production, url: string,
  signal: AbortSignal, onBuffering: (buffering: boolean) => void, onError: (error: unknown) => void) {
  const loaded = new Set([0]);
  const failed = new Set<number>();
  const requests = new Map<number, AbortController>();
  const programs = new Map<number, ShaderProgram[]>();
  const bytes = new Map<number, number>();
  const { fps } = production.settings;
  const warmer = shaderWarmer();
  let current = -1;
  let buffering = false;
  let lastSnapshot: RuntimeSnapshot | null = null;

  function prepare(index: number) {
    const scene = production.scenes[index];
    if (!scene) return;
    const list = sceneShaderPrograms(scene);
    programs.set(index, list);
    if (list.length) void warmer.prepare(list, index).then(() => {
      if (!signal.aborted && lastSnapshot) update(lastSnapshot);
    });
  }
  prepare(0);

  /** A scene can be presented once its code is loaded and its shaders are compiled. */
  const ready = (index: number) => loaded.has(index) && warmer.isReady(programs.get(index) ?? []);

  function request(index: number, priority: RequestPriority) {
    if (loaded.has(index) || requests.has(index) || failed.has(index)) return;
    const controller = new AbortController();
    requests.set(index, controller);
    void read<SceneVisuals>(url + "?scene=" + index, controller.signal, priority, 15_000, signal).then(scene => {
      if (signal.aborted || controller.signal.aborted) return;
      if (scene.id !== production.scenes[index].id) throw new Error("Incorrect scene revision.");
      runtime.updateSceneVisuals(index, scene.visuals, scene.code);
      loaded.add(index);
      bytes.set(index, (scene.code?.source.length ?? 0) + JSON.stringify(scene.visuals).length);
      prepare(index);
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
    lastSnapshot = snapshot;
    if (!snapshot.scene) return;
    const { sceneIndex, endFrame } = snapshot.scene;
    if (current !== sceneIndex) {
      current = sceneIndex;
      failed.clear();
      for (const [index, controller] of requests) {
        if (index >= current && index <= current + LOOKAHEAD_SCENES) continue;
        requests.delete(index);
        controller.abort();
      }
      for (const index of loaded) {
        if (index >= current - 1 && index <= current + LOOKAHEAD_SCENES) continue;
        loaded.delete(index);
        bytes.delete(index);
        programs.delete(index);
        runtime.updateSceneVisuals(index, []);
      }
      // After a seek, the scenes nearest the playhead compile first.
      warmer.reprioritize((program) => {
        for (const [index, list] of programs)
          if (list.some((p) => p.vertex === program.vertex && p.fragment === program.fragment)) return Math.abs(index - current);
        return undefined;
      });
    }
    const missing = !ready(current);
    if (missing !== buffering) {
      buffering = missing;
      onBuffering(buffering);
    }
    if (!loaded.has(current)) {
      request(current, "high");
      return;
    }
    if (missing) return;
    // Look ahead: scenes whose shaders need compiling are fetched early (in
    // order, one at a time); others only shortly before their boundary.
    let total = [...bytes.values()].reduce((a, b) => a + b, 0);
    const usesShaders = [...programs.values()].some((list) => list.length > 0);
    for (let index = current + 1; index < production.scenes.length && index <= current + LOOKAHEAD_SCENES; index++) {
      const startsIn = production.scenes.slice(current, index).reduce((sum, scene) => sum + scene.durationInFrames, 0) / fps
        - (snapshot.clock.time - (endFrame - production.scenes[current].durationInFrames) / fps);
      if (startsIn > LOOKAHEAD_SECONDS * snapshot.clock.playbackRate || total > LOOKAHEAD_BYTES) break;
      if (!loaded.has(index)) {
        if (usesShaders || startsIn <= FETCH_AHEAD_SECONDS * snapshot.clock.playbackRate) request(index, "low");
        break;
      }
      total += bytes.get(index) ?? 0;
    }
  }

  return { update, canRender: (snapshot: RuntimeSnapshot) => !snapshot.scene || ready(snapshot.scene.sceneIndex) };
}
