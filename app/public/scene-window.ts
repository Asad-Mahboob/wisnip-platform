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
  signal: AbortSignal, onBuffering: (buffering: boolean) => void, onError: (error: unknown) => void, initial = 0) {
  const loaded = new Set([initial]);
  const failed = new Set<number>();
  const requests = new Map<number, AbortController>();
  const preparations = new Map<number, AbortController>();
  const programs = new Map<number, ShaderProgram[]>();
  const bytes = new Map<number, number>();
  const { fps } = production.settings;
  const warmer = shaderWarmer();
  let current = -1;
  let buffering = false;
  let lastSnapshot: RuntimeSnapshot | null = null;
  /** Branch targets prepared ahead of a jump (kept out of window eviction until the next scene change). */
  const keep = new Set<number>();

  function prepare(index: number) {
    const list = programs.get(index);
    if (!list?.length) return;
    const previous = preparations.get(index);
    if (!previous && warmer.isReady(list)) return;
    const controller = new AbortController();
    preparations.set(index, controller);
    const scope = AbortSignal.any([signal, controller.signal]);
    const task = warmer.prepare(list, index === current || current < 0 ? -1 : index - current, scope, runtime);
    previous?.abort();
    void task.then(() => {
      if (scope.aborted || preparations.get(index) !== controller) return;
      preparations.delete(index);
      if (lastSnapshot) runtime.refreshSnapshot();
    });
  }
  /** A scene can be presented once its code is loaded and its shaders are compiled. */
  const ready = (index: number) => loaded.has(index) && !preparations.has(index);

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
      const list = sceneShaderPrograms(scene);
      if (list.length) programs.set(index, list);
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
      if (loaded.has(current) && !programs.has(current)) {
        const list = sceneShaderPrograms(snapshot.scene.scene);
        if (list.length) programs.set(current, list);
      }
      failed.clear();
      const targets = new Set(keep);
      keep.clear();
      for (const [index, controller] of requests) {
        if ((index >= current && index <= current + LOOKAHEAD_SCENES) || (targets.has(index) && index > current)) continue;
        requests.delete(index);
        controller.abort();
      }
      for (const index of loaded) {
        if ((index >= current - 1 && index <= current + LOOKAHEAD_SCENES) || (targets.has(index) && index > current)) continue;
        loaded.delete(index);
        bytes.delete(index);
        programs.delete(index);
        runtime.updateSceneVisuals(index, []);
      }
      if (loaded.has(current)) prepare(current);
      for (const [index, controller] of preparations) {
        if (index >= current && index <= current + LOOKAHEAD_SCENES) continue;
        preparations.delete(index);
        controller.abort();
      }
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
    // Interactive Timeline: while a checkpoint waits for the viewer, prepare every scene its outcomes can
    // jump to, so the chosen branch starts without buffering. Bounded by the outcome count (at most 8).
    const waiting = snapshot.interaction?.checkpoint;
    if (waiting) {
      const checkpoint = production.interaction?.checkpoints.find((item) => item.id === waiting.id);
      for (const outcome of checkpoint?.outcomes ?? []) {
        const index = outcome.goto ? production.scenes.findIndex((scene) => scene.id === outcome.goto) : -1;
        if (index > current) {
          if (!keep.has(index)) keep.add(index);
          request(index, "low");
        }
      }
    }
    // Look ahead, also while paused (a viewer who has not pressed Play yet is
    // preparation time): scenes whose shaders need compiling are fetched early
    // (in order, one at a time); others only shortly before their boundary.
    let total = 0;
    for (const size of bytes.values()) total += size;
    const usesShaders = programs.size > 0;
    let startsIn = endFrame / fps - snapshot.clock.time;
    for (let index = current + 1; index < production.scenes.length && index <= current + LOOKAHEAD_SCENES; index++) {
      if (startsIn > LOOKAHEAD_SECONDS * snapshot.clock.playbackRate || total > LOOKAHEAD_BYTES) break;
      if (!loaded.has(index)) {
        if (usesShaders || startsIn <= FETCH_AHEAD_SECONDS * snapshot.clock.playbackRate) request(index, "low");
        break;
      }
      startsIn += production.scenes[index].durationInFrames / fps;
    }
  }

  return { update, canRender: (snapshot: RuntimeSnapshot) => !snapshot.scene || ready(snapshot.scene.sceneIndex) };
}
