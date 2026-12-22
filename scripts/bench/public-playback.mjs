// Public playback benchmark: plays a production through the actual public
// Flow or Journey route (production server build, real player, sandbox and
// feed) against the local fixture catalogue, and records:
// - navigation and initialisation to first rendered and first advancing frame;
// - per-scene acknowledged FPS, entry windows (0.5/1/2/5 s), GPU time;
// - handover waits reported by the sandbox;
// - composited frames (CDP screencast) around every scene boundary, checked
//   for an exposed host surface, pure black or pure white;
// - host animation-frame intervals, long tasks, audio drift samples.
//
// Usage (after `npm run build`):
//   node scripts/bench/public-playback.mjs (--production <file.json> | --synthetic mixed) [--route flow|journey]
//     [--light] [--idle <ms>] [--port 4420] [--build-root <dir>] [--label name]
// The production file is a local export; it is served only to the local browser.
import "dotenv/config";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { catalogue, fixtureHelpers, narrate, narrationResource } from "./public-fixture.mjs";

const arg = (name, fallback) => { const i = process.argv.indexOf("--" + name); return i < 0 ? fallback : process.argv[i + 1]; };
const flag = name => process.argv.includes("--" + name);
const route = arg("route", "flow");
const label = arg("label", route);
const helpers = await fixtureHelpers();
const narration = await narrationResource(helpers);
const data = catalogue({ narration });

function svgProduction(title, seconds = 12) {
  const value = helpers.createProduction(title, { width: 640, height: 360, fps: 30, mode: "timeline" });
  value.scenes = [helpers.createScene("Scene", seconds * 30)];
  value.scenes[0].code = { language: "jsx", source: `export default ({frame}) => <svg width="640" height="360">
    <rect width="640" height="360" fill="#152745"/><circle cx={20 + frame % 560} cy="160" r="18" fill="#6deacc"/></svg>` };
  return narrate(helpers, value, 30, narration.identity);
}
const source = arg("production") ? JSON.parse(readFileSync(arg("production"), "utf8")) : await (async () => {
  // --synthetic mixed: the technology-mix production (6 scenes of 6 s).
  const { mixedScenes } = await import("./public-mixed-sources.mjs");
  return { title: "Mixed technologies", settings: { width: 640, height: 360, fps: 30, mode: "timeline" },
    scenes: mixedScenes.map(([name, code]) => Object.assign(helpers.createScene(name, 6 * 30), { code: { language: "jsx", source: code } })) };
})();
const subject = helpers.createProduction(source.title, source.settings);
Object.assign(subject, { scenes: source.scenes, properties: source.properties ?? {} });
narrate(helpers, subject, subject.settings.fps, narration.identity);
const subjectLink = data.production(subject);
const target = route === "journey"
  ? (() => { const journey = data.publish("journey", "Benchmark Journey", { banner: "", presentation: "movie", trailer: null, releaseAt: null });
      data.publish("journey-item", subject.title, { production: subjectLink, trailer: null, season: null, episode: null, movie: 1, releaseAt: null }, [subjectLink], journey.id);
      return journey; })()
  : data.publish("flow", "Benchmark subject", { summary: subjectLink, exploration: null }, [subjectLink]);
for (const title of ["Second Flow", "Third Flow"]) { const link = data.production(svgProduction(title)); data.publish("flow", title, { summary: link, exploration: null }, [link]); }

const fps = subject.settings.fps;
const boundaries = []; { let f = 0; for (const scene of subject.scenes.slice(0, -1)) { f += scene.durationInFrames; boundaries.push(f / fps); } }
const duration = subject.scenes.reduce((n, scene) => n + scene.durationInFrames, 0) / fps;
const server = await data.start({ port: Number(arg("port", 4420)), buildRoot: arg("build-root", undefined) });
const browser = await chromium.launch({ executablePath: process.env.WISNIP_EXPORT_CHROMIUM, ignoreDefaultArgs: ["--mute-audio"],
  args: ["--autoplay-policy=no-user-gesture-required"] });
try {
  const context = await browser.newContext({ viewport: { width: Number(arg("width", 1300)), height: Number(arg("height", 860)) },
    colorScheme: flag("light") ? "light" : "dark" });
  const page = await context.newPage();
  page.setDefaultTimeout(60000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(({ playerSelector }) => {
    if (window.top !== window) return;
    window.bench = { acks: [], presented: [], host: [], longTasks: [], audio: [] };
    const position = () => Number(document.querySelector(playerSelector + ' input[aria-label="Playback position"]')?.value);
    const frameOf = () => document.querySelector(playerSelector + " iframe")?.contentWindow;
    window.addEventListener("message", event => {
      if (event.origin !== "null" || event.source !== frameOf()) return;
      const t = performance.now();
      if (event.data?.type === "wisnip:rendered" && window.bench.acks.length < 30000)
        window.bench.acks.push({ t, gpu: event.data.gpuTimeMs, handover: !!event.data.handover, position: position() });
      if (event.data?.type === "wisnip:scene-presented") window.bench.presented.push({ t, position: position(), waitedMs: event.data.waitedMs, forced: event.data.forced });
    });
    new PerformanceObserver(list => { for (const entry of list.getEntries()) window.bench.longTasks.push(entry.duration); }).observe({ type: "longtask", buffered: true });
    let last = 0;
    const tick = now => { if (last && window.bench.host.length < 40000) window.bench.host.push(now - last); last = now; requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) { window.bench.audio.push({ t: performance.now(), offset: args[1] ?? 0 }); return start.apply(this, args); };
  }, { playerSelector: route === "journey" ? ".wp-player-journey" : `[data-flow-player="${target.id}"]` });
  const playerSelector = route === "journey" ? ".wp-player-journey" : `[data-flow-player="${target.id}"]`;

  // Composited-frame capture around boundaries.
  const analyser = await browser.newPage({ viewport: { width: 200, height: 200 } });
  await analyser.goto(server.origin + "/robots.txt");
  const cdp = await context.newCDPSession(page);
  const capture = { windows: [], current: null, queue: Promise.resolve() };
  let geometry = null;
  cdp.on("Page.screencastFrame", ({ data: image, metadata, sessionId }) => {
    void cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
    const window = capture.current;
    if (!window || !geometry) return;
    capture.queue = capture.queue.then(async () => {
      const stats = await analyser.evaluate(async ({ image, rect, host, deviceWidth }) => {
        const bitmap = await createImageBitmap(await (await fetch("data:image/png;base64," + image)).blob());
        const k = bitmap.width / deviceWidth;
        const sx = Math.round(rect.x * k) + 2, sy = Math.round(rect.y * k) + 2, sw = Math.max(1, Math.round(rect.w * k) - 4), sh = Math.max(1, Math.round(rect.h * k) - 4);
        const ctx = new OffscreenCanvas(sw, sh).getContext("2d");
        ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, sw, sh);
        const px = ctx.getImageData(0, 0, sw, sh).data; const n = px.length / 4;
        let black = 0, white = 0, surface = 0, luma = 0;
        for (let i = 0; i < px.length; i += 4) {
          const r = px[i], g = px[i + 1], b = px[i + 2];
          if (r + g + b <= 1) black++;
          if (r >= 254 && g >= 254 && b >= 254) white++;
          if (Math.abs(r - host[0]) <= 2 && Math.abs(g - host[1]) <= 2 && Math.abs(b - host[2]) <= 2) surface++;
          luma += .2126 * r + .7152 * g + .0722 * b;
        }
        return { black: black / n, white: white / n, surface: surface / n, luma: luma / n };
      }, { image, rect: geometry.rect, host: geometry.host, deviceWidth: metadata.deviceWidth });
      window.frames.push(stats);
    }).catch(() => {});
  });

  const navigationStarted = Date.now();
  const path = route === "journey" ? "/journeys/" + target.id : "/flow?entry=" + target.id;
  await page.goto(server.origin + path);
  const navStart = await page.evaluate(() => performance.timeOrigin);
  if (route === "journey") {
    await page.waitForFunction(() => typeof window.wisnipPlaybackDiagnostics === "function");
    await page.getByRole("button", { name: "Watch now", exact: true }).click();
  }
  try {
    await page.waitForFunction(() => window.bench.acks.some(ack => !ack.handover), null, { timeout: Number(arg("first-timeout", 120)) * 1000 });
  } catch (error) {
    if (arg("screenshot")) await page.screenshot({ path: arg("screenshot") });
    console.log(JSON.stringify({ failure: "no visible frame", body: (await page.locator("body").innerText()).slice(0, 600),
      acks: await page.evaluate(() => window.bench.acks.length), iframes: await page.locator("iframe").count(),
      diagnostics: (await page.evaluate(() => window.wisnipPlaybackDiagnostics?.() ?? [])).slice(-25) }));
    throw error;
  }
  geometry = await page.locator(playerSelector + " iframe").evaluate(el => {
    const r = el.getBoundingClientRect();
    let node = el.parentElement, color = "rgb(0, 0, 0)";
    while (node) { const c = getComputedStyle(node).backgroundColor; if (c && c !== "transparent" && !/rgba\(.*, 0\)$/.test(c)) { color = c; break; } node = node.parentElement; }
    return { rect: { x: r.x, y: r.y, w: r.width, h: r.height }, host: color.match(/\d+/g).slice(0, 3).map(Number), color };
  });
  if (route === "journey") {
    const play = page.locator(playerSelector + ' button[aria-label="Play"]');
    if (await play.count()) await play.click().catch(() => {});
  }
  const idle = Number(arg("idle", 0));
  if (idle) await page.waitForTimeout(idle);
  // Follow the playhead, capturing frames from 1.5 s before to 2.5 s after each boundary.
  const deadline = Date.now() + Number(arg("timeout", 420)) * 1000;
  let lastPosition = -1, stuckSince = Date.now();
  for (;;) {
    const position = await page.evaluate(selector => Number(document.querySelector(selector + ' input[aria-label="Playback position"]')?.value), playerSelector).catch(() => NaN);
    const near = boundaries.find(b => position >= b - 1.5 && position < b + 2.5);
    if (near !== undefined && capture.current?.boundary !== near) {
      if (!capture.current) await cdp.send("Page.startScreencast", { format: "png", maxWidth: 650, maxHeight: 430 });
      capture.current = { boundary: near, frames: [] };
      capture.windows.push(capture.current);
    } else if (near === undefined && capture.current) {
      capture.current = null;
      await cdp.send("Page.stopScreencast");
    }
    if (position !== lastPosition) { lastPosition = position; stuckSince = Date.now(); }
    if (position >= duration - 0.5) break;
    if (Date.now() > deadline || Date.now() - stuckSince > 120000) break;
    await new Promise(r => setTimeout(r, 100));
  }
  if (capture.current) await cdp.send("Page.stopScreencast").catch(() => {});
  capture.current = null;
  await capture.queue;

  const bench = await page.evaluate(() => window.bench);
  const everything = await page.evaluate(() => window.wisnipPlaybackDiagnostics?.() ?? []);
  const trace = route === "journey" ? everything : everything.filter(item => item.entry === target.id);
  const initializing = trace.find(item => item.event === "initializing")?.time;
  const visible = bench.acks.filter(ack => !ack.handover);
  const first = visible[0];
  const advancing = visible.find(ack => ack.position > first.position + 0.01);
  const pct = (values, p) => { const v = values.filter(Number.isFinite).sort((a, b) => a - b); return v.length ? +v[Math.min(v.length - 1, Math.floor(v.length * p))].toFixed(1) : null; };
  let begin = 0;
  const scenes = subject.scenes.map(scene => {
    const start = begin; begin += scene.durationInFrames / fps;
    const selected = visible.filter(ack => ack.position >= start && ack.position < begin);
    const before = bench.acks.filter(ack => ack.position < start).at(-1);
    const origin = before?.t ?? selected[0]?.t;
    const entry = Object.fromEntries([500, 1000, 2000, 5000].map(ms => [ms, origin === undefined ? null : +(selected.filter(a => a.t > origin && a.t <= origin + ms).length * 1000 / ms).toFixed(1)]));
    const intervals = selected.slice(1).map((ack, i) => ack.t - selected[i].t);
    const span = selected.length > 1 ? (selected.at(-1).t - selected[0].t) / 1000 : 0;
    return { name: scene.name, acks: selected.length, fps: span ? +((selected.length - 1) / span).toFixed(1) : null,
      entryGapMs: origin !== undefined && selected[0] ? Math.round(selected[0].t - origin) : null, entry,
      gpuP50: pct(selected.map(a => a.gpu), .5), gpuP95: pct(selected.map(a => a.gpu), .95), intervalP95: pct(intervals, .95), maxInterval: pct(intervals, 1) };
  });
  const continuity = capture.windows.map(w => ({ boundary: w.boundary, frames: w.frames.length,
    surfaceFrames: w.frames.filter(f => f.surface > .3).length, blackFrames: w.frames.filter(f => f.black > .3).length,
    whiteFrames: w.frames.filter(f => f.white > .3).length, maxSurface: +Math.max(0, ...w.frames.map(f => f.surface)).toFixed(3),
    lumaRange: w.frames.length ? [+Math.min(...w.frames.map(f => f.luma)).toFixed(1), +Math.max(...w.frames.map(f => f.luma)).toFixed(1)] : null }));
  const samples = trace.filter(item => item.event === "playback-sample");
  const gpu = await (await browser.newBrowserCDPSession()).send("SystemInfo.getInfo");
  console.log(JSON.stringify({
    label, route, production: subject.title, renderer: gpu.gpu.auxAttributes?.glRenderer, hostSurface: geometry.color,
    navigationToFirstFrameMs: Math.round(first.t), initToFirstFrameMs: initializing !== undefined ? Math.round(first.t - (initializing > 1e11 ? initializing - navStart : initializing)) : null,
    navigationToFirstAdvancingMs: advancing ? Math.round(advancing.t) : null,
    reachedSeconds: lastPosition, durationSeconds: duration, completed: lastPosition >= duration - 0.5,
    presented: bench.presented.map(p => ({ at: +p.position.toFixed(2), waitedMs: p.waitedMs, forced: p.forced })),
    continuity, scenes,
    host: { p50: pct(bench.host, .5), p95: pct(bench.host, .95), p99: pct(bench.host, .99), longTasks: bench.longTasks.length, longestTask: pct(bench.longTasks, 1) },
    audio: { starts: bench.audio.length, maxAbsDriftMs: samples.length ? +Math.max(...samples.map(s => Math.abs(s.driftMs ?? 0))).toFixed(1) : null,
      stalled: samples.filter(s => s.audioStalled).length, resyncs: samples.at(-1)?.resynchronizations ?? null, qualities: [...new Set(samples.map(s => s.quality))] },
    ...(flag("trace") ? { trace: everything.filter(item => item.event !== "playback-sample").map(item => ({ event: item.event, entry: item.entry?.slice(0, 4), mode: item.mode,
      t: Math.round(item.time > 1e11 ? item.time - navStart : item.time), detail: item.detail })) } : {}),
    errors, wallSeconds: Math.round((Date.now() - navigationStarted) / 1000),
  }));
} finally {
  await browser.close();
  server.stop();
}
