// Public Flow start-up benchmark for efficiently authored content.
// For each technology (svg, canvas, raw WebGL, three.js) and trial:
// - cold: fresh browser context, navigation to first rendered and first
//   advancing frame of the opening Flow;
// - warm: reload in the same context;
// - prepared: scroll the next Flow into view and
//   time its first advancing frame.
// Frames count only when the sandbox acknowledges a visible, drawn frame.
//
//   node scripts/bench/public-startup.mjs [--kinds svg,canvas,raw,three] [--trials 3]
// Add --reference <build root> for alternating, sequential trials of the same catalogue.
import "dotenv/config";
import { chromium } from "playwright-core";
import { catalogue, fixtureHelpers, narrate, narrationResource } from "./public-fixture.mjs";

const arg = (name, fallback) => { const i = process.argv.indexOf("--" + name); return i < 0 ? fallback : process.argv[i + 1]; };
const kinds = arg("kinds", "svg,canvas,raw,three").split(",");
const trials = Number(arg("trials", 3));
const helpers = await fixtureHelpers();
const narration = await narrationResource(helpers);

const { sources } = await import("./public-startup-sources.mjs");

function production(kind, i) {
  const value = helpers.createProduction(kind + " " + i, { width: 640, height: 360, fps: 30, mode: "timeline" });
  value.scenes = [helpers.createScene("Scene", 20 * 30)];
  value.scenes[0].code = { language: "jsx", source: sources[kind](i) };
  return narrate(helpers, value, 30, narration.identity);
}

const results = [];
for (const kind of kinds) {
  const data = catalogue({ narration });
  const flows = [0, 1, 2].map(i => { const link = data.production(production(kind, i)); return data.publish("flow", kind + " flow " + i, { summary: link, exploration: null }, [link]); });
  const port = Number(arg("port", 4421));
  const candidate = await data.start({ port, buildRoot: arg("build-root", undefined) });
  const referenceRoot = arg("reference");
  const reference = referenceRoot && await data.start({ port: port + 1, buildRoot: referenceRoot });
  const browser = await chromium.launch({ executablePath: process.env.WISNIP_EXPORT_CHROMIUM, ignoreDefaultArgs: ["--mute-audio"], args: ["--autoplay-policy=no-user-gesture-required"] });
  try {
    const targets = reference ? [reference, candidate] : [candidate];
    for (let trial = 0; trial < trials; trial++) for (const server of trial % 2 ? [...targets].reverse() : targets) {
      const context = await browser.newContext({ viewport: { width: 1300, height: 860 } });
      const page = await context.newPage();
      page.setDefaultTimeout(30000);
      await page.addInitScript(() => {
        if (window.top !== window) return;
        window.acks = [];
        window.addEventListener("message", event => {
          if (event.origin !== "null" || event.data?.type !== "wisnip:rendered" || event.data.handover) return;
          const frame = [...document.querySelectorAll("[data-flow-player] iframe")].find(f => f.contentWindow === event.source);
          const card = frame?.closest("[data-flow-player]");
          if (!card) return;
          const position = Number(card.querySelector('input[aria-label="Playback position"]')?.value);
          window.acks.push({ t: performance.now(), id: card.dataset.flowPlayer, position });
        });
      });
      const measure = async (id, since) => page.waitForFunction(([id, since]) => {
        const own = window.acks.filter(a => a.id === id && a.t >= since);
        if (!own.length) return null;
        const advancing = own.find(a => a.position > own[0].position + 0.01);
        return advancing ? { first: own[0].t - since, advancing: advancing.t - since } : null;
      }, [id, since]).then(handle => handle.jsonValue()).catch(async error => {
        console.log(JSON.stringify({ failure: kind, id, since, acks: (await page.evaluate(() => window.acks)).slice(-8),
          diagnostics: (await page.evaluate(() => window.wisnipPlaybackDiagnostics?.() ?? [])).slice(-12).map(d => [d.event, d.entry?.slice(0, 4), d.detail]) }));
        throw error;
      });
      await page.goto(server.origin + "/flow?entry=" + flows[0].id);
      const cold = await measure(flows[0].id, 0);
      // Prepared: give idle definition prefetch a chance, without rendering a neighbour.
      const nextId = await page.evaluate(id => { const cards = [...document.querySelectorAll("[data-flow-player]")];
        return cards[cards.findIndex(card => card.dataset.flowPlayer === id) + 1]?.dataset.flowPlayer; }, flows[0].id);

      await page.waitForTimeout(1500);
      const since = await page.evaluate(id => { const t = performance.now(); document.querySelector(`[data-flow-player="${id}"]`).scrollIntoView({ block: "center", behavior: "instant" }); return t; }, nextId);
      // A prepared Flow that never advances within 30 s is reported as null.
      const prepared = await measure(nextId, since).catch(() => ({ advancing: null }));
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.reload();
      const warm = await measure(flows[0].id, 0);
      const build = server === reference ? "reference" : "candidate";
      results.push({ kind, trial, build, cold, warm, prepared: { advancing: prepared.advancing } });
      console.log(JSON.stringify(results.at(-1), (k, v) => typeof v === "number" ? Math.round(v) : v));
      await context.close();
    }
  } finally { await browser.close(); candidate.stop(); reference?.stop(); }
}
const median = values => { const v = values.toSorted((a, b) => a - b); return Math.round(v[Math.floor(v.length / 2)]); };
for (const kind of kinds) for (const build of new Set(results.map(r => r.build))) {
  const rows = results.filter(r => r.kind === kind && r.build === build);
  console.log(JSON.stringify({ summary: kind, build, coldFirst: median(rows.map(r => r.cold.first)), coldAdvancing: median(rows.map(r => r.cold.advancing)),
    warmFirst: median(rows.map(r => r.warm.first)), warmAdvancing: median(rows.map(r => r.warm.advancing)), preparedAdvancing: median(rows.map(r => r.prepared.advancing ?? Infinity)), preparedFailures: rows.filter(r => r.prepared.advancing === null).length,
    worstCold: Math.round(Math.max(...rows.map(r => r.cold.first))) }));
}
