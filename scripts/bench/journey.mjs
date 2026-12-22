import "dotenv/config";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { writeFileSync, mkdirSync } from "node:fs";
const phase = process.argv[2],
  dir = "node_modules/.cache/journey-" + phase;

mkdirSync(dir, { recursive: true });
const port = phase.startsWith("baseline") ? 4570 : 4571;
const origin = "http://127.0.0.1:" + port;
const server = spawn(
  process.execPath,
  [resolve("scripts/start.mjs"), "./build/server/index.js"],
  {
    cwd:
      process.argv.slice(3).find((arg) => !arg.startsWith("--")) ??
      process.cwd(),
    windowsHide: true,
    stdio: "ignore",
    env: { ...process.env, PORT: String(port), APP_ORIGIN: origin },
  },
);
process.on("exit", () => server.kill());
for (let attempt = 0; attempt < 100; attempt++) {
  if ((await fetch(origin + "/robots.txt").catch(() => null))?.ok) break;
  await new Promise((r) => setTimeout(r, 200));
}

const browser = await chromium.launch({
  args: ["--enable-gpu"],
  executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
});
const url = origin + "/journeys/the-scene-beyond-seen";
try {
  if (process.env.CHECK_UI) {
    for (const width of [1366, 768, 393]) {
      const p = await browser.newPage({
        viewport: { width, height: width === 768 ? 1024 : 852 },
        isMobile: width === 393,
        hasTouch: width === 393,
        colorScheme: "dark",
      });
      const shot = (name) =>
        p.screenshot({ path: dir + "/" + width + "-" + name + ".png" });
      const requests = [];
      p.on("request", (r) => {
        const u = new URL(r.url());
        if (u.pathname.startsWith("/public-production/"))
          requests.push(u.search.split("&")[0].slice(0, 16));
      });
      await p.addInitScript(() => {
        window.gpu = [];
        addEventListener("message", (e) => {
          if (e.data?.type === "wisnip:rendered")
            gpu.push([e.data.gpuTimeMs, e.data.renderTimeMs]);
        });
      });
      await p.goto(url);
      await p.waitForFunction(() => window.wisnipPlaybackDiagnostics);
      // A signed redirect can still be loading after hydration. Fail on decode errors.
      await p.locator(".wp-film-poster img").evaluate((img) => img.decode());
      await shot("hero");
      assert.equal(await p.locator("iframe").count(), 0);
      assert.deepEqual(requests, []);
      assert.equal(await p.evaluate(() => gpu.length), 0);
      const box = await p.locator(".wp-film").boundingBox();
      await p.getByRole("button", { name: "Watch now" }).click();
      const seek = p.locator(".wp-seek");
      await p.waitForFunction(
        () => +document.querySelector(".wp-seek")?.value > 0.2,
      );
      assert.deepEqual(await p.locator(".wp-film").boundingBox(), box);
      const player = p.locator(".wp-player-journey");
      await player.focus();
      await p.keyboard.press("Space");
      await p.locator('[aria-label="Play"]').waitFor();
      await p.keyboard.press("ArrowRight");
      assert(+(await seek.inputValue()) >= 5);
      await seek.fill("25");
      await p.waitForTimeout(500);
      const cc = p.locator('[aria-label="Subtitles"]');
      if ((await cc.getAttribute("aria-pressed")) === "true") await cc.click();
      await cc.click();
      console.log(
        width,
        await seek.inputValue(),
        await cc.getAttribute("aria-pressed"),
        await p.evaluate(() =>
          wisnipPlaybackDiagnostics()
            .slice(-5)
            .map((e) => e.event),
        ),
      );
      await p.locator(".wp-subtitle").waitFor({ timeout: 7000 });
      await p.locator('[aria-label="Toggle fullscreen"]').click();
      await p.waitForFunction(() => document.fullscreenElement);
      await p.evaluate(() => document.exitFullscreen());
      await p.locator('[aria-label="Play"]').click();
      await p.waitForFunction(
        () => +document.querySelector(".wp-seek")?.value > 25.3,
        null,
        { timeout: 20000 },
      );
      await p.waitForTimeout(700);
      await shot("play");
      const info = await p.evaluate(() => ({
        gpu,
        events: wisnipPlaybackDiagnostics().map(
          ({ time, event, detail, position, driftMs, nodes }) => [
            time,
            event,
            detail,
            position,
            driftMs,
            nodes,
          ],
        ),
      }));
      writeFileSync(dir + "/" + width + ".json", JSON.stringify(info));
      console.log(
        width,
        requests,
        info.events.filter(
          (e) => e[1].includes("decoded") || e[1].includes("signal"),
        ),
      );
      await p.locator(".wp-journey-back").click();
      await p.waitForURL("**/journeys");
      await p.waitForTimeout(500);
      const count = await p.evaluate(() => gpu.length);
      await p.waitForTimeout(500);
      assert.equal(await p.evaluate(() => gpu.length), count);
      assert.equal(await p.locator("iframe").count(), 0);
      await p.goBack();
      await p
        .getByRole("button", { name: "Resume", exact: true })
        .click({ timeout: 10000 });
      await p.waitForFunction(
        () => +document.querySelector(".wp-seek")?.value > 25,
      );
      await p.close();
    }
  } else
    for (const mobile of [false, true])
      for (let i = 0; i < (process.env.RESUME_ONLY ? 1 : 5); i++) {
        const ctx = await browser.newContext({
          viewport: mobile
            ? { width: 393, height: 852 }
            : { width: 1366, height: 840 },
          isMobile: mobile,
          hasTouch: mobile,
          colorScheme: "dark",
        });
        const p = await ctx.newPage(),
          c = await ctx.newCDPSession(p);
        await c.send("Performance.enable");
        if (mobile) {
          await c.send("Network.enable");
          await c.send("Emulation.setCPUThrottlingRate", { rate: 4 });
          await c.send("Network.emulateNetworkConditions", {
            offline: false,
            latency: 80,
            downloadThroughput: 1250000,
            uploadThroughput: 500000,
          });
        }
        await p.addInitScript(() => {
          const now = () => performance.now();
          if (self === top && location.protocol === "http:")
            sessionStorage.clear();
          window.stats = { tasks: [], gl: [], audio: [], hash: [], gpu: [] };
          new PerformanceObserver((l) =>
            l
              .getEntries()
              .forEach((e) => stats.tasks.push([e.startTime, e.duration])),
          ).observe({ type: "longtask" });
          for (const [proto, name, key] of [
            [HTMLCanvasElement.prototype, "getContext", "gl"],
            [WebGL2RenderingContext.prototype, "compileShader", "gl"],
            [WebGL2RenderingContext.prototype, "linkProgram", "gl"],
            [AudioBufferSourceNode.prototype, "start", "audio"],
            [globalThis.SubtleCrypto?.prototype, "digest", "hash"],
          ]) {
            if (!proto) continue;
            const orig = proto[name];
            proto[name] = function (...args) {
              const t = now(),
                v = orig.apply(this, args);
              const log = () =>
                stats[key].push([
                  name,
                  t,
                  now() - t,
                  name === "start" ? this.buffer?.duration : undefined,
                ]);
              if (name === "digest") v.then(log);
              else log();
              return v;
            };
          }
          // KHR_parallel_shader_compile completion, including driver wait.
          const proto = WebGL2RenderingContext.prototype;
          const get = proto.getProgramParameter;
          proto.getProgramParameter = function (...args) {
            const result = get.apply(this, args);
            if (args[1] === 0x91b1) {
              stats.shaderPoll ??= { start: now(), count: 0 };
              stats.shaderPoll.count++;
              if (result) stats.shaderPoll.done ??= now();
            }
            return result;
          };
          addEventListener("click", () => (stats.click ??= now()), true);
          addEventListener("message", (e) => {
            if (
              e.data?.type === "wisnip:rendered" &&
              !e.data.handover &&
              e.source ===
                document.querySelector(".wp-player-journey iframe")
                  ?.contentWindow
            ) {
              if (Number.isFinite(e.data.gpuTimeMs))
                stats.gpu.push(e.data.gpuTimeMs);
              stats.frame ??= now();
              if (
                +document.querySelector(".wp-seek")?.value >
                (location.search.includes("t=135") ? 135.01 : 0.01)
              )
                stats.advance ??= now();
            }
          });
        });
        p.on("pageerror", (e) => console.log(e.message.slice(0, 120)));
        for (const visit of process.env.RESUME_ONLY
          ? ["resume"]
          : ["cold", "warm"]) {
          const file = dir + "/" + (mobile ? "mobile" : "desktop") + i + visit;
          // Retain the HTTP cache while starting the same opening scene in this test context.
          if (visit === "warm")
            await c.send("Storage.clearDataForOrigin", { origin, storageTypes: "indexeddb" });
          await p.goto(url + (visit === "resume" ? "?t=135" : ""), {
            waitUntil: "domcontentloaded",
          });

          await p.waitForFunction(() => window.wisnipPlaybackDiagnostics);
          if (visit !== "resume") {
            await p.waitForTimeout(500);
            await p.evaluate(
              () =>
                (stats.posterUrl = document.querySelector(
                  ".wp-film-poster img",
                )?.src),
            );
            await p.getByRole("button", { name: "Watch now", exact: true }).click();
          }
          if (phase.startsWith("baseline") || visit === "resume") {
            await p.waitForFunction(() => stats.frame);
            await p.locator('.wp-player-journey [aria-label="Play"]').click();
          }
          await p
            .waitForFunction(() => stats.advance, null, { timeout: 60000 })
            .catch(async () => {
              console.log(
                await p.evaluate(() => [
                  stats.frame,
                  document.querySelector(".wp-seek")?.value,
                  ...wisnipPlaybackDiagnostics().map((e) => [
                    e.time,
                    e.event,
                    e.detail,
                  ]),
                ]),
              );
              throw Error("no advance");
            });
          const metrics = (
            await c.send("Performance.getMetrics")
          ).metrics.filter((m) =>
            /ScriptDuration|TaskDuration|JSHeapUsedSize|V8Compile/.test(m.name),
          );
          await p.waitForTimeout(2300);
          const result = await p.evaluate(() => ({
            ...stats,
            transfer: performance
              .getEntriesByType("resource")
              .filter((e) => e.responseEnd <= stats.advance)
              .reduce((sum, e) => sum + e.transferSize, 0),
            beforeWatch: performance
              .getEntriesByType("resource")
              .filter(
                (e) =>
                  e.startTime < stats.click &&
                  /public-production|visual-runtime|player-|production-validation/.test(
                    e.name,
                  ),
              ).length,
            poster: performance
              .getEntriesByType("resource")
              .find((e) => e.name === stats.posterUrl)?.transferSize,
            samples: wisnipPlaybackDiagnostics()
              .filter((e) => e.event === "playback-sample")
              .map((e) => [
                e.fps,
                e.quality,
                e.audioCacheBytes,
                e.visualAckLagMs,
              ]),
            diag: wisnipPlaybackDiagnostics().map(
              ({ event, time, driftMs, position }) => [
                event,
                time,
                driftMs,
                position,
              ],
            ),
            ttfb: performance.getEntriesByType("navigation")[0].responseStart,
            network: performance
              .getEntriesByType("resource")
              .filter(
                (e) =>
                  e.name.includes("?manifest") ||
                  e.name.includes("scene=") ||
                  e.name.includes("resolve="),
              )
              .map((e) => [
                e.name.split("?")[1].split("=")[0],
                e.startTime,
                e.responseEnd,
                e.encodedBodySize,
              ]),
          }));
          result.metrics = metrics;
          if (visit === "resume") {
            const scene = await p.evaluate(() =>
              performance
                .getEntriesByType("resource")
                .filter((e) => e.name.includes("public-production"))
                .map((e) => new URL(e.name).searchParams.get("manifest"))
                .filter((v) => v !== null),
            );
            console.log("manifest indices", scene);
            if (!phase.startsWith("baseline")) assert.deepEqual(scene, ["1"]);
          }
          result.frames = await Promise.all(
            p
              .frames()
              .slice(1)
              .map((f) =>
                f
                  .evaluate(() => ({
                    gl: window.stats?.gl,
                    shaderPoll: window.stats?.shaderPoll,
                    hash: window.stats?.hash,
                    offset: performance.timeOrigin,
                  }))
                  .catch(() => null),
              ),
          );
          writeFileSync(file + ".json", JSON.stringify(result));
          console.log(file, result.frame, result.click, result.advance);
          if (!i) await p.screenshot({ path: file + ".png" });
          await p.goto("about:blank");
        }
        await ctx.close();
      }
} finally {
  await browser.close();
  server.kill();
}
