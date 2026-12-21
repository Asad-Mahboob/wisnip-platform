// Compare the optimized Web Audio graph with all voices connected at time zero.
// Run from the project root with node scripts/bench/journey-audio.mjs.
import assert from "node:assert/strict";
import { build } from "esbuild";
import { chromium } from "playwright-core";

const bundle = await build({
  stdin: {
    contents:
      'export {renderComposition} from "./app/runtime/audio/composition"; export {scheduleTone} from "./app/runtime/audio/synthesis";',
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: "iife",
  globalName: "music",
  write: false,
});
const browser = await chromium.launch({
  executablePath:
    process.env.WISNIP_FLOW_CHROMIUM ||
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
});
try {
  const page = await browser.newPage();
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const results = await page.evaluate(async () => {
    const duration = 12;
    const results = [];
    for (const sampleRate of [44100, 48000]) {
      const clips = [];
      for (const [name, count] of [
        ["sparse", 8],
        ["chords", 96],
        ["dense", 240],
        ["offset", 72],
      ]) {
        const notes = Array.from({ length: count }, (_, i) => ({
          waveform: ["sine", "square", "sawtooth", "triangle"][i % 4],
          frequency: 110 * 2 ** ((i % 20) / 12),
          startTime:
            name === "chords"
              ? Math.floor(i / 8)
              : name === "offset"
                ? 4.013 + i / 10
                : (i * duration) / count,
          pan: (i % 9) / 4 - 1,
          volume: 0.02,
          duration: name === "dense" ? 0.13 : 1.7,
          envelope: { attack: 0.012, decay: 0.14, sustain: 0.5, release: 0.7 },
        })).reverse();
        const context = new OfflineAudioContext(
          2,
          duration * sampleRate,
          sampleRate,
        );
        const master = context.createGain();
        master.gain.value = 0.8;
        master.connect(context.destination);
        const pans = new Map();
        for (const n of notes)
          music.scheduleTone(context, master, n.startTime, n, pans);
        const original = await context.startRendering();
        const revised = await music.renderComposition({
          duration,
          notes,
          sampleRate,
        });
        clips.push([original, revised]);
        compare(name, original, revised);
      }
      // Schedule adjoining scenes and start halfway into both the first
      // and the second scene, with the same buffer offsets as a seek.
      for (const start of [0, 11.83, 16.375]) {
        const pair = [];
        for (const variant of [0, 1]) {
          const ctx = new OfflineAudioContext(
            2,
            Math.ceil((24 - start) * sampleRate),
            sampleRate,
          );
          for (const scene of [0, 1]) {
            if ((scene + 1) * duration <= start) continue;
            const voice = ctx.createBufferSource();
            voice.buffer = clips[scene + 1][variant];
            voice.connect(ctx.destination);
            voice.start(
              Math.max(0, scene * duration - start),
              Math.max(0, start - scene * duration),
            );
          }
          pair.push(await ctx.startRendering());
        }
        compare("transition@" + start, ...pair);
      }
      function compare(name, a, b) {
        let max = 0,
          sum = 0,
          peak = 0;
        if (a.length !== b.length) throw Error("length mismatch");
        for (const ch of [0, 1]) {
          const x = a.getChannelData(ch),
            y = b.getChannelData(ch);
          for (let i = 0; i < x.length; i++) {
            const error = Math.abs(x[i] - y[i]);
            max = Math.max(max, error);
            sum += error ** 2;
            peak = Math.max(peak, Math.abs(x[i]));
          }
        }
        results.push({
          name,
          sampleRate,
          max,
          rms: Math.sqrt(sum / (2 * a.length)),
          peak,
        });
      }
    }
    return results;
  });
  console.log(JSON.stringify(results, null, 2));
  for (const r of results)
    assert(r.max < 1e-6 && r.peak > 0, JSON.stringify(r));
} finally {
  await browser.close();
}
