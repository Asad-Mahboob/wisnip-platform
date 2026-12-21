import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer, request as forwardRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { chromium, type BrowserContext, type Locator } from "playwright-core";
import { expect, it } from "vitest";
import type { Entry } from "../app/catalogue/model";
import { createAudio, createProduction, createScene, createVisual, type Production } from "../app/production";
import { encodeWav } from "../app/runtime/audio/narration/wav";
import { narrationKey, narrationSettings } from "../app/runtime/audio/narration/prepared";
import { pageSize } from "../app/public/pagination";
import { presentationTokens } from "../app/runtime/visual/presentation-theme";

function sandboxPalette(iframe: Locator) {
  return iframe.contentFrame().locator("html").evaluate((el, tokens) => {
    const style = getComputedStyle(el);
    return {
      background: style.backgroundColor, color: style.color, scheme: style.colorScheme,
      tokens: tokens.map(token => style.getPropertyValue(token).trim()),
    };
  }, presentationTokens);
}

async function expectDefaultSandbox(iframe: Locator) {
  expect(await iframe.getAttribute("sandbox")).toBe("allow-scripts");
  expect(await iframe.contentFrame().locator("html").evaluate(el => ({
    optedIn: el.hasAttribute("data-wisnip-inherited-theme"),
    background: getComputedStyle(el).backgroundColor,
    surface: getComputedStyle(el).getPropertyValue("--wp-surface"),
  }))).toEqual({ optedIn: false, background: "rgba(0, 0, 0, 0)", surface: "" });
  expect(await iframe.evaluate(el => getComputedStyle(el.parentElement!.parentElement!).backgroundColor)).toBe("rgb(0, 0, 0)");
}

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
    `import React from 'react'; export default ({frame, viewport}) => <><style>{\`
      body { background: #fafafa; color: #151515; }
      @media (prefers-color-scheme: dark) { body { background: #151515; color: #fafafa; } }
      \`}</style><p data-frame={frame} data-preview={viewport?.previewResolution?.mode ?? "public"}>Summary frame {frame}</p>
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
  function link(production: typeof summary, revisionId = randomUUID()) {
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
  // Exercise the static poster lookup with a matching release, followed by
  // an episode with a different revision and no artwork.
  const posterRevision = "c0b047f7-885f-4a5b-a907-9a6f26e12009";
  const journeyLink = link(longJourney, posterRevision);
  const branching = createProduction("Branch", { width: 640, height: 360, mode: "hybrid", fps: 30 });
  branching.scenes = ["start", "bypass", "ending"].map(id => ({
    ...createScene(id, 90), id, code: { language: "jsx" as const,
      source: `import React from 'react'; export default () => <div data-branch="${id}">${id}</div>` },
  }));
  branching.interaction = {
    version: 1, variables: [], regions: [], sounds: [], routes: [],
    checkpoints: [{ id: "jump", label: "Branch", sceneId: "start", frame: 15, prompt: "Continue to ending",
      outcomes: [{ id: "finish", label: "Finish", goto: "ending" }] }],
  };
  const branchLink = link(branching);
  function libraryEntry(id: string, position: number, title: string, definition: string, source: string, related: string[] = []) {
    const production = createProduction(title, { mode: "interactive", width: 640, height: 320 });
    production.scenes[0].code = { language: "jsx", source };
    production.properties.libraryEntryIds = related;
    const libraryProduction = link(production);
    return {
      id, kind: "library", slug: title.toLowerCase().replaceAll(" ", "-"), position, parentId: null,
      dependencies: { ...dependencies, productions: [libraryProduction] },
      metadata: { title, description: "", entryType: "concept", definition, aliases: ["kinematics"], libraryProduction, related },
    };
  }
  const libraryAndJourney = [
    libraryEntry(definitionId, 0, "Motion definition", "A change in position over time.",
      "import React from 'react'; export default () => <p>A change in position over time.</p>;"),
    libraryEntry(examplesId, 1, "Example concept", "An example definition.",
      "import React from 'react'; export default () => <details style={{background: '#192a3b', color: '#e1d2c3'}}><summary>Examples</summary><p>A moving train.</p></details>;"),
    libraryEntry(fullId, 2, "Expanded concept", "An expanded definition.", `
      import React, { useState } from 'react';
      export default function Concept() {
        const [position, setPosition] = useState(0);
        return <article style={{padding: 12, background: 'transparent'}}>
          <p style={{borderColor: 'var(--wp-primary)'}}>An expanded definition.</p>
          <math><mfrac><mi>d</mi><mi>t</mi></mfrac></math>
          <svg width="160" height="60" aria-label="Position graph" role="img">
            <circle cx={20 + position * 20} cy="30" r="10" fill="currentColor"/>
          </svg>
          <button onClick={() => setPosition(position + 1)}>Move point</button>
          <details><summary>Long explanation</summary>
            <ol>{Array.from({length: 100}, (_, index) => <li key={index}>Step {index + 1}</li>)}</ol>
          </details>
          <button data-library-id="${definitionId}">Read definition</button>
        </article>;
      }
    `, [definitionId]),
    { id: journeyId, kind: "journey", slug: "long-journey", position: 0, parentId: null, dependencies,
      metadata: { title: "Long Journey fixture", description: "", subject: null, topic: null,
        artwork: "", banner: "", presentation: "movie", trailer: null, releaseAt: null } },
    { id: randomUUID(), kind: "journey-item", slug: "long-journey-item", position: 0, parentId: journeyId,
      dependencies: { ...dependencies, productions: [journeyLink] },
      metadata: { title: "Long Journey video", description: "", artwork: "", production: journeyLink, trailer: null,
        season: null, episode: null, movie: 1, releaseAt: null } },
  ];
  libraryAndJourney.push({
    id: randomUUID(), kind: "journey-item", slug: "second-episode", position: 1, parentId: journeyId,
    dependencies: { ...dependencies, productions: [branchLink] },
    metadata: { title: "Second episode", description: "", artwork: "", production: branchLink, trailer: null,
      season: null, episode: null, movie: 2, releaseAt: null },
  });
  const libraryLink = libraryAndJourney[2].dependencies.productions[0];
  const edition = {
    id: randomUUID(), kind: "edition", slug: "theme-fixture", parentId: null, position: 0, dependencies,
    metadata: { title: "Theme fixture", description: "", journey: journeyId, artwork: "", active: true,
      accent: "", page: "", text: "", startsAt: null, endsAt: null,
      theme: {
        light: { page: "#f7f4f0", surface: "#f0e4d8", text: "#231e19", primary: "#563191", secondary: "#236846", muted: "#6c6156", border: "#c8b8a8" },
        dark: { page: "#171b24", surface: "#242937", text: "#f4e8d9", primary: "#bd9cfa", secondary: "#8bdfad", muted: "#b8ad9d", border: "#535969" },
        heading: "system", body: "system",
      } },
  };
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
  let createdLibraryProductionId: string | undefined;
  let libraryDraft: Entry | undefined;
  const database = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const args = body ? JSON.parse(body) : {};
    let result: unknown;
    if (request.url?.endsWith("/public_catalogue_index")) {
      result = [...rows, ...taxonomy, ...libraryAndJourney].map(row => ({
        entry_id: row.id, kind: row.kind, slug: row.slug, title: row.metadata.title, parent_id: row.parentId,
      }));
    } else if (request.url?.endsWith("/public_catalogue")) {
      const kinds: string[] = args.p_kinds;
      let matching = [...rows, ...taxonomy, ...libraryAndJourney, edition].filter(row => kinds.includes(row.kind));
      if (args.p_entry) matching = matching.filter(row => row.id === args.p_entry);
      if (args.p_parent) matching = matching.filter(row => row.parentId === args.p_parent);
      if (args.p_topic) matching = matching.filter(row => "topic" in row.metadata && row.metadata.topic === args.p_topic);
      if (args.p_query) matching = matching.filter(row => "aliases" in row.metadata &&
        [row.metadata.title, row.metadata.definition, ...row.metadata.aliases].join(" ").includes(args.p_query));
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
      const publication = [...rows, ...libraryAndJourney].find(row => row.id === args.p_entry);
      if (publication?.dependencies.productions.some(item => item.revisionId === args.p_revision))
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
    } else if (request.url?.startsWith("/rest/v1/productions?") && request.url.includes("library_private")) {
      result = { library_private: request.url.includes(libraryLink.productionId) ||
        !!createdLibraryProductionId && request.url.includes(createdLibraryProductionId) };
    } else if (request.url?.startsWith("/rest/v1/production_revisions?") && request.url.includes(libraryLink.revisionId)) {
      result = { snapshot: snapshots.get(libraryLink.revisionId), label: "Library appearance" };
    } else if (request.url?.startsWith("/rest/v1/catalogue_entries?")) {
      if (request.method === "POST") {
        libraryDraft = { ...args, id: randomUUID(), version: 1, published_id: null, archived_at: null,
          updated_at: new Date().toISOString() };
        result = { id: libraryDraft!.id };
      } else {
        result = libraryDraft ? [libraryDraft] : [];
      }
    } else if (request.url?.startsWith("/rest/v1/rpc/admin_published_productions")) {
      result = [];
    } else if (request.url?.endsWith("/studio_save_v2")) {
      savedStudio = args.p_document;
      result = { version: args.p_expected + 1, revision: null, deduplicated: false, unchanged: false };
    } else if (request.url?.endsWith("/studio_save") || request.url?.endsWith("/studio_create_library_body")) {
      savedStudio = args.p_document;
      if (request.url.endsWith("/studio_create_library_body")) createdLibraryProductionId = savedStudio?.id;
      result = 2;
    } else if (request.url?.endsWith("/studio_load_working")) {
      const production = [summary, exploration, snapshots.get(libraryLink.revisionId), savedStudio].find(item => item?.id === args.p_id);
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
      let desktopExplorationPalette: Awaited<ReturnType<typeof sandboxPalette>> | undefined;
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
          expect(await firstFrame.getAttribute("data-preview")).toBe("public");
          await expectDefaultSandbox(summaries.first().locator("iframe"));
          expect(definitions).toEqual([]);
          await expect.poll(() => summaries.first().locator(".wp-flow-player-slot").getAttribute("inert")).toBeNull();
          const frame = summaries.first();
          const nav = desktop ? page.locator(".wp-nav-inner") : page.getByRole("navigation", { name: "Mobile primary" });
          expect(await nav.evaluate(el => parseFloat(getComputedStyle(el).borderTopLeftRadius))).toBeGreaterThan(30);
          // Desktop panels are 4:5 whatever the production's dimensions; on a phone the frame fills the space
          // between the subject row and the caption. This 16:9 fixture contain-fits inside the frame either
          // way: it spans the frame's width at its own shape, centred, never cropped or stretched.
          const summaryBox = (await frame.boundingBox())!;
          if (desktop) expect(summaryBox.width / summaryBox.height).toBeCloseTo(0.8, 2);
          await expect.poll(async () => {
            const box = (await frame.locator("iframe").boundingBox())!;
            return box.width / box.height;
          }).toBeCloseTo(16 / 9, 2);
          const sandboxBox = (await frame.locator("iframe").boundingBox())!;
          expect(sandboxBox.width).toBeCloseTo(summaryBox.width, 0);
          expect(sandboxBox.y + sandboxBox.height / 2).toBeCloseTo(summaryBox.y + summaryBox.height / 2, 0);
          // One Flow fills the scroll root edge to edge, and the Summary (with Exploration beside it on
          // desktop) reaches the edge of its stage in at least one dimension.
          const listBox = (await page.locator(".wp-flow-list").boundingBox())!;
          const rowBox = (await page.locator(".wp-flow-row").first().boundingBox())!;
          expect(rowBox.x).toBeCloseTo(0, 0);
          expect(rowBox.width).toBeCloseTo(page.viewportSize()!.width, 0);
          expect(rowBox.height).toBeCloseTo(listBox.height, 0);
          const stageBox = (await page.locator(".wp-flow-stage").first().boundingBox())!;
          const pagesWidth = (desktop ? 2 : 1) * summaryBox.width;
          expect(Math.min(Math.abs(stageBox.width - pagesWidth), Math.abs(stageBox.height - summaryBox.height))).toBeLessThan(1);
          expect(await page.locator(".wp-flow-row").first().evaluate(el => {
            const style = getComputedStyle(el);
            return [style.borderTopWidth, style.borderTopLeftRadius, style.paddingTop, style.paddingLeft];
          })).toEqual(["0px", "0px", "0px", "0px"]);
          if (desktop) {
            const explorationBox = (await page.locator(".wp-exploration").first().boundingBox())!;
            expect(explorationBox.width).toBeCloseTo(summaryBox.width, 0);
            expect(explorationBox.height).toBeCloseTo(summaryBox.height, 0);
            expect(explorationBox.x).toBeCloseTo(summaryBox.x + summaryBox.width, 0);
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
          // Desktop flashes the pause glyph; phones hold a paused overlay: the audio control centred above
          // a central play button.
          await frame.locator(desktop ? ".wp-play-indicator" : ".wp-flow-paused").waitFor();
          if (!desktop) {
            const overlayAudio = (await frame.locator(".wp-flow-paused").getByRole("button", { name: /audio/ }).boundingBox())!;
            const overlayPlay = (await frame.locator(".wp-flow-paused-play").boundingBox())!;
            expect(overlayAudio.x + overlayAudio.width / 2).toBeCloseTo(overlayPlay.x + overlayPlay.width / 2, 0);
            expect(overlayAudio.y + overlayAudio.height).toBeLessThan(overlayPlay.y);
            expect(overlayPlay.y + overlayPlay.height / 2).toBeCloseTo(center.y, 0);
            expect(Math.min(overlayAudio.width, overlayAudio.height)).toBeGreaterThanOrEqual(42);
          }
          const seekBox = (await slider.boundingBox())!;
          expect(seekBox.x).toBeCloseTo(summaryBox.x);
          expect(seekBox.width).toBeCloseTo(summaryBox.width);
          // The seekbar runs along the visual's bottom edge: on desktop the panel's, on a phone the content
          // viewport's, beneath the floating navigation pill.
          expect(seekBox.y + seekBox.height).toBeCloseTo(summaryBox.y + summaryBox.height);
          if (!desktop) {
            const navBox = (await page.locator(".wp-bottom").boundingBox())!;
            expect(navBox.y + navBox.height).toBeLessThanOrEqual(seekBox.y + 1);
            expect(seekBox.y - (navBox.y + navBox.height)).toBeLessThan(8);
            // A 3 px line along the bottom of a larger, invisible touch target.
            expect(await slider.evaluate(el => getComputedStyle(el).backgroundSize)).toContain("3px");
          }
          expect(seekBox.height).toBeGreaterThanOrEqual(desktop ? 20 : 28);
          await playbackGesture(seekBox.x + seekBox.width / 2, seekBox.y + seekBox.height / 2);
          const duration = Number(await slider.getAttribute("max"));
          await expect.poll(async () => Math.abs(Number(await slider.inputValue()) - duration / 2)).toBeLessThan(0.1);
          expect(await play.count()).toBe(1);
          await playbackGesture(center.x, center.y);
          await expect.poll(() => pause.count()).toBe(1);
          // Phones offer audio only while paused, and toggling it there never resumes playback.
          if (!desktop) {
            expect(await frame.locator(".wp-flow-paused").count()).toBe(0);
            expect(await frame.getByRole("button", { name: /audio/ }).count()).toBe(0);
            await playbackGesture(center.x, center.y);
            await expect.poll(() => play.count()).toBe(1);
          }
          const pausedAt = await slider.inputValue();
          const audio = frame.getByRole("button", { name: /Mute audio|Activate audio/ });
          if (await audio.getAttribute("aria-label") === "Activate audio") await audio.click();
          await frame.getByRole("button", { name: "Mute audio" }).click();
          await frame.getByRole("button", { name: "Enable audio" }).waitFor();
          expect(await page.evaluate(() => localStorage.getItem("wisnip-muted"))).toBe("true");
          if (!desktop) {
            await page.waitForTimeout(400);
            expect(await play.count()).toBe(1);
            expect(await slider.inputValue()).toBe(pausedAt);
            await playbackGesture(center.x, center.y);
            await expect.poll(() => pause.count()).toBe(1);
          }
          const motion = summaries.first().frameLocator("iframe").getByRole("button", { name: "Motion term" });
          await motion.press("Enter");
          await page.getByRole("heading", { name: "Motion definition" }).waitFor({ timeout: 7000 });
          await page.getByRole("dialog", { name: "Library" }).frameLocator("iframe")
            .getByText("A change in position over time.").waitFor();
          const pausedByLibrary = await slider.inputValue();
          await page.waitForTimeout(150);
          expect(await slider.inputValue()).toBe(pausedByLibrary);
          await page.getByRole("button", { name: "Close dialog" }).click();
          await expect.poll(async () => Number(await slider.inputValue())).toBeGreaterThan(Number(pausedByLibrary));
          const firstIframe = await summaries.first().locator("iframe").elementHandle();
          if (desktop) {
            const control = page.locator(".wp-flow-row").first().locator(".wp-exploration")
              .frameLocator("iframe").getByRole("button", { name: "Count 0" });
            await control.click();
            const explorationPage = page.locator(".wp-exploration").first();
            desktopExplorationPalette = await sandboxPalette(explorationPage.locator("iframe"));
            expect(desktopExplorationPalette).toMatchObject({ background: "rgb(247, 244, 240)", color: "rgb(35, 30, 25)", scheme: "light" });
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
            expect(await sandboxPalette(page.locator("dialog[open] iframe"))).toMatchObject({
              background: "rgb(36, 41, 55)", color: "rgb(244, 232, 217)", scheme: "dark",
            });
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
          const oldRealm = await firstIframe!.contentFrame();
          await oldRealm!.evaluate(() => {
            Object.assign(window, { flowIsolationProbe: true });
          });
          const bottom = await page.locator(".wp-bottom").boundingBox();
          const top = await page.locator(".wp-top").boundingBox();
          if (desktop) {
            await page.mouse.move(center.x, center.y);
            await page.mouse.wheel(0, 680);
          } else {
            const cdp = await page.context().newCDPSession(page);
            for (let i = 0; i < 9; i++) {
              await cdp.send("Input.dispatchTouchEvent", {
                type: i ? "touchMove" : "touchStart",
                // More than half a row: the row runs the full height under the navigation pill.
                touchPoints: [{ x: center.x, y: center.y + 160 - i * 55 }],
              });
              await page.waitForTimeout(20);
            }
            await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
            await cdp.detach();
          }
          await expect.poll(() => page.locator(".wp-top").boundingBox()).toEqual(top);
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && scrollY === 0)).toBe(true);
          await expect.poll(() => summaries.nth(1).locator("iframe").count(), { timeout: 8000 }).toBe(1);
          expect(await firstIframe!.evaluate(el => el.isConnected)).toBe(false);
          expect(await page.locator(".wp-flow-frame iframe").count()).toBe(1);
          expect(await page.locator(".wp-player-flow [aria-label='Toggle fullscreen']").count()).toBe(0);
          // Let the native fling finish before initiating a second gesture.
          await expect.poll(() => page.locator(".wp-flow-list").evaluate(el =>
            Math.abs(el.scrollTop - el.clientHeight)), { timeout: 8000 }).toBeLessThan(2);
          expect(oldRealm!.isDetached()).toBe(true);
          expect(await summaries.nth(1).frameLocator("iframe").locator("body").evaluate(() =>
            "flowIsolationProbe" in window)).toBe(false);
          expect(await page.locator(".wp-bottom").boundingBox()).toEqual(bottom);
          expect(await page.locator(".wp-top").boundingBox()).toEqual(top);
          await page.keyboard.press("PageUp");
          await expect.poll(() => summaries.first().locator("iframe").count(), { timeout: 8000 }).toBe(1);
          await expect.poll(async () => Number(await slider.inputValue()), { timeout: 8000 }).toBeGreaterThan(duration / 2 - .2);
          // There is no next-Flow button any more: the keyboard (and swipe and wheel, above) advance.
          expect(await page.getByRole("button", { name: "Next Flow" }).count()).toBe(0);
          await page.keyboard.press("ArrowDown");
          await expect.poll(() => summaries.nth(1).locator("iframe").count(), { timeout: 8000 }).toBe(1);

          // The iframe mounts at 51% visibility, before the ArrowDown scroll settles.
          // Finish that gesture before jumping to the pagination observer's threshold.
          await expect.poll(() => page.locator(".wp-flow-list").evaluate(el =>
            Math.abs(el.scrollTop - el.clientHeight)), { timeout: 8000 }).toBeLessThan(2);
          await summaries.nth(11).evaluate(el => el.scrollIntoView({ block: "end", behavior: "instant" }));
          await expect.poll(() => titles.count(), { timeout: 15_000 }).toBe(24);
          await summaries.nth(23).evaluate(el => el.scrollIntoView({ block: "end", behavior: "instant" }));
          await page.evaluate(() => document.querySelector(".wp-flow-next")?.scrollIntoView({ block: "end", behavior: "instant" }));
          await expect.poll(() => titles.count(), { timeout: 15_000 }).toBe(36);
          expect(new Set(await titles.allTextContents()).size).toBe(36);
          expect(offsets).toEqual([0, 12, 24]);
          expect(await page.locator(".wp-flow-player-slot").count()).toBeLessThanOrEqual(1);
          // From 1024 px the actions share the Summary's caption row, leaving the Exploration unobscured.
          if (desktop) {
            const firstRow = page.locator(".wp-flow-row").first();
            const pill = (await firstRow.locator(".wp-flow-actions").boundingBox())!;
            const summary = (await firstRow.locator(".wp-flow-frame").boundingBox())!;
            expect(pill.x + pill.width).toBeLessThanOrEqual(summary.x + summary.width);
          }
          // Only the active Flow's selector button is in the tab order.
          await page.locator(".wp-flow-filter:not([tabindex])").click();
          await page.getByRole("dialog", { name: "Choose subject and topic" })
            .getByRole("link", { name: "Motion", exact: true }).click();
          await expect.poll(() => titles.count(), { timeout: 15_000 }).toBe(12);

          await page.goto(url + "/library");
          const dialog = page.getByRole("dialog", { name: "Library" });
          await page.getByRole("searchbox", { name: "Search the Library" }).fill("kinematics");
          await page.getByRole("button", { name: "Search", exact: true }).click();
          await page.getByRole("heading", { name: /Results for.*kinematics/ }).waitFor();
          for (const [title, text] of [
            ["Motion definition", "A change in position over time."],
            ["Example concept", "Examples"],
          ] as const) {
            await page.getByRole("link", { name: new RegExp(title) }).click();
            const entryTitle = dialog.getByRole("heading", { name: title });
            await expect.poll(() => entryTitle.evaluate(el => ({
              focused: document.activeElement === el,
              clipPath: getComputedStyle(el).clipPath,
            }))).toEqual({ focused: true, clipPath: "inset(50%)" });
            expect(await dialog.locator(".wp-library-detail .wp-kicker").count()).toBe(0);
            expect(await dialog.evaluate(el => getComputedStyle(el).scrollbarWidth)).toBe("thin");
            expect(await dialog.getByRole("heading", { name: "Library", exact: true }).isVisible()).toBe(true);
            await dialog.frameLocator("iframe").getByText(text, { exact: true }).waitFor();
            if (title === "Example concept") {
              expect(await dialog.frameLocator("iframe").locator("details").evaluate(el => {
                const style = getComputedStyle(el);
                return [style.backgroundColor, style.color];
              })).toEqual(["rgb(25, 42, 59)", "rgb(225, 210, 195)"]);
            }
            const instance = await dialog.locator("iframe").elementHandle();
            await dialog.getByRole("button", { name: "Close dialog" }).click();
            expect(await instance!.evaluate(frame => frame.isConnected)).toBe(false);
          }
          await page.getByRole("link", { name: /Expanded concept/ }).click();
          const knowledge = dialog.frameLocator("iframe");
          async function interact(target: Locator) {
            // Convert from the authored canvas to the scaled iframe on the page.
            await target.scrollIntoViewIfNeeded();
            const local = await target.evaluate(element => {
              const rect = element.getBoundingClientRect();
              return { x: (rect.left + rect.width / 2) / innerWidth, y: (rect.top + rect.height / 2) / innerHeight };
            });
            const bounds = (await dialog.locator("iframe").boundingBox())!;
            await playbackGesture(bounds.x + local.x * bounds.width, bounds.y + local.y * bounds.height);
          }
          await interact(knowledge.getByRole("button", { name: "Move point" }));
          expect(await knowledge.locator("circle").getAttribute("cx")).toBe("40");
          const themeState = () => knowledge.locator("article").evaluate((el, tokens) => ({
            scheme: getComputedStyle(document.documentElement).colorScheme,
            background: getComputedStyle(document.documentElement).backgroundColor,
            body: getComputedStyle(document.body).backgroundColor,
            root: getComputedStyle(document.querySelector("#root")!).backgroundColor,
            authored: getComputedStyle(el).backgroundColor,
            color: getComputedStyle(el).color,
            primary: getComputedStyle(el.querySelector("p")!).borderTopColor,
            tokens: tokens.map(token => getComputedStyle(el).getPropertyValue(token).trim()),
          }), presentationTokens);
          const expectedTheme = async (scheme: "light" | "dark") => {
            const palette = edition.metadata.theme[scheme];
            const surface = await dialog.evaluate(el => getComputedStyle(el).backgroundColor);
            const transparent = "rgba(0, 0, 0, 0)";
            const rgb = (hex: string) => "rgb(" + hex.slice(1).match(/../g)!.map(channel => parseInt(channel, 16)).join(", ") + ")";
            expect(surface).toBe(rgb(palette.surface));
            return { scheme, background: surface, body: transparent, root: transparent, authored: transparent,
              color: rgb(palette.text), primary: rgb(palette.primary),
              tokens: [palette.page, palette.surface, palette.text, palette.muted, palette.border, palette.primary, palette.secondary, palette.surface] };
          };
          expect(await themeState()).toEqual(await expectedTheme(desktop ? "light" : "dark"));
          expect(await dialog.locator(".wp-modal-body").evaluate(el => getComputedStyle(el).backgroundColor)).toBe("rgba(0, 0, 0, 0)");
          expect(await dialog.locator("iframe").getAttribute("sandbox")).toBe("allow-scripts");
          const themedFrame = (await dialog.locator("iframe").elementHandle())!;
          const secondTheme = desktop ? "dark" : "light";
          await page.emulateMedia({ colorScheme: secondTheme });
          await expect.poll(() => dialog.evaluate(el => getComputedStyle(el).colorScheme)).toBe(secondTheme);
          await expect.poll(themeState).toEqual(await expectedTheme(secondTheme));
          expect(await themedFrame.evaluate(el => el.isConnected)).toBe(true);
          expect(await knowledge.locator("circle").getAttribute("cx")).toBe("40");
          await page.locator(".wp-platform").evaluate((el, scheme) =>
            (el as HTMLElement).style.setProperty("--edition-" + scheme + "-surface", "#123456"), secondTheme);
          await expect.poll(async () => (await themeState()).background).toBe("rgb(18, 52, 86)");
          expect(await knowledge.locator("mfrac").evaluate(el => el.namespaceURI)).toBe("http://www.w3.org/1998/Math/MathML");
          await interact(knowledge.getByText("Long explanation", { exact: true }));
          await knowledge.getByText("Step 100", { exact: true }).waitFor();
          await expect.poll(() => dialog.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
          await knowledge.getByText("Step 100", { exact: true }).scrollIntoViewIfNeeded();
          expect(await dialog.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
          expect(await dialog.getByRole("button", { name: "Close dialog" }).isVisible()).toBe(true);
          await interact(knowledge.getByRole("button", { name: "Read definition" }));
          await dialog.getByRole("heading", { name: "Motion definition" }).waitFor();
          const beforeBack = definitions.length;
          await dialog.getByRole("button", { name: "Back" }).click();
          await dialog.getByRole("heading", { name: "Expanded concept" }).waitFor();
          expect(definitions).toHaveLength(beforeBack);
          await knowledge.getByRole("button", { name: "Move point" }).waitFor();
          expect(await knowledge.locator("circle").getAttribute("cx")).toBe("20");
          await expect.poll(() => dialog.evaluate(el => getComputedStyle(el).colorScheme)).toBe(secondTheme);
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
        const frameBox = (await frame.boundingBox())!;
        expect(multiline.height).toBeGreaterThan(single.height);
        // Subtitles clear the actions column on the right.
        const column = (await captionsPage.locator(".wp-flow-row").first().locator(".wp-flow-actions").boundingBox())!;
        expect(multiline.x + multiline.width).toBeLessThanOrEqual(column.x);
        expect(multiline.x).toBeGreaterThanOrEqual(frameBox.x);
        // Subtitles sit above the seekbar's hit area, at no less than the platform's 16 px floor on a phone.
        const seekBox = (await slider.boundingBox())!;
        expect(multiline.y + multiline.height).toBeLessThanOrEqual(seekBox.y);
        // Subtitles also clear the overlaid title and actions.
        const captionBox = (await captionsPage.locator(".wp-flow-row").first().locator(".wp-flow-caption").boundingBox())!;
        expect(multiline.y + multiline.height).toBeLessThanOrEqual(captionBox.y + 1);
        const cueStyle = await subtitle.locator(":scope > span").evaluate(el => getComputedStyle(el));
        expect(cueStyle.fontWeight).toBe("700");
        expect(parseFloat(cueStyle.fontSize)).toBeGreaterThanOrEqual(16);

        // The subject and an icon-only filter overlay the top of the visual; the filter opens a compact
        // non-modal selector. The title and actions overlay its bottom, with no separate rows.
        expect(await captionsPage.locator(".wp-flow-discovery").count()).toBe(0);
        const row = captionsPage.locator(".wp-flow-row").first();
        const meta = (await row.locator(".wp-flow-meta").boundingBox())!;
        expect(meta.y).toBeCloseTo(frameBox.y, 0);
        expect(meta.y + meta.height).toBeLessThan(frameBox.y + frameBox.height / 4);
        expect(await row.locator(".wp-flow-meta .wp-flow-identity").textContent()).toContain("Science");
        const filter = row.getByRole("button", { name: /^Choose subject and topic/ });
        const filterBox = (await filter.boundingBox())!;
        expect(filterBox.x + filterBox.width).toBeGreaterThan(meta.x + meta.width - 16);
        expect((await filter.textContent())?.trim()).toBe("");
        const title = (await row.locator(".wp-flow-caption h2").boundingBox())!;
        expect(title.y).toBeGreaterThan(frameBox.y + frameBox.height / 2);
        expect(title.y + title.height).toBeLessThanOrEqual(frameBox.y + frameBox.height);
        // Phones: like, save and share stand in a column at the right edge above the caption row;
        // Explore is right-aligned in that row, compact but with a 44 px touch target; the title takes the
        // rest of the row.
        const actions = (await row.locator(".wp-flow-actions").boundingBox())!;
        const caption = (await row.locator(".wp-flow-caption").boundingBox())!;
        expect(actions.height).toBeGreaterThan(actions.width * 2);
        expect(actions.y + actions.height).toBeLessThanOrEqual(caption.y);
        expect(frameBox.x + frameBox.width - (actions.x + actions.width)).toBeLessThan(20);
        for (const name of ["Like", "Save", "Share"]) {
          const box = (await row.getByRole("button", { name, exact: true }).boundingBox())!;
          expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
          expect(box.x).toBeCloseTo(actions.x, 0);
        }
        const explore = (await row.getByRole("button", { name: "Explore" }).boundingBox())!;
        expect(frameBox.x + frameBox.width - (explore.x + explore.width)).toBeLessThan(20);
        expect(explore.y).toBeGreaterThanOrEqual(caption.y - 1);
        expect(explore.height).toBeLessThan(40);
        expect(await row.locator(".wp-flow-explore").evaluate(el => {
          const after = getComputedStyle(el, "::after");
          return el.getBoundingClientRect().height - 2 * parseFloat(after.top);
        })).toBeGreaterThanOrEqual(44);
        expect(title.x + title.width).toBeLessThanOrEqual(explore.x);
        expect(explore.x - (title.x + title.width)).toBeLessThanOrEqual(16);
        expect(await row.getByRole("button", { name: "Next Flow" }).count()).toBe(0);
        // The navigation pill floats over the production: the visual runs to the viewport's bottom.
        const nav = (await captionsPage.locator(".wp-bottom").boundingBox())!;
        expect(frameBox.y + frameBox.height).toBeCloseTo(captionsPage.viewportSize()!.height, 0);
        expect(nav.y + nav.height).toBeLessThan(frameBox.y + frameBox.height);
        expect(nav.y).toBeGreaterThan(caption.y + caption.height);
        expect(nav.y + nav.height).toBeLessThanOrEqual(seekBox.y + 1);
        expect(await row.getByRole("link", { name: "Discuss" }).count()).toBe(0);
        await filter.click();
        const selector = captionsPage.getByRole("dialog", { name: "Choose subject and topic" });
        await selector.getByRole("link", { name: "Science" }).waitFor();
        expect(await selector.getByRole("navigation", { name: "Filter by subject" }).getByRole("link").count()).toBe(2);
        // Subjects sit in one row (scrolling sideways when needed); opening the panel moves nothing beneath it.
        const subjectRows = new Set(await selector.getByRole("navigation", { name: "Filter by subject" }).getByRole("link")
          .evaluateAll(links => links.map(link => Math.round(link.getBoundingClientRect().top))));
        expect(subjectRows.size).toBe(1);
        expect(await row.boundingBox()).toEqual(await row.boundingBox());
        await captionsPage.keyboard.press("Escape");
        await expect.poll(() => selector.count()).toBe(0);
        expect(await filter.evaluate(el => el === document.activeElement)).toBe(true);
        await filter.click();
        await selector.getByRole("navigation", { name: "Filter by topic" }).getByRole("link", { name: "Motion" }).click();
        await captionsPage.waitForURL(/[?&]topic=/);
        await expect.poll(() => captionsPage.locator(".wp-flow-row .wp-flow-filter").first().getAttribute("aria-label"))
          .toContain("Motion");
      } finally {
        await captionsPage.close();
      }
      const journey = await browser.newPage({ reducedMotion: "reduce" });
      try {
        await journey.goto(url + "/journeys/" + journeyId + "?t=2670#watch");
        await journey.frameLocator("iframe").locator("[data-frame]").waitFor();
        expect(await journey.frameLocator("iframe").locator("[data-frame]").getAttribute("data-preview")).toBe("public");
        await expectDefaultSandbox(journey.locator("iframe"));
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
        await journey.getByRole("dialog", { name: "Library" }).frameLocator("iframe")
          .getByText("A change in position over time.", { exact: true }).waitFor();
        const paused = await seek.inputValue();
        await journey.waitForTimeout(200);
        expect(await seek.inputValue()).toBe(paused);
        await journey.getByRole("button", { name: "Close dialog" }).click();
        await expect.poll(async () => Number(await seek.inputValue())).toBeGreaterThan(Number(paused));
        await journey.getByRole("button", { name: "Pause", exact: true }).click();
        await seek.fill("1000");
        await expect.poll(() => journey.locator(".wp-subtitle").count()).toBe(0);
        await journey.locator(".wp-journey-episodes").getByText("Second episode", { exact: true }).click();
        await journey.getByRole("button", { name: "Watch now" }).click({ timeout: 8000 });
        await journey.getByRole("button", { name: "Continue", exact: true }).click({ timeout: 10000 });
        await journey.frameLocator(".wp-film iframe").locator('[data-branch="ending"]').waitFor({ timeout: 8000 });
        await expect.poll(async () => Number(await seek.inputValue())).toBeGreaterThanOrEqual(6);
        await seek.fill("9");
        await journey.locator(".wp-journey-episodes").getByText("Long Journey video", { exact: true }).click();
        await journey.getByRole("button", { name: "Resume", exact: true }).waitFor({ timeout: 8000 });
        expect(await journey.locator(".wp-film-poster img").getAttribute("src")).toContain(posterRevision);
        await journey.locator(".wp-journey-episodes").getByText("Second episode", { exact: true }).click();
        await journey.getByRole("button", { name: "Watch again" }).waitFor({ timeout: 8000 });
        expect(await journey.locator(".wp-film-poster img").count()).toBe(0);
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
          await control.press("Enter");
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
        await signInAs(studio.context(), user, url);
        await studio.goto(url + "/admin/library?id=new");
        await studio.getByRole("textbox", { name: "Title", exact: true }).fill("Library Studio fixture");
        await studio.getByLabel("Search definition").fill("A searchable definition.");
        await studio.getByRole("button", { name: "Save draft", exact: true }).click();
        await studio.waitForURL(value => value.searchParams.get("id") === libraryDraft?.id);
        expect(libraryDraft?.draft).toMatchObject({ title: "Library Studio fixture", definition: "A searchable definition." });
        await studio.getByRole("button", { name: "Create interactive production in Studio" }).click();
        await studio.waitForURL(value => value.pathname === "/admin/studio" && value.searchParams.get("id") === savedStudio?.id);
        expect(savedStudio).toMatchObject({ title: "Library Studio fixture", settings: { mode: "interactive" } });
        const iframe = studio.locator('iframe[title="Wisnip production preview"]');
        await iframe.contentFrame().locator("html[data-wisnip-inherited-theme]").waitFor();
        await studio.goto(url + "/admin/studio?id=" + libraryLink.productionId);
        await studio.getByLabel("Theme", { exact: true }).selectOption("dark");
        const libraryText = iframe.contentFrame().getByText("An expanded definition.");
        await libraryText.waitFor();
        await expect.poll(() => libraryText.evaluate(el => getComputedStyle(el).color)).toBe("rgb(244, 232, 217)");
        const libraryPalette = await sandboxPalette(iframe);
        await studio.getByRole("button", { name: "Fullscreen preview" }).click();
        await studio.getByRole("button", { name: "Exit fullscreen" }).waitFor();
        expect(await sandboxPalette(iframe)).toEqual(libraryPalette);
        await studio.getByRole("button", { name: "Exit fullscreen" }).click();
        await studio.getByLabel("Theme", { exact: true }).selectOption("light");
        await expect.poll(() => libraryText.evaluate(el => getComputedStyle(el).color)).toBe("rgb(35, 30, 25)");
        await studio.goto(url + "/admin/catalogue-preview?production=" + libraryLink.productionId + "&revision=" + libraryLink.revisionId);
        await libraryText.waitFor();
        expect(await libraryText.evaluate(el => getComputedStyle(document.documentElement).backgroundColor)).toBe("rgb(240, 228, 216)");
        await studio.goto(url + "/admin/studio?id=" + exploration.id + "&presentation=library");
        const sharedStudioContent = iframe.contentFrame().getByRole("button", { name: "Count 0" });
        await sharedStudioContent.waitFor();
        await expect.poll(() => sharedStudioContent.evaluate(el =>
          getComputedStyle(el).getPropertyValue("--wp-surface").trim())).toBe("#f0e4d8");
        const viewport = () => iframe.evaluate(el => {
          const wrapper = el.parentElement!.parentElement!.parentElement!;
          return { overflow: getComputedStyle(wrapper).overflowY, height: wrapper.clientHeight,
            content: wrapper.scrollHeight, width: wrapper.clientWidth, visual: el.parentElement!.getBoundingClientRect().width };
        });
        await studio.goto(url + "/admin/studio?id=" + exploration.id);
        const button = iframe.contentFrame().getByRole("button", { name: "Count 0" });
        await button.waitFor();
        expect(await sandboxPalette(iframe)).toEqual(desktopExplorationPalette);
        await studio.getByRole("button", { name: "Fullscreen preview" }).click();
        await studio.getByRole("button", { name: "Exit fullscreen" }).waitFor();
        expect(await sandboxPalette(iframe)).toEqual(desktopExplorationPalette);
        await studio.getByRole("button", { name: "Exit fullscreen" }).click();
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
        await expectDefaultSandbox(iframe);
        const timeline = await viewport();
        expect(timeline.overflow).toBe("visible");
        expect(timeline.content).toBeLessThanOrEqual(timeline.height + 1);

        // Viewport presets lay the preview out at a measured Flow surface. A fixed 16:9 production keeps
        // its shape inside it; made responsive, the same production takes the phone's shape.
        const iframeRatio = async () => { const box = (await iframe.boundingBox())!; return box.width / box.height; };
        await studio.getByLabel("Viewport").selectOption("phone");
        const surface = studio.locator('[data-viewport-preset="phone"] > div');
        expect(await surface.evaluate(el => [el.offsetWidth, el.offsetHeight])).toEqual([393, 789]);
        await expect.poll(iframeRatio).toBeCloseTo(16 / 9, 2);
        expect(await studio.getByRole("checkbox", { name: "Safe area" }).isChecked()).toBe(true);
        await studio.getByRole("checkbox", { name: "Responsive" }).check();
        await expect.poll(iframeRatio).toBeCloseTo(393 / 789, 1);
        await studio.getByRole("checkbox", { name: "Responsive" }).uncheck();
        await expect.poll(iframeRatio).toBeCloseTo(16 / 9, 2);
        await studio.getByLabel("Viewport").selectOption("authored");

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
}, 240_000);
