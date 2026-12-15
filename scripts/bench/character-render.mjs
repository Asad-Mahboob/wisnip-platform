// node scripts/bench/character-render.mjs [out.json]
// Renders the character runtime in headless Chrome, unthrottled and with 4x CPU throttling (CDP).
// WebGL runs on SwiftShader (a CPU rasteriser), so render times are far slower than a real GPU:
// they are a worst case, not a device measurement. Each case runs in a fresh page, so the first
// frame includes shader compilation.
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { resolve } from "node:path";

const out = process.argv[2];
const root = resolve(import.meta.dirname, "../..");
const document = JSON.parse(readFileSync(resolve(root, "content/characters/mirei-hoshikawa.resource.json"), "utf8")).source.data;
const bundle = await build({ entryPoints: [resolve(import.meta.dirname, "character-render-entry.ts")], bundle: true, write: false, format: "iife", target: "es2022", minify: true });
const html = `<!doctype html><html><body style="margin:0"><script>${bundle.outputFiles[0].text.replace(/<\/script/g, "<\\/script")}</script></body></html>`;
const server = createServer((req, res) => { res.writeHead(200, { "Content-Type": "text/html" }); res.end(html); });
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await chromium.launch({ executablePath: process.env.WISNIP_FLOW_CHROMIUM ?? "C:/Program Files/Google/Chrome/Application/chrome.exe",
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });

const cases = [
  { name: "1x high 960x540", instances: 1, quality: "high", width: 960, height: 540 },
  { name: "1x medium 960x540", instances: 1, quality: "medium", width: 960, height: 540 },
  { name: "1x low 640x360", instances: 1, quality: "low", width: 640, height: 360 },
  { name: "4x medium 960x540", instances: 4, quality: "medium", width: 960, height: 540 },
];
const results = [];
for (const throttle of [1, 4]) {
  for (const test of cases) {
    const page = await browser.newPage(throttle === 4 ? { isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } } : {});
    page.on("pageerror", (e) => console.log("[pageerror]", e.message));
    const cdp = await page.context().newCDPSession(page);
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.waitForFunction(() => window.benchReady);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: throttle });
    const result = await page.evaluate((options) => window.runBench(options), { ...test, document, frames: 90 });
    const replay = await page.evaluate((options) => window.runBench(options), { ...test, document, frames: 5 });
    result.replayMemory = replay.memory.after;
    result.heap = (await cdp.send("Runtime.getHeapUsage")).usedSize;
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    const row = { throttle: `${throttle}x`, case: test.name, ...result };
    results.push(row);
    console.log(`${row.throttle} ${row.case}: create ${row.createMs} ms, first frame ${row.firstFrameMs} ms, update ${row.update.median}/${row.update.p95} ms, render ${row.render.median}/${row.render.p95} ms, ${row.fps} fps, ${row.triangles} tris, ${row.calls} calls, dispose ${row.disposeMs} ms, memory ${JSON.stringify(row.memory)}`);
    await page.close();
  }
}
if (out) writeFileSync(out, JSON.stringify(results, null, 2));
await browser.close();
server.close();
