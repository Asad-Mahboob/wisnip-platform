import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { chromium } from "playwright-core";
import { expect, it } from "vitest";
import { createProduction } from "../app/production";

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
    production.scenes[0].code = {
      language: "jsx",
      source: "import React from 'react';export default ({frame})=><p>Test frame {frame}</p>",
    };
    const revisionId = randomUUID();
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
      dependencies: { productions: [{ productionId: production.id, revisionId }], resources: [] },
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
    let reads = 0;
    const original = "a".repeat(64);
    const replacement = "b".repeat(64);
    let seconds: number | null = 300;
    const claims: { entry: string; revision: string; seconds: number }[] = [];
    const database = createServer(async (request, response) => {
      let body = "";
      for await (const chunk of request) body += chunk;
      const args = body ? JSON.parse(body) : {};
      const path = request.url?.split("?")[0];
      let result: unknown = [];
      if (path?.includes("/storage/v1/object/")) {
        if (path.includes("/sign/")) result = { signedURL: "/object/sign/legacy" };
        else {
          reads++;
          const current = path.includes(original) ? original : replacement;
          const ok = path.endsWith(current + ".png/800.webp");
          response.writeHead(ok ? 200 : 404, { "Content-Type": ok ? "image/webp" : "application/json" });
          response.end(ok ? current : '{"message":"No variant"}');
          return;
        }
      }
      if (path?.endsWith("/public_catalogue_index"))
        result = rows.map((row) => ({
          entry_id: row.id,
          kind: row.kind,
          slug: row.slug,
          parent_id: row.parentId,
          title: row.metadata.title,
        }));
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
      if (path?.endsWith("/wisnip_home_details"))
        result = {
          durations: seconds
            ? { [episodes[0].metadata.production.revisionId]: seconds, [journeys[0].id]: seconds }
            : {},
          episodes: [],
        };
      if (path?.endsWith("/wisnip_claim_journeys")) {
        claims.push(...args.p_records);
        result = args.p_records.map((row: { entry: string }) => row.entry);
      }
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
      const asset = url + "/public-artwork/" + journeys[0].id + "/banner?v=";
      const banner = journeys[0].metadata.banner;
      for (const hash of [original, replacement]) {
        journeys[0].metadata.banner = "storage:" + hash + ".png";
        const href = asset + hash.slice(0, 16) + "&w=800";
        const image = await fetch(href);
        expect(image.headers.get("cache-control")).toContain("private");
        expect(await image.text()).toBe(hash);
        expect(await (await fetch(href)).text()).toBe(hash);
      }
      expect(reads).toBe(2);
      expect((await fetch(asset + original.slice(0, 16) + "&w=800")).status).toBe(404);
      const legacy = await fetch(asset + replacement.slice(0, 16) + "&w=480", { redirect: "manual" });
      expect(legacy.status).toBe(302);
      expect(legacy.headers.get("location")).toContain("/object/sign/legacy");
      journeys[0].metadata.banner = banner;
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
      seconds = null;
      await page.reload({ waitUntil: "networkidle" });
      expect(await page.locator("progress").count()).toBe(0);
      expect(await page.getByText("Resume at 0:23").count()).toBe(1);
      episodes[0].metadata.production.revisionId = randomUUID();
      seconds = 90;
      await page.reload({ waitUntil: "networkidle" });
      expect(await page.locator(".wp-premiere").innerText()).toContain("1:30");
      expect(await page.getByText("Continue Watching").count()).toBe(0);
      episodes[0].metadata.production.revisionId = revisionId;
      seconds = 300;
      const expires_at = Math.floor(Date.now() / 1000) + 3600;
      const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
      const access_token =
        encode({ alg: "HS256", typ: "JWT" }) +
        "." +
        encode({ sub: user.id, exp: expires_at, aud: user.aud, role: user.role }) +
        ".fixture";
      await page.context().addCookies([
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
      await page.close();

      // Close the actual browser process, retaining only its profile. No
      // sessionStorage or copied Playwright storage state is injected.
      const profile = mkdtempSync(join(tmpdir(), "wisnip-home-"));
      const launch = () => chromium.launchPersistentContext(profile, { executablePath, colorScheme: "dark" });
      let context = await launch();
      try {
        const movie = url + "/journeys/" + journeys[0].id;
        const guest = context.pages()[0];
        await guest.route("https://media.example/**", (route) => route.abort());
        await guest.goto(url, { waitUntil: "networkidle" });
        await guest.getByRole("link", { name: "More Details" }).click();
        await guest.locator(".wp-journey-cta").waitFor();
        await guest.locator(".wp-film-poster img").waitFor({ state: "detached", timeout: 5000 });
        expect(await guest.getByRole("button", { name: "Watch now" }).isVisible()).toBe(true);
        expect(await guest.locator("iframe").count()).toBe(0);
        await guest.goto(url, { waitUntil: "networkidle" });
        await guest.getByRole("link", { name: "Watch Journey" }).click();
        await guest.waitForFunction(
          () => Number(document.querySelector<HTMLInputElement>(".wp-seek")?.value) > 0.1,
        );
        await guest.locator(".wp-seek").evaluate((input: HTMLInputElement) => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "32");
          input.dispatchEvent(new Event("change", { bubbles: true }));
        });
        await guest
          .waitForFunction(
            () => Number(document.querySelector<HTMLInputElement>(".wp-seek")?.value) > 32.1,
            null,
            { timeout: 12000 },
          )
          .catch(async () => {
            throw new Error(await guest.locator("body").innerText());
          });
        await guest.goto(url, { waitUntil: "networkidle" });
        await guest.locator("progress").waitFor({ timeout: 5000 });
        await context.close();
        context = await launch();
        const restored = context.pages()[0];
        await restored.route("https://media.example/**", (route) => route.abort());
        await restored.goto(url, { waitUntil: "networkidle" });
        const resumed = restored.locator(".wp-premiere-actions a").first();
        expect(await resumed.innerText()).toContain("Resume");
        expect(await resumed.getAttribute("href")).toContain(episodes[0].id);
        expect(await restored.locator("progress").evaluate((el) => el.value)).toBeGreaterThanOrEqual(32);
        await resumed.click();
        await restored.waitForFunction(
          () => Number(document.querySelector<HTMLInputElement>(".wp-seek")?.value) > 32,
        );
        await restored.goto(movie, { waitUntil: "networkidle" });
        expect(await restored.locator(".wp-journey-cta").innerText()).toContain("Resume");
        await context.addCookies([
          {
            url,
            name: "sb-127-auth-token",
            value: "base64-" + encode({ access_token, refresh_token: "fixture", expires_at, user }),
          },
        ]);
        await restored.goto(url, { waitUntil: "networkidle" });
        await expect.poll(() => claims.length).toBe(1);
        expect(claims[0]).toMatchObject({ entry: episodes[0].id, revision: revisionId });
        await restored.reload({ waitUntil: "networkidle" });
        expect(claims).toHaveLength(1);
        expect(
          await restored
            .locator("progress")
            .first()
            .evaluate((el) => el.value),
        ).toBe(15);
      } finally {
        await context.close();
        rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
      }
    } finally {
      await browser.close();
      app.kill();
      database.close();
    }
  },
  100000,
);
