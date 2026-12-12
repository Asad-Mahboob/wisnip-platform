import type { AudioElement, Production } from "../../production/types";

export type ScheduledAudio = {
  id: string;
  sceneId: string;
  element: AudioElement;

  startFrame: number;
  endFrame: number;

  startTime: number;
  endTime: number;

  duration: number;
};

export function buildAudioTimeline(production: Production): ScheduledAudio[] {
  const fps = production.settings.fps;

  const timeline: ScheduledAudio[] = [];

  let sceneStartFrame = 0;

  for (const scene of production.scenes) {
    for (const element of scene.audio) {
      // Interaction-only clips (Interactive Timeline sounds) are played on demand, never by the timeline.
      if (!element.enabled || element.properties?.interactionOnly === true) continue;

      const startFrame = sceneStartFrame + element.startFrame;

      const endFrame = startFrame + element.durationInFrames;

      timeline.push({
        id: element.id,
        sceneId: scene.id,
        element,

        startFrame,
        endFrame,

        startTime: startFrame / fps,
        endTime: endFrame / fps,

        duration: element.durationInFrames / fps,
      });
    }

    sceneStartFrame += scene.durationInFrames;
  }

  return timeline.sort((a, b) => a.startFrame - b.startFrame);
}

export function getActiveAudio(
  timeline: ScheduledAudio[],
  time: number,
): ScheduledAudio[] {
  return timeline.filter(
    (entry) => time >= entry.startTime && time < entry.endTime,
  );
}

export function getUpcomingAudio(
  timeline: ScheduledAudio[],
  fromTime: number,
  toTime: number,
): ScheduledAudio[] {
  return timeline.filter(
    (entry) => entry.endTime > fromTime && entry.startTime < toTime,
  );
}
