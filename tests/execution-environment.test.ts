// Real execution of the AI execution environment (headless Chromium, the sandbox, the interaction bridge
// and the offline audio mixer). Runs when WISNIP_EXPORT_CHROMIUM (and FFmpeg for audio) are configured.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { expect, it } from "vitest";
import { executeProductionScript, renderAudioPcm, type ExecutionStep } from "../app/export/render.server";
import { audioReport } from "../app/export/audio-metrics";
import { createAudio, createProduction, createScene, validateProduction } from "../app/production";
import { createResource } from "../app/resources";
import { encodePreparedNarration } from "../app/runtime/audio/narration/encode.server";
import { encodeWav } from "../app/runtime/audio/narration/wav";
// @ts-expect-error plain ESM fixture shared with the browser verification script
import { gravityProduction } from "../scripts/verify/interactive-fixture.mjs";

if (!process.env.WISNIP_EXPORT_CHROMIUM && existsSync(".env")) process.loadEnvFile(".env");
const configured = !!process.env.WISNIP_EXPORT_CHROMIUM && existsSync("public/runtime/export-renderer.js");
const audioConfigured = configured && !!process.env.WISNIP_EXPORT_FFMPEG;

it.skipIf(!configured)("executes an Interactive Timeline: region write, blocking, refused and accepted completion, branch, redirect", async () => {
  const production = gravityProduction({ createProduction, createScene });
  expect(validateProduction(production).success).toBe(true);
  const steps: ExecutionStep[] = [
    { op: "fill", selector: "[data-testid=g-slider]", value: "20" },
    { op: "expect", state: { g: 20 }, blocked: false },
    { op: "advance", seconds: 10 },
    { op: "expect", blocked: true, checkpoint: "drop", frameAtLeast: 195, frameAtMost: 195 },
    { op: "complete" },
    { op: "click", selector: "[data-testid=drop]" },
    { op: "expect", state: { dropped: true } },
    { op: "capture", label: "after drop" },
    { op: "complete" },
    { op: "advance", seconds: 4 }, // the experiment scene ends 3.5 s after its checkpoint
    { op: "expect", sceneId: "heavy", state: { regime: "heavy" }, text: { selector: "[data-testid=branch]", contains: "HEAVY" } },
    { op: "seek", frame: 400 },
    { op: "expect", sceneId: "ending", text: { selector: "[data-testid=ending]", contains: "heavy" } },
  ];
  const result = await executeProductionScript(production, { width: 960, height: 540 }, [], {}, AbortSignal.timeout(120_000), steps);
  const byIndex = (i: number) => result.log.find((entry) => entry.index === i)!;
  if (process.env.DEBUG_EXECUTION) console.log(JSON.stringify(result.log, null, 1));
  expect(result.errors).toEqual([]);
  expect(byIndex(1)).toMatchObject({ ok: true });
  expect(byIndex(3)).toMatchObject({ ok: true, blocked: true, checkpoint: "drop", frame: 195 });
  expect(byIndex(4)).toMatchObject({ ok: false, error: expect.stringMatching(/Drop the ball first/) });
  expect(byIndex(6)).toMatchObject({ ok: true });
  expect(byIndex(8)).toMatchObject({ ok: true, blocked: false });
  expect(byIndex(10)).toMatchObject({ ok: true, sceneId: "heavy" });
  expect(byIndex(12)).toMatchObject({ ok: true, sceneId: "ending" });
  expect(result.captures).toHaveLength(1);
  expect(result.captures[0].stats.verdict).toBe("ok");
}, 180_000);

it.skipIf(!configured)("observes plain timelines too: seek, advance and capture report real positions (observed live: all failed)", async () => {
  const production = createProduction("Plain", { width: 320, height: 180, fps: 30, mode: "timeline" });
  production.scenes = [Object.assign(createScene("One", 60), { id: "one" }), Object.assign(createScene("Two", 60), { id: "two" })];
  const result = await executeProductionScript(production, { width: 320, height: 180 }, [], {}, AbortSignal.timeout(120_000),
    [{ op: "seek", frame: 30 }, { op: "advance", seconds: 2 }, { op: "capture", label: "two" }, { op: "expect", sceneId: "two", frameAtLeast: 90 }, { op: "set", values: { x: 1 } }]);
  expect(result.log.slice(0, 4).map((e) => e.ok)).toEqual([true, true, true, true]);
  expect(result.log[0]).toMatchObject({ frame: 30, sceneId: "one" });
  expect(result.log[1]).toMatchObject({ frame: 90, sceneId: "two" });
  expect(result.captures[0].frame).toBe(90);
  expect(result.log[4]).toMatchObject({ ok: false, error: expect.stringMatching(/set_interaction/) });
}, 120_000);

it.skipIf(!audioConfigured)("renders and measures timeline audio: narration span, subtitle offset", async () => {
  const fps = 30;
  const production = createProduction("Audio", { width: 320, height: 180, fps, mode: "timeline" });
  production.scenes = [createScene("One", 4 * fps)];
  const tone = Float32Array.from({ length: 24000 * 1.5 }, (_, i) => 0.3 * Math.sin(i * 330 * 2 * Math.PI / 24000));
  const { compressed } = await encodePreparedNarration(Buffer.from(encodeWav(tone, 24000)), process.env.WISNIP_EXPORT_FFMPEG!);
  const resource = createResource("Narration", "audio", { type: "asset", bucket: "wisnip-stage8-media", path: "n.ogg", byteSize: compressed.length,
    mimeType: "audio/ogg", checksum: createHash("sha256").update(compressed).digest("hex") });
  production.resources = [{ id: "speech", resourceId: resource.id, revisionId: resource.revisionId, parameters: {} }];
  const clip = createAudio({ type: "narration", text: "Hello", language: "en", voice: "af_heart", preparedResourceRefId: "speech" }, "Narration", "narration", 2 * fps);
  clip.startFrame = fps; // speech starts at 1 s
  clip.id = "n1";
  production.scenes[0].audio = [clip];
  production.scenes[0].subtitles = [{ id: "en", language: "en", label: "English", style: {}, cues: [{ id: "c", startFrame: 2 * fps, durationInFrames: fps, text: "Hello" }] }];
  const pcm = await renderAudioPcm(production, 0, 4, [resource], { [resource.revisionId]: "data:audio/ogg;base64," + compressed.toString("base64") }, AbortSignal.timeout(120_000));
  expect(pcm.length).toBe(4 * 48_000 * 2);
  const report = audioReport(production, 0, pcm);
  expect(report.narration[0].speech!.start).toBeGreaterThanOrEqual(0.95);
  expect(report.narration[0].speech!.start).toBeLessThanOrEqual(1.15);
  expect(report.narration[0].speech!.end).toBeGreaterThan(2.3);
  expect(report.findings.join(" ")).toMatch(/Subtitles for n1 start late by 1/);
}, 180_000);

// Server narration synthesis (Kokoro on onnxruntime-node) + Opus encoding with the measured duration.
// Opt-in (WISNIP_TEST_KOKORO=1): the first run downloads the open model (~90 MB) from Hugging Face.
it.skipIf(!process.env.WISNIP_TEST_KOKORO || !process.env.WISNIP_EXPORT_FFMPEG)("synthesizes narration on the server and measures its encoded duration", async () => {
  const { synthesizeNarration } = await import("../app/runtime/audio/narration/kokoro.server");
  const voice = await synthesizeNarration({ text: "Every object falls with the same acceleration.", voice: "af_heart", language: "en", speed: 1 }, AbortSignal.timeout(300_000));
  expect(voice.sampleRate).toBe(24_000);
  expect(voice.seconds).toBeGreaterThan(1.5);
  expect(voice.seconds).toBeLessThan(6);
  const { compressed, duration } = await encodePreparedNarration(voice.wav, process.env.WISNIP_EXPORT_FFMPEG!);
  expect(compressed.length).toBeGreaterThan(2000);
  expect(Math.abs(duration - voice.seconds)).toBeLessThan(0.1);
}, 400_000);
