// Server cold-start and delivery benchmark.
//
// Starts a fresh production server process for every scenario, so each scenario's first request
// is a true application cold start (module evaluation, empty process caches), then measures warm
// sequential requests and concurrent bursts on the same process. Builds are interleaved and their
// order rotates each round so drift (disk cache, network, the shared Supabase project) is shared.
//
//   node scripts/bench/server-cold-start.mjs --build base=<root> --build cand=<root> [--rounds 3]
//     [--warm 10] [--burst 10] [--scenarios home,flow,flow-slug,...] [--out results.json]
//
// <root> is a checkout containing build/server/index.js and a .env. Only public pages and public
// delivery endpoints are requested. "invalid-session" sends a syntactically valid but unsigned
// Supabase session cookie, which exercises the authentication round trip without credentials.
import { spawn } from "node:child_process";
import { request } from "node:http";
import { connect } from "node:net";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { brotliCompressSync, gzipSync, constants } from "node:zlib";
import { execFileSync } from "node:child_process";

const args = process.argv.slice(2);
const option = (name, fallback) => { const i = args.indexOf("--" + name); return i < 0 ? fallback : args[i + 1]; };
const builds = args.flatMap((value, i) => args[i - 1] === "--build" ? [value.split("=")] : []).map(([name, root]) => ({ name, root: resolve(root) }));
const rounds = Number(option("rounds", 3));
const warmCount = Number(option("warm", 10));
const burst = Number(option("burst", 10));
const workspace = resolve(new URL("../..", import.meta.url).pathname.replace(/^\/(\w:)/, "$1"));
const serveCli = resolve(workspace, "node_modules/@react-router/serve/dist/cli.js");
const env = Object.fromEntries(readFileSync(resolve(workspace, ".env"), "utf8").split(/\r?\n/)
  .map(line => line.match(/^([A-Z_]+)=(.*)$/)).filter(Boolean).map(m => [m[1], m[2].trim()]));

async function rpc(name, body) {
  const response = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/${name}`, { method: "POST",
    headers: { apikey: env.SUPABASE_PUBLISHABLE_KEY, Authorization: "Bearer " + env.SUPABASE_PUBLISHABLE_KEY, "Content-Type": "application/json" },
    body: JSON.stringify(body) });
  if (!response.ok) throw new Error(name + " " + response.status);
  return response.json();
}

// Published flows with a summary production, for the delivery endpoint scenarios.
const flows = (await rpc("public_catalogue", { p_kinds: ["flow"], p_offset: 0, p_limit: 8, p_entry: null, p_parent: null, p_query: "",
  p_subject: null, p_topic: null, p_presentation: null, p_latest: false }))
  .filter(row => row.metadata?.summary?.revisionId).map(row => ({ id: row.id, slug: row.slug, revision: row.metadata.summary.revisionId }));
if (!flows.length) throw new Error("No published flows");
const firstOf = async kind => (await rpc("public_catalogue", { p_kinds: [kind], p_offset: 0, p_limit: 1, p_entry: null, p_parent: null,
  p_query: "", p_subject: null, p_topic: null, p_presentation: null, p_latest: false }))[0]?.slug;
const [journeySlug, librarySlug] = await Promise.all([firstOf("journey"), firstOf("library")]);
const ref = new URL(env.SUPABASE_URL).hostname.split(".")[0];
// base64url of a JSON session whose access token is not a valid JWT: the server must ask Supabase Auth.
const fakeSession = "base64-" + Buffer.from(JSON.stringify({ access_token: "invalid.invalid.invalid", refresh_token: "x",
  expires_at: Math.floor(Date.now() / 1000) + 3600, token_type: "bearer", user: { id: "00000000-0000-0000-0000-000000000000" } })).toString("base64url");

const production = (flow, variant = "") => `/public-production/${flow.id}/${flow.revision}${variant}`;
const scenarios = {
  home: { paths: ["/"] },
  flow: { paths: ["/flow"] },
  "flow-slug": { paths: ["/flow/" + flows[0].slug] },
  journeys: { paths: ["/journeys"] },
  ...(journeySlug ? { journey: { paths: ["/journeys/" + journeySlug] } } : {}),
  library: { paths: ["/library"] },
  ...(librarySlug ? { "library-entry": { paths: ["/library/" + librarySlug] } } : {}),
  production: { paths: [production(flows[0], "?manifest")] },
  "production-same-concurrent": { paths: [production(flows[0], "?manifest")], coldBurst: true },
  "production-different-concurrent": { paths: flows.slice(0, burst).map(flow => production(flow, "?manifest")), coldBurst: true },
  "invalid-session": { paths: ["/flow"], cookie: `sb-${ref}-auth-token=${fakeSession}` },
};
const selected = (option("scenarios", Object.keys(scenarios).join(","))).split(",").filter(name => {
  if (!scenarios[name]) console.error("skipping " + name + ": no published entry");
  return !!scenarios[name];
});

function get(port, path, cookie) {
  return new Promise((done, fail) => {
    const started = performance.now();
    let ttfb = 0;
    const chunks = [];
    const req = request({ host: "127.0.0.1", port, path, headers: { "Accept-Encoding": "identity", ...(cookie ? { Cookie: cookie } : {}) } }, res => {
      res.once("data", () => { ttfb = performance.now() - started; });
      res.on("data", chunk => chunks.push(chunk));
      res.on("end", () => {
        const body = Buffer.concat(chunks);
        done({ status: res.statusCode, ttfb: ttfb || performance.now() - started, headersAt: headersAt - started,
          total: performance.now() - started, bytes: body.length, body, timing: res.headers["server-timing"] ?? null });
      });
    });
    let headersAt = 0;
    req.on("response", () => { headersAt = performance.now(); });
    req.on("error", fail);
    req.setTimeout(30_000, () => req.destroy(new Error("timeout " + path)));
    req.end();
  });
}

const waitForPort = (port, deadline) => new Promise((done, fail) => {
  const attempt = () => {
    const socket = connect(port, "127.0.0.1");
    socket.once("connect", () => { socket.destroy(); done(); });
    socket.once("error", () => { socket.destroy(); if (performance.now() > deadline) fail(new Error("server did not start")); else setTimeout(attempt, 5); });
  };
  attempt();
});

function rssMb(pid) {
  try {
    const out = execFileSync("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { encoding: "utf8" });
    return Math.round(Number(out.split('","')[4]?.replace(/[^\d]/g, "")) / 1024);
  } catch { return null; }
}

const percentile = (values, p) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(p / 100 * sorted.length) - 1)];
};
const r1 = value => value == null ? null : Math.round(value * 10) / 10;

let nextPort = 3400;
async function runScenario(build, name) {
  const scenario = scenarios[name];
  const port = nextPort++;
  const logs = [];
  const spawnedAt = performance.now();
  const child = spawn(process.execPath, [serveCli, resolve(build.root, "build/server/index.js")], {
    cwd: build.root, env: { ...process.env, NODE_ENV: "production", PORT: String(port), WISNIP_TIMING_LOG: "1" }, stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  child.stdout.on("data", chunk => {
    stdout += chunk;
    let line;
    while ((line = stdout.indexOf("\n")) >= 0) {
      const text = stdout.slice(0, line); stdout = stdout.slice(line + 1);
      if (text.startsWith("{")) try { logs.push(JSON.parse(text)); } catch {}
    }
  });
  child.stderr.on("data", () => {});
  try {
    await waitForPort(port, performance.now() + 60_000);
    const listen = performance.now() - spawnedAt;
    const rssIdle = rssMb(child.pid);
    let cold;
    if (scenario.coldBurst) {
      const started = performance.now();
      const results = await Promise.all(Array.from({ length: burst }, (_, i) => get(port, scenario.paths[i % scenario.paths.length], scenario.cookie)));
      cold = { status: results.map(r => r.status), ttfb: Math.max(...results.map(r => r.ttfb)), ttfbs: results.map(r => r1(r.ttfb)),
        wall: performance.now() - started, bytes: results[0].bytes, timing: results[0].timing };
    } else {
      const first = await get(port, scenario.paths[0], scenario.cookie);
      cold = { status: first.status, ttfb: first.ttfb, total: first.total, bytes: first.bytes, timing: first.timing, body: first.body };
    }
    const coldLogs = logs.splice(0);
    const warm = [];
    for (let i = 0; i < warmCount; i++) warm.push(await get(port, scenario.paths[i % scenario.paths.length], scenario.cookie));
    const warmLogs = logs.splice(0);
    const bursts = [];
    const burstStarted = performance.now();
    for (let wave = 0; wave < 3; wave++) bursts.push(...await Promise.all(Array.from({ length: burst }, (_, i) =>
      get(port, scenario.paths[i % scenario.paths.length], scenario.cookie))));
    const burstWall = performance.now() - burstStarted;
    const rssAfter = rssMb(child.pid);
    const body = cold.body;
    const sizes = body ? { raw: body.length, gzip: gzipSync(body, { level: 6 }).length,
      br: brotliCompressSync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }).length } : null;
    const dbCalls = list => list.filter(log => log.event === "wisnip.request" && log.kind !== "document-complete")
      .map(log => Object.values(log.calls ?? {}).reduce((sum, call) => sum + call.n, 0));
    return {
      build: build.name, scenario: name, listen: r1(listen), coldTtfb: r1(cold.ttfb), coldTotal: r1(cold.total ?? cold.wall), spawnToFirstByte: r1(listen + cold.ttfb),
      coldStatus: cold.status, coldTtfbs: cold.ttfbs, coldTiming: cold.timing, coldBytes: cold.bytes, sizes,
      warm: { p50: r1(percentile(warm.map(r => r.ttfb), 50)), min: r1(Math.min(...warm.map(r => r.ttfb))), max: r1(Math.max(...warm.map(r => r.ttfb))),
        total50: r1(percentile(warm.map(r => r.total), 50)), statuses: [...new Set(warm.map(r => r.status))], timing: warm.at(-1)?.timing },
      burst: { n: bursts.length, p50: r1(percentile(bursts.map(r => r.ttfb), 50)), p95: r1(percentile(bursts.map(r => r.ttfb), 95)),
        p99: r1(percentile(bursts.map(r => r.ttfb), 99)), errors: bursts.filter(r => r.status >= 400).length,
        throughput: r1(bursts.length / (burstWall / 1000)) },
      rssIdle, rssAfter, coldDbCalls: dbCalls(coldLogs), warmDbCalls: dbCalls(warmLogs),
      coldLogs: coldLogs.filter(log => log.event === "wisnip.request").map(({ event, ...rest }) => rest),
    };
  } finally {
    child.kill();
    await new Promise(done => child.once("exit", done));
  }
}

const results = [];
for (let round = 0; round < rounds; round++) {
  for (const name of selected) {
    const order = builds.map((_, i) => builds[(i + round) % builds.length]);
    for (const build of order) {
      const result = await runScenario(build, name);
      results.push({ round, ...result });
      console.error(`[r${round}] ${build.name.padEnd(6)} ${name.padEnd(32)} listen ${String(result.listen).padStart(7)} cold ${String(result.coldTtfb).padStart(7)} ` +
        `warm50 ${String(result.warm.p50).padStart(6)} burstP99 ${String(result.burst.p99).padStart(7)} rss ${result.rssAfter} db ${result.coldDbCalls.join("+")} ${result.coldStatus}`);
    }
  }
}

const summary = {};
for (const result of results) {
  const key = result.scenario + "|" + result.build;
  (summary[key] ??= []).push(result);
}
const median = values => percentile(values.filter(v => v != null), 50);
const table = Object.entries(summary).map(([key, list]) => {
  const [scenario, build] = key.split("|");
  return { scenario, build, listen: median(list.map(r => r.listen)), coldTtfb: median(list.map(r => r.coldTtfb)),
    spawnToFirstByte: median(list.map(r => r.spawnToFirstByte)), coldTotal: median(list.map(r => r.coldTotal)), warmP50: median(list.map(r => r.warm.p50)),
    burstP50: median(list.map(r => r.burst.p50)), burstP95: median(list.map(r => r.burst.p95)), burstP99: median(list.map(r => r.burst.p99)),
    throughput: median(list.map(r => r.burst.throughput)), errors: list.reduce((s, r) => s + r.burst.errors, 0),
    rssIdle: median(list.map(r => r.rssIdle)), rssAfter: median(list.map(r => r.rssAfter)),
    raw: list[0].sizes?.raw ?? list[0].coldBytes, gzip: list[0].sizes?.gzip, br: list[0].sizes?.br };
});
console.table(table);
const out = option("out");
if (out) writeFileSync(out, JSON.stringify({ when: new Date().toISOString(), builds, rounds, warmCount, burst, flows: flows.length, table, results }, null, 1));
