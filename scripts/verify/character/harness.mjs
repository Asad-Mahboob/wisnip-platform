// node scripts/verify/character/harness.mjs <out-dir> <shots.json>
// Bundles harness-entry.ts and renders each shot in headless Chrome (GPU via ANGLE/SwiftShader).
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { resolve } from "node:path";

const [out, shotsFile] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const shots = JSON.parse(readFileSync(shotsFile, "utf8"));
const bundle = await build({ entryPoints: [resolve(import.meta.dirname, "harness-entry.ts")], bundle: true, write: false, format: "iife", target: "es2022" });
const html = `<!doctype html><html><body style="margin:0"><script>${bundle.outputFiles[0].text.replace(/<\/script/g, "<\\/script")}</script></body></html>`;
const server = createServer((req, res) => { res.writeHead(200, { "Content-Type": "text/html" }); res.end(html); });
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await chromium.launch({ executablePath: process.env.WISNIP_FLOW_CHROMIUM ?? "C:/Program Files/Google/Chrome/Application/chrome.exe",
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const page = await browser.newPage();
page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") console.log("[page]", m.text()); });
page.on("pageerror", (e) => console.log("[pageerror]", e.message));
await page.goto(`http://127.0.0.1:${server.address().port}/`);
await page.waitForFunction(() => window.harnessReady);
for (const [name, shot] of Object.entries(shots)) {
  const started = Date.now();
  const url = await page.evaluate((s) => window.renderShot(s), shot);
  writeFileSync(`${out}/${name}.png`, Buffer.from(url.split(",")[1], "base64"));
  const diagnostics = await page.evaluate(() => window.lastDiagnostics);
  console.log(name, Date.now() - started, "ms", JSON.stringify(diagnostics));
}
await browser.close();
server.close();
