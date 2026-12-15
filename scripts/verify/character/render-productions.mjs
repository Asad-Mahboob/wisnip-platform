// Renders frames of the character demonstration productions through Wisnip's real production path:
// the export renderer (ProductionRuntime + VisualPreview + sandboxed visual runtime + the
// character extension), exactly as MP4/image export and AI visual inspection see them.
//
//   node scripts/verify/character/render-productions.mjs <out-dir> [width height]
// Requires `npm run build:visual` and WISNIP_EXPORT_CHROMIUM (or Chrome at the default path).
import "dotenv/config";
import { build } from "esbuild";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(import.meta.dirname, "../../..");
const [out = "build/character-frames", width = "1280", height = "720"] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
process.env.WISNIP_EXPORT_CHROMIUM ??= "C:/Program Files/Google/Chrome/Application/chrome.exe";
const bundled = await build({ entryPoints: [resolve(root, "app/export/render.server.ts")], bundle: true, platform: "node", format: "esm",
  write: false, packages: "external", target: "node22" });
mkdirSync(resolve(root, "node_modules/.cache/character-render"), { recursive: true });
const file = resolve(root, "node_modules/.cache/character-render/render.mjs");
writeFileSync(file, bundled.outputFiles[0].text);
const { captureFrames } = await import(pathToFileURL(file).href);

const read = (path) => JSON.parse(readFileSync(resolve(root, path), "utf8"));
const resources = [read("content/characters/mirei-hoshikawa.resource.json"), read("content/characters/bright-greeting.animation.resource.json")];
const jobs = [
  ["hello-sunset", read("content/characters/demos/mirei-hello-sunset.production.json"), [15, 60, 105, 150, 180, 230, 260, 300, 345, 400, 470, 520, 600, 690]],
  ["two-instances", read("content/characters/demos/mirei-two-instances.production.json"), [0, 45, 90, 150, 210]],
];
const report = {};
for (const [name, production, frames] of jobs) {
  const started = Date.now();
  const captured = await captureFrames(production, frames, { width: Number(width), height: Number(height) }, resources, {},
    AbortSignal.timeout(600_000), { format: "png", analyze: true, maxFrames: 20, frameTimeoutMs: 60_000 });
  const list = captured.frames ?? captured;
  report[name] = { ms: Date.now() - started, errors: captured.errors, frames: [] };
  for (const frame of list) {
    writeFileSync(join(out, `${name}-${String(frame.frame).padStart(4, "0")}.png`), frame.image);
    report[name].frames.push({ frame: frame.frame, renderMs: frame.renderMs, stats: frame.stats, drawCalls: frame.runtime?.drawCalls, shaderErrors: frame.runtime?.shaderErrors });
  }
  if (captured.contactSheet) writeFileSync(join(out, `${name}-sheet.png`), captured.contactSheet);
  console.log(name, report[name].ms, "ms", list.length, "frames", JSON.stringify(captured.errors ?? []).slice(0, 1500));
}
writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2));
