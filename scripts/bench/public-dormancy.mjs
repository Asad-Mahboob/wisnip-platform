// Inactive-card activity check: three Flows whose scenes draw only from their
// own requestAnimationFrame loop, in a viewport tall enough that all three are
// on screen while only one is active. Each card's canvas is sampled twice,
// 600 ms apart, from inside its sandbox; a changed canvas means the card is
// still rendering. Then the next card is activated and sampled again.
//
//   node scripts/bench/public-dormancy.mjs [--build-root <dir>]
import "dotenv/config";
import { chromium } from "playwright-core";
import { catalogue, fixtureHelpers, narrate, narrationResource } from "./public-fixture.mjs";
import { mixedScenes } from "./public-mixed-sources.mjs";

const arg = (name, fallback) => { const i = process.argv.indexOf("--" + name); return i < 0 ? fallback : process.argv[i + 1]; };
const helpers = await fixtureHelpers();
const narration = await narrationResource(helpers);
const data = catalogue({ narration });
const selfDriven = mixedScenes.find(([name]) => name === "Self-driven canvas")[1];
const flows = [0, 1, 2].map(i => {
  const value = helpers.createProduction("self-driven " + i, { width: 640, height: 360, fps: 30, mode: "timeline" });
  value.scenes = [helpers.createScene("Scene", 30 * 30)];
  value.scenes[0].code = { language: "jsx", source: selfDriven };
  const link = data.production(narrate(helpers, value, 30, narration.identity));
  return data.publish("flow", "Self-driven " + i, { summary: link, exploration: null }, [link]);
});
const server = await data.start({ port: Number(arg("port", 4423)), buildRoot: arg("build-root", undefined) });
const browser = await chromium.launch({ executablePath: process.env.WISNIP_EXPORT_CHROMIUM, args: ["--autoplay-policy=no-user-gesture-required"] });
try {
  const page = await browser.newPage({ viewport: { width: 1300, height: 2400 } });
  await page.goto(server.origin + "/flow?entry=" + flows[0].id);
  await page.waitForFunction(() => document.querySelectorAll("[data-flow-player] iframe").length === 1, null, { timeout: 30000 });
  await page.waitForTimeout(4000);
  const sample = async () => {
    const result = {};
    for (const card of await page.locator("[data-flow-player]:has(iframe)").all()) {
      const id = (await card.getAttribute("data-flow-player")).slice(0, 4);
      const active = await card.evaluate(element => !element.querySelector(".wp-flow-player-slot")?.inert);
      const handle = await card.locator("iframe").elementHandle().catch(() => null);
      const frame = await handle?.contentFrame();
      if (!frame) continue;
      const read = () => frame.evaluate(() => { const c = document.querySelector("canvas"); return c ? c.toDataURL().length + ":" + c.toDataURL().slice(-64) : null; });
      const first = await read(); await page.waitForTimeout(600); const second = await read();
      result[id] = { active, drawing: first !== null && first !== second };
    }
    return result;
  };
  console.log(JSON.stringify({ phase: "opening", cards: await sample() }));
  const next = await page.evaluate(() => document.querySelectorAll("[data-flow-player]")[1].dataset.flowPlayer);
  await page.evaluate(id => document.querySelector(`[data-flow-player="${id}"]`).scrollIntoView({ block: "center", behavior: "instant" }), next);
  await page.waitForTimeout(3000);
  console.log(JSON.stringify({ phase: "second active", cards: await sample() }));
} finally { await browser.close(); server.stop(); }
