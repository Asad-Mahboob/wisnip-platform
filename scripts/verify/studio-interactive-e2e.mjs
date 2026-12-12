// Studio verification of Interactive Timeline authoring in a real browser, against the production server
// build and a local mock Supabase that serves one fake super-administrator session and one working draft.
// No real user, credential or database is involved; nothing is saved or published.
//
// Verifies: the Interactive Timeline panel and validation report, checkpoint/region markers on the master
// timeline, the author policy (scrub/play through checkpoints), "Test as viewer" (blocking, the card in the
// preview, the production's own control, Continue, branch), and that invalid interaction JSON is refused.
//
// Usage (after `npm run build`): node scripts/verify/studio-interactive-e2e.mjs [--port 4441]
import "dotenv/config";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { gravityProduction } from "./interactive-fixture.mjs";

const root = resolve(import.meta.dirname, "../..");
const arg = (name, fallback) => { const i = process.argv.indexOf("--" + name); return i < 0 ? fallback : process.argv[i + 1]; };
const out = "build/studio-interactive-e2e";
mkdirSync(out, { recursive: true });

const bundled = await build({ stdin: { contents: `export { createProduction, createScene } from "./app/production/create.ts";`, resolveDir: root, loader: "ts" },
  bundle: true, platform: "node", format: "esm", write: false, packages: "external" });
const helperFile = join(mkdtempSync(join(tmpdir(), "wisnip-studio-")), "helpers.mjs");
writeFileSync(helperFile, bundled.outputFiles[0].text);
const helpers = await import(pathToFileURL(helperFile).href);
const production = gravityProduction(helpers);

const user = { id: "00000000-0000-4000-8000-0000000000aa", aud: "authenticated", role: "authenticated", email: "bench@example.invalid",
  is_anonymous: false, app_metadata: { provider: "email" }, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" };
const b64url = (value) => Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");
const exp = Math.floor(Date.now() / 1000) + 3600;
const jwt = [b64url({ alg: "HS256", typ: "JWT" }), b64url({ sub: user.id, aud: "authenticated", role: "authenticated", exp }), "sig"].join(".");
const session = { access_token: jwt, token_type: "bearer", expires_in: 3600, expires_at: exp, refresh_token: "fixture", user };

const mock = createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  let body = ""; for await (const chunk of req) body += chunk;
  const json = (value, status = 200) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(value)); };
  const single = /vnd\.pgrst\.object/.test(req.headers.accept ?? "");
  if (url.pathname === "/auth/v1/user") return json(user);
  if (url.pathname.startsWith("/auth/v1/")) return json({});
  if (url.pathname === "/rest/v1/admin_roles") return json(single ? { role: "super_admin" } : [{ role: "super_admin" }]);
  if (url.pathname === "/rest/v1/rpc/studio_load_working") return json({ production, version: 1, publishedRevision: null, versions: [] });
  if (url.pathname === "/rest/v1/rpc/wisnip_can_edit_draft") return json(true);
  if (url.pathname.startsWith("/rest/v1/rpc/")) return json(null);
  return json(single ? null : []);
});
await new Promise((r) => mock.listen(0, "127.0.0.1", r));
const port = Number(arg("port", 4441));
const origin = "http://127.0.0.1:" + port;
const app = spawn(process.execPath, [resolve(root, "node_modules/@react-router/serve/dist/cli.js"), "./build/server/index.js"], {
  cwd: root, stdio: ["ignore", "ignore", "inherit"], windowsHide: true,
  env: { ...process.env, NODE_ENV: "production", PORT: String(port), SUPABASE_URL: "http://127.0.0.1:" + mock.address().port,
    SUPABASE_PUBLISHABLE_KEY: "fixture-key", APP_ORIGIN: origin },
});
for (let i = 0; ; i++) {
  try { if ((await fetch(origin + "/flow")).status < 500) break; } catch { /* starting */ }
  if (i === 150) throw new Error("Production server failed to start");
  await new Promise((r) => setTimeout(r, 200));
}

const checks = [];
const check = (name, ok, detail = "") => { checks.push({ name, ok: !!ok, detail }); console.log((ok ? "PASS " : "FAIL ") + name + (detail ? " — " + detail : "")); };
const browser = await chromium.launch({ executablePath: process.env.WISNIP_EXPORT_CHROMIUM });
try {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  await context.addCookies([{ name: "sb-127-auth-token", value: "base64-" + b64url(session), domain: "127.0.0.1", path: "/" }]);
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(origin + "/admin/studio?id=" + production.id);
  const panel = page.locator('section[aria-label="Interactive Timeline"], [aria-label="Interactive Timeline"]').first();
  await panel.waitFor({ timeout: 120_000 });
  const frame = page.frameLocator("iframe").first();
  await frame.locator("[data-testid=g]").waitFor({ timeout: 120_000 });
  const panelText = await panel.innerText();
  check("Interactive Timeline panel shows the structure", /3 variables · 1 checkpoints/.test(panelText), panelText.split("\n").slice(0, 3).join(" | "));
  check("validation report has no errors", !/error/i.test(panelText.match(/Errors?[^\n]*/)?.[0] ?? ""), "");
  const markers = page.locator('[aria-label="Interactive Timeline markers"]');
  check("master timeline shows checkpoint and region markers", await markers.locator('[aria-label^="Checkpoint"]').count() === 1 && await markers.locator("button").count() === 2);

  const playhead = page.locator('input[aria-label="Master playhead"]');
  const frameNow = async () => Number(await playhead.inputValue());
  const play = () => page.locator('button[aria-label="Play or pause"]').click();
  // Author: scrubbing past the checkpoint into a branch scene is allowed, nothing blocks.
  await playhead.evaluate((input) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "420"); input.dispatchEvent(new Event("input", { bubbles: true })); input.dispatchEvent(new Event("change", { bubbles: true })); });
  await page.waitForTimeout(800);
  check("author policy scrubs anywhere (into the light branch)", await frameNow() === 420 && await frame.locator("[data-testid=branch]").textContent() === "LIGHT WORLD", `frame ${await frameNow()}`);

  // Test as viewer.
  await panel.locator("select").first().selectOption("viewer");
  await page.waitForTimeout(400);
  await page.locator('button[aria-label="Stop"]').click();
  await page.waitForTimeout(400);
  await play();
  await page.locator(".wp-interaction-card").waitFor({ timeout: 30_000 });
  await page.waitForTimeout(800);
  check("viewer test blocks at the checkpoint with the card in the preview", await frameNow() === 195, `frame ${await frameNow()}`);
  check("the panel shows the waiting checkpoint", /Waiting: Drop the ball/.test(await panel.innerText()));
  await page.screenshot({ path: out + "/studio-viewer-blocked.png" });
  {
    const box = await page.locator("iframe").first().boundingBox();
    const inner = await frame.locator("[data-testid=drop]").evaluate((el) => { const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: innerWidth, h: innerHeight }; });
    const target = { x: box.x + inner.x * box.width / inner.w, y: box.y + inner.y * box.height / inner.h };
    await page.mouse.click(target.x, target.y);
    await page.waitForTimeout(500);
    await page.screenshot({ path: out + "/studio-after-drop.png" });
    check("interacting inside the preview keeps the playhead at the checkpoint", await frameNow() === 195 && await page.locator(".wp-interaction-card").count() === 1, `frame ${await frameNow()}`);
  }
  await page.waitForFunction(() => !document.querySelector(".wp-interaction-continue.wp-interaction-waiting"), null, { timeout: 5000 }).catch(() => {});
  const ready = await page.locator(".wp-interaction-continue").getAttribute("aria-disabled") !== "true";
  check("the production's own control satisfies the requirement", ready);
  await page.locator(".wp-interaction-card button", { hasText: "Continue" }).click({ force: true });
  await page.locator(".wp-interaction-card").waitFor({ state: "hidden" });
  await page.waitForTimeout(4500);
  const branch = await frame.locator("[data-testid=branch]").textContent().catch(() => null);
  check("Continue resumes playback and the default gravity routes to the light branch", branch === "LIGHT WORLD", `${branch} at frame ${await frameNow()}`);
  await page.screenshot({ path: out + "/studio-viewer-branch.png" });

  // Invalid JSON is refused with a message; the draft is unchanged.
  await panel.locator("summary", { hasText: "Edit interaction JSON" }).click();
  const editor = panel.locator('textarea[aria-label="Interaction JSON"]');
  const original = await editor.inputValue();
  await editor.fill(original.replace('"sceneId": "experiment"', '"sceneId": "nowhere"'));
  await panel.locator("button", { hasText: "Apply JSON" }).click();
  await page.waitForTimeout(500);
  const after = await panel.innerText();
  check("invalid interaction JSON is refused with an explanation", /nowhere|does not exist|unknown scene|scene/i.test(after) && /3 variables · 1 checkpoints/.test(after));
  check("no page errors in Studio", errors.length === 0, errors.join(" | "));
} catch (error) {
  check("verification run completed", false, error instanceof Error ? error.message.split("\n").slice(0, 6).join(" / ") : String(error));
} finally {
  await browser.close();
  app.kill(); mock.close();
  writeFileSync(out + "/results.json", JSON.stringify(checks, null, 2));
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`\n${checks.length - failed}/${checks.length} checks passed. Screenshots and results in ${out}/`);
  process.exitCode = failed ? 1 : 0;
}
