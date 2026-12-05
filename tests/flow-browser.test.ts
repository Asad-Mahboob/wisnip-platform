import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { chromium } from "playwright-core";
import { expect, it } from "vitest";
import { createProduction } from "../app/production";
import { pageSize } from "../app/public/pagination";

async function listen(server: Server) {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return (server.address() as AddressInfo).port;
}

const executablePath = process.env.WISNIP_FLOW_CHROMIUM;

it.runIf(!!executablePath)("verifies Flow, Studio and long Journey playback against local fixtures", async () => {
  const subject = randomUUID();
  const topic = randomUUID();
  const summary = createProduction("Summary fixture", { width: 640, height: 360 });
  summary.scenes[0].code = { language: "jsx", source:
    "import React from 'react'; export default ({frame}) => <p data-frame={frame}>Summary frame {frame}</p>;" };
  const exploration = createProduction("Exploration fixture", { width: 640, height: 360, mode: "interactive" });
  exploration.scenes[0].code = { language: "jsx", source: `
    import React, {useState} from 'react';
    export default function Exploration() {
      const [count, setCount] = useState(0);
      return <div style={{height: count ? 1800 : 1000}}>
        <button onClick={() => setCount(count + 1)}>Count {count}</button>
      </div>;
    }
  ` };
  const snapshots = new Map();
  function link(production: typeof summary) {
    const revisionId = randomUUID();
    snapshots.set(revisionId, production);
    return { productionId: production.id, revisionId };
  }
  const dependencies = { catalogue: [], productions: [], resources: [] };
  const definitionId = randomUUID();
  const journeyId = randomUUID();
  const longJourney = createProduction("Long Journey fixture", { width: 640, height: 360 });
  longJourney.scenes[0].code = summary.scenes[0].code;
  longJourney.scenes[0].durationInFrames = 30 * 60 * 90;
  longJourney.scenes[0].subtitles = [
    { id: "en", language: "en", label: "English", style: {},
      cues: [{ id: "en-cue", text: "Motion is a change in position.", startFrame: 30 * 2665, durationInFrames: 300,
        libraryReferences: [{ entryId: definitionId, start: 0, end: 6 }] }] },
    { id: "hi", language: "hiLatn", label: "Hinglish", style: {},
      cues: [{ id: "hi-cue", text: "Position ka badalna motion hai.", startFrame: 30 * 2665, durationInFrames: 300 }] },
  ];
  const journeyLink = link(longJourney);
  const libraryAndJourney = [
    { id: definitionId, kind: "library", slug: "motion-definition", position: 0, parentId: null, dependencies,
      metadata: { title: "Motion definition", description: "", subject: null, topic: null,
        entryType: "definition", body: "A change in position over time.", related: [] } },
    { id: journeyId, kind: "journey", slug: "long-journey", position: 0, parentId: null, dependencies,
      metadata: { title: "Long Journey fixture", description: "", subject: null, topic: null,
        artwork: "", banner: "", presentation: "movie", trailer: null, releaseAt: null } },
    { id: randomUUID(), kind: "journey-item", slug: "long-journey-item", position: 0, parentId: journeyId,
      dependencies: { ...dependencies, productions: [journeyLink] },
      metadata: { title: "Long Journey video", description: "", artwork: "", production: journeyLink, trailer: null,
        season: null, episode: null, movie: 1, releaseAt: null } },
  ];
  const rows = Array.from({ length: 36 }, (_, position) => {
    const links = { summary: link(summary), exploration: link(exploration) };
    return { id: randomUUID(), kind: "flow", position, slug: "flow-" + position, parentId: null,
      dependencies: { ...dependencies, productions: Object.values(links) },
      metadata: { title: "Flow " + (position + 1), description: "", artwork: "",
        subject, topic: position < pageSize ? topic : null, ...links } };
  });
  const taxonomy = [
    { id: subject, kind: "subject", slug: "science", position: 0, parentId: null,
      metadata: { title: "Science", description: "", visible: true }, dependencies },
    { id: topic, kind: "topic", slug: "motion", position: 0, parentId: subject,
      metadata: { title: "Motion", description: "", visible: true, subject }, dependencies },
  ];
  const offsets: number[] = [];
  const user = { id: randomUUID(), email: "fixture@example.test", aud: "authenticated", role: "authenticated",
    app_metadata: {}, user_metadata: {}, created_at: new Date(0).toISOString() };
  const database = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const args = body ? JSON.parse(body) : {};
    let result: unknown;
    if (request.url?.endsWith("/public_catalogue")) {
      const kinds: string[] = args.p_kinds;
      let matching = [...rows, ...taxonomy, ...libraryAndJourney].filter(row => kinds.includes(row.kind));
      if (args.p_entry) matching = matching.filter(row => row.id === args.p_entry);
      if (args.p_parent) matching = matching.filter(row => row.parentId === args.p_parent);
      if (args.p_topic) matching = matching.filter(row => "topic" in row.metadata && row.metadata.topic === args.p_topic);
      if (kinds.includes("flow") && !args.p_entry) offsets.push(args.p_offset);
      result = matching.slice(args.p_offset, args.p_offset + args.p_limit);
    } else if (request.url?.endsWith("/public_production")) {
      result = snapshots.get(args.p_revision);
    } else if (request.url === "/auth/v1/user") {
      result = user;
    } else if (request.url?.startsWith("/rest/v1/admin_roles?")) {
      result = [{ role: "super_admin" }];
    } else if (request.url?.endsWith("/studio_load_working")) {
      const production = [summary, exploration].find(item => item.id === args.p_id);
      result = production && { production, version: 1, versions: [] };
    }
    response.writeHead(result === undefined ? 404 : 200, { "Content-Type": "application/json" });
    response.end(JSON.stringify(result ?? { message: "Unexpected fixture request" }));
  });
  const databasePort = await listen(database);
  const socket = createServer();
  const port = await listen(socket);
  await new Promise<void>(resolve => socket.close(() => resolve()));
  const url = "http://127.0.0.1:" + port;
  const app = spawn(process.execPath, ["scripts/start.mjs", "./build/server/index.js"], {
    env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", SUPABASE_URL: "http://127.0.0.1:" + databasePort,
      SUPABASE_PUBLISHABLE_KEY: "local-fixture" },
    stdio: "ignore", windowsHide: true,
  });

  try {
    await expect.poll(async () => (await fetch(url + "/flow").catch(() => null))?.status, { timeout: 15_000 })
      .toBe(200);
    const browser = await chromium.launch({ executablePath });
    try {
      for (const desktop of [true, false]) {
        offsets.length = 0;
        const page = await browser.newPage({ viewport: desktop ? { width: 1366, height: 900 } : { width: 390, height: 780 },
          isMobile: !desktop, hasTouch: !desktop });
        try {
          await page.goto(url + "/flow");
          const titles = page.locator(".wp-flow-caption h2");
          const summaries = page.locator(".wp-flow-frame");
          const firstFrame = summaries.first().frameLocator("iframe").locator("[data-frame]");
          await firstFrame.waitFor();
          const firstIframe = await summaries.first().locator("iframe").elementHandle();
          if (desktop) {
            const control = page.locator(".wp-flow-row").first().locator(".wp-exploration")
              .frameLocator("iframe").getByRole("button", { name: "Count 0" });
            await control.click();
          } else {
            await page.getByRole("button", { name: "Explore" }).first().click();
            await page.locator("dialog[open]").frameLocator("iframe").getByRole("button", { name: "Count 0" }).click();
            await page.getByRole("button", { name: "Close dialog" }).click();
            await page.getByRole("button", { name: "Explore" }).first().click();
            await page.locator("dialog[open]").frameLocator("iframe").getByRole("button", { name: "Count 1" }).waitFor();
            await page.getByRole("button", { name: "Close dialog" }).click();
          }
          await summaries.nth(1).evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
          await expect.poll(() => summaries.first().locator(".wp-flow-player-slot").getAttribute("inert")).toBe("");
          const pausedFrame = await firstFrame.getAttribute("data-frame");
          await page.waitForTimeout(150);
          expect(await firstFrame.getAttribute("data-frame")).toBe(pausedFrame);
          expect(await firstIframe!.evaluate(el => el.isConnected)).toBe(true);

          await summaries.nth(11).scrollIntoViewIfNeeded();
          await expect.poll(() => titles.count()).toBe(24);
          await summaries.nth(23).scrollIntoViewIfNeeded();
          await expect.poll(() => titles.count()).toBe(36);
          expect(new Set(await titles.allTextContents()).size).toBe(36);
          expect(offsets).toEqual([0, 12, 24]);
          expect(await page.locator(".wp-flow-player-slot").count()).toBeLessThanOrEqual(3);
          await page.getByText("Topics", { exact: true }).click();
          await page.getByRole("link", { name: "Motion", exact: true }).click();
          await expect.poll(() => titles.count()).toBe(12);
        } finally {
          await page.close();
        }
      }
      const journey = await browser.newPage({ reducedMotion: "reduce" });
      try {
        await journey.goto(url + "/journeys/" + journeyId + "?t=2670#watch");
        await journey.frameLocator("iframe").locator("[data-frame]").waitFor();
        const seek = journey.getByRole("slider", { name: "Playback position" });
        expect(Number(await seek.inputValue())).toBeCloseTo(2670);
        const subtitles = journey.getByRole("combobox", { name: "Subtitles" });
        await subtitles.selectOption("hiLatn");
        await journey.getByText("Position ka badalna motion hai.", { exact: true }).waitFor();
        await subtitles.selectOption("en");
        await journey.getByRole("button", { name: "Motion", exact: true }).click();
        await journey.getByRole("heading", { name: "Motion definition", exact: true }).waitFor();
        await journey.getByText("A change in position over time.", { exact: true }).waitFor();
        await journey.getByRole("button", { name: "Close dialog" }).click();
        await journey.getByRole("button", { name: "Play", exact: true }).click();
        await expect.poll(async () => Number(await seek.inputValue())).toBeGreaterThan(2670);
        await journey.getByRole("button", { name: "Pause", exact: true }).click();
        await seek.fill("1000");
        await expect.poll(() => journey.locator(".wp-subtitle").count()).toBe(0);
      } finally {
        await journey.close();
      }
      const studio = await browser.newPage({ viewport: { width: 1366, height: 900 } });
      try {
        const expires_at = Math.floor(Date.now() / 1000) + 3600;
        const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
        // The local fixture verifies the auth boundary with its own Auth endpoint.
        const access_token = encode({ alg: "HS256", typ: "JWT" }) + "." +
          encode({ sub: user.id, exp: expires_at, aud: user.aud, role: user.role }) + ".fixture";
        await studio.context().addCookies([{ url, name: "sb-127-auth-token", value: "base64-" +
          encode({ access_token, refresh_token: "fixture", expires_at, user }) }]);
        const iframe = studio.locator('iframe[title="Wisnip production preview"]');
        const viewport = () => iframe.evaluate(el => {
          const wrapper = el.parentElement!.parentElement!.parentElement!;
          return { overflow: getComputedStyle(wrapper).overflowY, height: wrapper.clientHeight,
            content: wrapper.scrollHeight, width: wrapper.clientWidth, visual: el.parentElement!.getBoundingClientRect().width };
        });
        await studio.goto(url + "/admin/studio?id=" + exploration.id);
        const button = iframe.contentFrame().getByRole("button", { name: "Count 0" });
        await button.waitFor();
        await expect.poll(async () => {
          const size = await viewport();
          return size.overflow === "auto" && size.content > size.height && Math.abs(size.width - size.visual) < 2;
        }).toBe(true);
        const firstHeight = (await viewport()).content;
        await button.click();
        await expect.poll(async () => (await viewport()).content).toBeGreaterThan(firstHeight);
        await iframe.evaluate(el => {
          const wrapper = el.parentElement!.parentElement!.parentElement!;
          wrapper.scrollTop = 100;
          if (wrapper.scrollTop === 0) throw new Error("Interactive preview did not scroll.");
        });
        await studio.goto(url + "/admin/studio?id=" + summary.id);
        await iframe.contentFrame().locator("[data-frame]").waitFor();
        const timeline = await viewport();
        expect(timeline.overflow).toBe("visible");
        expect(timeline.content).toBeLessThanOrEqual(timeline.height + 1);
      } finally {
        await studio.close();
      }
    } finally {
      await browser.close();
    }
  } finally {
    app.kill();
    database.closeAllConnections();
    database.close();
  }
}, 120_000);
