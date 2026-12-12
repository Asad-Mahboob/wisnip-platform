// Interactive Timeline browser verification through the real public Journey route: production server
// build, real player, sandbox, audio runtime and scene window, against the local in-memory catalogue
// fixture (nothing is read from or written to a real database; nothing is published).
//
// Verifies: continuous interaction while playing; blocking at the checkpoint with timeline audio stopped
// and the clock held; the requirement message; interaction responsive while paused; keyboard Continue
// and the return to playback; branching and state carried across scenes; seek clamping and reopening;
// persistence across reload; mobile touch; fullscreen containment; frame delivery during interaction.
//
// Usage (after `npm run build`): node scripts/verify/interactive-timeline-e2e.mjs [--port 4431]
import "dotenv/config";
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { catalogue, fixtureHelpers, narrate, narrationResource } from "../bench/public-fixture.mjs";
import { gravityProduction } from "./interactive-fixture.mjs";

const arg = (name, fallback) => { const i = process.argv.indexOf("--" + name); return i < 0 ? fallback : process.argv[i + 1]; };
const out = "build/interactive-e2e";
mkdirSync(out, { recursive: true });

const helpers = await fixtureHelpers();
const narration = await narrationResource(helpers);
const data = catalogue({ narration });
const production = gravityProduction(helpers);
narrate(helpers, production, 30, narration.identity);
// The experiment's narration (2 s) starts at 2 s and spans the checkpoint at 2.5 s: it must stop when blocked.
production.scenes[1].audio[0].startFrame = 60;
const link = data.production(production);
const journey = data.publish("journey", "Interactive gravity", { banner: "", presentation: "movie", trailer: null, releaseAt: null });
data.publish("journey-item", production.title, { production: link, trailer: null, season: null, episode: null, movie: 1, releaseAt: null }, [link], journey.id);

const checks = [];
const check = (name, ok, detail = "") => { checks.push({ name, ok: !!ok, detail }); console.log((ok ? "PASS " : "FAIL ") + name + (detail ? " — " + detail : "")); };

const server = await data.start({ port: Number(arg("port", 4431)) });
const browser = await chromium.launch({ executablePath: process.env.WISNIP_EXPORT_CHROMIUM, ignoreDefaultArgs: ["--mute-audio"],
  args: ["--autoplay-policy=no-user-gesture-required"] });

const instrument = () => {
  if (window.top !== window) return;
  window.e2e = { acks: 0, sources: [] };
  window.addEventListener("message", (event) => { if (event.data?.type === "wisnip:rendered") window.e2e.acks++; });
  const start = AudioBufferSourceNode.prototype.start, stop = AudioBufferSourceNode.prototype.stop;
  AudioBufferSourceNode.prototype.start = function (...args) {
    const record = { at: performance.now(), stopped: false, ended: false, interaction: this.loop };
    this.addEventListener("ended", () => { record.ended = true; });
    this.__e2e = record; window.e2e.sources.push(record);
    return start.apply(this, args);
  };
  AudioBufferSourceNode.prototype.stop = function (...args) { if (this.__e2e) this.__e2e.stopped = true; return stop.apply(this, args); };
};

async function open(context) {
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(instrument);
  await page.goto(server.origin + "/journeys/" + journey.id + "#watch");
  await page.locator(".wp-journey-watch-cover").click();
  await page.locator(".wp-player-journey iframe").waitFor();
  const frame = page.frameLocator(".wp-player-journey iframe");
  await frame.locator("[data-testid=g]").waitFor({ timeout: 120_000 });
  return { page, frame, errors };
}
const position = (page) => page.evaluate(() => Number(document.querySelector('.wp-player-journey input[aria-label="Playback position"]')?.value));
const seekTo = (page, seconds) => page.evaluate((value) => {
  const input = document.querySelector('.wp-player-journey input[aria-label="Playback position"]');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, String(value));
  input.dispatchEvent(new Event("input", { bubbles: true }));
}, seconds);
const setRange = (frame, value) => frame.locator("[data-testid=g-slider]").evaluate((input, v) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, String(v));
  input.dispatchEvent(new Event("input", { bubbles: true }));
}, value);
// The player scales its sandbox iframe with a CSS transform; pointer input is sent at the on-screen position
// of the element, as a viewer's click or tap lands (locator clicks mis-map scaled iframes).
async function pointAt(page, selector) {
  const frameBox = await page.locator(".wp-player-journey iframe").boundingBox();
  const inner = await page.frameLocator(".wp-player-journey iframe").locator(selector).evaluate((el) => {
    const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: innerWidth, h: innerHeight }; });
  return { x: frameBox.x + inner.x * frameBox.width / inner.w, y: frameBox.y + inner.y * frameBox.height / inner.h };
}
const clickIn = async (page, selector) => { const p = await pointAt(page, selector); await page.mouse.click(p.x, p.y); };
const tapIn = async (page, selector) => { const p = await pointAt(page, selector); await page.touchscreen.tap(p.x, p.y); };
const card = (page) => page.locator(".wp-player-journey .wp-interaction-card");
const play = async (page) => { await page.locator('.wp-player-journey button[aria-label="Play"]').click(); };

try {
  // ---------------- Desktop ----------------
  const desktop = await browser.newContext({ viewport: { width: 1300, height: 860 } });
  const { page, frame, errors } = await open(desktop);
  await play(page);
  await page.waitForFunction(() => Number(document.querySelector('.wp-player-journey input[aria-label="Playback position"]')?.value) > 0.8);
  await setRange(frame, 20);
  const g = await frame.locator("[data-testid=g]").textContent();
  const p1 = await position(page);
  const acks1 = await page.evaluate(() => window.e2e.acks);
  await page.waitForTimeout(1000);
  const p2 = await position(page);
  const acks2 = await page.evaluate(() => window.e2e.acks);
  check("continuous interaction changes state while playback continues", g === "20.0" && p2 > p1 + 0.5, `g=${g}, position ${p1.toFixed(2)}→${p2.toFixed(2)} s`);
  check("frames keep being delivered during continuous interaction", acks2 - acks1 >= 10, `${acks2 - acks1} frames acknowledged in 1 s (software GL)`);
  const hint = await page.locator(".wp-player-journey .wp-interaction-hint").textContent().catch(() => "");
  check("region hint is shown while the region is active", /gravity slider/i.test(hint ?? ""), hint ?? "");

  await card(page).waitFor({ timeout: 30_000 });
  const blockedAt = await position(page);
  await page.waitForTimeout(1200);
  const stillAt = await position(page);
  check("playback blocks exactly at the checkpoint and the clock stays paused", Math.abs(blockedAt - 6.5) < 0.05 && stillAt === blockedAt,
    `blocked at ${blockedAt.toFixed(3)} s, after 1.2 s ${stillAt.toFixed(3)} s`);
  const audio = await page.evaluate(() => ({ started: window.e2e.sources.length, playing: window.e2e.sources.filter((s) => !s.stopped && !s.ended).length }));
  check("timeline narration does not continue while blocked", audio.started > 0 && audio.playing === 0, `${audio.started} sources started, ${audio.playing} still playing`);
  await page.screenshot({ path: out + "/desktop-blocked.png" });

  // aria-disabled (not disabled): a viewer can still press it and is told what is missing.
  await card(page).locator("button", { hasText: "Continue" }).click({ force: true });
  const status = await card(page).locator(".wp-interaction-status").textContent();
  check("unmet requirement is explained and progression refused", /Drop the ball first/.test(status ?? "") && await card(page).isVisible(), status ?? "");

  await clickIn(page, "[data-testid=drop]");
  await page.waitForTimeout(700);
  const fallen = Number(await frame.locator("[data-testid=fallen]").textContent());
  const pausedAt = await position(page);
  check("the interaction stays responsive while the cinematic clock is paused", fallen > 0.5 && pausedAt === blockedAt, `ball fell ${fallen} m, clock ${pausedAt.toFixed(3)} s`);

  const continueButton = card(page).locator("button", { hasText: "Continue" });
  await continueButton.focus();
  await page.keyboard.press("Enter");
  await card(page).waitFor({ state: "hidden" });
  await page.waitForTimeout(800);
  const resumed = await position(page);
  check("keyboard Continue completes the checkpoint and playback resumes smoothly", resumed > blockedAt + 0.3, `${blockedAt.toFixed(2)} → ${resumed.toFixed(2)} s`);

  const seen = new Set();
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    const branch = await frame.locator("[data-testid=branch]").textContent({ timeout: 200 }).catch(() => null);
    if (branch) seen.add(branch);
    if (await frame.locator("[data-testid=ending]").count()) break;
    await page.waitForTimeout(150);
  }
  const ending = await frame.locator("[data-testid=ending]").textContent().catch(() => "");
  await page.screenshot({ path: out + "/desktop-ending-heavy.png" });
  check("the validated result selects the branch (heavy) and skips the other", seen.has("HEAVY WORLD") && !seen.has("LIGHT WORLD"), [...seen].join(", "));
  check("state is carried across scenes into the ending", /g = 20\.0.*heavy/.test(ending ?? ""), ending ?? "");

  await page.locator('.wp-player-journey button[aria-label="Pause"]').click({ force: true });
  await seekTo(page, 1);
  await page.waitForTimeout(300);
  await seekTo(page, 12);
  await page.waitForTimeout(500);
  const clamped = await position(page);
  check("seeking back reopens the checkpoint; seeking forward clamps to it", Math.abs(clamped - 6.5) < 0.05 && await card(page).isVisible(), `landed at ${clamped.toFixed(3)} s`);
  await setRange(frame, 3);
  await clickIn(page, "[data-testid=drop]");
  await card(page).locator("button", { hasText: "Continue" }).click();
  await card(page).waitFor({ state: "hidden" });
  const afterPausedCompletion = await position(page);
  await page.waitForTimeout(500);
  check("completing a checkpoint while paused does not start playback", await position(page) === afterPausedCompletion, `${afterPausedCompletion.toFixed(2)} s`);
  await seekTo(page, 12); // inside "heavy", which is now off the path
  await page.waitForTimeout(600);
  const branchAfter = await frame.locator("[data-testid=branch]").textContent().catch(() => "");
  check("changing the decision changes the branch (light)", branchAfter === "LIGHT WORLD" && Math.abs(await position(page) - 13) < 0.1, `${branchAfter} at ${(await position(page)).toFixed(2)} s`);

  await page.reload();
  await page.locator(".wp-journey-watch-cover").click();
  await frame.locator("[data-testid=branch], [data-testid=g], [data-testid=fallen], [data-testid=ending]").first().waitFor({ timeout: 120_000 });
  await seekTo(page, 12);
  await page.waitForTimeout(800);
  const restoredBranch = await frame.locator("[data-testid=branch]").textContent().catch(() => "");
  const restoredAt = await position(page);
  check("a reloaded session restores state, completion and branch", restoredBranch === "LIGHT WORLD" && restoredAt > 12.5 && !(await card(page).isVisible()),
    `${restoredBranch} at ${restoredAt.toFixed(2)} s`);

  await page.locator('.wp-player-journey button[aria-label="Toggle fullscreen"]').click();
  await page.waitForTimeout(300);
  const fullscreen = await page.evaluate(() => !!document.fullscreenElement && document.fullscreenElement.matches(".wp-player-journey"));
  await seekTo(page, 1);
  await seekTo(page, 9);
  await page.waitForTimeout(400);
  const cardInFullscreen = await page.evaluate(() => !!document.fullscreenElement?.querySelector(".wp-interaction-card"));
  check("the checkpoint card is inside the fullscreen surface", fullscreen && cardInFullscreen, `fullscreen=${fullscreen}, card inside=${cardInFullscreen}`);
  await page.screenshot({ path: out + "/desktop-fullscreen-checkpoint.png" });
  await page.evaluate(() => document.exitFullscreen().catch(() => {}));
  check("no page errors on desktop", errors.length === 0, errors.join(" | "));
  await desktop.close();

  // ---------------- Mobile ----------------
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const m = await open(mobile);
  await m.page.locator('.wp-player-journey button[aria-label="Play"]').tap();
  await card(m.page).waitFor({ timeout: 40_000 });
  const box = await card(m.page).boundingBox();
  const player = await m.page.locator(".wp-player-journey").boundingBox();
  check("mobile: the checkpoint card fits inside the player", box && player && box.x >= player.x && box.x + box.width <= player.x + player.width + 1,
    box && player ? `card ${Math.round(box.width)}×${Math.round(box.height)} in player ${Math.round(player.width)}×${Math.round(player.height)}` : "missing");
  await m.page.screenshot({ path: out + "/mobile-blocked.png" });
  await tapIn(m.page, "[data-testid=drop]");
  await m.page.waitForFunction(() => !document.querySelector(".wp-interaction-continue.wp-interaction-waiting"), null, { timeout: 5000 })
    .catch(() => {});
  check("mobile: the production's own control is reachable by touch while the card is shown",
    await card(m.page).locator(".wp-interaction-waiting").count() === 0);
  const tapAt = await position(m.page);
  await card(m.page).locator("button", { hasText: "Continue" }).tap();
  await card(m.page).waitFor({ state: "hidden" });
  await m.page.waitForTimeout(800);
  check("mobile: touch completes the checkpoint and playback resumes", await position(m.page) > tapAt + 0.3, `${tapAt.toFixed(2)} → ${(await position(m.page)).toFixed(2)} s`);
  await m.page.screenshot({ path: out + "/mobile-resumed.png" });
  check("no page errors on mobile", m.errors.length === 0, m.errors.join(" | "));
  await mobile.close();
} catch (error) {
  check("verification run completed", false, error instanceof Error ? error.message.split("\n").slice(0, 16).join(" / ") : String(error));
} finally {
  await browser.close();
  server.stop();
  writeFileSync(out + "/results.json", JSON.stringify(checks, null, 2));
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`\n${checks.length - failed}/${checks.length} checks passed. Screenshots and results in ${out}/`);
  process.exitCode = failed ? 1 : 0;
}
