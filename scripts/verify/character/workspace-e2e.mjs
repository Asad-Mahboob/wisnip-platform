// Character workspace verification in a real browser, against the production server build and a local
// mock Supabase serving one fake super-administrator session and the reference character resources.
// No real user, credential or database is involved; "saves" are captured by the mock.
//
// Verifies: the workspace opens from ?resource= (URL carries the revision for the assistant), the
// viewport renders through the sandboxed runtime and reports measured diagnostics, hierarchy →
// inspector editing (undo, Data document scope, Visual/Code/Split), expression/clip/dialogue previews,
// viewport toggles, saving a revision, server-side semantic validation, and that a public page never
// downloads the character runtime.
//
// Usage (after `npm run build`): node scripts/verify/character/workspace-e2e.mjs [out-dir]
import "dotenv/config";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { chromium } from "playwright-core";

const root = resolve(import.meta.dirname, "../../..");
const out = process.argv[2] ?? "build/character-workspace-e2e";
mkdirSync(out, { recursive: true });
const read = (path) => JSON.parse(readFileSync(resolve(root, path), "utf8"));
const mirei = read("content/characters/mirei-hoshikawa.resource.json");
const greeting = read("content/characters/bright-greeting.animation.resource.json");
const documents = [mirei, greeting];
const empty = read("content/characters/demos/mirei-hello-sunset.production.json");
empty.resources = [];
empty.scenes = [{ ...empty.scenes[0], visuals: [] }];
const saves = [];

const user = { id: "00000000-0000-4000-8000-0000000000aa", aud: "authenticated", role: "authenticated", email: "bench@example.invalid",
  is_anonymous: false, app_metadata: { provider: "email" }, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" };
const b64url = (value) => Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");
const exp = Math.floor(Date.now() / 1000) + 3600;
const jwt = [b64url({ alg: "HS256", typ: "JWT" }), b64url({ sub: user.id, aud: "authenticated", role: "authenticated", exp }), "sig"].join(".");
const session = { access_token: jwt, token_type: "bearer", expires_in: 3600, expires_at: exp, refresh_token: "fixture", user };
const row = (document) => ({ id: document.id, revision_id: document.revisionId, created_at: document.createdAt, name: document.name, kind: document.kind,
  target: document.target, parameters: document.parameters, source_type: document.source.type, mime_type: null, archived: false });

const mock = createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  let body = ""; for await (const chunk of req) body += chunk;
  const json = (value, status = 200) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(value)); };
  const single = /vnd\.pgrst\.object/.test(req.headers.accept ?? "");
  if (url.pathname === "/auth/v1/user") return json(user);
  if (url.pathname.startsWith("/auth/v1/")) return json({});
  if (url.pathname === "/rest/v1/admin_roles") return json(single ? { role: "super_admin" } : [{ role: "super_admin" }]);
  if (url.pathname === "/rest/v1/rpc/admin_production_list") return json([]);
  if (url.pathname === "/rest/v1/rpc/studio_load_working") return json({ production: empty, version: 1, versions: [] });
  if (url.pathname === "/rest/v1/rpc/admin_resource_revisions") {
    const filter = JSON.parse(body || "{}").p_resource;
    return json(documents.filter((document) => !filter || document.id === filter).map(row));
  }
  if (url.pathname === "/rest/v1/rpc/studio_save_resource_v2") {
    const { p_document } = JSON.parse(body);
    saves.push(p_document);
    documents.push(p_document);
    return json({ resourceId: p_document.id, revisionId: p_document.revisionId, deduplicated: false });
  }
  if (url.pathname === "/rest/v1/resource_revisions") {
    const id = url.searchParams.get("id")?.replace(/^eq\./, ""), resourceId = url.searchParams.get("resource_id")?.replace(/^eq\./, "");
    const found = documents.find((document) => document.revisionId === id && document.id === resourceId);
    return json(single ? (found ? { document: found } : null) : found ? [{ document: found }] : []);
  }
  if (url.pathname.startsWith("/rest/v1/rpc/")) return json(null);
  return json(single ? null : []);
});
await new Promise((r) => mock.listen(0, "127.0.0.1", r));
const nativeGpu = process.env.WISNIP_PREVIEW_GPU === "native";
const port = nativeGpu ? 4452 : 4451;
const origin = "http://127.0.0.1:" + port;
const serverRoot = resolve(process.argv[3] ?? root);
const app = spawn(process.execPath, [resolve(root, "node_modules/@react-router/serve/dist/cli.js"), "./build/server/index.js"], {
  cwd: serverRoot, stdio: ["ignore", "ignore", "inherit"], windowsHide: true,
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
const browser = await chromium.launch({ executablePath: process.env.WISNIP_EXPORT_CHROMIUM ?? "C:/Program Files/Google/Chrome/Application/chrome.exe",
  // Keep the Windows compositor and emulated page at the same density for iframe hit testing.
  args: nativeGpu ? ["--enable-gpu", "--force-device-scale-factor=" + (process.env.PREVIEW_DPR || 1)] : ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
try {
  // Fresh contexts and real HTTP transfer sizes avoid comparing unstable Vite chunk names.
  const traffic = {};
  for (const route of ["/flow", "/journeys"]) {
    const tab = await browser.newPage();
    const response = await tab.goto(origin + route, { waitUntil: "networkidle" });
    check(route + " loads", response.ok() && new URL(tab.url()).pathname === route);
    const entries = await tab.evaluate(() => ["navigation", "resource"].flatMap(type =>
      performance.getEntriesByType(type).map(({ name, transferSize, encodedBodySize }) =>
        ({ path: new URL(name).pathname, transferSize, encodedBodySize }))));
    traffic[route] = entries;
    check(route + " excludes character assets", !entries.some(e => /character-runtime|character-workspace/.test(e.path)));
    console.log(route, entries.length, entries.reduce((sum, e) => sum + e.transferSize, 0));
    await tab.close();
  }
  writeFileSync(out + "/traffic.json", JSON.stringify(traffic, null, 2));
  if (process.env.WISNIP_HARU) {
    const { verifyHaru } = await import("./haru.mjs");
    await verifyHaru({ browser, origin, out, documents, cookie: "base64-" + b64url(session), check, studio: empty.id });
  } else if (process.env.WISNIP_PREVIEW_CHECK) {
    const { verifyPreview } = await import("./preview-quality.mjs");
    await verifyPreview({ browser, origin, out, documents, cookie: "base64-" + b64url(session), check });
  } else if (!process.argv[3]) await verifyWorkspace();

  async function verifyWorkspace() {
    const context = await browser.newContext({ viewport: { width: 1680, height: 1050 } });
    await context.addCookies([{ name: "sb-127-auth-token", value: "base64-" + b64url(session), domain: "127.0.0.1", path: "/" }]);
    const page = await context.newPage();
    page.setDefaultTimeout(90_000);
    const errors = [];
    const runtimeRequests = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (request) => { if (/character-runtime/.test(request.url())) runtimeRequests.push(request.url()); });

    await page.goto(origin + "/admin/resources?resource=" + mirei.id);
    await page.getByRole("navigation", { name: "Character hierarchy" }).waitFor();
    check("workspace opens a character from ?resource=", true);
    await page.waitForFunction((revision) => new URL(location.href).searchParams.get("revision") === revision, mirei.revisionId);
    check("URL records the open revision (assistant page context)", true);
    await page.getByRole("button", { name: "Visual", exact: true }).click();
    await page.getByText("Character triangles").waitFor({ timeout: 120_000 });
    check("viewport renders through the sandbox and reports diagnostics", true);
    check("character runtime downloaded on demand for the character", runtimeRequests.length >= 1, runtimeRequests.join(", "));
    const metrics = await page.getByRole("complementary", { name: "Inspector" }).locator("dl").innerText();
    writeFileSync(out + "/diagnostics.txt", metrics);
    await page.waitForTimeout(1200);
    await page.screenshot({ path: out + "/workspace-overview.png" });

    for (const [name, width, height] of [["laptop", 1280, 720], ["assistant", 1280, 800], ["mobile", 390, 844]]) {
      await page.setViewportSize({ width, height });
      if (name === "assistant") {
        await page.getByLabel("Open AI assistant", { exact: true }).click();
        await page.getByLabel("AI assistant panel", { exact: true }).waitFor();
      }
      await page.waitForTimeout(900);
      const box = await page.locator('[aria-label^="Character viewport"]').boundingBox();
      check(name + " viewport fits", box.width >= 250 && box.height >= 200 && box.x + box.width <= width
        && await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), JSON.stringify(box));
      await page.screenshot({ path: out + "/workspace-" + name + ".png" });
      if (name === "assistant") await page.getByRole("button", { name: "Close AI assistant", exact: true }).first().click();
    }
    await page.setViewportSize({ width: 1680, height: 1050 });
    await page.getByRole("combobox", { name: "Gaze" }).selectOption({ value: "" });
    for (const [label, name] of [["Side", "side"], ["¾", "angle"], ["Front", "front"]]) {
      await page.getByRole("button", { name: label, exact: true }).click();
      await page.waitForTimeout(800);
      await page.locator('[aria-label^="Character viewport"]').screenshot({ path: out + "/" + name + ".png" });
    }

    await page.getByRole("combobox", { name: "Gaze" }).selectOption("camera");
    const timeline = page.getByRole("slider", { name: "Timeline position" });
    const speed = page.getByLabel("Playback speed");
    const duration = Number(await timeline.getAttribute("max"));
    await speed.selectOption("2");
    check("double speed halves clip duration", Number(await timeline.getAttribute("max")) === duration / 2);
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await page.waitForFunction(() => Number(document.querySelector('[aria-label="Timeline position"]').value) > 0);
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    await page.waitForTimeout(300);
    const paused = await timeline.inputValue();
    await page.waitForTimeout(400);
    check("timeline holds while paused", await timeline.inputValue() === paused);
    await page.getByRole("button", { name: "Start", exact: true }).click();
    await speed.selectOption("1");
    // Face framing with an expression and a dialogue test line.
    await page.getByRole("combobox", { name: "Framing" }).selectOption("face");
    await page.getByRole("navigation", { name: "Character hierarchy" }).getByRole("button", { name: "happy", exact: true }).click();
    await page.getByRole("textbox", { name: "Dialogue test line" }).fill("Let's find out together!");
    await page.getByText(/Estimated visemes \(\d+ keys\)/).waitFor();
    check("dialogue preview labels text-estimated lip sync", true);
    await page.getByRole("slider", { name: "Timeline position" }).fill("0.9");
    await page.waitForTimeout(1500);
    await page.screenshot({ path: out + "/workspace-face-dialogue.png" });

    // Walk cycle with skeleton overlay, three-quarter view.
    await page.getByRole("combobox", { name: "Framing" }).selectOption("full");
    await page.getByRole("textbox", { name: "Dialogue test line" }).fill("");
    await page.getByRole("combobox", { name: "Clip" }).selectOption("walk");
    await page.getByRole("button", { name: "¾" }).click();
    await page.getByRole("button", { name: "Skeleton" }).click();
    await page.getByRole("slider", { name: "Timeline position" }).fill("0.4");
    await page.waitForTimeout(1500);
    await page.screenshot({ path: out + "/workspace-walk-skeleton.png" });
    await page.getByRole("button", { name: "Skeleton" }).click();

    // Edit: hair colour through the inspector, then undo/redo and the Data document scope.
    await page.getByRole("navigation", { name: "Character hierarchy" }).getByRole("button", { name: "Hair" }).click();
    await page.getByLabel("Colour", { exact: true }).fill("#7a3fb0");
    await page.getByRole("button", { name: "Undo" }).waitFor({ state: "visible" });
    check("inspector edit records an undo step", await page.getByRole("button", { name: "Undo" }).isEnabled());
    await page.getByRole("button", { name: "Undo" }).click();
    check("undo restores original colour", await page.getByLabel("Colour", { exact: true }).inputValue() !== "#7a3fb0");
    await page.getByRole("button", { name: "Redo" }).click();
    await page.getByRole("button", { name: "Library", exact: true }).click();
    await page.getByLabel("Search resources").fill("Mirei");
    let guarded = false;
    page.once("dialog", async dialog => { guarded = dialog.message().includes("unsaved"); await dialog.dismiss(); });
    await page.getByRole("button", { name: "+ New resource", exact: true }).click();
    check("cancel replacement preserves dirty character", guarded && await page.getByLabel("Colour", { exact: true }).inputValue() === "#7a3fb0");
    await page.getByRole("button", { name: "Library", exact: true }).click();
    await page.getByRole("button", { name: "Split", exact: true }).click();
    await page.getByRole("combobox", { name: "Resource editor scope" }).selectOption("data");
    const dataText = await page.locator("textarea").first().inputValue();
    check("Code/Split view shows the edited data document", dataText.includes("#7a3fb0"));
    await page.waitForTimeout(2500);
    await page.screenshot({ path: out + "/workspace-split-edit.png" });

    // Save a revision (mock database) and confirm the document reached the save RPC.
    await page.getByRole("button", { name: "Save revision" }).click();
    await page.waitForFunction(() => !document.querySelector('button[disabled]')?.textContent?.includes("Saving"));
    for (let i = 0; i < 50 && !saves.length; i++) await page.waitForTimeout(100);
    check("Save revision stores a new validated revision", saves.length === 1 && saves[0].source.data.hair.color === "#7a3fb0" && saves[0].revisionId !== mirei.revisionId);

    // Invalid semantic data is shown in the workspace and refused by the server. (Saving reopens the
    // saved revision, which resets the editor scope.)
    await page.getByRole("button", { name: "Save revision" }).waitFor({ state: "visible" });
    await page.waitForFunction(() => [...document.querySelectorAll("button")].some((button) => button.textContent === "Save revision" && !button.disabled));
    await page.getByRole("combobox", { name: "Resource editor scope" }).selectOption("data");
    const textarea = page.locator("textarea").first();
    const invalid = JSON.parse(await textarea.inputValue());
    invalid.body.height = 9;
    await textarea.fill(JSON.stringify(invalid, null, 2));
    await page.getByRole("button", { name: "Apply" }).click();
    await page.getByText("source.data.body.height").first().waitFor();
    check("workspace reports semantic validation issues", true);
    const before = saves.length;
    await page.getByRole("button", { name: "Save revision" }).click();
    await page.getByText(/Invalid character document/).waitFor();
    check("server refuses an invalid character document", saves.length === before);
    await page.getByRole("button", { name: "Undo" }).click();

    // Animation resource: previewed on the default character.
    await page.goto(origin + "/admin/resources?resource=" + greeting.id);
    await page.getByRole("button", { name: "Visual", exact: true }).click();
    await page.getByText("Character triangles").waitFor({ timeout: 120_000 });
    await page.getByRole("slider", { name: "Timeline position" }).fill("1.0");
    await page.waitForTimeout(1500);
    await page.screenshot({ path: out + "/workspace-animation.png" });
    check("animation resource previews on the default character", true);

    // Responsive layout.
    await page.setViewportSize({ width: 900, height: 1100 });
    await page.waitForTimeout(1200);
    await page.screenshot({ path: out + "/workspace-narrow.png", fullPage: true });

    await page.setViewportSize({ width: 1440, height: 960 });
    await page.goto(origin + "/admin/studio?id=" + empty.id);
    await page.getByRole("button", { name: "Resource Library", exact: true }).click();
    await page.getByLabel("Resource category").selectOption("character");
    await page.getByLabel("Saved resource", { exact: true }).selectOption(mirei.id);
    await page.getByLabel("Saved resource revision").selectOption(mirei.revisionId);
    await page.getByRole("button", { name: "Add visual", exact: true }).click();
    await page.getByLabel("Production resource reference").waitFor();
    check("Studio inserts Mirei from the saved character revision",
      (await page.getByLabel("Production resource reference").innerText()).includes(mirei.name));
    await page.waitForTimeout(2400);
    await page.screenshot({ path: out + "/studio.png" });
    check("no uncaught page errors", errors.length === 0, errors.slice(0, 3).join(" | "));

  }
} finally {
  await browser.close();
  app.kill();
  mock.close();
}
writeFileSync(out + "/checks.json", JSON.stringify(checks, null, 2));
const failed = checks.filter((item) => !item.ok);
console.log(`${checks.length - failed.length}/${checks.length} checks passed`);
process.exit(failed.length ? 1 : 0);
