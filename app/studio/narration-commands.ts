import type { Production } from "../production";
import { createAudio } from "../production";
import type { AudioElement, ProductionScene } from "../production";
import type { Resource } from "../resources";

export function narrationSourceIdentity(element: AudioElement): string | undefined {
  if (element.source.type !== "narration") return;
  const { text, voice, language } = element.source;
  return JSON.stringify([typeof text === "string" ? text.trim() : text, voice, language,
    typeof element.properties?.speed === "number" ? element.properties.speed : 1]);
}

export function narrationFromSubtitles(scene: ProductionScene): AudioElement | null {
  const cues = scene.subtitles.find((track) => track.language === "en" && track.cues.some((cue) => cue.text.trim()))?.cues ?? [];
  const text = [...cues].sort((a, b) => a.startFrame - b.startFrame)
    .map((cue) => cue.text.trim()).filter(Boolean).join(" ");
  return text ? createAudio({ type: "narration", text, language: "en", voice: "am_onyx" },
    "Narration", "narration", scene.durationInFrames) : null;
}

export function attachPreparedNarration(production: Production, sceneId: string, clipId: string, resource: Resource, key: string) {
  const clip = production.scenes.find((scene) => scene.id === sceneId)?.audio.find((item) => item.id === clipId);
  if (!clip || clip.source.type !== "narration") throw new Error("The narration clip no longer exists.");
  let reference = production.resources.find((item) => item.resourceId === resource.id && item.revisionId === resource.revisionId);
  if (!reference) {
    reference = { id: crypto.randomUUID(), resourceId: resource.id, revisionId: resource.revisionId, parameters: {} };
    production.resources.push(reference);
  }
  clip.source = { ...clip.source, preparedResourceRefId: reference.id, preparedKey: key };
}
