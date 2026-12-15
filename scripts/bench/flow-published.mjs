import "dotenv/config";
import { execFileSync, spawn } from "node:child_process";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { writeFileSync, mkdirSync } from "node:fs";
const phase = process.argv[2],
  dir = "node_modules/.cache/flow-" + phase;
const feed = process.argv.includes("--feed");
mkdirSync(dir, { recursive: true });
const port = phase === "before" ? 4521 : 4522;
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
if (process.env.FLOW_LIGHTHOUSE) {
  for (let trial = 0; trial < (feed ? 5 : 1); trial++) {
    for (const form of ["mobile", "desktop"]) {
      execFileSync(
        process.execPath,
        [
          process.env.FLOW_LIGHTHOUSE,
          origin + (feed ? "/flow" : "/flow/nature-of-matter"),
          "--only-categories=performance",
          "--quiet",
          "--chrome-flags=--headless --no-first-run",
          "--output=json",
          "--output-path=" + dir + "/" + form + (feed ? trial : "") + ".lh.json",
          ...(form === "desktop" ? ["--preset=desktop"] : []),
        ],
        { windowsHide: true, stdio: "inherit", timeout: 130000 },
      );
    }
  }
  if (!feed) process.exit(0);
}
const browser = await chromium.launch({
  executablePath:
    process.env.WISNIP_EXPORT_CHROMIUM ??
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
  args: ["--autoplay-policy=no-user-gesture-required"],
});
try {
  if (process.argv.includes("--verify-layout")) {
    for (const [width, height] of [
      [320, 568],
      [360, 640],
      [844, 390],
      [390, 780],
      [412, 915],
      [768, 1024],
      [1024, 768],
      [1280, 720],
      [1440, 900],
      [1920, 1080],
    ]) {
      const context = await browser.newContext({
        viewport: { width, height },
        isMobile: width < 760,
        hasTouch: width < 900,
        colorScheme: width === 390 ? "dark" : "light",
      });
      const page = await context.newPage();
      await page.goto(origin + "/flow/nature-of-matter");
      await page.waitForFunction(() =>
        window
          .wisnipPlaybackDiagnostics?.()
          .some((e) => e.event === "visual-first-frame" && e.mode === "flow"),
      );
      await page.waitForTimeout(1300);
      await page.screenshot({ path: dir + "/layout-" + width + ".png" });
      const info = await page.evaluate(() => {
        const rect = (s) => document.querySelector(s).getBoundingClientRect();
        const box = rect(".wp-flow-frame"),
          footer = rect(".wp-flow-caption"),
          row = rect(".wp-flow-row"),
          nav = rect(".wp-bottom"),
          right = rect(".wp-flow-right-page");
        // The host sizes the sandbox to the production's authored dimensions.
        const sandbox = document.querySelector(".wp-flow-frame iframe");
        return {
          width: box.width,
          height: box.height,
          ratio: box.width / box.height,
          production: sandbox.width / sandbox.height,
          panels:
            !right.width ||
            (Math.abs(right.width - box.width) < 1 &&
              Math.abs(right.height - box.height) < 1),
          fits:
            box.y >= rect(".wp-top").bottom &&
            box.bottom <= footer.y + 1 &&
            footer.bottom <= row.bottom &&
            row.bottom <= (nav.height ? nav.y : innerHeight) + 1,
          overflow:
            document.documentElement.scrollWidth > innerWidth ||
            document.documentElement.scrollHeight > innerHeight + 1,
        };
      });
      console.log(width, height, JSON.stringify(info));
      if (
        !info.fits ||
        info.overflow ||
        !info.panels ||
        !(Math.abs(info.ratio - info.production) < 0.002)
      )
        process.exitCode = 1;
      await context.close();
    }
  } else
    for (const width of [393, 1366])
      for (const slug of feed ? ["feed"] : ["nature-of-matter", "the-weight-of-the-light"])
        for (let trial = 0; trial < (feed ? 5 : 3); trial++) {
          const mobile = width === 393,
            context = await browser.newContext({
              viewport: { width, height: mobile ? 852 : 840 },
              isMobile: mobile,
              hasTouch: mobile,
              colorScheme: trial === 1 ? "dark" : "light",
            });
          const page = await context.newPage(),
            cdp = await context.newCDPSession(page);
          await cdp.send("Performance.enable");
          await cdp.send("Network.enable");
          if (mobile) {
            await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
            await cdp.send("Network.emulateNetworkConditions", {
              offline: false,
              latency: 80,
              downloadThroughput: 1250000,
              uploadThroughput: 500000,
            });
          }
          await page.addInitScript(() => {
            window.tasks = [];
            new PerformanceObserver((l) =>
              tasks.push(
                ...l
                  .getEntries()
                  .map((e) => [
                    e.startTime,
                    e.duration,
                    e.attribution[0]?.containerName,
                  ]),
              ),
            ).observe({ type: "longtask" });
            window.acks = [];
            window.nextAdvance = 0;
            window.firstAdvance = null;
            addEventListener("message", (e) => {
              if (
                e.data?.type === "wisnip:rendered" &&
                e.source ===
                  document.querySelector(".wp-flow-frame iframe")?.contentWindow
              ) {
                acks.push(performance.now());
                if (!e.data.handover && window.firstAdvance === null &&
                    Number(document.querySelector('.wp-flow-frame .wp-seek')?.value) > 0.01)
                  window.firstAdvance = acks.at(-1);
              }
              if (e.data?.type === "wisnip:rendered" && !e.data.handover) {
                const card = document.querySelectorAll(".wp-flow-frame")[1];
                if (
                  card?.querySelector("iframe")?.contentWindow === e.source &&
                  Number(card?.querySelector(".wp-seek")?.value) > 0.01
                )
                  window.nextAdvance = performance.now();
              }
            });
          });
          for (const temp of ["cold", "warm"]) {
            const name =
                dir + "/" + width + "-" + slug + "-" + trial + "-" + temp,
              trace = [],
              requests = [],
              tracing = !trial && temp === "cold";
            const record = (e) =>
              requests.push([
                e.request.url.split("?")[0],
                e.initiator.type,
                e.frameId,
                e.timestamp,
              ]);
            cdp.on("Network.requestWillBeSent", record);
            if (tracing) {
              cdp.on("Tracing.dataCollected", (e) => trace.push(...e.value));
              await cdp.send("Tracing.start", {
                categories:
                  "devtools.timeline,v8,blink.user_timing,gpu,disabled-by-default-v8.cpu_profiler",
              });
            }
            await page.goto(origin + (feed ? "/flow" : "/flow/" + slug), {
              waitUntil: "domcontentloaded",
            });
            await page
              .waitForFunction(() => acks.length > 2, null, { timeout: feed ? 12000 : 18000 })
              .catch(() => {});
            await page.waitForTimeout(3600);
            if (tracing) {
              const end = new Promise((r) =>
                cdp.once("Tracing.tracingComplete", r),
              );
              await cdp.send("Tracing.end");
              await end;
              writeFileSync(name + ".trace.json", JSON.stringify(trace));
              await page.screenshot({ path: name + ".png" });
            }
            cdp.off("Network.requestWillBeSent", record);
            const data = await page.evaluate(() => ({
              geometry: [
                ".wp-top",
                ".wp-flow-row",
                ".wp-flow-frame",
                ".wp-flow-caption",
                ".wp-bottom",
              ].map((s) => document.querySelector(s)?.getBoundingClientRect()),
              tasks,
              acks,
              firstAdvance: window.firstAdvance,
              diagnostics: window.wisnipPlaybackDiagnostics?.(),
              frames: [...document.querySelectorAll("iframe")].map((f) =>
                f.closest(".wp-flow-frame") ? "summary" : "other",
              ),
              resources: performance
                .getEntriesByType("resource")
                .map((e) => [
                  e.name.split("?")[0],
                  e.startTime,
                  e.duration,
                  e.transferSize,
                ]),
              paint: performance.getEntriesByType("paint"),
              ttfb: performance.getEntriesByType("navigation")[0].responseStart,
              title: document.title,
              entry: document.querySelector(".wp-flow-row")?.innerText.slice(0, 100),
            }));
            data.requests = requests;
            data.metrics = Object.fromEntries(
              (await cdp.send("Performance.getMetrics")).metrics.map((m) => [
                m.name,
                m.value,
              ]),
            );
            if (temp === "warm") {
              const second = page.locator(".wp-flow-frame").nth(1);
              if (await second.count()) {
                const since = await second.evaluate((el) => {
                  el.scrollIntoView({ block: "center", behavior: "instant" });
                  return performance.now();
                });
                data.switchMs = await page
                  .waitForFunction(
                    (since) => {
                      return window.nextAdvance > since
                        ? window.nextAdvance - since
                        : false;
                    },
                    since,
                    { timeout: 12000 },
                  )
                  .then((h) => h.jsonValue())
                  .catch(() => null);
              }
            }
            writeFileSync(name + ".json", JSON.stringify(data));
            console.log(
              name,
              data.title,
              data.acks[0],
              data.frames,
              data.tasks.length,
            );
          }
          await context.close();
        }
} finally {
  await browser.close();
  server.kill();
}
