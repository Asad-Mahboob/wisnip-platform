import { createAudio, createVisual, type JsonObject, type ProductionScene } from "../production";
import { resolveResourceParameters } from "../resources/parameters";
import { addAudio, addVisual, type StudioCommand } from "./commands";
import type { LibraryRevision } from "./resource-library";

export function insertLibraryResource(
  scene: ProductionScene,
  revision: LibraryRevision,
  placement: "reference" | "visual" | "audio",
) {
  const reference = {
    id: crypto.randomUUID(),
    resourceId: revision.id,
    revisionId: revision.revisionId,
    parameters: {},
  };
  const visual = placement === "visual" ? {
    ...createVisual(revision.name, scene.durationInFrames),
    resourceRefId: reference.id,
    // A character data resource renders through its stage: start with an idle full-body shot that
    // authors (or the assistant) then direct through performance, camera and lighting properties.
    ...(revision.kind === "character" && revision.sourceType === "data" ? { properties: {
      performance: { base: "idle", gaze: [{ time: 0, target: "camera" }] },
      camera: [{ time: 0, shot: "full" }],
      lighting: "studio",
    } } : {}),
  } : null;
  const audio = placement === "audio" ? createAudio(
    { type: "resource", resourceRefId: reference.id },
    revision.name, "effect", scene.durationInFrames,
  ) : null;
  const command: StudioCommand = (production) => {
    production.resources.push(reference);
    if (visual) addVisual(scene.id, visual)(production);
    if (audio) addAudio(scene.id, audio)(production);
  };
  return { command, visual, audio };
}

export const updateLibraryReference = (
  id: string, revision: LibraryRevision, parameters: JsonObject,
): StudioCommand => (production) => {
  const reference = production.resources.find((item) => item.id === id);
  if (!reference || reference.resourceId !== revision.id)
    throw new Error("Choose a revision of the same resource.");
  resolveResourceParameters(revision, parameters);
  reference.revisionId = revision.revisionId;
  reference.parameters = structuredClone(parameters);
};

export const removeLibraryReference = (id: string): StudioCommand => (production) => {
  const alias = "@wisnip/resource/" + id;
  const usesReference = (source: string | undefined) => source !== undefined && (
    source.includes(alias) || [`"${id}"`, `'${id}'`, "`" + id + "`"].some((literal) => source.includes(literal))
  );
  for (const scene of production.scenes) {
    if (usesReference(scene.code?.source))
      throw new Error(`Resource reference is used by scene "${scene.name}". Remove the usage first.`);
    const visuals = [...scene.visuals];
    while (visuals.length) {
      const visual = visuals.pop()!;
      if (visual.resourceRefId === id || usesReference(visual.code?.source))
        throw new Error(`Resource reference is used by "${visual.name}". Remove the usage first.`);
      visuals.push(...visual.children);
    }
    for (const audio of scene.audio) {
      const source = audio.source;
      if ((source.type === "resource" && source.resourceRefId === id) ||
          (source.type === "narration" && source.preparedResourceRefId === id))
        throw new Error(`Resource reference is used by "${audio.name}". Remove the usage first.`);
    }
  }
  production.resources = production.resources.filter((reference) => reference.id !== id);
};
