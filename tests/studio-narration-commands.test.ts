import { expect, it } from "vitest";
import { createProduction } from "../app/production";
import { createResource } from "../app/resources";
import { attachPreparedNarration, narrationFromSubtitles } from "../app/studio/narration-commands";

it("creates a narration clip from English cues in timeline order and pins the stored revision", () => {
  const production = createProduction();
  const scene = production.scenes[0];
  expect(narrationFromSubtitles(scene)).toBeNull();
  scene.subtitles = [
    { id: "hi", label: "Hinglish", language: "hiLatn", style: {}, cues: [
      { id: "hi-a", text: "Taare", startFrame: 0, durationInFrames: 30 },
    ] },
    { id: "en", label: "English", language: "en", style: {}, cues: [
      { id: "en-b", text: "Fusion begins.", startFrame: 60, durationInFrames: 30 },
      { id: "en-a", text: "A star forms.", startFrame: 0, durationInFrames: 30 },
    ] },
  ];
  const clip = narrationFromSubtitles(scene)!;
  expect(clip.source).toMatchObject({ type: "narration", text: "A star forms. Fusion begins." });
  expect(clip.durationInFrames).toBe(scene.durationInFrames);
  scene.audio.push(clip);
  const asset = createResource("Narration", "audio", {
    type: "asset", bucket: "private", path: "speech.ogg", mimeType: "audio/ogg", byteSize: 4, checksum: null,
  });
  const key = "a".repeat(64);
  attachPreparedNarration(production, scene.id, clip.id, asset, key);
  attachPreparedNarration(production, scene.id, clip.id, asset, key);
  expect(production.resources).toEqual([
    expect.objectContaining({ resourceId: asset.id, revisionId: asset.revisionId }),
  ]);
  expect(clip.source).toMatchObject({ preparedResourceRefId: production.resources[0].id, preparedKey: key });
});
