// End-to-end notification verification against a local, disposable database.
//
// Applies every migration (including notifications) to an in-process PGlite database over the
// Supabase emulation used by the migration tests, serves the subset of Supabase's HTTP API the
// public routes use (auth user lookup, RPC, simple table reads and writes) with RLS enforced as
// the signed-in member, starts the production server build against it, and drives Chromium.
// Nothing is read from or written to a real Supabase project.
//
// Usage (after `npm run build`):
//   WISNIP_EXPORT_CHROMIUM=<chrome> node scripts/verify/notifications-e2e.mjs [--screenshots <dir>] [--build <dir>]
import { PGlite } from "@electric-sql/pglite";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";

const root = resolve(import.meta.dirname, "../..");
const arg = (name, fallback) => { const i = process.argv.indexOf("--" + name); return i < 0 ? fallback : process.argv[i + 1]; };
const shots = resolve(arg("screenshots", join(root, "docs/notifications/screenshots")));
mkdirSync(shots, { recursive: true });
const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok: !!ok, detail });
  console.log((ok ? "PASS " : "FAIL ") + name + (detail ? " — " + detail : ""));
}

// ---------------------------------------------------------------------------
// Database
// ---------------------------------------------------------------------------
const members = {
  ana: { id: "00000000-0000-4000-8000-0000000000a1", name: "Ana Ruiz" },
  ben: { id: "00000000-0000-4000-8000-0000000000b1", name: "Ben Okafor" },
  cy: { id: "00000000-0000-4000-8000-0000000000c1", name: "Cy Tanaka" },
  admin: { id: "00000000-0000-4000-8000-00000000000a", name: "Wisnip Team" },
};
const db = new PGlite();
await db.exec(readFileSync(join(root, "tests/fixtures/supabase-base-schema.sql"), "utf8"));
for (const file of readdirSync(join(root, "supabase/migrations")).sort())
  await db.exec(readFileSync(join(root, "supabase/migrations", file), "utf8"));
for (const member of Object.values(members)) {
  await db.query("insert into auth.users(id, email, created_at) values ($1, $2, now() - interval '30 days')", [member.id, member.id + "@example.test"]);
  await db.query("insert into public.wisnip_profiles(user_id, display_name) values ($1, $2)", [member.id, member.name]);
}
await db.query("insert into public.admin_roles(user_id, role) values ($1, 'super_admin')", [members.admin.id]);
// Settings row so the public layout renders without the catalogue settings entry.
let queue = Promise.resolve();
function run(user, work) {
  const next = queue.then(async () => {
    await db.exec("begin");
    try {
      await db.query("select set_config('request.jwt.claim.sub', $1, true)", [user ?? ""]);
      await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(user ? { sub: user, role: "authenticated" } : { role: "anon" })]);
      await db.exec(user ? "set local role authenticated" : "set local role anon");
      const value = await work();
      await db.exec("commit");
      return value;
    } catch (error) {
      await db.exec("rollback");
      throw error;
    }
  });
  queue = next.catch(() => {});
  return next;
}
const sql = (user, text, params = []) => run(user, () => db.query(text, params));
const asAdmin = (text, params) => sql(members.admin.id, text, params);

// Seed through the real triggers: posts and likes performed as members.
const snip = (await sql(members.ana.id, "insert into public.wisnip_posts(body) values ($1) returning id",
  ["Why does a spinning top stay upright? I get the gyroscope idea but not where the torque goes."])).rows[0].id;
await sql(members.ben.id, "insert into public.wisnip_posts(body, parent_id) values ($1, $2)", ["Angular momentum! The torque from gravity makes it precess instead of falling.", snip]);
await sql(members.cy.id, "insert into public.wisnip_posts(body, parent_id) values ($1, $2)", ["The precession video in the Rotation Journey shows exactly this.", snip]);
await sql(members.ben.id, "insert into public.wisnip_reactions(target, action) values ($1, 'like')", [snip]);
await sql(members.cy.id, "insert into public.wisnip_reactions(target, action) values ($1, 'like')", [snip]);
for (let i = 0; i < 24; i++) {
  const id = (await sql(members.ana.id, "insert into public.wisnip_posts(body) values ($1) returning id", ["Note " + (i + 1) + " on orbital mechanics"])).rows[0].id;
  await sql(i % 2 ? members.ben.id : members.cy.id, "insert into public.wisnip_reactions(target, action) values ($1, 'like')", [id]);
  await db.query("update public.wisnip_notifications set updated_at = now() - make_interval(hours => $1) where subject_id = $2", [i + 2, id]);
}
await db.query("update public.wisnip_notifications set updated_at = now() - interval '20 minutes' where group_key = $1", ["like:" + snip]);
const journey = (await asAdmin("insert into public.catalogue_entries(kind, slug, draft) values ('journey', 'rotation', $1) returning id, version",
  [{ title: "Rotation and Precession", description: "Why spinning things refuse to fall over." }])).rows[0];
await asAdmin("select public.catalogue_publish($1, $2, '{\"catalogue\":[],\"productions\":[],\"resources\":[]}')", [journey.id, journey.version]);
await db.query("update public.wisnip_broadcasts set visible_from = now() - interval '3 hours'");
await asAdmin("select public.admin_publish_broadcast('announcement', $1, $2, '/journeys')",
  ["Wisnip is live", "Thank you for learning with us. Explore every Journey from the new Journeys page."]);
await db.query("update public.wisnip_broadcasts set visible_from = now() - interval '2 days' where kind = 'announcement'");
const unreadOf = async member => (await sql(members[member].id, "select public.wisnip_notification_unread() n")).rows[0].n;

// ---------------------------------------------------------------------------
// Supabase HTTP subset
// ---------------------------------------------------------------------------
const b64 = value => Buffer.from(JSON.stringify(value)).toString("base64url");
const jwt = id => b64({ alg: "HS256", typ: "JWT" }) + "." + b64({ sub: id, role: "authenticated", aud: "authenticated",
  exp: Math.floor(Date.now() / 1000) + 3600, session_id: "s-" + id }) + ".fixture";
const userJson = member => ({ id: member.id, aud: "authenticated", role: "authenticated", email: member.id + "@example.test",
  user_metadata: { full_name: member.name }, app_metadata: { provider: "google" }, created_at: "2026-11-01T00:00:00Z", is_anonymous: false });
const tokenUser = header => {
  const token = header?.replace(/^Bearer /, "");
  if (!token || token.split(".").length !== 3) return null;
  try { return JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString()).sub ?? null; } catch { return null; }
};
const functions = new Map((await db.query(`
  select p.proname as name, p.proargnames as names, p.proargmodes as modes, p.proretset as set, rt.typtype as rettype,
    array(select format_type(t, null) from unnest(p.proargtypes) t) as types
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace join pg_type rt on rt.oid = p.prorettype
  where n.nspname = 'public'`)).rows.map(row => [row.name, row]));
const literal = (value, type) => value === null || value === undefined ? null
  : type.endsWith("[]") ? "{" + value.map(item => JSON.stringify(String(item))).join(",") + "}"
  : type === "jsonb" || type === "json" ? JSON.stringify(value) : String(value);
const ident = name => { if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error("Bad identifier"); return '"' + name + '"'; };

async function rpc(user, name, args) {
  const fn = functions.get(name);
  if (!fn) return { status: 404, body: { code: "PGRST202", message: "Unknown function " + name } };
  const inputs = (fn.names ?? []).map((arg, index) => ({ arg, mode: fn.modes?.[index] ?? "i" })).filter(item => item.mode === "i" || item.mode === "b");
  const params = [], parts = [];
  for (const [index, { arg }] of inputs.entries()) {
    if (!(arg in args)) continue;
    params.push(literal(args[arg], fn.types[index]));
    parts.push(ident(arg) + " => $" + params.length + "::" + fn.types[index]);
  }
  const call = "public." + ident(name) + "(" + parts.join(", ") + ")";
  const table = fn.set || (fn.modes ?? []).includes("t") || fn.rettype === "c";
  const result = await sql(user, table ? "select * from " + call + " as r" : "select " + call + " as v", params);
  if (!table) return { status: 200, body: result.rows[0]?.v ?? null };
  const tableRows = (fn.modes ?? []).includes("t") || fn.rettype === "c";
  return { status: 200, body: tableRows ? result.rows : result.rows.map(row => Object.values(row)[0]) };
}

function filters(url) {
  const where = [], params = [];
  for (const [key, raw] of url.searchParams) {
    if (["select", "order", "limit", "offset", "on_conflict", "columns"].includes(key)) continue;
    const [op, ...rest] = raw.split(".");
    const value = rest.join(".");
    if (op === "eq") { params.push(value); where.push(ident(key) + "::text = $" + params.length); }
    else if (op === "in") { params.push("{" + value.replace(/^\(|\)$/g, "").split(",").map(item => JSON.stringify(item.replace(/^"|"$/g, ""))).join(",") + "}"); where.push(ident(key) + "::text = any($" + params.length + "::text[])"); }
    else throw new Error("Unsupported filter " + raw);
  }
  return { where: where.length ? " where " + where.join(" and ") : "", params };
}
const columns = url => (url.searchParams.get("select") ?? "*") === "*" ? "*" : url.searchParams.get("select").split(",").map(ident).join(", ");

async function rest(req, url, body) {
  const user = tokenUser(req.headers.authorization);
  const path = url.pathname.replace(/^\/rest\/v1\//, "");
  if (path.startsWith("rpc/")) return rpc(user, path.slice(4), body ?? {});
  const table = "public." + ident(path);
  const single = (req.headers.accept ?? "").includes("vnd.pgrst.object");
  if (req.method === "GET" || req.method === "HEAD") {
    const { where, params } = filters(url);
    const rows = (await sql(user, "select " + columns(url) + " from " + table + where, params)).rows;
    if (single) return rows.length === 1 ? { status: 200, body: rows[0] } : { status: 406, body: { code: "PGRST116", message: "No rows" } };
    return { status: 200, body: rows };
  }
  if (req.method === "POST") {
    const items = Array.isArray(body) ? body : [body];
    const out = [];
    for (const item of items) {
      const keys = Object.keys(item);
      const values = keys.map(key => item[key] !== null && typeof item[key] === "object" ? JSON.stringify(item[key]) : item[key]);
      const text = "insert into " + table + " (" + keys.map(ident).join(", ") + ") values (" + keys.map((_, i) => "$" + (i + 1)).join(", ") + ") returning *";
      out.push(...(await sql(user, text, values)).rows);
    }
    const wanted = (req.headers.prefer ?? "").includes("return=representation");
    return { status: 201, body: wanted ? (single ? out[0] : out) : null };
  }
  if (req.method === "DELETE") {
    const { where, params } = filters(url);
    const rows = (await sql(user, "delete from " + table + where + " returning " + columns(url), params)).rows;
    return { status: 200, body: single ? rows[0] ?? null : rows };
  }
  return { status: 405, body: { message: "Unsupported" } };
}

const requestLog = [];
const supabase = createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const send = (status, body) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(body === null || body === undefined ? "" : JSON.stringify(body));
  };
  requestLog.push(url.pathname);
  try {
    if (url.pathname === "/auth/v1/user") {
      const id = tokenUser(req.headers.authorization);
      const member = Object.values(members).find(item => item.id === id);
      return member ? send(200, userJson(member)) : send(401, { code: 401, msg: "invalid JWT" });
    }
    if (url.pathname === "/auth/v1/logout") return send(204, null);
    if (url.pathname.startsWith("/rest/v1/")) {
      const result = await rest(req, url, raw ? JSON.parse(raw) : undefined);
      return send(result.status, result.body);
    }
    if (url.pathname.startsWith("/storage/")) return send(400, { message: "Storage is not emulated" });
    send(404, { message: "Not emulated: " + url.pathname });
  } catch (error) {
    const code = error?.code ?? "XX000";
    send(code === "23505" ? 409 : code === "42501" ? 403 : 400, { code, message: String(error?.message ?? error) });
  }
});
await new Promise(done => supabase.listen(0, "127.0.0.1", done));
const supabaseUrl = "http://127.0.0.1:" + supabase.address().port;

// ---------------------------------------------------------------------------
// Production server
// ---------------------------------------------------------------------------
const port = Number(arg("port", "4431"));
const origin = "http://127.0.0.1:" + port;
const app = spawn(process.execPath, [resolve(root, "node_modules/@react-router/serve/dist/cli.js"), join(resolve(root, arg("build", "build")), "server/index.js")], {
  // The server finds its static assets at ./build/client relative to its working directory.
  cwd: resolve(root, arg("build", "build"), ".."), env: { ...process.env, NODE_ENV: "production", PORT: String(port), SUPABASE_URL: supabaseUrl,
    SUPABASE_PUBLISHABLE_KEY: "fixture-key", APP_ORIGIN: origin },
  stdio: ["ignore", "ignore", "inherit"], windowsHide: true,
});
for (let i = 0; ; i++) {
  try { if ((await fetch(origin + "/robots.txt")).ok) break; } catch { /* starting */ }
  if (i === 150) throw new Error("Production server failed to start");
  await new Promise(done => setTimeout(done, 200));
}

const cookieFor = member => ({
  name: "sb-127-auth-token", domain: "127.0.0.1", path: "/", sameSite: "Lax",
  value: "base64-" + b64({ access_token: jwt(member.id), token_type: "bearer", expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: "fixture-refresh", user: userJson(member) }),
});

const browser = await chromium.launch({ executablePath: process.env.WISNIP_EXPORT_CHROMIUM, headless: true });
async function contextFor(member, { mobile = false, dark = false } = {}) {
  const context = await browser.newContext({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 860 },
    deviceScaleFactor: mobile ? 3 : 1, isMobile: mobile, hasTouch: mobile, colorScheme: dark ? "dark" : "light",
  });
  if (member) await context.addCookies([cookieFor(member)]);
  return context;
}
const apiCalls = page => {
  const calls = [];
  page.on("request", request => { const url = new URL(request.url()); if (url.pathname === "/notifications-api") calls.push(url.search || request.method()); });
  return calls;
};
const badge = page => page.locator(".wp-bell-badge");
const settle = ms => new Promise(done => setTimeout(done, ms));
const pageErrors = [];

try {
  // --- Desktop, light ------------------------------------------------------
  const anaContext = await contextFor(members.ana);
  const ana = await anaContext.newPage();
  ana.on("pageerror", error => pageErrors.push(String(error)));
  const anaCalls = apiCalls(ana);
  const expected = await unreadOf("ana");
  await ana.goto(origin + "/clusters", { waitUntil: "load" });
  await badge(ana).waitFor({ timeout: 15000 });
  check("unread badge shows the database count", (await badge(ana).textContent()) === String(expected), `badge ${await badge(ana).textContent()}, db ${expected}`);
  await ana.screenshot({ path: join(shots, "desktop-light-header.png"), clip: { x: 0, y: 0, width: 1280, height: 120 } });
  // Route changes do not refetch the count.
  const before = anaCalls.filter(call => call === "?view=count").length;
  await ana.click("nav[aria-label=Primary] >> text=Library");
  await ana.waitForURL(origin + "/library");
  await ana.click("nav[aria-label=Primary] >> text=Journeys");
  await ana.waitForURL(origin + "/journeys");
  await settle(800);
  check("route changes make no unread-count requests", anaCalls.filter(call => call === "?view=count").length === before && before === 1,
    `${before} count request(s) on start, ${anaCalls.filter(call => call === "?view=count").length} after navigation`);

  await ana.click(".wp-bell-button");
  await ana.locator(".wp-bell-popover .wp-notification").first().waitFor();
  const firstPage = await ana.locator(".wp-bell-popover .wp-notification").count();
  check("popover lists the first page", firstPage === 20, `${firstPage} items`);
  check("grouped reply wording", (await ana.locator(".wp-bell-popover .wp-notification").first().innerText()).includes("Cy Tanaka and 1 other replied to your Snip"),
    (await ana.locator(".wp-bell-popover .wp-notification").first().innerText()).split("\n").join(" | "));
  await ana.screenshot({ path: join(shots, "desktop-light-popover.png") });
  await ana.locator(".wp-bell-popover .wp-notifications-body").evaluate(element => element.scrollTo(0, element.scrollHeight));
  await ana.click("text=Show earlier notifications");
  await ana.waitForFunction(() => document.querySelectorAll(".wp-bell-popover .wp-notification").length > 20);
  const ids = await ana.locator(".wp-bell-popover .wp-notification a, .wp-bell-popover .wp-notification > div").count();
  const total = await ana.locator(".wp-bell-popover .wp-notification").count();
  check("cursor pagination loads the remaining notifications without duplicates", total === 28, `${total} items, ${ids} rows`);
  await ana.screenshot({ path: join(shots, "desktop-light-popover-paginated.png") });

  // Mark one as read with its button.
  const unreadRows = () => ana.locator(".wp-bell-popover .wp-notification-unread").count();
  const beforeRead = await unreadRows();
  await ana.locator(".wp-bell-popover .wp-notification-unread .wp-notification-read").nth(3).click();
  await settle(600);
  check("mark one as read updates the row, badge and database",
    (await unreadRows()) === beforeRead - 1 && (await badge(ana).textContent()) === String(expected - 1) && (await unreadOf("ana")) === expected - 1,
    `rows ${beforeRead}→${await unreadRows()}, db ${await unreadOf("ana")}`);

  // Escape closes and returns focus to the bell.
  await ana.keyboard.press("Escape");
  check("escape closes the popover and restores focus", (await ana.locator(".wp-bell-popover").count()) === 0
    && await ana.evaluate(() => document.activeElement?.classList.contains("wp-bell-button")));

  // Destination navigation marks read.
  await ana.click(".wp-bell-button");
  await ana.locator(".wp-bell-popover .wp-notification").first().waitFor();
  await ana.locator(".wp-bell-popover .wp-notification a").first().click();
  await ana.waitForURL(origin + "/clusters/" + snip);
  await settle(600);
  check("opening a notification navigates to the discussion and marks it read",
    (await unreadOf("ana")) === expected - 2 && (await ana.locator(".wp-bell-popover").count()) === 0, `db unread ${await unreadOf("ana")}`);

  // Generation from a real UI action: Ben replies to Ana's Snip through the composer.
  const benContext = await contextFor(members.ben);
  const ben = await benContext.newPage();
  await ben.goto(origin + "/clusters/" + snip, { waitUntil: "networkidle" });
  const composer = ben.locator("form textarea").first();
  await composer.fill("Here is a diagram that helped me: torque changes the direction of the angular momentum, not its size.");
  await ben.locator("form button[type=submit]").first().click();
  await ben.waitForResponse(response => response.url().includes("public-action") || response.url().includes("clusters"), { timeout: 10000 }).catch(() => {});
  await settle(1200);
  const afterReply = await unreadOf("ana");
  check("a reply posted through the interface notifies the author", afterReply === expected - 1, `db unread ${afterReply}`);
  check("the replier gets no notification for their own action", (await unreadOf("ben")) === 2, `ben unread ${await unreadOf("ben")}`);
  await ana.reload({ waitUntil: "load" });
  await badge(ana).waitFor();
  check("the recipient's badge reflects the new reply on next load", (await badge(ana).textContent()) === String(afterReply));

  // Preferences through Settings.
  await ana.goto(origin + "/settings#notifications", { waitUntil: "networkidle" });
  const likes = ana.locator("button[role=switch][aria-labelledby=notifyReactions-label]");
  await likes.click();
  await ana.waitForFunction(() => document.querySelector("button[aria-labelledby=notifyReactions-label]")?.getAttribute("aria-checked") === "false");
  await settle(1200);
  const muted = await unreadOf("ana");
  check("switching off likes hides like notifications from the count", muted < afterReply && (await badge(ana).textContent()) === String(muted),
    `db ${afterReply}→${muted}, badge ${await badge(ana).textContent()}`);
  await ana.locator("#notifications").screenshot({ path: join(shots, "desktop-light-settings.png") });
  await likes.click();
  await ana.waitForFunction(() => document.querySelector("button[aria-labelledby=notifyReactions-label]")?.getAttribute("aria-checked") === "true");
  await settle(800);

  // Mark all as read.
  await ana.click(".wp-bell-button");
  await ana.locator(".wp-bell-popover .wp-notification").first().waitFor();
  await ana.click("text=Mark all as read");
  await settle(800);
  check("mark all as read clears the badge, rows and database", (await badge(ana).count()) === 0
    && (await ana.locator(".wp-bell-popover .wp-notification-unread").count()) === 0 && (await unreadOf("ana")) === 0);
  await ana.screenshot({ path: join(shots, "desktop-light-all-read.png") });

  // --- Desktop, dark ------------------------------------------------------
  // Fresh activity through the real triggers (read groups stay read; new events open new groups).
  await sql(members.cy.id, "insert into public.wisnip_posts(body, parent_id) values ($1, $2)", ["Gyroscopic stabilisers in ships use the same idea.", snip]);
  for (const body of ["Sketch of the precession cone", "Why bicycles stay upright"]) {
    const id = (await sql(members.ana.id, "insert into public.wisnip_posts(body) values ($1) returning id", [body])).rows[0].id;
    await sql(members.ben.id, "insert into public.wisnip_reactions(target, action) values ($1, 'like')", [id]);
    await sql(members.cy.id, "insert into public.wisnip_reactions(target, action) values ($1, 'like')", [id]);
  }
  const darkContext = await contextFor(members.ana, { dark: true });
  const dark = await darkContext.newPage();
  await dark.goto(origin + "/clusters", { waitUntil: "load" });
  await dark.click(".wp-bell-button");
  await dark.locator(".wp-bell-popover .wp-notification").first().waitFor();
  check("dark theme applies", await dark.evaluate(() => document.documentElement.dataset.theme) === "dark");
  await dark.screenshot({ path: join(shots, "desktop-dark-popover.png") });
  await darkContext.close();

  // --- Account switching and isolation -------------------------------------
  await anaContext.clearCookies();
  await anaContext.addCookies([cookieFor(members.ben)]);
  await ana.goto(origin + "/notifications", { waitUntil: "load" });
  await ana.locator(".wp-notification").first().waitFor();
  const benText = await ana.locator(".wp-notification-list").innerText();
  check("switching accounts shows only the new account's notifications", !benText.includes("replied to your Snip") || !benText.includes("Ben Okafor"),
    benText.split("\n").slice(0, 4).join(" | "));
  const anaIds = (await sql(members.ana.id, "select id from public.wisnip_notification_feed(null, null, 50) where source = 'personal'")).rows.map(row => row.id);
  const benFeed = await ana.evaluate(async () => (await (await fetch("/notifications-api?view=page")).json()).items.map(item => item.id));
  check("a member's API never returns another member's notifications", anaIds.every(id => !benFeed.includes(id)));
  const unreadAnaBefore = await unreadOf("ana");
  const forged = await ana.evaluate(async id => (await fetch("/notifications-api", { method: "POST", body: new URLSearchParams({ intent: "read", id }) })).status, anaIds[0]);
  check("marking another member's notification has no effect", (await unreadOf("ana")) === unreadAnaBefore, `status ${forged}`);
  const crossOrigin = await fetch(origin + "/notifications-api", { method: "POST", headers: { Origin: "https://evil.test", "Content-Type": "application/x-www-form-urlencoded" }, body: "intent=read-all" });
  check("cross-origin mutations are rejected", crossOrigin.status === 403);
  await anaContext.close();

  // --- Signed out ----------------------------------------------------------
  const guestContext = await contextFor(null);
  const guest = await guestContext.newPage();
  const guestCalls = apiCalls(guest);
  await guest.goto(origin + "/clusters", { waitUntil: "load" });
  await settle(2500);
  check("visitors see no bell and make no notification requests", (await guest.locator(".wp-bell").count()) === 0 && guestCalls.length === 0);
  check("the API requires sign-in", (await fetch(origin + "/notifications-api?view=count")).status === 401);
  await guest.goto(origin + "/notifications");
  check("the notifications page redirects visitors to sign in", guest.url().includes("/sign-in"));
  await guestContext.close();

  // --- Mobile ---------------------------------------------------------------
  for (const dark of [false, true]) {
    const mobileContext = await contextFor(members.ana, { mobile: true, dark });
    const mobile = await mobileContext.newPage();
    const mobileCalls = apiCalls(mobile);
    await mobile.goto(origin + "/clusters", { waitUntil: "load" });
    await badge(mobile).waitFor();
    await mobile.screenshot({ path: join(shots, `mobile-${dark ? "dark" : "light"}-header.png`), clip: { x: 0, y: 0, width: 390, height: 140 } });
    await mobile.tap(".wp-bell-button");
    await mobile.locator(".wp-bell-layer .wp-bell-popover .wp-notification").first().waitFor();
    await settle(500);
    await mobile.screenshot({ path: join(shots, `mobile-${dark ? "dark" : "light"}-drawer.png`) });
    check(`the bell opens a visible in-platform side drawer (${dark ? "dark" : "light"})`,
      await mobile.evaluate(() => {
        const layer = document.querySelector(".wp-bell-layer");
        const popover = document.querySelector(".wp-bell-popover");
        const scrim = document.querySelector(".wp-bell-scrim");
        const header = document.querySelector(".wp-notifications-header");
        const title = header?.querySelector("h2");
        if (!layer || !popover || !scrim || !header || !title) return false;
        const box = element => element.getBoundingClientRect();
        const withinViewport = [layer, popover, scrim].every(element => {
          const r = box(element);
          return r.left >= -0.5 && r.top >= -0.5 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5;
        });
        // The drawer sits inside .wp-platform, so the theme tokens resolve and
        // both the panel and scrim paint a background instead of falling back
        // to transparent over the page header.
        const scoped = popover.closest(".wp-platform") !== null;
        const painted = getComputedStyle(popover).backgroundColor !== "rgba(0, 0, 0, 0)"
          && getComputedStyle(scrim).backgroundColor !== "rgba(0, 0, 0, 0)";
        const h = box(header);
        const controls = [title, ...header.querySelectorAll(".wp-notifications-tools > *")];
        const headerFits = controls.every(element => {
          const r = box(element);
          return r.left >= h.left - 0.5 && r.right <= h.right + 0.5 && r.top >= h.top - 0.5 && r.bottom <= h.bottom + 0.5;
        });
        const titleIntact = title.scrollWidth <= title.clientWidth + 1 && box(title).height <= 32;
        return withinViewport && scoped && painted && headerFits && titleIntact;
      }));
    check(`opening the notifications drawer loads the list once (${dark ? "dark" : "light"})`,
      mobileCalls.filter(call => call === "?view=page").length === 1, mobileCalls.join(", "));
    if (!dark) {
      const overflow = await mobile.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      check("mobile notifications drawer has no horizontal overflow", overflow <= 0, `${overflow}px`);
      await mobile.locator(".wp-bell-scrim").tap({ position: { x: 10, y: 300 } });
      await settle(400);
      check("tapping the scrim closes the mobile drawer", (await mobile.locator(".wp-bell-popover").count()) === 0);
      await mobile.tap(".wp-bell-button");
      await mobile.locator(".wp-bell-layer .wp-notification a").first().waitFor();
      await mobile.locator(".wp-bell-layer .wp-notification a").first().tap();
      await mobile.waitForURL(/\/clusters\//);
      check("tapping a notification on mobile opens its destination", true);
    }
    await mobileContext.close();
  }

  // Background cost while a member idles on a page (the condition during playback): the
  // notification layer must add no long tasks and no repeated requests compared with a visitor.
  async function idleCost(member) {
    const context = await contextFor(member);
    const page = await context.newPage();
    const calls = apiCalls(page);
    await page.addInitScript(() => {
      window.__longTasks = [];
      new PerformanceObserver(list => { for (const entry of list.getEntries()) window.__longTasks.push(entry.duration); })
        .observe({ type: "longtask", buffered: true });
    });
    await page.goto(origin + "/clusters", { waitUntil: "load" });
    await settle(3000); // idle-time start
    const startCalls = calls.length;
    await page.evaluate(() => { window.__longTasks.length = 0; });
    await settle(20_000);
    const result = { longTasks: await page.evaluate(() => window.__longTasks.length), startCalls, laterCalls: calls.length - startCalls, calls: [...calls] };
    await context.close();
    return result;
  }
  const visitorCost = await idleCost(null);
  const memberCost = await idleCost(members.ana);
  check("signed-in idle window adds no long tasks over a visitor", memberCost.longTasks <= visitorCost.longTasks,
    `member ${memberCost.longTasks}, visitor ${visitorCost.longTasks} long tasks in 20 s`);
  check("notification start-up is exactly one count and one realtime-config request", memberCost.startCalls === 2
    && memberCost.calls.slice(0, 2).sort().join() === "?view=count,?view=realtime", memberCost.calls.join(", "));
  check("no further notification requests while idle (token cached across realtime retries and heartbeats)", memberCost.laterCalls === 0,
    `${memberCost.laterCalls} request(s) in 20 s`);

  // Empty state.
  await db.query("delete from public.wisnip_notifications where recipient_id = $1", [members.cy.id]);
  await db.query("insert into public.wisnip_profiles(user_id, settings) values ($1, '{\"notifyReleases\": false, \"notifyAnnouncements\": false}') on conflict (user_id) do update set settings = excluded.settings", [members.cy.id]);
  const emptyContext = await contextFor(members.cy);
  const empty = await emptyContext.newPage();
  await empty.goto(origin + "/notifications", { waitUntil: "load" });
  await empty.locator("text=You’re all caught up.").waitFor();
  await empty.screenshot({ path: join(shots, "desktop-light-empty.png") });
  check("empty state renders", true);
  // Error state: the database refuses the feed.
  await db.exec("revoke execute on function public.wisnip_notification_feed(timestamptz, uuid, integer) from authenticated");
  await empty.reload({ waitUntil: "load" });
  await empty.locator("text=Notifications didn’t load.").waitFor();
  await empty.screenshot({ path: join(shots, "desktop-light-error.png") });
  check("error state renders with a retry action", await empty.getByRole("button", { name: "Try again" }).count() === 1);
  await db.exec("grant execute on function public.wisnip_notification_feed(timestamptz, uuid, integer) to authenticated");
  await empty.getByRole("button", { name: "Try again" }).click();
  await empty.locator("text=You’re all caught up.").waitFor();
  check("retry recovers after the error", true);
  await emptyContext.close();

  // Signed-in account pages, for design review.
  for (const [width, theme] of [[1440, "light"], [1440, "dark"], [390, "light"], [390, "dark"]]) {
    const mobile = width < 760;
    const context = await contextFor(members.ana, { mobile, dark: theme === "dark" });
    const page = await context.newPage();
    if (!mobile) await page.setViewportSize({ width, height: 900 });
    for (const path of ["/profile", "/settings"]) {
      await page.goto(origin + path, { waitUntil: "load" });
      await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
      await page.screenshot({ path: join(shots, `account${path.replace("/", "-")}-${width}-${theme}.png`), fullPage: true });
    }
    await context.close();
  }

  check("no uncaught page errors", pageErrors.length === 0, pageErrors.join("; "));
} catch (error) {
  check("verification run completed", false, String(error?.stack ?? error));
} finally {
  await browser.close();
  app.kill();
  supabase.closeAllConnections();
  supabase.close();
  await db.close();
}
const failed = results.filter(result => !result.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed. Screenshots: ${shots}`);
process.exit(failed.length ? 1 : 0);
