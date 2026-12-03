import { createHash } from "node:crypto";
import { createResource } from "../app/resources";
import { encodePreparedNarration } from "../app/runtime/audio/narration/encode.server";
import { narrationKey, narrationSettings } from "../app/runtime/audio/narration/prepared";
import { encodeWav } from "../app/runtime/audio/narration/wav";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { createAudio, createProduction, createScene } from "../app/production";
import { renderMp4 } from "../app/export/render.server";
import { planVideoExport, type ExportOptions } from "../app/export/settings";

const options: ExportOptions = {
  start: 3, end: 15, fps: 30, resolution: "original", crf: 20, audio: true, subtitles: "en",
};

it("maps exclusive export ranges to constant-rate output without sampling outside the range", () => {
  const production = createProduction();
  production.settings = { width: 720, height: 1280, fps: 24, mode: "timeline" };
  const plan = planVideoExport(production, { ...options, resolution: "1080" });
  expect(plan).toMatchObject({ width: 1080, height: 1920, frames: 15, duration: 0.5 });
  expect(plan.sourceFrame(0)).toBe(3);
  expect(plan.sourceFrame(14)).toBe(14);
  expect(() => plan.sourceFrame(15)).toThrow(RangeError);
});

const configured = !!(process.env.WISNIP_EXPORT_CHROMIUM && process.env.WISNIP_EXPORT_FFMPEG && process.env.WISNIP_EXPORT_FFPROBE);
it.runIf(configured)("captures authored frames in Chromium and writes synchronized H.264/AAC to MP4", async () => {
  const production = createProduction("Export smoke test", { width: 320, height: 180, fps: 30, mode: "timeline" });
  const first = createScene("React and SVG", 9);
  const second = createScene("Canvas and Three", 9);
  first.code = { language: "jsx", source: `
    import React from 'react';
    export default ({frame}) => <svg width="320" height="180">
      <rect width="320" height="180" fill="blue"/><circle cx={40 + frame * 20} cy="60" r="20" fill="yellow"/>
    </svg>;` };
  second.code = { language: "jsx", source: `
    import React,{useLayoutEffect,useRef} from "react";
    import * as THREE from "three";
    export default function Scene({frame}) {
      const canvas=useRef(null);
      const mesh=useRef(null);
      useLayoutEffect(() => {
        const renderer=new THREE.WebGLRenderer({canvas:mesh.current});
        renderer.setSize(160,180);
        const scene=new THREE.Scene();
        scene.background=new THREE.Color("#842929");
        const camera=new THREE.PerspectiveCamera(42,160/180,.1,10);
        camera.position.z=3;
        const box=new THREE.BoxGeometry();
        const material=new THREE.MeshBasicMaterial({color:"#f0c144"});
        const object=new THREE.Mesh(box,material);
        scene.add(object); object.rotation.y=frame/10;
        renderer.render(scene,camera);
        const context=canvas.current.getContext("2d");
        context.fillStyle="#12ab52";context.fillRect(0,0,160,180);
        return ()=>{box.dispose();material.dispose();renderer.dispose();};
      },[frame]);
      return <div style={{display:"flex"}}><canvas width="160" height="180" ref={canvas}/><canvas ref={mesh}/></div>;
    }` };
  first.subtitles = [{ id: "en", language: "en", label: "English", style: { color: "#FFFFFF" },
    cues: [{ id: "cue", text: "Frame-driven export", startFrame: 0, durationInFrames: 9 }] }];
  first.audio = [createAudio({ type: "code", code: { language: "javascript", source: '{"notes":[{"startTime":0.2,"duration":0.08,"frequency":440,"volume":0.4}]}' } },
    "Mix", "effect", 9)];
  // A pinned Opus fixture follows the procedural tone in the second scene.
  // Export must decode the stored bytes because the export worker has no TTS renderer.
  const speech = createAudio({
    type: "narration", text: "Prepared speech", voice: "af_heart", language: "en",
    preparedResourceRefId: "speech",
  }, "Prepared speech", "narration", 5);
  speech.startFrame = 1;
  if (speech.source.type === "narration") speech.source.preparedKey = await narrationKey(narrationSettings(speech));
  const samples = Float32Array.from({ length: 2400 }, (_, i) => 0.35 * Math.sin(i * 2 * Math.PI * 660 / 24000));
  const { compressed } = await encodePreparedNarration(Buffer.from(encodeWav(samples, 24000)), process.env.WISNIP_EXPORT_FFMPEG!);
  const asset = createResource("Prepared speech", "audio", {
    type: "asset", bucket: "fixture", path: "speech.ogg", mimeType: "audio/ogg",
    byteSize: compressed.length, checksum: createHash("sha256").update(compressed).digest("hex"),
  });
  production.resources = [{ id: "speech", resourceId: asset.id, revisionId: asset.revisionId, parameters: {} }];
  second.audio = [speech];
  production.scenes = [first, second];
  const started = performance.now();
  const artefact = await renderMp4(production, options, [asset], {
    [asset.revisionId]: "data:audio/ogg;base64," + compressed.toString("base64"),
  }, new AbortController().signal, () => {});
  try {
    const probe = await promisify(execFile)(process.env.WISNIP_EXPORT_FFPROBE!,
      ["-v", "error", "-show_format", "-show_streams", "-of", "json", artefact.path]);
    const details = JSON.parse(probe.stdout);
    expect(details.format.format_name).toContain("mp4");
    expect(Number(details.format.duration)).toBeCloseTo(0.4, 2);
    expect(details.streams).toEqual(expect.arrayContaining([
      expect.objectContaining({ codec_name: "h264", width: 320, height: 180, r_frame_rate: "30/1", nb_frames: "12", duration: "0.400000" }),
      expect.objectContaining({ codec_name: "aac", sample_rate: "48000", duration: "0.400000" }),
    ]));
    const decode = promisify(execFile);
    const rgb = await decode(process.env.WISNIP_EXPORT_FFMPEG!, [
      "-v", "error", "-i", artefact.path, "-vf", "scale=2:1:flags=area", "-an", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1",
    ], { encoding: "buffer" });
    expect(rgb.stdout.length).toBe(12 * 6);
    expect(rgb.stdout[2]).toBeGreaterThan(100);
    expect(rgb.stdout[6 * 9 + 1]).toBeGreaterThan(80);
    const pcm = await decode(process.env.WISNIP_EXPORT_FFMPEG!, [
      "-v", "error", "-i", artefact.path, "-vn", "-ac", "1", "-f", "f32le", "pipe:1",
    ], { encoding: "buffer" });
    const maximum = (start: number, end: number) => {
      let value = 0;
      for (let sample = Math.round(start * 48_000); sample < Math.round(end * 48_000); sample++)
        value = Math.max(value, Math.abs(pcm.stdout.readFloatLE(sample * 4)));
      return value;
    };
    expect(maximum(0, 0.07)).toBeLessThan(0.01);
    expect(maximum(0.12, 0.17)).toBeGreaterThan(0.05);
    expect(maximum(0.27, 0.31)).toBeGreaterThan(0.05);
    expect(maximum(0.37, 0.39)).toBeLessThan(0.015);
    const elapsed = (performance.now() - started) / 1000;
    process.stdout.write(`MP4 smoke test: 12 frames encoded in ${elapsed.toFixed(2)}s (0.40s output)\n`);
  } finally {
    await artefact.dispose();
  }
}, 120_000);

it.runIf(configured)("cancels a running export between rendered frames and releases its resources", async () => {
  const production = createProduction("Cancel export", { width: 64, height: 64, fps: 30, mode: "timeline" });
  production.scenes[0].code = { language: "jsx", source: "export default () => null;" };
  const controller = new AbortController();
  await expect(renderMp4(production, { ...options, audio: false, subtitles: null }, [], {},
    controller.signal, (progress) => {
      if (progress.rendered === 1) controller.abort();
    })).rejects.toThrow(/abort/i);
}, 60_000);
