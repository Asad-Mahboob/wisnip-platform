import type { Production, ProductionScene } from "./types";

export type SceneTiming = {
  scene: ProductionScene;
  sceneIndex: number;

  startFrame: number;
  endFrame: number;

  localFrame: number;
  localTime: number;
};

export function framesToSeconds(frames: number, fps: number): number {
  return frames / fps;
}

export function secondsToFrames(seconds: number, fps: number): number {
  return Math.round(seconds * fps);
}

export function getProductionDuration(production: Production): number {
  return production.scenes.reduce(
    (total, scene) => total + scene.durationInFrames,
    0,
  );
}

export function getProductionDurationSeconds(production: Production): number {
  return framesToSeconds(
    getProductionDuration(production),
    production.settings.fps,
  );
}

export function getSceneStartFrame(
  production: Production,
  sceneIndex: number,
): number {
  if (
    !Number.isInteger(sceneIndex) ||
    sceneIndex < 0 ||
    sceneIndex >= production.scenes.length
  ) {
    throw new RangeError("Invalid scene index.");
  }

  return production.scenes
    .slice(0, sceneIndex)
    .reduce((total, scene) => total + scene.durationInFrames, 0);
}

export function getSceneAtFrame(
  production: Production,
  frame: number,
): SceneTiming | null {
  const totalFrames = getProductionDuration(production);

  if (!Number.isFinite(frame) || frame < 0 || frame >= totalFrames) {
    return null;
  }

  const globalFrame = Math.floor(frame);

  let startFrame = 0;

  for (let index = 0; index < production.scenes.length; index++) {
    const scene = production.scenes[index];

    const endFrame = startFrame + scene.durationInFrames;

    if (globalFrame < endFrame) {
      const localFrame = globalFrame - startFrame;

      return {
        scene,
        sceneIndex: index,

        startFrame,
        endFrame,

        localFrame,

        localTime: framesToSeconds(localFrame, production.settings.fps),
      };
    }

    startFrame = endFrame;
  }

  return null;
}
