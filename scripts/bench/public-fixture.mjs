// Local public-catalogue fixture for browser benchmarks.
//
// Serves the Supabase RPCs used by the public routes (discovery, catalogue,
// production, playback resources, signed storage) from in-memory data, and
// starts the production server build against it. Nothing is read from or
// written to a real database. Productions passed in are served only to the
// local browser for the duration of a run.
import { createServer } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = resolve(import.meta.dirname, "../..");

/** Builds the production and resource helpers from the app's own sources. */
export async function fixtureHelpers() {
  const result = await build({
    stdin: {
      contents: `export { createProduction, createScene, createAudio } from "./app/production/create.ts";
        export { createResource } from "./app/resources/create.ts";
        export { encodeWav } from "./app/runtime/audio/narration/wav.ts";
        export { encodePreparedNarration } from "./app/runtime/audio/narration/encode.server.ts";`,
      resolveDir: root, loader: "ts",
    },
    bundle: true, platform: "node", format: "esm", write: false, packages: "external",
  });
  const file = join(mkdtempSync(join(tmpdir(), "wisnip-bench-")), "helpers.mjs");
  writeFileSync(file, result.outputFiles[0].text);
  return import(pathToFileURL(file).href);
}

/** A 2 s narration clip encoded like prepared narration, as a public resource. */
export async function narrationResource(helpers) {
  const tone = Float32Array.from({ length: 48000 }, (_, i) => .2 * Math.sin(i * 330 * 2 * Math.PI / 24000));
  const { compressed } = await helpers.encodePreparedNarration(Buffer.from(helpers.encodeWav(tone, 24000)), process.env.WISNIP_EXPORT_FFMPEG);
  const resource = helpers.createResource("Fixture narration", "audio", {
    type: "asset", bucket: "wisnip-stage8-media", path: "speech.ogg", byteSize: compressed.length,
    mimeType: "audio/ogg", checksum: createHash("sha256").update(compressed).digest("hex"),
  });
  return { resource, bytes: compressed, identity: { resourceId: resource.id, revisionId: resource.revisionId } };
}

/** In-memory catalogue: add productions and publications, then `start()`. */
export function catalogue({ narration }) {
  const productions = new Map();
  const publications = [];
  const identity = narration.identity;
  return {
    publications,
    production(value) {
      const revisionId = randomUUID();
      productions.set(revisionId, value);
      return { productionId: value.id, revisionId };
    },
    publish(kind, title, metadata, links = [], parentId = null) {
      const value = { kind, id: randomUUID(), slug: title.toLowerCase().replace(/[^a-z0-9]+/g, "-"), position: publications.length,
        parentId, metadata: { title, description: "Benchmark fixture", artwork: "",
          ...(kind === "flow" || kind === "journey" ? { subject: null, topic: null } : {}), ...metadata },
        dependencies: { catalogue: [], productions: links, resources: [identity] } };
      publications.push(value);
      return value;
    },
    async start({ port = 4420, buildRoot = root, latencyMs = 0 } = {}) {
      const delay = ms => new Promise(r => setTimeout(r, ms));
      const fixture = createServer(async (req, res) => {
        const path = new URL(req.url, "http://localhost").pathname;
        if (path.endsWith("/object/speech.ogg")) {
          res.writeHead(200, { "Content-Type": "audio/ogg", "Access-Control-Allow-Origin": "*", "Cache-Control": "public,max-age=3600" });
          res.end(narration.bytes);
          return;
        }
        let body = "";
        for await (const chunk of req) body += chunk;
        const query = body ? JSON.parse(body) : {};
        if (latencyMs) await delay(latencyMs);
        const entry = publications.find(item => item.id === query.p_entry);
        let data = [];
        // Discovery in publication order, paginated by a rank key whose first
        // element is the position (the server pages by its own page size).
        if (path.endsWith("/wisnip_discover_flows")) data = publications.filter(item => item.kind === "flow" && item.id !== query.p_pin)
          .map((snapshot, index) => ({ snapshot, cutoff: "2026-01-01T00:00:00.000Z", rank_key: [String(index), "0", "0", "0", "0"] }))
          .filter(row => !query.p_after || Number(row.rank_key[0]) > Number(query.p_after[0]));
        if (path.endsWith("/public_catalogue")) data = publications.filter(item => query.p_kinds.includes(item.kind) &&
          (!query.p_entry || item.id === query.p_entry) && (!query.p_parent || item.parentId === query.p_parent));
        if (path.endsWith("/wisnip_catalogue_entries")) data = publications.filter(item => query.p_ids.includes(item.id) && query.p_kinds.includes(item.kind));
        if (path.endsWith("/public_production")) data = entry?.dependencies.productions.some(item => item.revisionId === query.p_revision)
          ? productions.get(query.p_revision) : null;
        if (path.endsWith("/public_playback_resources")) data = !entry ? [] : query.p_resources.flatMap((id, index) =>
          id === identity.resourceId && query.p_revisions[index] === identity.revisionId
            ? [{ resource_id: id, revision_id: identity.revisionId, document: query.p_known[index] ? null : narration.resource }] : []);
        if (path.endsWith("/public_production_resource")) data = entry && query.p_revision === identity.revisionId &&
          query.p_resource === identity.resourceId ? narration.resource : null;
        if (path.includes("/object/sign/")) data = query.paths ? query.paths.map(path => ({ path, signedURL: "/object/speech.ogg" })) : { signedURL: "/object/speech.ogg" };
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(data));
      });
      await new Promise(r => fixture.listen(0, "127.0.0.1", r));
      const origin = "http://127.0.0.1:" + port;
      const app = spawn(process.execPath, [resolve(root, "node_modules/@react-router/serve/dist/cli.js"), "./build/server/index.js"], {
        cwd: buildRoot,
        env: { ...process.env, NODE_ENV: "production", PORT: String(port), SUPABASE_URL: "http://127.0.0.1:" + fixture.address().port,
          SUPABASE_PUBLISHABLE_KEY: "fixture-key", APP_ORIGIN: origin },
        stdio: ["ignore", "ignore", "inherit"], windowsHide: true,
      });
      for (let i = 0; ; i++) {
        try { if ((await fetch(origin + "/flow")).ok) break; } catch { /* starting */ }
        if (i === 150) throw new Error("Production server failed to start");
        await delay(200);
      }
      return { origin, stop() { app.kill(); fixture.closeAllConnections(); fixture.close(); } };
    },
  };
}

/** Adds the fixture narration (scene start) and a subtitle cue to every scene. */
export function narrate(helpers, production, fps, identity) {
  production.resources = [{ ...identity, id: "speech", parameters: {} }];
  for (const [i, scene] of production.scenes.entries()) {
    scene.audio = [helpers.createAudio({ type: "narration", text: "Fixture narration", language: "en", voice: "af_heart",
      preparedResourceRefId: "speech" }, "Narration", "narration", 2 * fps)];
    scene.subtitles = [{ id: "en-" + i, language: "en", label: "English", style: {}, cues: [
      { id: "cue-" + i, startFrame: 0, durationInFrames: Math.min(scene.durationInFrames, 3 * fps), text: "Scene " + (i + 1) },
    ] }];
  }
  return production;
}
