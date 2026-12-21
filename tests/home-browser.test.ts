import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { chromium } from "playwright-core";
import { expect, it } from "vitest";
import { createProduction } from "../app/production";
import durations from "../app/public/home-durations.json";

async function listen(server: Server) {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}
const executablePath = process.env.WISNIP_FLOW_CHROMIUM;
it.runIf(!!executablePath)(
  "keeps Home artwork, progress and episode navigation distinct",
  async () => {
    const base = { parentId: null, position: 0, dependencies: { productions: [], resources: [] } };
    const production = createProduction("Test", { width: 640, height: 360 });
    production.scenes[0].durationInFrames = 9000;
    const revisionId = Object.keys(durations)[0];
    const journeys = Array.from({ length: 6 }, (_, i) => ({
      ...base,
      id: randomUUID(),
      kind: "journey",
      slug: "journey-" + i,
      metadata: {
        title: "Journey " + i,
        description: "",
        subject: null,
        topic: null,
        trailer: null,
        releaseAt: null,
        banner: i === 2 ? "" : "https://media.example/banner",
        artwork: i === 2 ? "" : "https://media.example/poster",
        presentation: "movie",
      },
    }));
    const episodes = journeys.map(({ id }, i) => ({
      ...base,
      id: randomUUID(),
      parentId: id,
      kind: "journey-item",
      slug: "episode-" + i,
      metadata: {
        title: "Episode " + i,
        description: "Episode only",
        artwork: i === 1 ? "https://media.example/episode" : "",
        trailer: null,
        season: null,
        movie: null,
        episode: null,
        releaseAt: null,
        production: { productionId: production.id, revisionId },
      },
    }));
    const library = {
      ...base,
      id: randomUUID(),
      kind: "library",
      slug: "term",
      metadata: {
        title: "Test term",
        entryType: "term",
        definition: "Test definition",
        description: "",
        aliases: [],
        related: [],
        libraryProduction: null,
      },
    };
    const rows = [...journeys, ...episodes, library];
    const user = {
      id: randomUUID(),
      email: "fixture@example.test",
      aud: "authenticated",
      role: "authenticated",
      app_metadata: {},
      user_metadata: {},
      created_at: new Date(0).toISOString(),
    };
    let downloads = 0;
    const database = createServer(async (request, response) => {
      let body = "";
      for await (const chunk of request) body += chunk;
      const args = body ? JSON.parse(body) : {};
      const path = request.url?.split("?")[0];
      let result: unknown = [];
      if (path?.endsWith("/public_catalogue"))
        result = rows.filter(
          (row) =>
            args.p_kinds.includes(row.kind) &&
            // Simulate the watched episode being outside the initial page.
            (row !== episodes[0] || args.p_entry || args.p_parent) &&
            (!args.p_parent || args.p_parent === row.parentId) &&
            (!args.p_entry || args.p_entry === row.id),
        );
      if (path?.endsWith("/wisnip_catalogue_entries"))
        result = rows.filter((row) => args.p_ids.includes(row.id));
      if (path === "/auth/v1/user") result = user;
      if (path?.endsWith("/wisnip_profiles")) result = null;
      if (path?.endsWith("/wisnip_watch_history"))
        result = episodes.map(({ id }, i) => ({
          entry_id: id,
          revision_id: i === 5 ? randomUUID() : revisionId,
          completed: false,
          seconds: 15 + i,
        }));
      if (path?.endsWith("/public_production")) {
        downloads++;
        result = production;
      }
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify(result));
    });
    const dbPort = await listen(database);
    const socket = createServer();
    const port = await listen(socket);
    await new Promise<void>((resolve) => socket.close(() => resolve()));
    const url = "http://127.0.0.1:" + port;
    const app = spawn(process.execPath, ["scripts/start.mjs", "./build/server/index.js"], {
      env: {
        ...process.env,
        PORT: String(port),
        HOST: "127.0.0.1",
        SUPABASE_URL: "http://127.0.0.1:" + dbPort,
        SUPABASE_PUBLISHABLE_KEY: "local-fixture",
        APP_ORIGIN: url,
      },
      stdio: "ignore",
      windowsHide: true,
    });
    const browser = await chromium.launch({ executablePath });
    try {
      await expect
        .poll(async () => (await fetch(url).catch(() => null))?.status, { timeout: 15000 })
        .toBe(200);
      const page = await browser.newPage({ colorScheme: "dark" });
      page.setDefaultTimeout(8000);
      await page.route("https://media.example/**", (route) =>
        route.fulfill({
          contentType: "image/svg+xml",
          body: '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80" fill="#434362"/></svg>',
        }),
      );
      await page.goto(url, { waitUntil: "networkidle" });
      expect(await page.locator(".wp-premiere p, progress").count()).toBe(0);
      expect(await page.locator(".wp-home-library-card").innerText()).toContain("Test definition");
      expect(await page.locator(".wp-portrait img").first().getAttribute("src")).toContain("/poster");
      expect(await page.locator(".wp-portrait a").nth(1).locator("img").count()).toBe(0);
      await page.evaluate(
        (key) => sessionStorage.setItem(key, "23"),
        "wisnip-position-" + episodes[0].id + "-" + revisionId,
      );
      await page.reload();
      await page.locator("progress").waitFor();
      const cards = page.locator(".wp-rail a:has(progress)");
      for (const width of [1366, 768, 360]) {
        await page.setViewportSize({ width, height: 840 });
        const box = (await cards.first().locator(".wp-thumb").boundingBox())!;
        expect(box.width).toBeLessThanOrEqual(313);
        expect(box.width / box.height).toBeCloseTo(16 / 9, 2);
      }
      expect(await cards.first().getAttribute("href")).toContain(episodes[0].id + "&t=23");
      const expires_at = Math.floor(Date.now() / 1000) + 3600;
      const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
      const access_token =
        encode({ alg: "HS256", typ: "JWT" }) +
        "." +
        encode({ sub: user.id, exp: expires_at, aud: user.aud, role: user.role }) +
        ".fixture";
      await page
        .context()
        .addCookies([
          {
            url,
            name: "sb-127-auth-token",
            value: "base64-" + encode({ access_token, refresh_token: "fixture", expires_at, user }),
          },
        ]);
      await page.reload({ waitUntil: "networkidle" });
      expect(await cards.count()).toBe(5);
      expect(await cards.first().locator("img").getAttribute("src")).toContain("/banner");
      expect(await cards.nth(1).locator("img").getAttribute("src")).toContain("/episode");
      expect(await cards.nth(2).locator("img").count()).toBe(0);
      expect(await page.locator(".wp-premiere-actions a").first().getAttribute("href")).toEqual(
        await cards.first().getAttribute("href"),
      );
      for (const width of [393, 1366]) {
        await page.setViewportSize({ width, height: 850 });
        if (width === 1366) {
          await cards.first().focus();
          await page.waitForTimeout(250);
          await page.screenshot({ path: "node_modules/.cache/home-signed-in.png", fullPage: true });
        }
        await cards.last().focus();
        expect(await cards.last().evaluate((el) => el.parentElement!.scrollLeft)).toBeGreaterThan(0);
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          ),
        ).toBeLessThanOrEqual(0);
      }
      expect(downloads).toBe(0);
      await cards.first().focus();
      await page.keyboard.press("Enter");
      await page.waitForURL(
        "**/journeys/" + journeys[0].id + "?episode=" + episodes[0].id + "&t=15&watch=1#watch",
      );
      await page.locator("iframe").first().waitFor({ state: "attached" });
    } finally {
      await browser.close();
      app.kill();
      database.close();
    }
  },
  60000,
);
