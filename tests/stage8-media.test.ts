import { encodePreparedNarration } from "../app/runtime/audio/narration/encode.server";
import { describe, it, expect } from "vitest";
import { createAudio, createProduction } from "../app/production";
import { sceneFingerprint } from "../app/production/prerender";
import { inspectBinaryAsset } from "../app/resources/binary-validation";
import { narrationKey, narrationSettings } from "../app/runtime/audio/narration/prepared";
import { checkNarrationDuration } from "../app/studio/stored-narration";
import { encodeWav } from "../app/runtime/audio/narration/wav";
import { createSkinnedModelFixture } from "../app/runtime/visual/model-fixture";

describe("Stage 8 media", () => {
  it("validates uploaded binary signatures, sizes and MIME claims", () => {
    const wav = new Uint8Array(encodeWav(new Float32Array(32), 24_000));
    expect(inspectBinaryAsset("speech.wav", "audio/wav", wav).format).toBe("wav");
    expect(() => inspectBinaryAsset("speech.wav", "image/png", wav)).toThrow(/MIME/);
    expect(() => inspectBinaryAsset("speech.glb", "model/gltf-binary", wav)).toThrow(/contents/);
    const glb = new Uint8Array(createSkinnedModelFixture());
    expect(inspectBinaryAsset("actor.glb", "application/octet-stream", glb).category).toBe("model");
    expect(() => inspectBinaryAsset("../scene.glb", "", glb.subarray(0, 21))).toThrow();
  });

  it("keys narration by speech settings and reports duration conflicts", async () => {
    const clip = createAudio({ type: "narration", text: "Gravity", voice: "af_heart", language: "en" }, "Speech", "narration", 60);
    const first = await narrationKey(narrationSettings(clip));
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    clip.volume = 0.3;
    expect(await narrationKey(narrationSettings(clip))).toBe(first);
    clip.properties.speed = 1.25;
    expect(await narrationKey(narrationSettings(clip))).not.toBe(first);
    expect(() => checkNarrationDuration(clip, 30, 3)).toThrow(/90 frames/);
    clip.offsetInSeconds = 1;
    expect(() => checkNarrationDuration(clip, 30, 3)).not.toThrow();
  });

  it("detects stale scene state and revisions without including the video association", async () => {
    const production = createProduction();
    const scene = production.scenes[0];
    production.resources.push({ id: "tree", resourceId: "tree", revisionId: "v1", parameters: {} });
    const first = await sceneFingerprint(production, scene);
    scene.prerender = { mode: "video", resourceId: "video", revisionId: "v1", fingerprint: first };
    expect(await sceneFingerprint(production, scene)).toBe(first);
    production.resources[0].revisionId = "v2";
    expect(await sceneFingerprint(production, scene)).not.toBe(first);
    production.resources[0].revisionId = "v1";
    scene.durationInFrames += 1;
    expect(await sceneFingerprint(production, scene)).not.toBe(first);
  });
});

it.runIf(!!process.env.WISNIP_EXPORT_FFMPEG)("encodes validated PCM as compressed Ogg Opus", async () => {
  const samples = Float32Array.from({ length: 24_000 }, (_, index) => Math.sin(index * 2 * Math.PI * 440 / 24_000) * 0.25);
  const wav = Buffer.from(encodeWav(samples, 24_000));
  const result = await encodePreparedNarration(wav, process.env.WISNIP_EXPORT_FFMPEG!);
  expect(result.duration).toBe(1);
  expect(inspectBinaryAsset("speech.ogg", "audio/ogg", result.compressed).format).toBe("ogg");
  expect(result.compressed.includes("OpusHead")).toBe(true);
  expect(result.compressed.length).toBeLessThan(wav.length / 2);
  await expect(encodePreparedNarration(wav.subarray(0, 36), process.env.WISNIP_EXPORT_FFMPEG!)).rejects.toThrow(/PCM/);
  // This test launches an external FFmpeg process twice. It takes ~0.1 s warm
  // and ~1 s on a cold launch, but more than the 5 s default under full-suite
  // CPU contention on Windows. The encoder itself allows 45 s per process.
}, 30_000);
