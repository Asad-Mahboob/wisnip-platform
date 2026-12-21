import "dotenv/config";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { writeFileSync, mkdirSync } from "node:fs";
const phase = process.argv[2],
  dir = "node_modules/.cache/home-" + phase;

mkdirSync(dir, { recursive: true });
const port = process.env.HOME_HISTORY ? 4612 : phase.startsWith("baseline") ? 4610 : 4611;
const origin = "http://127.0.0.1:" + port;
const server = spawn(process.execPath, [resolve("scripts/start.mjs"), "./build/server/index.js"], {
  cwd: process.argv.slice(3).find((arg) => !arg.startsWith("--")) ?? process.cwd(),
  windowsHide: true,
  stdio: "ignore",
  env: { ...process.env, PORT: String(port), APP_ORIGIN: origin },
});
process.on("exit", () => server.kill());
for (let attempt = 0; attempt < 100; attempt++) {
  if ((await fetch(origin + "/robots.txt").catch(() => null))?.ok) break;
  await new Promise((r) => setTimeout(r, 200));
}

const browser = await chromium.launch({
  args: ["--enable-gpu"],
  executablePath: process.env.WISNIP_FLOW_CHROMIUM ?? "C:/Program Files/Google/Chrome/Application/chrome.exe",
});

try {
  const { execFileSync } = await import("node:child_process");
  const url = origin + "/";
  if (!process.env.HOME_HISTORY)
    for (const width of [1366, 393, 1920, 1024, 768, 360]) {
      const p = await browser.newPage({
        viewport: { width, height: width === 768 ? 1024 : width === 1920 ? 1080 : 852 },
        isMobile: width < 600,
        hasTouch: width < 800,
        colorScheme: "dark",
      });
      await p.addInitScript(() => {
        window.contexts = [];
        const proto = HTMLCanvasElement.prototype,
          orig = proto.getContext;
        proto.getContext = function (type, ...args) {
          contexts.push(type);
          return orig.call(this, type, ...args);
        };
        window.audioCount = 0;
        window.AudioContext = class extends AudioContext {
          constructor(...args) {
            super(...args);
            window.audioCount++;
          }
        };
      });
      p.on("pageerror", (e) => console.log(e.message.slice(0, 160)));
      await p.goto(url, { waitUntil: "networkidle" });
      await p.screenshot({ path: dir + "/" + width + ".png", fullPage: width >= 600 });
      const stats = await p.evaluate(() => ({
        contexts,
        audioCount,
        scroll: document.documentElement.scrollWidth,
        frames: document.querySelectorAll("iframe").length,
        body: document.body.innerText,
        resources: [
          ...performance.getEntriesByType("navigation"),
          ...performance.getEntriesByType("resource"),
        ].map((r) => [new URL(r.name).pathname, r.transferSize]),
      }));
      console.log(
        width,
        stats.scroll,
        stats.resources.length,
        stats.resources.reduce((a, e) => a + e[1], 0),
        stats.contexts,
        stats.audioCount,
        stats.frames,
      );
      if (width === 1366) console.log(stats.body.slice(0, 500));
      writeFileSync(dir + "/" + width + ".json", JSON.stringify(stats));
      await p.close();
    }
  if (process.env.HOME_HISTORY) {
    const { createClient } = await import("@supabase/supabase-js");
    const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_PUBLISHABLE_KEY);
    const { data } = await db
      .rpc("public_catalogue", {
        p_kinds: ["flow", "journey-item"],
        p_limit: 24,
        p_offset: 0,
        p_entry: null,
        p_parent: null,
        p_query: "",
        p_topic: null,
        p_subject: null,
        p_presentation: null,
        p_latest: false,
      })
      .throwOnError();
    const episode = data.find((row) => row.kind === "journey-item");
    const key = "wisnip-position-" + episode.id + "-" + episode.metadata.production.revisionId;
    for (const width of [1366, 768, 393, 360]) {
      const p = await browser.newPage({
        viewport: { width, height: width === 768 ? 1024 : 852 },
        isMobile: width < 600,
        hasTouch: width < 800,
        colorScheme: "dark",
      });
      p.on("pageerror", (e) => console.log(e.message.slice(0, 170)));
      await p.goto(url, { waitUntil: "networkidle" });
      await p.evaluate((key) => sessionStorage.setItem(key, "83"), key);
      await p.reload({ waitUntil: "networkidle" });
      const cards = p.locator(".wp-rail a:has(progress)");
      await cards.first().waitFor();
      assert.equal(await cards.count(), 1);
      const box = await cards.first().locator(".wp-thumb").boundingBox();
      console.log(width, box);
      assert.ok(box.width <= 313 && Math.abs(box.width / box.height - 16 / 9) < 0.01);
      await p.screenshot({ path: dir + "/resume-" + width + ".png", fullPage: width >= 600 });
      if (width === 1366 || width === 393) {
        await p.evaluate((rows) => {
          for (const row of rows)
            if (row.kind === "flow")
              sessionStorage.setItem(
                "wisnip-position-guest-" + row.id + "-" + row.metadata.summary.revisionId,
                "37",
              );
        }, data);
        await p.reload({ waitUntil: "networkidle" });
        assert.equal(await cards.count(), 3);
        await p.screenshot({ path: dir + "/multiple-" + width + ".png", fullPage: width >= 600 });
        await p.locator(".wp-premiere-actions a").first().click();
        await p.waitForURL("**/journeys/**");
        console.log("resume", p.url());
        await p
          .waitForFunction(() => Number(document.querySelector(".wp-seek")?.value) > 83.1, null, {
            timeout: 45000,
          })
          .catch(async (e) =>
            console.log("resume failure", e.message, (await p.locator("body").innerText()).slice(0, 400)),
          );
        console.log(
          "player position",
          await p
            .locator(".wp-seek")
            .first()
            .inputValue({ timeout: 1000 })
            .catch(() => "none"),
        );
        await p.screenshot({ path: dir + "/playing-" + width + ".png" });
        if (width === 1366)
          for (const [selector, path] of [
            [".wp-discovery-flow", "/flow/"],
            ['a[href="/journeys"]', "/journeys"],
            ['a[href="/library"]', "/library"],
          ]) {
            await p.goto(url, { waitUntil: "networkidle" });
            await p.locator(selector).first().click();
            await p.waitForURL("**" + path + "**");
            await p.waitForTimeout(1500);
            console.log(path, (await p.locator("body").innerText()).slice(0, 145));
          }
      }
      await p.close();
    }
  }
  await browser.close();
  if (!process.env.SKIP_LH)
    for (let n = 0; n < 3; n++)
      for (const device of ["mobile", "desktop"]) {
        const path = dir + "/" + device + n + ".lh.json";
        execFileSync(
          process.execPath,
          [
            resolve("node_modules/.cache/home-tools/node_modules/lighthouse/cli/index.js"),
            url,
            "--only-categories=performance,accessibility",
            "--quiet",
            "--chrome-flags=--headless --no-first-run",
            "--output=json",
            "--output-path=" + path,
            ...(device === "desktop" ? ["--preset=desktop"] : []),
          ],
          { windowsHide: true, timeout: 130000 },
        );
        const { readFileSync } = await import("node:fs");
        const r = JSON.parse(readFileSync(path));
        console.log(
          device,
          n,
          r.categories.performance.score,
          r.categories.accessibility.score,
          [
            "largest-contentful-paint",
            "total-blocking-time",
            "cumulative-layout-shift",
            "total-byte-weight",
          ].map((k) => r.audits[k].numericValue),
        );
      }
} finally {
  await browser.close();
  server.kill();
}
