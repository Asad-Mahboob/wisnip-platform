import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer, request as forwardRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { chromium, type BrowserContext } from "playwright-core";
import { expect, it } from "vitest";
import { createAudio, createProduction, createScene, createVisual, type Production } from "../app/production";
import { encodeWav } from "../app/runtime/audio/narration/wav";
import { narrationKey, narrationSettings } from "../app/runtime/audio/narration/prepared";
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
  const definitionId = randomUUID();
  const summary = createProduction("Summary fixture", { width: 640, height: 360 });
  summary.scenes[0].code = { language: "jsx", source:
    `import React from 'react'; export default ({frame}) => <><style>{\`
      body { background: #fafafa; color: #151515; }
      @media (prefers-color-scheme: dark) { body { background: #151515; color: #fafafa; } }
      \`}</style><p data-frame={frame}>Summary frame {frame}</p>
      <button data-library-id="${definitionId}">Motion term</button></>;` };
  summary.properties.libraryEntryIds = [definitionId];
  summary.scenes[0].subtitles = [{
    id: "en", language: "en", label: "English", style: { bottom: 25, fontWeight: 700 },
    cues: [
      { id: "single", text: "Motion", startFrame: 0, durationInFrames: 120,
        libraryReferences: [{ entryId: definitionId, start: 0, end: 6 }] },
      { id: "multiple", text: "Motion is a change\nin position.", startFrame: 120, durationInFrames: 180 },
    ],
  }];
  const exploration = createProduction("Exploration fixture", { width: 640, height: 360, mode: "interactive" });
  exploration.scenes[0].code = { language: "jsx", source: `
    import React, {useState} from 'react';
    export default function Exploration() {
      const [count, setCount] = useState(0);
      return <div style={{height: count ? 1800 : 1000}}>
        <button onClick={() => setCount(count + 1)}>Count {count}</button>
        <button data-library-id="${definitionId}">Exploration term</button>
      </div>;
    }
  ` };
  exploration.properties.libraryEntryIds = [definitionId];
  const snapshots = new Map();
  function link(production: typeof summary) {
    const revisionId = randomUUID();
    snapshots.set(revisionId, production);
    return { productionId: production.id, revisionId };
  }
  const dependencies = { catalogue: [], productions: [], resources: [] };
  const examplesId = randomUUID();
  const fullId = randomUUID();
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
    { id: examplesId, kind: "library", slug: "example-concept", position: 1, parentId: null, dependencies,
      metadata: { title: "Example concept", description: "", subject: null, topic: null,
        entryType: "concept", body: "An example definition.", related: [], content: { examples: ["A moving train."],
          formulas: [], derivations: [], visualizations: [] } } },
    { id: fullId, kind: "library", slug: "expanded-concept", position: 2, parentId: null, dependencies,
      metadata: { title: "Expanded concept", description: "", subject: null, topic: null,
        entryType: "concept", body: "An expanded definition.", related: [definitionId],
        content: { explanation: "Long explanation.\n".repeat(100), examples: ["A ball rolling."],
          formulas: ["<math><mfrac><mi>d</mi><mi>t</mi></mfrac></math>"],
          derivations: [["Start with distance.", "Divide by time."]],
          visualizations: [{ url: "https://fixture.invalid/diagram.webp", description: "A position graph" }] } } },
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
  const other = { ...user, id: randomUUID(), email: "other@example.test" };
  const captionViewer = { ...user, id: randomUUID(), email: "captions@example.test" };
  const signInAs = async (context: BrowserContext, account: typeof user, url: string) => {
    const expires_at = Math.floor(Date.now() / 1000) + 3600;
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const access_token = encode({ alg: "HS256", typ: "JWT" }) + "." +
      encode({ sub: account.id, exp: expires_at, aud: account.aud, role: account.role }) + ".fixture";
    await context.addCookies([{ url, name: "sb-127-auth-token", value: "base64-" +
      encode({ access_token, refresh_token: "fixture", expires_at, user: account }) }]);
  };
  let rejectHistory = false;
  let rejectedHistory = 0;
  const historyBatches: { owner: string; records: { entry: string; completed: boolean }[] }[] = [];
  let savedStudio: Production | undefined;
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
      result = matching.slice(args.p_offset, args.p_offset + args.p_limit);
    } else if (request.url?.endsWith("/wisnip_discover_flows")) {
      const offset = Number(args.p_after?.[1] ?? 0);
      offsets.push(offset);
      const rank = (id: string) => args.p_completed.includes(id) ? 2 : args.p_viewed.includes(id) ? 1 : 0;
      result = rows.filter(row => row.id !== args.p_pin && (!args.p_topic || row.metadata.topic === args.p_topic))
        .sort((a, b) => rank(a.id) - rank(b.id) || a.position - b.position)
        .slice(offset, offset + pageSize + 1)
        .map((snapshot, index) => ({ snapshot, cutoff: "2026-01-01T00:00:00Z",
          rank_key: ["0", String(offset + index + 1), "0", "0", "0"] }));
    } else if (request.url?.endsWith("/wisnip_library_relations")) {
      result = args.p_id === fullId ? [{ id: definitionId, kind: "library", title: "Motion definition" }] : [];
    } else if (request.url?.endsWith("/public_production")) {
      result = snapshots.get(args.p_revision);
    } else if (request.url === "/auth/v1/user") {
      const payload = request.headers.authorization?.split(".")[1] ?? "";
      const { sub } = JSON.parse(Buffer.from(payload, "base64url").toString());
      result = [other, captionViewer].find(account => account.id === sub) ?? user;
    } else if (request.url?.endsWith("/wisnip_sync_flow_history")) {
      if (rejectHistory) {
        rejectedHistory++;
        response.writeHead(503, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ message: "Fixture database temporarily unavailable" }));
        return;
      }
      historyBatches.push({ owner: args.p_owner, records: args.p_records });
      result = args.p_records.map((record: { entry: string }) => record.entry);
    } else if (request.url?.startsWith("/rest/v1/wisnip_reactions?") ||
        request.url?.startsWith("/rest/v1/wisnip_watch_history?")) {
      result = [];
    } else if (request.url?.startsWith("/rest/v1/wisnip_profiles?")) {
      result = request.url.includes(captionViewer.id) ? { settings: { subtitleVisibility: true } } : null;
    } else if (request.url?.startsWith("/rest/v1/admin_roles?")) {
      result = [{ role: "super_admin" }];
    } else if (request.url?.endsWith("/studio_save")) {
      savedStudio = args.p_document;
      result = 2;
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
      SUPABASE_PUBLISHABLE_KEY: "local-fixture", APP_ORIGIN: url },
    stdio: ["ignore", "ignore", "pipe"], windowsHide: true,
  });

  let appErrors = "";
  app.stderr.on("data", chunk => { appErrors = (appErrors + chunk).slice(-8000); });
  try {
    await expect.poll(async () => (await fetch(url + "/flow").catch(() => null))?.status, { timeout: 30_000 })
      .toBe(200);
    const browser = await chromium.launch({ executablePath });
    try {
      for (const desktop of [true, false]) {
        offsets.length = 0;
        const page = await browser.newPage({ viewport: desktop ? { width: 1366, height: 900 } : { width: 390, height: 780 },
          colorScheme: desktop ? "light" : "dark", isMobile: !desktop, hasTouch: !desktop });
        try {
          const definitions: string[] = [];
          page.on("request", request => {
            if (request.url().includes("/public-definition/")) definitions.push(request.url());
          });
          await page.goto(url + "/flow");
          await expect.poll(() => page.locator("html").getAttribute("data-theme")).toBe(desktop ? "light" : "dark");
          const titles = page.locator(".wp-flow-caption h2");
          const summaries = page.locator(".wp-flow-frame");
          const firstFrame = summaries.first().frameLocator("iframe").locator("[data-frame]");
          await firstFrame.waitFor();
          expect(definitions).toEqual([]);
          await expect.poll(() => summaries.first().locator(".wp-flow-player-slot").getAttribute("inert")).toBeNull();
          const frame = summaries.first();
          const nav = desktop ? page.locator(".wp-nav-inner") : page.getByRole("navigation", { name: "Mobile primary" });
          expect(await nav.evaluate(el => parseFloat(getComputedStyle(el).borderTopLeftRadius))).toBeGreaterThan(30);
          const summaryBox = (await frame.boundingBox())!;
          expect(summaryBox.width / summaryBox.height).toBeCloseTo(4 / 5);
          if (desktop) {
            const explorationBox = (await page.locator(".wp-exploration").first().boundingBox())!;
            expect(explorationBox.width).toBeCloseTo(summaryBox.width);
            expect(explorationBox.height).toBeCloseTo(summaryBox.height);
          }
          const center = { x: summaryBox.x + summaryBox.width / 2, y: summaryBox.y + summaryBox.height / 2 };
          const playbackGesture = desktop ? page.mouse.click.bind(page.mouse) : page.touchscreen.tap.bind(page.touchscreen);
          const pause = frame.getByRole("button", { name: "Pause", exact: true });
          const play = frame.getByRole("button", { name: "Play", exact: true });
          const slider = frame.getByRole("slider", { name: "Playback position" });
          await expect.poll(() => slider.isEnabled()).toBe(true);
          await expect.poll(() => pause.count()).toBe(1);
          await playbackGesture(center.x, center.y);
          await expect.poll(() => play.count()).toBe(1);
          await frame.locator(".wp-play-indicator").waitFor();
          const seekBox = (await slider.boundingBox())!;
          expect(seekBox.x).toBeCloseTo(summaryBox.x);
          expect(seekBox.width).toBeCloseTo(summaryBox.width);
          expect(seekBox.y + seekBox.height).toBeCloseTo(summaryBox.y + summaryBox.height);
          expect(seekBox.height).toBeGreaterThanOrEqual(24);
          await playbackGesture(seekBox.x + seekBox.width / 2, seekBox.y + seekBox.height / 2);
          const duration = Number(await slider.getAttribute("max"));
          await expect.poll(async () => Math.abs(Number(await slider.inputValue()) - duration / 2)).toBeLessThan(0.1);
          expect(await play.count()).toBe(1);
          await playbackGesture(center.x, center.y);
          await expect.poll(() => pause.count()).toBe(1);
          const audio = frame.getByRole("button", { name: /Mute audio|Activate audio/ });
          if (await audio.getAttribute("aria-label") === "Activate audio") await audio.click();
          await frame.getByRole("button", { name: "Mute audio" }).click();
          await frame.getByRole("button", { name: "Enable audio" }).waitFor();
          expect(await page.evaluate(() => localStorage.getItem("wisnip-muted"))).toBe("true");
          const motion = summaries.first().frameLocator("iframe").getByRole("button", { name: "Motion term" });
          await motion.press("Enter");
          await page.getByRole("heading", { name: "Motion definition" }).waitFor({ timeout: 7000 });
          await page.getByRole("button", { name: "Close dialog" }).click();
          const firstIframe = await summaries.first().locator("iframe").elementHandle();
          if (desktop) {
            const control = page.locator(".wp-flow-row").first().locator(".wp-exploration")
              .frameLocator("iframe").getByRole("button", { name: "Count 0" });
            await control.click();
            const explorationPage = page.locator(".wp-exploration").first();
            expect(await explorationPage.evaluate(el => {
              el.scrollTop = 80;
              return el.scrollTop;
            })).toBeGreaterThan(0);
            await explorationPage
              .frameLocator("iframe").getByRole("button", { name: "Exploration term" }).press("Enter");
            await page.getByRole("heading", { name: "Motion definition" }).waitFor({ timeout: 7000 });
            await page.getByRole("button", { name: "Close dialog" }).click();
          } else {
            await page.getByRole("button", { name: "Explore" }).first().click();
            await page.locator("dialog[open]").frameLocator("iframe").getByRole("button", { name: "Count 0" }).click();
            await page.locator("dialog[open]").frameLocator("iframe")
              .getByRole("button", { name: "Exploration term" }).press("Enter");
            const library = page.getByRole("dialog", { name: "Library" });
            await library.getByRole("heading", { name: "Motion definition" }).waitFor({ timeout: 7000 });
            await library.getByRole("button", { name: "Close dialog" }).click();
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
          await summaries.nth(23).evaluate(el => el.scrollIntoView({ block: "end", behavior: "instant" }));
          await page.evaluate(() => document.querySelector(".wp-flow-next")?.scrollIntoView({ block: "end", behavior: "instant" }));
          await expect.poll(() => titles.count(), { timeout: 15_000 }).toBe(36);
          expect(new Set(await titles.allTextContents()).size).toBe(36);
          expect(offsets).toEqual([0, 12, 24]);
          expect(await page.locator(".wp-flow-player-slot").count()).toBeLessThanOrEqual(3);
          await page.getByText("Topics", { exact: true }).click();
          await page.getByRole("link", { name: "Motion", exact: true }).click();
          await expect.poll(() => titles.count()).toBe(12);

          await page.goto(url + "/library");
          const dialog = page.getByRole("dialog", { name: "Library" });
          await page.route("https://fixture.invalid/diagram.webp", route => route.fulfill({
            contentType: "image/svg+xml",
            body: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><path d="M15 150L305 15" stroke="#4285f4" stroke-width="4"/></svg>',
          }));
          for (const [title, tabs] of [
            ["Motion definition", []],
            ["Example concept", ["Definition", "Examples"]],
            ["Expanded concept", ["Definition", "Detailed explanation", "Examples", "Formulas", "Derivations", "Visualizations", "Related concepts"]],
          ] as const) {
            await page.getByRole("button", { name: new RegExp("^" + title) }).click();
            await dialog.getByRole("heading", { name: title }).waitFor();
            expect(await dialog.getByRole("tab").allTextContents()).toEqual(tabs);
            if (!tabs.length) expect(await dialog.getByRole("tablist").count()).toBe(0);
            if (tabs.length) expect(await dialog.getByRole("tab", { name: "Definition" }).getAttribute("aria-selected")).toBe("true");
            if (title !== "Expanded concept") await dialog.getByRole("button", { name: "Close dialog" }).click();
          }
          await dialog.getByRole("tab", { name: "Detailed explanation" }).click();
          expect(await dialog.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
          await dialog.getByRole("tab", { name: "Formulas" }).click();
          expect(await dialog.locator("mfrac").evaluate(el => el.namespaceURI)).toBe("http://www.w3.org/1998/Math/MathML");
          await dialog.getByRole("tab", { name: "Derivations" }).click();
          expect(await dialog.locator("ol li").allTextContents()).toEqual(["Start with distance.", "Divide by time."]);
          await dialog.getByRole("tab", { name: "Visualizations" }).click();
          const diagram = dialog.getByAltText("A position graph");
          expect(await diagram.getAttribute("loading")).toBe("lazy");
          await expect.poll(() => diagram.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(320);
          await dialog.getByRole("tab", { name: "Related concepts" }).click();
          await dialog.getByRole("button", { name: "Motion definition" }).click();
          await dialog.getByRole("heading", { name: "Motion definition" }).waitFor();
          const beforeBack = definitions.length;
          await dialog.getByRole("button", { name: "Back" }).click();
          await dialog.getByRole("heading", { name: "Expanded concept" }).waitFor();
          expect(definitions).toHaveLength(beforeBack);

          const secondTheme = desktop ? "dark" : "light";
          await page.emulateMedia({ colorScheme: secondTheme });
          await expect.poll(() => page.locator("html").getAttribute("data-theme")).toBe(secondTheme);
          await dialog.getByRole("tab", { name: "Definition" }).press("End");
          expect(await dialog.getByRole("tab", { name: "Related concepts" }).getAttribute("aria-selected")).toBe("true");
          expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
        } finally {
          await page.close();
        }
      }
      const captionsPage = await browser.newPage({ reducedMotion: "reduce", viewport: { width: 390, height: 780 } });
      try {
        await signInAs(captionsPage.context(), captionViewer, url);
        await captionsPage.goto(url + "/flow");
        const frame = captionsPage.locator(".wp-flow-frame").first();
        const subtitle = frame.locator(".wp-subtitle");
        const singleCue = subtitle.getByRole("button", { name: "Motion" });
        await singleCue.waitFor();
        await singleCue.click();
        const library = captionsPage.getByRole("dialog", { name: "Library" });
        await library.getByRole("heading", { name: "Motion definition" }).waitFor();
        await library.getByRole("button", { name: "Close dialog" }).click();
        const single = (await subtitle.boundingBox())!;
        const slider = frame.getByRole("slider", { name: "Playback position" });
        await slider.fill("5");
        await subtitle.getByText("Motion is a change in position.").waitFor();
        const multiline = (await subtitle.boundingBox())!;
        const audio = frame.getByRole("button", { name: /Mute audio|Activate audio|Enable audio/ });
        const audioBox = (await audio.boundingBox())!;
        const frameBox = (await frame.boundingBox())!;
        expect(multiline.height).toBeGreaterThan(single.height);
        expect(multiline.x + multiline.width).toBeLessThanOrEqual(audioBox.x);
        expect(frameBox.y + frameBox.height - multiline.y - multiline.height).toBeCloseTo(6.4, 0);
        expect(await subtitle.locator(":scope > span").evaluate(el => getComputedStyle(el).fontWeight)).toBe("700");
      } finally {
        await captionsPage.close();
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
        await journey.getByRole("button", { name: "Play", exact: true }).click();
        await expect.poll(async () => Number(await seek.inputValue())).toBeGreaterThan(2670);
        await journey.getByRole("button", { name: "Motion", exact: true }).click();
        await journey.getByRole("heading", { name: "Motion definition", exact: true }).waitFor();
        await journey.getByText("A change in position over time.", { exact: true }).waitFor();
        const paused = await seek.inputValue();
        await journey.waitForTimeout(200);
        expect(await seek.inputValue()).toBe(paused);
        await journey.getByRole("button", { name: "Close dialog" }).click();
        await expect.poll(async () => Number(await seek.inputValue())).toBeGreaterThan(Number(paused));
        await journey.getByRole("button", { name: "Pause", exact: true }).click();
        await seek.fill("1000");
        await expect.poll(() => journey.locator(".wp-subtitle").count()).toBe(0);
      } finally {
        await journey.close();
      }
      const historyContext = await browser.newContext({ reducedMotion: "reduce" });
      try {
        const page = await historyContext.newPage();
        const firstFlow = page.locator(".wp-flow-caption h2").first();
        const explore = async () => {
          const control = page.locator(".wp-flow-row").first().locator(".wp-exploration")
            .frameLocator("iframe").getByRole("button", { name: "Count 0" });
          await control.click();
          await expect.poll(async () => (await historyContext.cookies(url)).some(cookie =>
            cookie.name === "wisnip-flow-local")).toBe(true);
        };

        await page.goto(url + "/flow");
        await firstFlow.waitFor();
        expect(await firstFlow.textContent()).toBe("Flow 1");
        await page.locator(".wp-flow-frame").first().frameLocator("iframe").locator("[data-frame]").waitFor();
        expect((await historyContext.cookies(url)).some(cookie => cookie.name === "wisnip-flow-local")).toBe(false);
        await explore();
        await page.reload();
        await expect.poll(() => firstFlow.textContent()).toBe("Flow 2");
        expect(historyBatches).toHaveLength(0);

        await signInAs(historyContext, user, url);
        await page.reload();
        await expect.poll(() => firstFlow.textContent()).toBe("Flow 2");
        await page.getByRole("link", { name: "Science", exact: true }).first().click();
        await expect.poll(() => firstFlow.textContent()).toBe("Flow 2");
        expect(historyBatches).toHaveLength(0);

        rejectHistory = true;
        await page.reload();
        await expect.poll(() => firstFlow.textContent()).toBe("Flow 2");
        await expect.poll(() => rejectedHistory).toBeGreaterThan(0);
        expect(historyBatches).toHaveLength(0);

        await signInAs(historyContext, other, url);
        const otherTab = await historyContext.newPage();
        await otherTab.bringToFront();
        await otherTab.goto(url + "/flow");
        await expect.poll(() => otherTab.locator(".wp-flow-caption h2").first().textContent()).toBe("Flow 1");
        expect(historyBatches).toHaveLength(0);

        await signInAs(historyContext, user, url);
        rejectHistory = false;
        await page.reload();
        await page.bringToFront();
        await expect.poll(() => historyBatches.length).toBeGreaterThan(0);
        for (const batch of historyBatches) {
          expect(batch).toMatchObject({ owner: user.id, records: [{ entry: rows[0].id, completed: false }] });
        }
        await expect.poll(async () => page.evaluate(async () => {
          const db = await new Promise<IDBDatabase>((resolve, reject) => {
            const open = indexedDB.open("wisnip-flow-history", 1);
            open.onsuccess = () => resolve(open.result);
            open.onerror = () => reject(open.error);
          });
          return new Promise<number>((resolve, reject) => {
            const read = db.transaction("records").objectStore("records").getAll();
            read.onsuccess = () => { resolve(read.result.filter(record => record.pending).length); db.close(); };
            read.onerror = () => reject(read.error);
          });
        })).toBe(0);
        await historyContext.clearCookies({ name: "sb-127-auth-token" });
        await page.goto(url + "/flow");
        await expect.poll(() => firstFlow.textContent()).toBe("Flow 1");
      } finally {
        await historyContext.close();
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

        await studio.getByRole("button", { name: "Play or pause" }).click();
        await expect.poll(async () => Number(await studio.getByRole("slider", { name: "Master playhead" }).inputValue())).toBeGreaterThan(0);
        await studio.getByRole("button", { name: "Stop", exact: true }).click();
        const editorPanel = studio.locator("section").filter({ has: studio.getByRole("heading", { name: "Scoped code editor" }) });
        const json = editorPanel.getByRole("textbox", { name: "Production JSON" });
        const apply = () => studio.getByRole("button", { name: "Apply", exact: true }).click();
        const { id: _working, ...production } = summary;
        const { id: _scene, ...authoredScene } = createScene("Scene authored from JSON", 60);
        const { id: _parent, ...parent } = createVisual("Parent layer", 60);
        const { id: _child, ...child } = createVisual("Child layer", 60);
        const childCode = { language: "jsx", source: "export default () => <button style={{ position: 'absolute', top: 150, left: 160, width: 180, height: 60 }}>Selectable child</button>" };
        await studio.getByRole("button", { name: "Code", exact: true }).click();
        await json.fill(JSON.stringify({ ...production, title: "Authored by fixture",
          scenes: [{ ...authoredScene, visuals: [{ ...parent, children: [{ ...child, code: childCode }] }] }] }));
        const pasted = await json.inputValue();
        await studio.getByRole("button", { name: "Visual", exact: true }).click();
        await studio.getByRole("button", { name: "Split", exact: true }).click();
        expect(await json.inputValue()).toBe(pasted);
        await studio.getByRole("button", { name: "Validate", exact: true }).click();
        await studio.getByText("Valid production", { exact: true }).waitFor();
        await apply();
        const target = iframe.contentFrame().getByRole("button", { name: "Selectable child" });
        await target.waitFor();
        const local = await target.evaluate(element => {
          const box = element.getBoundingClientRect();
          return { x: (box.left + box.width / 2) / innerWidth, y: (box.top + box.height / 2) / innerHeight };
        });
        const frame = (await iframe.boundingBox())!;
        await studio.mouse.click(frame.x + local.x * frame.width, frame.y + local.y * frame.height);
        const childSelection = studio.getByLabel("Scene strip").getByRole("button", { name: "Child layer", exact: true, pressed: true });
        await childSelection.waitFor();
        await iframe.contentFrame().locator("[data-wisnip-visual-selected] > button").waitFor();
        expect(JSON.parse(await json.inputValue()).name).toBe("Child layer");
        const timelinePanel = studio.locator("section").filter({ has: studio.getByRole("heading", { name: "Master timeline" }) });
        await timelinePanel.getByRole("button", { name: "Parent layer", exact: true }).click();
        await expect.poll(() => iframe.contentFrame().locator("[data-wisnip-visual-selected]").getAttribute("data-wisnip-visual-id"))
          .toBe(JSON.parse(await json.inputValue()).id);
        await expect.poll(() => childSelection.count()).toBe(0);
        await timelinePanel.getByRole("button", { name: "Child layer", exact: true }).click();
        await studio.getByRole("button", { name: "Visual source", exact: true }).click();
        const source = studio.getByRole("textbox", { name: "Visual source" });
        await source.fill("export default () => <");
        await apply();
        await studio.getByText(/visual.code:/).waitFor();
        await editorPanel.getByRole("button", { name: "Discard", exact: true }).click();
        await studio.getByRole("button", { name: "Visual JSON", exact: true }).click();

        const create = async (kind: string, payload: unknown) => {
          await studio.getByLabel("Create from JSON").selectOption(kind);
          await json.fill(JSON.stringify(payload));
          await apply();
          await expect.poll(async () => {
            try { return JSON.parse(await json.inputValue()).id; } catch { return undefined; }
          }).toBeTruthy();
        };
        const { id: _effect, ...effect } = createAudio({ type: "code",
          code: { language: "javascript", source: '{"notes":[{"startTime":0,"frequency":220,"duration":0.5,"volume":0.1}]}' } },
          "Fixture sound", "effect", 60);
        const { id: _speech, ...speech } = createAudio({ type: "narration", text: "Fixture speech",
          voice: "am_onyx", language: "en" }, "Fixture narration", "narration", 60);
        const subtitle = { language: "en", label: "Fixture subtitles", style: {},
          cues: [{ text: "Fixture cue", startFrame: 0, durationInFrames: 30 }] };
        await create("scene", { ...authoredScene, name: "Second scene", visuals: [{ ...parent }], audio: [effect], subtitles: [subtitle] });
        await create("visual", { ...child, name: "Separate visual", code: childCode, enabled: false });
        await create("audio", { ...effect, name: "Second sound" });
        await create("subtitle", { ...subtitle, label: "Second track" });
        await create("narration", speech);
        await timelinePanel.getByRole("button", { name: "Second sound", exact: true }).click();
        const inspector = studio.locator("section").filter({ has: studio.getByRole("heading", { name: "Inspector" }) });
        await inspector.getByRole("button", { name: "Second sound", exact: true, pressed: true }).waitFor();
        expect(JSON.parse(await json.inputValue()).name).toBe("Second sound");
        await inspector.getByLabel("Name", { exact: true }).fill("Renamed sound");
        await inspector.getByLabel("Name", { exact: true }).press("Tab");
        await expect.poll(async () => JSON.parse(await json.inputValue()).name).toBe("Renamed sound");
        await inspector.getByRole("button", { name: "Save audio edits" }).click();
        await inspector.getByRole("button", { name: "Prepare audio", exact: true }).click();
        const previewClip = inspector.getByRole("button", { name: "Preview clip" });
        await expect.poll(() => previewClip.isEnabled()).toBe(true);
        await previewClip.click();
        const previewPanel = studio.locator("section").filter({ has: studio.getByRole("heading", { name: "Production preview" }) });
        await studio.getByRole("slider", { name: "Master playhead" }).fill("61");
        await previewPanel.getByText("Fixture cue", { exact: true }).first().waitFor();

        await studio.getByRole("button", { name: "Production", exact: true }).click();
        const valid = JSON.parse(await json.inputValue());
        await json.fill("{");
        await apply();
        await studio.getByText(/Malformed JSON/).waitFor();
        await editorPanel.getByRole("button", { name: "Discard", exact: true }).click();
        expect(JSON.parse(await json.inputValue())).toEqual(valid);
        await studio.getByRole("button", { name: "Save production", exact: true }).click();
        await studio.getByText("Saved to Supabase", { exact: true }).waitFor();
        expect(savedStudio).toEqual(valid);

        const narrationCalls: string[] = [];
        studio.on("request", request => { if (request.url().includes("/admin/narration-api")) narrationCalls.push(request.method()); });
        const prepared: Production = structuredClone(valid);
        const second = prepared.scenes[1];
        const clip = second.audio.find(item => item.name === "Fixture narration")!;
        if (clip.source.type !== "narration") throw new Error("Expected the authored narration clip");
        const assetId = randomUUID(), revisionId = randomUUID(), alias = randomUUID();
        const wav = Buffer.from(encodeWav(new Float32Array(2400), 24000));
        const resource = { format: "wisnip-resource", version: 1, id: assetId, revisionId, name: "Prepared fixture speech",
          description: "", kind: "audio", target: "audio", parameters: [], dependencies: [], tags: [], metadata: {}, createdAt: new Date(0).toISOString(),
          source: { type: "asset", bucket: "fixture", path: "fixture-audio.wav", mimeType: "audio/wav", byteSize: wav.length, checksum: null } };
        await studio.route("**/fixture-audio.wav", route => route.fulfill({ contentType: "audio/wav", body: wav }));
        await studio.route(requestUrl => requestUrl.pathname === "/admin/studio-api" && requestUrl.searchParams.get("resource") === assetId,
          route => route.fulfill({ json: new URL(route.request().url()).searchParams.has("asset") ? { url: url + "/fixture-audio.wav" } : { resource } }));
        clip.source.preparedResourceRefId = alias;
        clip.source.preparedKey = await narrationKey(narrationSettings(clip));
        prepared.resources.push({ id: alias, resourceId: assetId, revisionId, parameters: {} });
        await json.fill(JSON.stringify(prepared));
        await apply();
        await expect.poll(async () => JSON.parse(await json.inputValue()).resources?.[0]?.id).toBe(alias);
        const separate = second.visuals.find(item => item.name === "Separate visual")!;
        await studio.getByLabel("Edit scene component").selectOption(separate.id);
        await inspector.getByLabel("Visible", { exact: true }).check();
        await inspector.getByRole("button", { name: "Save visual edits" }).click();
        await iframe.contentFrame().getByRole("button", { name: "Selectable child" }).waitFor();
        await studio.getByRole("button", { name: "Production", exact: true }).click();
        const afterVisualEdit: Production = JSON.parse(await json.inputValue());
        expect(afterVisualEdit.scenes[1].audio.find(item => item.id === clip.id)?.source).toEqual(clip.source);
        expect(afterVisualEdit.resources).toEqual(prepared.resources);
        expect(narrationCalls).toEqual([]);

        // The fixture proxy simulates a replaced build without touching any compiled files.
        let missingRuntime = true;
        const assetProxy = createServer((request, response) => {
          if (missingRuntime && /^\/assets\/visual-runtime-[^/?]+\.js(?:\?|$)/.test(request.url ?? "")) {
            response.writeHead(404, { "Content-Type": "text/plain", "Cache-Control": "no-store" });
            response.end("Missing fixture asset");
            return;
          }
          const upstream = forwardRequest(new URL(request.url ?? "/", url),
            { method: request.method, headers: request.headers }, result => {
              response.writeHead(result.statusCode ?? 502, result.headers);
              result.pipe(response);
            });
          upstream.on("error", () => { response.writeHead(502); response.end(); });
          request.pipe(upstream);
        });
        const proxyUrl = "http://127.0.0.1:" + await listen(assetProxy);
        try {
          const diagnostic = await browser.newPage({ viewport: { width: 1366, height: 900 },
            storageState: await studio.context().storageState() });
          try {
            await diagnostic.goto(proxyUrl + "/admin/studio?id=" + summary.id);
            await diagnostic.getByText(/did not acknowledge the sandbox.*HTTP 404/).first().waitFor({ timeout: 22_000 });
            missingRuntime = false;
            await diagnostic.getByRole("button", { name: "Reload preview" }).click();
            await diagnostic.frameLocator('iframe[title="Wisnip production preview"]').locator("[data-frame]").waitFor();
          } finally {
            await diagnostic.close();
          }
        } finally {
          assetProxy.closeAllConnections();
          assetProxy.close();
        }
      } finally {
        await studio.close();
      }
    } finally {
      await browser.close();
    }
  } catch (error) {
    if (appErrors) console.error(appErrors);
    throw error;
  } finally {
    app.kill();
    database.closeAllConnections();
    database.close();
  }
}, 120_000);
