// Public platform audit: screenshots, overflow checks and navigation timings for a production build.
//
// Serves a production build (default ./build) against the Supabase project in the given env file,
// read-only and signed out, and drives Chromium:
//   - every public route at 320–1920 px in light and dark: horizontal overflow, screenshots;
//   - client-side navigation between primary sections: duration, loader requests, whether a
//     full-page skeleton was shown and for how long, cold/warm/repeated, normal and slow network.
//
// The build directory must be named "build" (the server serves <parent>/build/client).
// Usage:
//   WISNIP_EXPORT_CHROMIUM=<chrome> node --env-file=<.env> scripts/verify/public-audit.mjs \
//     --build build --label after --out docs/public-polish/after [--port 4441] [--quick]
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";

const root = resolve(import.meta.dirname, "../..");
const arg = (name, fallback) => { const i = process.argv.indexOf("--" + name); return i < 0 ? fallback : process.argv[i + 1]; };
const flag = name => process.argv.includes("--" + name);
const build = resolve(root, arg("build", "build"));
const label = arg("label", "audit");
const out = resolve(root, arg("out", "docs/public-polish/" + label));
const port = Number(arg("port", "4441"));
const origin = "http://localhost:" + port;
mkdirSync(out, { recursive: true });

const app = spawn(process.execPath, [resolve(root, "node_modules/@react-router/serve/dist/cli.js"), join(build, "server/index.js")], {
  // The server finds its static assets at ./build/client relative to its working directory.
  cwd: resolve(build, ".."), env: { ...process.env, NODE_ENV: "production", PORT: String(port), APP_ORIGIN: origin },
  stdio: ["ignore", "ignore", "inherit"], windowsHide: true,
});
const settle = ms => new Promise(done => setTimeout(done, ms));
for (let i = 0; ; i++) {
  try { if ((await fetch(origin + "/robots.txt")).ok) break; } catch { /* starting */ }
  if (i === 150) throw new Error("Server failed to start");
  await settle(200);
}

const browser = await chromium.launch({ executablePath: process.env.WISNIP_EXPORT_CHROMIUM, headless: true,
  args: ["--autoplay-policy=no-user-gesture-required"] });
const report = { label, routes: {}, overflow: [], navigation: [] };

try {
  // ---- Discover real routes from rendered links ----------------------------------------------
  const discovery = await browser.newPage();
  const links = new Set();
  for (const path of ["/", "/journeys", "/library"]) {
    await discovery.goto(origin + path, { waitUntil: "domcontentloaded" });
    await discovery.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => {});
    for (const href of await discovery.$$eval("a[href^='/']", items => items.map(item => item.getAttribute("href"))))
      links.add(href.split("#")[0]);
  }
  await discovery.close();
  const first = pattern => [...links].find(href => pattern.test(href));
  const routes = {
    home: "/", flow: "/flow", flowEntry: first(/^\/flow\/[a-z0-9-]+$/), journeys: "/journeys",
    journey: first(/^\/journeys\/[a-z0-9-]+$/),
    // Clusters is audited only while the public navigation links to it.
    clusters: links.has("/clusters") ? "/clusters" : undefined, thread: first(/^\/clusters\/[0-9a-f-]{36}$/),
    library: "/library", libraryEntry: first(/^\/library\/[a-z0-9-]+$/), search: "/library?search=1",
    subject: first(/^\/subjects\/[a-z0-9-]+$/), topic: first(/^\/topics\/[a-z0-9-]+$/),
    about: "/about", contact: "/contact", privacy: "/privacy", terms: "/terms", signIn: "/sign-in",
  };
  for (const [name, path] of Object.entries(routes)) if (!path) delete routes[name];
  report.routes = routes;
  console.log("Routes:", JSON.stringify(routes));

  // ---- Route loading placeholders ----------------------------------------------------------------
  // Holds a client navigation's data request open so the placeholder can be photographed and
  // measured against the page that replaces it (layout shift of the main heading).
  const skeletonTargets = [routes.journeys, routes.clusters, routes.thread, routes.library, routes.libraryEntry, routes.home,
    routes.about, "/profile", "/settings", "/notifications", routes.search].filter(Boolean);
  report.skeletons = [];
  for (const theme of ["light", "dark"]) {
    for (const width of [390, 1440]) {
      const mobile = width < 760;
      const context = await browser.newContext({ viewport: { width, height: mobile ? 844 : 900 }, colorScheme: theme,
        deviceScaleFactor: mobile ? 2 : 1, isMobile: mobile, hasTouch: mobile, reducedMotion: "reduce" });
      const page = await context.newPage();
      for (const target of skeletonTargets) {
        const start = target === "/" ? "/about" : "/";
        await page.goto(origin + start, { waitUntil: "domcontentloaded" });
        await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
        let release;
        const held = new Promise(done => { release = done; });
        const pathname = target.split("?")[0];
        await page.route(url => url.pathname === (pathname === "/" ? "/_root.data" : pathname + ".data"), async route => {
          await held; await route.continue().catch(() => {});
        });
        // A client navigation, as a <Link> click would make (a plain anchor would reload the document).
        await page.evaluate(path => void window.__reactRouterDataRouter.navigate(path), target);
        await settle(1200);
        const placeholder = await page.evaluate(() => {
          const status = document.querySelector("main [role=status][aria-label^='Loading']");
          const heading = document.querySelector("main h1");
          return { shown: !!status && !status.closest("[hidden]"), heading: heading && !heading.closest("[hidden]") ? heading.getBoundingClientRect().top : null };
        });
        const name = (pathname.replace(/^\//, "").replace(/[/?=]/g, "-") || "home") + (target.includes("search") ? "-search" : "");
        await page.screenshot({ path: join(out, `skeleton-${name}-${width}-${theme}.png`) });
        release();
        await page.waitForURL(url => new URL(url).pathname === pathname, { timeout: 30000 }).catch(() => {});
        await page.waitForFunction(() => !document.querySelector("main [role=status][aria-label^='Loading']"), null, { timeout: 15000 }).catch(() => {});
        await settle(500);
        const final = await page.evaluate(() => { const heading = document.querySelector("main h1"); return heading ? heading.getBoundingClientRect().top : null; });
        report.skeletons.push({ theme, width, target, ...placeholder, finalHeading: final,
          headingShift: placeholder.heading !== null && final !== null ? Math.round(final - placeholder.heading) : null });
        await page.unroute(() => true).catch(() => {});
      }
      await context.close();
    }
  }
  if (flag("skeletons-only")) throw Object.assign(new Error("skeletons-only"), { done: true });

  // ---- Screenshots and overflow -----------------------------------------------------------------
  const widths = flag("quick") ? [390, 1440] : [320, 360, 390, 430, 768, 1024, 1440, 1920];
  const shotWidths = new Set([390, 1440]);
  for (const theme of ["light", "dark"]) {
    for (const width of widths) {
      const mobile = width < 760;
      const context = await browser.newContext({ viewport: { width, height: mobile ? 844 : 900 }, colorScheme: theme,
        deviceScaleFactor: mobile ? 2 : 1, isMobile: mobile, hasTouch: mobile, reducedMotion: "reduce" });
      const page = await context.newPage();
      for (const [name, path] of Object.entries(routes)) {
        try {
          await page.goto(origin + path, { waitUntil: "domcontentloaded", timeout: 30000 });
          await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
          await settle(600);
          const metrics = await page.evaluate(() => {
            const doc = document.documentElement;
            const offenders = [...document.querySelectorAll("body *")].filter(element => {
              const rect = element.getBoundingClientRect();
              return rect.width > 0 && (rect.right > doc.clientWidth + 1 || rect.left < -1)
                && getComputedStyle(element).position !== "fixed" && !element.closest("[data-overflow-ok], .wp-shelf-track, .wp-row-scroll");
            }).slice(0, 5).map(element => element.tagName.toLowerCase() + "." + [...element.classList].join("."));
            return { overflow: doc.scrollWidth - doc.clientWidth, offenders };
          });
          if (metrics.overflow > 0 || metrics.offenders.length)
            report.overflow.push({ theme, width, route: name, ...metrics });
          if (shotWidths.has(width))
            await page.screenshot({ path: join(out, `${name}-${width}-${theme}.png`), fullPage: !["flow", "flowEntry"].includes(name) && width !== 1920,
              timeout: 30000 }).catch(() => page.screenshot({ path: join(out, `${name}-${width}-${theme}.png`) }));
        } catch (error) {
          report.overflow.push({ theme, width, route: name, error: String(error).slice(0, 200) });
        }
      }
      await context.close();
      console.log(`screens ${theme} ${width} done`);
    }
  }

  // ---- Navigation timing ---------------------------------------------------------------------------
  const sequence = [routes.home, routes.journeys, routes.clusters, routes.library, routes.journeys, routes.home, routes.library, routes.clusters]
    .filter(Boolean);
  for (const network of ["normal", "slow"]) {
    for (const width of [1440, 390]) {
      const mobile = width < 760;
      const context = await browser.newContext({ viewport: { width, height: mobile ? 844 : 900 }, isMobile: mobile, hasTouch: mobile });
      const page = await context.newPage();
      const cdp = await context.newCDPSession(page);
      await page.goto(origin + "/", { waitUntil: "load" });
      await page.waitForLoadState("networkidle", { timeout: 10000 }).catch(() => {});
      if (network === "slow") await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 400,
        downloadThroughput: 1.6 * 1024 * 1024 / 8, uploadThroughput: 750 * 1024 / 8 });
      await page.evaluate(() => {
        window.__nav = { skeletonAt: null, skeletonMs: 0, observer: null };
        const observer = new MutationObserver(() => {
          const shown = !!document.querySelector("main [role=status][aria-label^='Loading']");
          const nav = window.__nav;
          if (shown && nav.skeletonAt === null) nav.skeletonAt = performance.now();
          if (!shown && nav.skeletonAt !== null) { nav.skeletonMs += performance.now() - nav.skeletonAt; nav.skeletonAt = null; }
        });
        observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["hidden", "aria-busy"] });
      });
      const seen = new Set(["/"]);
      for (const path of sequence.slice(1)) {
        const requests = [];
        const listener = request => { const url = new URL(request.url()); if (url.pathname.endsWith(".data") || url.searchParams.has("_routes")) requests.push(url.pathname + url.search); };
        page.on("request", listener);
        await page.evaluate(() => { window.__nav.skeletonAt = null; window.__nav.skeletonMs = 0; window.__nav.everShown = false; });
        const pathname = path.split("?")[0];
        const link = mobile ? page.locator(`nav.wp-bottom a[href='${pathname}']`) : page.locator(`nav[aria-label=Primary] a[href='${pathname}']`);
        const started = Date.now();
        await link.first().click();
        await page.waitForURL(url => new URL(url).pathname === pathname, { timeout: 60000 });
        await page.waitForFunction(() => document.querySelector(".wp-platform")?.getAttribute("aria-busy") !== "true", null, { timeout: 60000 });
        const duration = Date.now() - started;
        const nav = await page.evaluate(() => ({ skeletonMs: Math.round(window.__nav.skeletonMs + (window.__nav.skeletonAt === null ? 0 : performance.now() - window.__nav.skeletonAt)) }));
        const active = await page.$$eval(mobile ? "nav.wp-bottom a.active" : "nav[aria-label=Primary] a.active", items => items.length);
        page.off("request", listener);
        report.navigation.push({ network, width, to: path, visit: seen.has(path) ? "repeat" : "first", duration, skeletonMs: nav.skeletonMs,
          loaderRequests: requests.length, activeItems: active });
        seen.add(path);
        await settle(network === "slow" ? 1500 : 800);
      }
      await context.close();
    }
  }
} catch (error) {
  if (!error.done) throw error;
} finally {
  await browser.close();
  app.kill();
}
writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2));
console.log("\nOverflow findings:", report.overflow.length);
for (const item of report.overflow) console.log(" ", JSON.stringify(item));
console.log("\nPlaceholders:");
for (const item of report.skeletons ?? [])
  console.log(`  ${item.theme.padEnd(5)} ${String(item.width).padEnd(5)} ${item.target.padEnd(22)} shown ${String(item.shown).padEnd(5)} heading shift ${item.headingShift}`);
console.log("\nNavigation (ms):");
for (const item of report.navigation)
  console.log(`  ${item.network.padEnd(6)} ${String(item.width).padEnd(5)} ${item.visit.padEnd(6)} ${item.to.padEnd(12)} ${String(item.duration).padStart(6)} ms  skeleton ${String(item.skeletonMs).padStart(5)} ms  loaders ${item.loaderRequests}  active ${item.activeItems}`);
