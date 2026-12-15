// CPU cost of character evaluation (pose sampling, secondary motion, IK, face), without rendering.
//   npx esbuild scripts/bench/character-sampling.ts --bundle --platform=node --outfile=node_modules/.cache/character-sampling.cjs && node node_modules/.cache/character-sampling.cjs
import { readFileSync } from "node:fs";
import { samplePerformance } from "../../app/character/performance";
import { createCharacter } from "../../app/runtime/character/instance";

const document = JSON.parse(readFileSync("content/characters/mirei-hoshikawa.resource.json", "utf8")).source.data;
const demo = JSON.parse(readFileSync("content/characters/demos/mirei-hello-sunset.production.json", "utf8"));
const greeting = JSON.parse(readFileSync("content/characters/bright-greeting.animation.resource.json", "utf8")).source.data.clip;
const clips = { "bright-greeting": greeting };
const performance0 = demo.scenes[1].visuals[0].properties.performance;
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const p95 = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length * 0.95)];

function measure(label: string, run: (frame: number) => void, frames = 600) {
  for (let i = 0; i < 60; i++) run(i);
  const times: number[] = [];
  for (let i = 0; i < frames; i++) { const start = performance.now(); run(i); times.push(performance.now() - start); }
  console.log(JSON.stringify({ label, medianMs: +median(times).toFixed(3), p95Ms: +p95(times).toFixed(3) }));
}

const build: number[] = [];
for (const quality of ["high", "medium", "low"] as const) {
  const start = performance.now();
  const instance = createCharacter(document, { quality, clips, seed: 1 });
  build.push(performance.now() - start);
  console.log(JSON.stringify({ label: "create " + quality, ms: +(performance.now() - start).toFixed(1), triangles: instance.diagnostics().triangles }));
  instance.dispose();
}
measure("samplePerformance (pure)", (frame) => { samplePerformance(performance0, frame / 30, { clips, expressions: document.expressions }); });
const a = createCharacter(document, { quality: "high", clips }).setPerformance(performance0);
measure("update: performance + windowed secondary (sequential frames)", (frame) => { a.update(frame / 30); });
measure("update: performance + windowed secondary (random seeks)", (frame) => { a.update(((frame * 7919) % 210) / 30); });
const b = createCharacter(document, { quality: "high", clips });
measure("update: imperative clips + stateful secondary", (frame) => { b.sampleAnimation("idle", frame / 30).sampleAnimation("wave", frame / 30, { mask: "upper", weight: 0.6 }).update(frame / 30); });
const cast = Array.from({ length: 4 }, (_, i) => createCharacter(document, { quality: "medium", clips, seed: i }).setPerformance(performance0));
measure("update: 4 instances (medium LOD, shared geometry)", (frame) => { for (const c of cast) c.update(frame / 30); }, 300);
