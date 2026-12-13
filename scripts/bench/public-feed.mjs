// Flow feed soak: 16 Flows cycling SVG, Canvas 2D, raw WebGL and three.js,
// scrolled card by card and with rapid direction changes for several rounds.
// Per round it records host animation-frame intervals while scrolling,
// time for the newly active Flow to advance, and (after a forced GC) JS heap,
// DOM documents and nodes and mounted sandbox iframes, so growth across
// rounds is visible.
//
//   node scripts/bench/public-feed.mjs [--count 16] [--rounds 4] [--width 1300 --height 860] [--mobile]
import "dotenv/config";
import { chromium, devices } from "playwright-core";
import { catalogue, fixtureHelpers, narrate, narrationResource } from "./public-fixture.mjs";

const arg = (name, fallback) => { const i = process.argv.indexOf("--" + name); return i < 0 ? fallback : process.argv[i + 1]; };
const mobile = process.argv.includes("--mobile");
const rounds = Number(arg("rounds", 4));
const helpers = await fixtureHelpers();
const narration = await narrationResource(helpers);
const { sources } = await import("./public-startup-sources.mjs");
const data = catalogue({ narration });
const kinds = ["svg", "canvas", "raw", "three"];
const flows = Array.from({ length: Number(arg("count", 16)) }, (_, i) => {
  const kind = kinds[i % 4];
  const value = helpers.createProduction(kind + " " + i, { width: 640, height: 360, fps: 30, mode: "timeline" });
  value.scenes = [helpers.createScene("Scene", 30 * 30)];
  value.scenes[0].code = { language: "jsx", source: sources[kind](i) };
  const link = data.production(narrate(helpers, value, 30, narration.identity));
  return data.publish("flow", kind + " feed " + i, { summary: link, exploration: null }, [link]);
});
const server = await data.start({ port: Number(arg("port", 4422)), buildRoot: arg("build-root", undefined) });
const browser = await chromium.launch({ executablePath: process.env.WISNIP_EXPORT_CHROMIUM, ignoreDefaultArgs: ["--mute-audio"], args: ["--autoplay-policy=no-user-gesture-required"] });
try {
  const context = await browser.newContext(mobile ? { ...devices["Pixel 7"] } : { viewport: { width: Number(arg("width", 1300)), height: Number(arg("height", 860)) } });
  const page = await context.newPage();
  page.setDefaultTimeout(30000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => {
    if (window.top !== window) return;
    window.highWater = { summaries: 0, frames: 0 };
    new MutationObserver(() => {
      window.highWater.summaries = Math.max(window.highWater.summaries, document.querySelectorAll("[data-flow-player] iframe").length);
      window.highWater.frames = Math.max(window.highWater.frames, document.querySelectorAll("iframe").length);
    }).observe(document, { childList: true, subtree: true });
    window.acks = []; window.host = []; window.longTasks = [];
    window.addEventListener("message", event => {
      if (event.origin !== "null" || event.data?.type !== "wisnip:rendered" || event.data.handover) return;
      const frame = [...document.querySelectorAll("[data-flow-player] iframe")].find(f => f.contentWindow === event.source);
      const card = frame?.closest("[data-flow-player]");
      if (card && window.acks.length < 200000) window.acks.push({ t: performance.now(), id: card.dataset.flowPlayer,
        position: Number(card.querySelector('input[aria-label="Playback position"]')?.value) });
    });
    let last = 0;
    const tick = now => { if (last) window.host.push(now - last); last = now; requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
    new PerformanceObserver(list => { for (const e of list.getEntries()) window.longTasks.push(e.duration); }).observe({ type: "longtask", buffered: true });
  });
  const cdp = await context.newCDPSession(page);
  await page.goto(server.origin + "/flow?entry=" + flows[0].id);
  await page.waitForFunction(id => window.acks.some(a => a.id === id), flows[0].id);
  const pct = (v, p) => { const s = v.toSorted((a, b) => a - b); return s.length ? +s[Math.min(s.length - 1, Math.floor(s.length * p))].toFixed(1) : null; };
  const advanceAfter = async (id, since) => page.waitForFunction(([id, since]) => {
    const own = window.acks.filter(a => a.id === id && a.t >= since);
    const advancing = own.find(a => own[0] && a.position > own[0].position + 0.01);
    return advancing ? advancing.t - since : null;
  }, [id, since], { timeout: 20000 }).then(h => h.jsonValue()).catch(() => null);
  const report = [];
  for (let round = 0; round < rounds; round++) {
    await page.evaluate(() => { window.host.length = 0; });
    const activations = [];
    // Down the feed, one card at a time, dwelling long enough to activate.
    const order = round % 2 ? [...flows].reverse() : flows;
    for (const flow of order) {
      const since = await page.evaluate(id => { const t = performance.now(); document.querySelector(`[data-flow-player="${id}"]`)?.scrollIntoView({ block: "center", behavior: "instant" }); return t; }, flow.id);
      activations.push(await advanceAfter(flow.id, since));
      await page.waitForTimeout(600);
    }
    // Rapid direction changes.
    for (let k = 0; k < 10; k++) {
      await page.mouse.move(mobile ? 170 : 370, 410);
      await page.mouse.wheel(0, k % 2 ? -900 : 1200);
      await page.waitForTimeout(120);
    }
    await page.waitForTimeout(1500);
    const host = await page.evaluate(() => window.host.slice());
    await cdp.send("HeapProfiler.collectGarbage");
    const counters = await cdp.send("Memory.getDOMCounters");
    const heap = await cdp.send("Runtime.getHeapUsage");
    const frames = await page.locator("iframe").count();
    const valid = activations.filter(v => v !== null);
    const highWater = await page.evaluate(() => window.highWater);
    report.push({ round, highWater, scrollHostP50: pct(host, .5), scrollHostP95: pct(host, .95), scrollHostP99: pct(host, .99),
      activationMedianMs: pct(valid, .5), activationWorstMs: pct(valid, 1), failedActivations: activations.length - valid.length,
      heapMiB: +(heap.usedSize / 2 ** 20).toFixed(1), documents: counters.documents, nodes: counters.nodes, listeners: counters.jsEventListeners, iframes: frames, summaries: await page.locator("[data-flow-player] iframe").count(),
      longTasks: await page.evaluate(() => window.longTasks.length) });
    console.log(JSON.stringify(report.at(-1)));
  }
  if (report.some(r => r.failedActivations || r.highWater.summaries > 1) || errors.length) process.exitCode = 1;
  console.log(JSON.stringify({ summary: "feed", mobile, errors }));
} finally { await browser.close(); server.stop(); }
