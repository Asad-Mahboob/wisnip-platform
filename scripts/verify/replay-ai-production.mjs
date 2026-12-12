// Plays an AI-built Interactive Timeline (saved by tests/ai-interactive-live.test.ts) in the real public
// Journey player, desktop and mobile, against the production build and an in-memory catalogue that serves
// the production and every prepared narration asset it pins. Nothing touches Supabase.
//
// The production is unknown in advance, so the viewer is generic: it plays, waits at each checkpoint,
// tries Continue, then uses the production's own controls (buttons, ranges, selects inside the sandbox)
// until the checkpoint is satisfied, and records what happened.
//
// Usage (after `npm run build`): node scripts/verify/replay-ai-production.mjs [--dir build/ai-live/interactive] [--port 4451]
import "dotenv/config";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";

const root = resolve(import.meta.dirname, "../..");
const arg = (name, fallback) => { const i = process.argv.indexOf("--" + name); return i < 0 ? fallback : process.argv[i + 1]; };
const dir = arg("dir", "build/ai-live/interactive");
const out = join(dir, "replay");
mkdirSync(out, { recursive: true });
const production = JSON.parse(readFileSync(join(dir, "production.json"), "utf8"));
const saved = JSON.parse(readFileSync(join(dir, "resources.json"), "utf8"));
const assets = new Map(saved.map((r) => [r.document.revisionId, r]));
const fps = production.settings.fps;
const definition = production.interaction;
if (!definition) throw new Error("The saved production has no interaction definition.");

const revisionId = randomUUID();
const link = { productionId: production.id, revisionId };
const pinned = production.resources.map((r) => ({ resourceId: r.resourceId, revisionId: r.revisionId }));
const publish = (kind, title, metadata, links, parentId = null) => ({ kind, id: randomUUID(), slug: title.toLowerCase().replace(/[^a-z0-9]+/g, "-"), position: 0, parentId,
  metadata: { title, description: "Benchmark replay", artwork: "", ...(kind === "journey" ? { subject: null, topic: null } : {}), ...metadata },
  dependencies: { catalogue: [], productions: links, resources: pinned } });
const journey = publish("journey", "Benchmark replay", { banner: "", presentation: "movie", trailer: null, releaseAt: null }, []);
const item = publish("journey-item", production.title, { production: link, trailer: null, season: null, episode: null, movie: 1, releaseAt: null }, [link], journey.id);
const publications = [journey, item];

const fixture = createServer(async (req, res) => {
  const path = new URL(req.url, "http://localhost").pathname;
  const object = path.match(/\/object\/asset\/(.+)$/);
  if (object) {
    const bytes = assets.get(object[1])?.bytes;
    res.writeHead(bytes ? 200 : 404, { "Content-Type": "audio/ogg", "Access-Control-Allow-Origin": "*", "Cache-Control": "public,max-age=3600" });
    res.end(bytes ? Buffer.from(bytes, "base64") : undefined);
    return;
  }
  let body = ""; for await (const chunk of req) body += chunk;
  const query = body ? JSON.parse(body) : {};
  const entry = publications.find((p) => p.id === query.p_entry);
  let data = [];
  if (path.endsWith("/public_catalogue")) data = publications.filter((p) => query.p_kinds.includes(p.kind) && (!query.p_entry || p.id === query.p_entry) && (!query.p_parent || p.parentId === query.p_parent));
  if (path.endsWith("/wisnip_catalogue_entries")) data = publications.filter((p) => query.p_ids.includes(p.id) && query.p_kinds.includes(p.kind));
  if (path.endsWith("/wisnip_discover_flows")) data = [];
  if (path.endsWith("/public_production")) data = entry && query.p_revision === revisionId ? production : null;
  if (path.endsWith("/public_playback_resources")) data = !entry ? [] : query.p_resources.flatMap((id, i) => {
    const asset = assets.get(query.p_revisions[i]);
    return asset && asset.document.id === id ? [{ resource_id: id, revision_id: asset.document.revisionId, document: query.p_known[i] ? null : asset.document }] : [];
  });
  if (path.endsWith("/public_production_resource")) data = entry ? assets.get(query.p_revision)?.document ?? null : null;
  if (path.includes("/object/sign/")) {
    const sign = (p) => { const match = [...assets.values()].find((a) => a.document.source.path === p || path.endsWith("/" + a.document.source.path)); return match ? "/object/asset/" + match.document.revisionId : null; };
    data = query.paths ? query.paths.map((p) => ({ path: p, signedURL: sign(p) })) : { signedURL: sign(path.split("/object/sign/")[1]?.split("/").slice(1).join("/")) };
  }
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
});
await new Promise((r) => fixture.listen(0, "127.0.0.1", r));
const port = Number(arg("port", 4451));
const origin = "http://127.0.0.1:" + port;
const app = spawn(process.execPath, [resolve(root, "node_modules/@react-router/serve/dist/cli.js"), "./build/server/index.js"], {
  cwd: root, stdio: ["ignore", "ignore", "inherit"], windowsHide: true,
  env: { ...process.env, NODE_ENV: "production", PORT: String(port), SUPABASE_URL: "http://127.0.0.1:" + fixture.address().port, SUPABASE_PUBLISHABLE_KEY: "fixture-key", APP_ORIGIN: origin },
});
for (let i = 0; ; i++) {
  try { if ((await fetch(origin + "/flow")).ok) break; } catch { /* starting */ }
  if (i === 150) throw new Error("Production server failed to start");
  await new Promise((r) => setTimeout(r, 200));
}

const checks = [];
const check = (name, ok, detail = "") => { checks.push({ name, ok: !!ok, detail }); console.log((ok ? "PASS " : "FAIL ") + name + (detail ? " — " + detail : "")); };
const sceneStart = (id) => { let n = 0; for (const s of production.scenes) { if (s.id === id) return n; n += s.durationInFrames; } return null; };
const checkpoints = definition.checkpoints.map((c) => ({ ...c, global: sceneStart(c.sceneId) + c.frame })).sort((a, b) => a.global - b.global);
const total = production.scenes.reduce((n, s) => n + s.durationInFrames, 0);

const instrument = () => {
  if (window.top !== window) return;
  window.e2e = { sources: 0, frames: 0, longTasks: 0 };
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (...args) { window.e2e.sources++; return start.apply(this, args); };
  const tick = () => { window.e2e.frames++; requestAnimationFrame(tick); }; requestAnimationFrame(tick);
  try { new PerformanceObserver((list) => { window.e2e.longTasks += list.getEntries().length; }).observe({ type: "longtask", buffered: true }); } catch { /* unsupported */ }
};
const browser = await chromium.launch({ executablePath: process.env.WISNIP_EXPORT_CHROMIUM, ignoreDefaultArgs: ["--mute-audio"], args: ["--autoplay-policy=no-user-gesture-required"] });

async function run(label, options) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text().slice(0, 200)); });
  await page.addInitScript(instrument);
  const t0 = Date.now();
  await page.goto(origin + "/journeys/" + journey.id + "#watch");
  await page.locator(".wp-journey-watch-cover").click();
  const iframe = page.locator(".wp-player-journey iframe");
  await iframe.waitFor({ timeout: 120_000 });
  const frame = page.frameLocator(".wp-player-journey iframe");
  await frame.locator("body *").first().waitFor({ timeout: 120_000 });
  const position = () => page.evaluate(() => Number(document.querySelector('.wp-player-journey input[aria-label="Playback position"]')?.value));
  const seekTo = (seconds) => page.evaluate((value) => {
    const input = document.querySelector('.wp-player-journey input[aria-label="Playback position"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, String(value));
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }, seconds);
  const card = page.locator(".wp-player-journey .wp-interaction-card");
  const point = async (handle) => {
    const box = await iframe.boundingBox();
    const inner = await handle.evaluate((el) => { const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: innerWidth, h: innerHeight }; });
    return { x: box.x + inner.x * box.width / inner.w, y: box.y + inner.y * box.height / inner.h };
  };
  const press = async (handle) => { const p = await point(handle);
    if (process.env.DEBUG_REPLAY) console.log("press", label, JSON.stringify(p), await page.evaluate(({ x, y }) => { const e = document.elementFromPoint(x, y); return e ? e.tagName + "." + String(e.className).slice(0, 80) : "none"; }, p));
    if (options.hasTouch) await page.touchscreen.tap(p.x, p.y); else await page.mouse.click(p.x, p.y); };
  check(`${label}: opens the production`, true, `${Math.round((Date.now() - t0) / 100) / 10}s to first content`);
  const play = page.locator('.wp-player-journey button[aria-label="Play"]');
  if (await play.count()) await play.click();
  // Captions follow the viewer's preference (off by default): turn them on as a viewer would.
  const captionsButton = page.locator('.wp-player-journey button[aria-label="Subtitles"]');
  if (await captionsButton.count() && await captionsButton.getAttribute("aria-pressed") !== "true") await captionsButton.click({ force: true });
  const subtitles = new Set();
  for (let i = 0; i < 12; i++) {
    for (const text of await page.locator(".wp-subtitle").allInnerTexts().catch(() => [])) if (text.trim()) subtitles.add(text.trim());
    await page.waitForTimeout(250);
  }
  const p1 = await position();
  check(`${label}: plays`, p1 > 1, `${p1.toFixed(2)}s after 3s`);
  check(`${label}: subtitles appear`, subtitles.size > 0, JSON.stringify([...subtitles].join(" | ").slice(0, 100)));
  check(`${label}: narration audio starts`, await page.evaluate(() => window.e2e.sources) > 0);

  // Continuous interaction while playing: use the production's controls, playback must continue.
  if (definition.regions.length) {
    const region = definition.regions[0];
    const start = (sceneStart(region.sceneId) + region.startFrame) / fps;
    if ((await position()) < start) { await seekTo(start + 0.2); await page.waitForTimeout(800); }
    const before = await position();
    const controls = frame.locator("input[type=range], button:not([disabled]), select");
    const count = await controls.count();
    let used = 0;
    for (let i = 0; i < Math.min(count, 4); i++) {
      const control = controls.nth(i);
      const type = await control.evaluate((el) => el.tagName + (el.type ? ":" + el.type : ""));
      if (type === "INPUT:range") await control.evaluate((el) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, String(el.max ?? 1)); el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); });
      else if (type === "SELECT") await control.evaluate((el) => { el.selectedIndex = el.options.length - 1; el.dispatchEvent(new Event("change", { bubbles: true })); });
      else await press(control);
      used++;
    }
    await page.waitForTimeout(1500);
    const after = await position();
    check(`${label}: continuous interaction while playing keeps the film moving`, used > 0 && after > before && !(await card.count()), `${used} controls used, ${before.toFixed(1)}s → ${after.toFixed(1)}s`);
    await page.screenshot({ path: join(out, `${label}-region.png`) });
  }

  for (const checkpoint of checkpoints) {
    const at = checkpoint.global / fps;
    if ((await position()) < at - 4) { await seekTo(at - 2); await page.waitForTimeout(500); }
    await card.waitFor({ timeout: Math.max(15_000, (at - (await position()) + 10) * 1000) }).catch(() => {});
    const blocked = await card.count() > 0;
    const p = await position();
    await page.waitForTimeout(1500);
    const still = await position();
    check(`${label}: blocks at checkpoint "${checkpoint.label}"`, blocked && Math.abs(still - at) < 0.2 && Math.abs(still - p) < 0.05, `${still.toFixed(2)}s (checkpoint at ${at.toFixed(2)}s)`);
    if (!blocked) continue;
    await page.screenshot({ path: join(out, `${label}-checkpoint-${checkpoint.id}.png`) });
    const continueButton = card.locator("button", { hasText: "Continue" });
    let ready = await continueButton.getAttribute("aria-disabled") !== "true";
    if (checkpoint.require) {
      check(`${label}: Continue refused before the requirement is met`, !ready, ready ? "already ready" : "waiting");
      if (!ready) {
        await continueButton.click({ force: true });
        await page.waitForTimeout(400);
        check(`${label}: early Continue keeps the film waiting`, await card.count() > 0 && Math.abs((await position()) - at) < 0.2);
      }
      // A viewer tries the production's controls until the checkpoint is satisfied.
      const controls = frame.locator("input[type=range], button:not([disabled]), select");
      for (let i = 0; i < 12 && !ready; i++) {
        const count = await controls.count();
        if (!count) break;
        const control = controls.nth(i % count);
        const type = await control.evaluate((el) => el.tagName + (el.type ? ":" + el.type : "")).catch(() => "");
        if (type === "INPUT:range") await control.evaluate((el, k) => { const v = k % 2 ? el.min : el.max; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, String(v ?? 1)); el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); }, i);
        else if (type === "SELECT") await control.evaluate((el, k) => { el.selectedIndex = k % el.options.length; el.dispatchEvent(new Event("change", { bubbles: true })); }, i);
        else if (type) await press(control);
        await page.waitForTimeout(500);
        ready = await continueButton.getAttribute("aria-disabled") !== "true";
      }
      check(`${label}: the production's own controls satisfy the checkpoint`, ready);
    }
    if (!ready && checkpoint.skippable) await card.locator("button", { hasText: "Skip" }).click();
    else await continueButton.click({ force: true });
    await card.waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
    const resumed0 = await position();
    await page.waitForTimeout(2000);
    const resumed1 = await position();
    check(`${label}: returns smoothly to playback after "${checkpoint.label}"`, !(await card.count()) && resumed1 > resumed0 + 1, `${resumed0.toFixed(2)}s → ${resumed1.toFixed(2)}s`);
    await page.screenshot({ path: join(out, `${label}-after-${checkpoint.id}.png`) });
  }

  // Designed behaviour: seeking back before a completed checkpoint reopens it (the decision can be made again),
  // and replaying blocks there again.
  if (checkpoints.length) {
    const first = checkpoints[0].global / fps;
    await seekTo(Math.max(0, first - 1));
    await card.waitFor({ timeout: 6000 }).catch(() => {});
    const back = await position();
    check(`${label}: seeking back reopens the checkpoint and replay blocks there again`, await card.count() > 0 && Math.abs(back - first) < 0.2, `${back.toFixed(2)}s`);
    await page.waitForTimeout(1200);
  }
  // Persistence: reload and resume.
  const beforeReload = await position();
  await page.reload();
  await page.locator(".wp-journey-watch-cover").click();
  await iframe.waitFor({ timeout: 120_000 });
  await page.waitForTimeout(3000);
  const restored = await position();
  check(`${label}: resumes after reload`, restored > 1 && Math.abs(restored - beforeReload) < 6, `${beforeReload.toFixed(1)}s → ${restored.toFixed(1)}s`);
  // Smoothness over a few seconds of playback.
  const playAgain = page.locator('.wp-player-journey button[aria-label="Play"]');
  if (await playAgain.count()) await playAgain.click();
  const f0 = await page.evaluate(() => window.e2e.frames); await page.waitForTimeout(3000); const f1 = await page.evaluate(() => window.e2e.frames);
  const fpsMeasured = (f1 - f0) / 3;
  check(`${label}: renders smoothly`, fpsMeasured >= 30, `${fpsMeasured.toFixed(0)} fps (host), ${await page.evaluate(() => window.e2e.longTasks)} long tasks`);
  check(`${label}: no page errors`, errors.length === 0, errors.slice(0, 3).join(" | "));
  await page.screenshot({ path: join(out, `${label}-end.png`) });
  await context.close();
}

try {
  await run("desktop", { viewport: { width: 1440, height: 900 } });
  await run("mobile", { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
} catch (error) {
  check("replay completed", false, error instanceof Error ? error.message.split("\n").slice(0, 4).join(" / ") : String(error));
} finally {
  await browser.close();
  app.kill(); fixture.close();
  writeFileSync(join(out, "results.json"), JSON.stringify({ duration: total / fps, checkpoints: checkpoints.length, regions: definition.regions.length, checks }, null, 2));
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`\n${checks.length - failed}/${checks.length} checks passed. Results in ${out}/`);
  process.exitCode = failed ? 1 : 0;
}
