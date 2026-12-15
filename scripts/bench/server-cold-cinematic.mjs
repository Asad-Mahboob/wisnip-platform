// Cinematic start-up on a cold server: each trial starts a fresh production server process, then
// opens a published Flow in a fresh browser context as that server's first visitor. Measures, from
// navigation start: first byte, first rendered cinematic frame, first advancing frame, the first
// narration clip ready, then frame delivery (acknowledged frames per second, long gaps) over 6 s.
// Builds are interleaved and the order rotates each round.
//
//   node scripts/bench/server-cold-cinematic.mjs --build base=<root> --build cand=<root> [--rounds 3] [--slug nature-of-matter]
import { spawn } from "node:child_process";
import { connect } from "node:net";
import { resolve } from "node:path";
import { writeFileSync } from "node:fs";
import { chromium } from "playwright-core";

const args = process.argv.slice(2);
const option = (name, fallback) => { const i = args.indexOf("--" + name); return i < 0 ? fallback : args[i + 1]; };
const builds = args.flatMap((value, i) => args[i - 1] === "--build" ? [value.split("=")] : []).map(([name, root]) => ({ name, root: resolve(root) }));
const rounds = Number(option("rounds", 3));
const slug = option("slug", "nature-of-matter");
const workspace = resolve(new URL("../..", import.meta.url).pathname.replace(/^\/(\w:)/, "$1"));
const serveCli = resolve(workspace, "node_modules/@react-router/serve/dist/cli.js");

const waitForPort = (port, deadline) => new Promise((done, fail) => {
  const attempt = () => {
    const socket = connect(port, "127.0.0.1");
    socket.once("connect", () => { socket.destroy(); done(); });
    socket.once("error", () => { socket.destroy(); if (Date.now() > deadline) fail(new Error("server did not start")); else setTimeout(attempt, 5); });
  };
  attempt();
});

const browser = await chromium.launch({
  executablePath: process.env.WISNIP_EXPORT_CHROMIUM ?? "C:/Program Files/Google/Chrome/Application/chrome.exe",
  args: ["--autoplay-policy=no-user-gesture-required"],
});
let port = 3600;
async function trial(build, profile) {
  const origin = "http://127.0.0.1:" + ++port;
  const spawned = Date.now();
  const server = spawn(process.execPath, [serveCli, resolve(build.root, "build/server/index.js")], {
    cwd: build.root, stdio: "ignore", windowsHide: true,
    env: { ...process.env, NODE_ENV: "production", PORT: String(port), APP_ORIGIN: origin, WISNIP_TIMING_LOG: "0" },
  });
  try {
    await waitForPort(port, Date.now() + 60_000);
    const listen = Date.now() - spawned;
    const mobile = profile === "mobile";
    // A visitor's user agent: HeadlessChrome is classified as a crawler, whose response waits for all
    // deferred data before the first byte.
    const userAgent = mobile
      ? "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36"
      : "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
    const context = await browser.newContext({ viewport: mobile ? { width: 393, height: 852 } : { width: 1366, height: 840 }, isMobile: mobile, hasTouch: mobile, userAgent });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    if (mobile) {
      await cdp.send("Network.enable");
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
      await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 80, downloadThroughput: 1_250_000, uploadThroughput: 500_000 });
    }
    await page.addInitScript(() => {
      window.__acks = [];
      addEventListener("message", event => {
        const frame = document.querySelector(".wp-flow-frame iframe");
        if (event.data?.type === "wisnip:rendered" && frame && event.source === frame.contentWindow) {
          const seek = Number(document.querySelector(".wp-flow-frame .wp-seek")?.value ?? 0);
          window.__acks.push([performance.now(), seek]);
        }
      });
    });
    await page.goto(origin + "/flow/" + slug, { waitUntil: "commit" });
    await page.waitForFunction(() => window.wisnipPlaybackDiagnostics?.().some(e => e.event === "visual-first-frame"), null, { timeout: 60_000 });
    // Let playback run; the Flow autoplays muted until the visitor interacts.
    await page.waitForTimeout(7_000);
    const result = await page.evaluate(() => {
      const nav = performance.getEntriesByType("navigation")[0];
      const events = window.wisnipPlaybackDiagnostics();
      const at = name => events.find(e => e.event === name)?.time ?? null;
      const acks = window.__acks;
      const advancing = acks.find(([, seek]) => seek > 0.01);
      const start = advancing?.[0] ?? null;
      const window6 = start === null ? [] : acks.filter(([time]) => time >= start && time <= start + 6000).map(([time]) => time);
      const gaps = window6.slice(1).map((time, i) => time - window6[i]);
      return {
        ttfb: nav.responseStart, domContentLoaded: nav.domContentLoadedEventEnd, documentDone: nav.responseEnd,
        productionReady: at("production-ready"), firstFrame: at("visual-first-frame"), firstAdvance: start,
        narrationReady: events.find(e => e.event === "audio-clip-ready")?.time ?? null,
        fps: window6.length > 1 ? (window6.length - 1) / ((window6.at(-1) - window6[0]) / 1000) : null,
        gapsOver100ms: gaps.filter(gap => gap > 100).length, maxGap: gaps.length ? Math.max(...gaps) : null,
        errors: events.filter(e => /failed|error/.test(e.event)).map(e => e.event),
      };
    });
    await context.close();
    return { build: build.name, profile, listen, ...result };
  } finally {
    server.kill();
  }
}

const results = [];
for (let round = 0; round < rounds; round++)
  for (const profile of ["desktop", "mobile"])
    for (const build of builds.map((_, i) => builds[(i + round) % builds.length])) {
      const result = await trial(build, profile);
      results.push({ round, ...result });
      const r = n => n === null ? "-" : Math.round(n);
      console.error(`[r${round}] ${build.name.padEnd(5)} ${profile.padEnd(7)} listen ${r(result.listen)} ttfb ${r(result.ttfb)} doc ${r(result.documentDone)} ` +
        `prod ${r(result.productionReady)} frame ${r(result.firstFrame)} advance ${r(result.firstAdvance)} narration ${r(result.narrationReady)} ` +
        `fps ${result.fps?.toFixed(1)} gaps>100 ${result.gapsOver100ms} max ${r(result.maxGap)} ${result.errors.join(",")}`);
    }
await browser.close();
const median = values => { const v = values.filter(x => x != null).sort((a, b) => a - b); return v.length ? Math.round(v[Math.floor((v.length - 1) / 2)] * 10) / 10 : null; };
const table = [];
for (const profile of ["desktop", "mobile"]) for (const build of builds) {
  const list = results.filter(r => r.profile === profile && r.build === build.name);
  table.push({ profile, build: build.name, ...Object.fromEntries(["listen", "ttfb", "documentDone", "productionReady", "firstFrame", "firstAdvance",
    "narrationReady", "fps", "gapsOver100ms", "maxGap"].map(key => [key, median(list.map(r => r[key]))])),
    errors: list.flatMap(r => r.errors).length });
}
console.table(table);
const out = option("out");
if (out) writeFileSync(out, JSON.stringify({ when: new Date().toISOString(), slug, rounds, table, results }, null, 1));
