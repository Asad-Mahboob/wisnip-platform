// Renders productions in the real Flow page against a local, in-memory catalogue
// (no Supabase project is contacted), and photographs them at several viewports.
//
//   node scripts/verify/responsive-preview.mjs <out-dir> <summary.json>[+<exploration.json>] ...
//
// Each argument becomes one Flow (in order). Audio is removed and narration
// resources are dropped, so only visuals and subtitles are previewed. Requires a
// production build (npm run build) and WISNIP_FLOW_CHROMIUM or Chrome installed.
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");
const [out, ...specs] = process.argv.slice(2);
if (!out || !specs.length) throw new Error("Usage: responsive-preview.mjs <out-dir> <summary.json>[+<exploration.json>] ...");
mkdirSync(out, { recursive: true });
const executablePath = process.env.WISNIP_FLOW_CHROMIUM ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";

const snapshots = new Map();
function link(production) {
  const document = structuredClone(production);
  document.resources = [];
  for (const scene of document.scenes) scene.audio = [];
  const revisionId = randomUUID();
  snapshots.set(revisionId, document);
  return { productionId: document.id, revisionId };
}
const dependencies = { catalogue: [], productions: [], resources: [] };
const subject = randomUUID();
const taxonomy = [{ id: subject, kind: "subject", slug: "physics", position: 0, parentId: null,
  metadata: { title: "Physics", description: "", visible: true }, dependencies }];
const rows = specs.map((spec, position) => {
  const [summaryFile, explorationFile] = spec.split("+");
  const summary = JSON.parse(readFileSync(summaryFile, "utf8"));
  const links = { summary: link(summary), ...(explorationFile && { exploration: link(JSON.parse(readFileSync(explorationFile, "utf8"))) }) };
  return { id: randomUUID(), kind: "flow", position, slug: "preview-" + position, parentId: null,
    dependencies: { ...dependencies, productions: Object.values(links) },
    metadata: { title: summary.title.replace(/ \(responsive draft\)$/, ""), description: "", artwork: "", subject, topic: null, ...links } };
});

const database = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  const args = body ? JSON.parse(body) : {};
  let result;
  const url = request.url ?? "";
  if (url.endsWith("/public_catalogue")) {
    let matching = [...rows, ...taxonomy].filter(row => args.p_kinds.includes(row.kind));
    if (args.p_entry) matching = matching.filter(row => row.id === args.p_entry);
    result = matching.slice(args.p_offset ?? 0, (args.p_offset ?? 0) + (args.p_limit ?? 100));
  } else if (url.endsWith("/public_catalogue_index")) {
    result = args.p_after ? [] : [...rows, ...taxonomy].map(row => ({ entry_id: row.id, kind: row.kind, slug: row.slug,
      parent_id: row.parentId, title: row.metadata.title, published_at: "2026-01-01T00:00:00Z" }));
  } else if (url.endsWith("/wisnip_discover_flows")) {
    result = rows.filter(row => row.id !== args.p_pin).map((snapshot, index) => ({ snapshot, cutoff: "2026-01-01T00:00:00Z",
      rank_key: ["0", String(index + 1), "0", "0", "0"] }));
  } else if (url.endsWith("/public_production")) {
    result = snapshots.get(args.p_revision);
  } else if (url.endsWith("/wisnip_library_relations")) {
    result = [];
  } else if (url.startsWith("/rest/v1/")) {
    result = [];
  }
  response.writeHead(result === undefined ? 404 : 200, { "Content-Type": "application/json" });
  response.end(JSON.stringify(result ?? { message: "Not in the preview catalogue" }));
});
const listen = server => new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
const databasePort = await listen(database);
const probe = createServer();
const port = await listen(probe);
await new Promise(resolve => probe.close(resolve));
const origin = "http://127.0.0.1:" + port;
const app = spawn(process.execPath, ["scripts/start.mjs", "./build/server/index.js"], {
  env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", SUPABASE_URL: "http://127.0.0.1:" + databasePort,
    SUPABASE_PUBLISHABLE_KEY: "local-preview", APP_ORIGIN: origin },
  stdio: "ignore", windowsHide: true,
});
const sizes = (process.env.SIZES ?? "393x852,360x740,320x568,412x915,1366x840,1920x1080,768x1024")
  .split(",").map(size => size.split("x").map(Number));
const report = [];
try {
  for (let i = 0; i < 150; i++) {
    if ((await fetch(origin + "/flow").catch(() => null))?.ok) break;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  const browser = await chromium.launch({ executablePath, args: ["--autoplay-policy=no-user-gesture-required"] });
  try {
    for (const [index, row] of rows.entries()) {
      for (const [width, height] of sizes) {
        for (const scheme of (process.env.SCHEMES ?? "dark").split(",")) {
          const mobile = width < 760;
          const context = await browser.newContext({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile,
            colorScheme: scheme, deviceScaleFactor: 1 });
          const page = await context.newPage();
          const errors = [];
          page.on("pageerror", error => errors.push(error.message));
          await page.goto(origin + "/flow/" + row.slug, { waitUntil: "load" });
          await page.waitForFunction(() => window.wisnipPlaybackDiagnostics?.().some(e => e.event === "visual-first-frame" && e.mode === "flow"),
            null, { timeout: 30_000 }).catch(() => errors.push("no first frame"));
          const seconds = Number(process.env.AT ?? 9);
          if (seconds) {
            const slider = page.locator(".wp-flow-frame .wp-seek").first();
            await slider.evaluate((element, value) => {
              const input = element;
              const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
              setter.call(input, String(value));
              input.dispatchEvent(new Event("input", { bubbles: true }));
              input.dispatchEvent(new Event("change", { bubbles: true }));
            }, seconds).catch(() => {});
          }
          // PAUSE=1 captures the paused state (on phones: the audio control above the play button).
          if (process.env.PAUSE) await page.locator(".wp-flow-frame .wp-flow-play").first().evaluate(button => button.click()).catch(() => {});
          await page.waitForTimeout(1500);
          const name = `${index}-${width}x${height}-${scheme}${process.env.PAUSE ? "-paused" : ""}.png`;
          await page.screenshot({ path: out + "/" + name });
          const geometry = await page.evaluate(() => {
            const box = selector => { const b = document.querySelector(selector)?.getBoundingClientRect(); return b && [b.x, b.y, b.width, b.height].map(Math.round); };
            return { frame: box(".wp-flow-frame"), iframe: box(".wp-flow-frame iframe"), meta: box(".wp-flow-meta"), caption: box(".wp-flow-caption") };
          });
          // PROBE: an expression evaluated in the page, e.g. to read computed styles while debugging layout.
          if (process.env.PROBE) console.log("probe", JSON.stringify(await page.evaluate(process.env.PROBE).catch(error => String(error))));
          report.push({ flow: row.metadata.title, width, height, scheme, name, geometry, errors });
          console.log(name, JSON.stringify(geometry), errors.join(" | "));
          await context.close();
        }
      }
    }
  } finally {
    await browser.close();
  }
} finally {
  app.kill();
  database.close();
  writeFileSync(out + "/report.json", JSON.stringify(report, null, 1));
}
