# Server cold start and delivery architecture

Branch `refine/server-cold-start-performance`, measured on 2026-12-15 against `main` at `9f2186a`.
Not merged and not deployed.

## Summary

The four-to-six-second first requests in production were caused mostly by **module initialisation**,
not by the database or the renderer. Every cold function instance evaluated the whole server build
before serving anything. That included LangGraph, Playwright, the TypeScript compiler and the AI
runtime, which only administrators use. On this machine that took **2.4–2.6 s** and **282 MB RSS**.
The first request then prepared productions synchronously before the first byte. It downloaded,
validated and extracted text, and it also compiled the opening production. For a pinned Flow it
fully compiled a second production (the Exploration) only to read its text. That added about
**0.9–1.4 s**. Together these reproduce the 4.1 s first request seen in production; the 5–6 s
outliers fit a slower or more contended instance doing the same work.

| Cold start (fresh process; medians of 3 interleaved rounds) | `main` | branch |
|---|---:|---:|
| Server build initialisation (in-process import) | 2,450 ms | **~255 ms** |
| Process start → listening | 2,844 ms | **639 ms** |
| RSS after initialisation | 282 MB | **79 MB** |
| Spawn → first byte, `/flow` | 3,139 ms | **894 ms** |
| Spawn → first byte, `/flow/<slug>` | 4,325 ms | **1,545 ms** |
| Spawn → first byte, Journey | 3,960 ms | **1,402 ms** |
| 10 concurrent cold requests, same production (slowest) | 4,186 ms | **1,286 ms** |
| … `public_production` calls for those 10 requests | 10 | **1** |

The browser measurements below count from navigation, after the server is already listening, so
they leave out initialisation. On that basis cinematic start-up is unchanged within about 100 ms:
30 fps, no frame gaps over 100 ms, and narration ready at the same point. A cold instance on Vercel
must also initialise, which the branch does about 2.2 s faster (see [Cinematic start-up](#cinematic-start-up)).

## 1. Method

### Instrumentation (kept in the branch)

`app/lib/server-timing.server.ts` opens an `AsyncLocalStorage` scope for every request. The scope
is created by React Router's request-handler instrumentation (`instrumentations` export in
`app/entry.server.tsx`). Work started by the request records durations into it without awaiting
anything extra:

- `loader`, `action`: every route handler (React Router route instrumentation).
- `db`, `auth`: every Supabase call, timed to response headers by a `fetch` passed to the
  Supabase client, and counted per RPC or table (`calls` in logs).
- `catalogue-index`, `validate`, `text`, `compile`, `measure`, `serialize`: production preparation.
- Cache outcomes: `production` (`miss`/`joined`/`hit`), `catalogue-index`, `body`.
- `shell`: render to shell; `app`: request arrival to headers.
- Cold-start fields on the first request of a process: `cold`, `uptime` (process age at
  arrival), `init` (time until the server build finished evaluating), `initCpuMs`.
- Per-request `cpuMs` (process CPU delta; exact when requests do not overlap) and `rssMb`.

Documents and `.data` responses carry a `Server-Timing` header with aggregate durations, counts and
cache outcomes. Every request writes one JSON log line (`event: "wisnip.request"`), and documents
write a second line when the deferred stream completes (`document-complete`, `streamMs`, `bytes`).
Logs and headers never contain URLs, query strings, user ids, cookies or data. Routes are reported
by pattern (`flow/:slug`). Error responses (status ≥ 400) carry no `Server-Timing`, because cache
outcomes are recorded before authorisation finishes. Set `WISNIP_TIMING_LOG=0` to silence the logs.

On Vercel these lines appear in the function logs. `cold` together with `uptime`/`init` separates
application initialisation from request work. Infrastructure provisioning before the process
starts is invisible to the function: it is the difference between the browser's TTFB and `app`.

### Benchmarks (kept in the branch)

- `scripts/bench/server-cold-start.mjs` starts a **fresh production server process per scenario**,
  so each first request is an application cold start. It then sends 10 sequential warm requests
  and three bursts of 10 concurrent requests. Builds are interleaved and their order rotates each
  round. It records TTFB, time to last byte, P50/P95/P99, throughput, errors, RSS, database calls
  (from the server logs) and raw, gzip and Brotli document sizes.
- `scripts/bench/server-cold-cinematic.mjs` gives each trial a fresh server and a fresh browser
  context, as that server's first visitor, with a normal Chrome user agent. (HeadlessChrome is
  classified as a crawler and gets the wait-for-everything response.) It measures first byte,
  production ready, first cinematic frame, first advancing frame, narration ready, and frame
  delivery over 6 s. Mobile uses 4× CPU throttling and 80 ms / 10 Mbps.
- Baseline: `main@9f2186a`, built from `git archive` into `node_modules/.cache/flow-reference-9f2186a`.
- Raw results: `docs/server-cold-start/server-benchmark.json`, `docs/server-cold-start/cinematic-benchmark.json`.

Both builds ran on the same machine against the same shared Supabase project, interleaved, so drift
is shared. **Database round trips from this machine are 45–250 ms (typically 60–130 ms) per call.**
On Vercel `bom1`, next to the database, they are a few milliseconds, so local numbers overstate
database time. CPU work (initialisation, parsing, compilation) transfers roughly as measured.

### Hosting facts verified

- **Supabase region: AWS `ap-south-1` (Mumbai).** The project's database host resolves to an IPv6
  address in `2406:da1a::/35`, which AWS's published `ip-ranges.json` assigns to `ap-south-1`. This
  matches the `bom1` function region, so a cross-region round trip is not a cause. The earlier
  `iad1` deployment paid an India–Virginia round trip on each of the ~9 sequential-and-parallel
  database calls per cold Flow, which explains most of the improvement already observed after the
  region move.
- There is no `vercel.json` and no `@vercel/react-router` preset. Vercel deploys
  `build/server/index.js` as one function, so every route shares one module graph and one cold start.

## 2. Root causes, measured

### 2.1 Eager module initialisation: 2.45 s, 282 MB

React Router bundles all route modules into one server chunk, and its top-level imports run before
any request is served. On `main` the server entry imported:

| Package | Extra evaluation time | Used by |
|---|---:|---|
| `@langchain/langgraph` + `@langchain/langgraph-checkpoint` | ~1,300 ms | AI administration only |
| `playwright-core` | ~420 ms | Video and image export (admin) |
| `typescript` | ~290 ms | Production preparation |
| `three` | ~45 ms | AI scene-code checks (admin) |
| `lucide-react` (whole icon set) | ~150 ms | SSR icons (a few dozen) |
| `zod`, `@supabase/ssr` + `supabase-js` (unbundled) | ~120 + ~110 ms | Every request |

The dependency graph showed that every public route reached `typescript`, through
`seo.server.ts` and `precompile.server.ts`. Five admin route modules (`ai.tsx`, `ai-api.ts`,
`ai-skills.tsx`, `creative-standards.tsx`, `export-api.ts`) imported the AI runtime or the
exporters statically, which put LangGraph, Playwright and three.js into the shared chunk.
`system.tsx` already imported the runtime dynamically, but that had no effect while the others
imported it statically.

Instrumented `main`, cold `/flow/<slug>`: `init` 2,723 ms before the request, then `app` 1,399 ms.

### 2.2 Production preparation on the critical path: 0.9–1.4 s

For a production cache miss, `readAuthorizedProductionDetails` ran retrieval, validation, text
extraction (TypeScript parser), compilation of every module (TypeScript `transpileModule`) and
measurement, all before returning. Instrumented `main`, cold `/flow/<slug>`:

| Stage | Duration |
|---|---:|
| `compile` (2 productions) | 686 ms |
| `catalogue-index` (slug index, cold) | 216 ms |
| `text` (2 productions) | 174 ms |
| `validate` (2 productions) | 18 ms |
| Database (9 calls, partly parallel) | 865 ms summed |

Per production in a single process (first compile includes TypeScript's JIT warm-up):

| Revision | Size | Modules | Validate | Text | Compile |
|---|---:|---:|---:|---:|---:|
| A | 264 KB | 6 | 29 ms | 111 ms | 496 ms |
| B | 58 KB | 1 | 1 ms | 31 ms | 100 ms |
| C | 46 KB | 5 | 2 ms | 13 ms | 66 ms |
| D | 6 KB | 1 | 0 ms | 4 ms | 11 ms |

Three structural problems:

1. **Compilation blocked the first byte.** SEO text and library links need only the authored source.
   The page waited for executable code that is used only by the streamed snapshot.
2. **The Exploration production was fully compiled to read its text.** Journey and Library entry
   pages did the same for their featured production.
3. **No request coalescing.** Ten concurrent cold requests for one revision made ten
   `public_production` calls and ten compilations: 4.19 s for the slowest.

### 2.3 Document size: 656 KB raw, 40 KB Brotli

`/flow` measured exactly 656,230 bytes, as reported:

| Part | Raw | gzip | Brotli (q5) |
|---|---:|---:|---:|
| Whole document | 656 KB | 123 KB | 40 KB |
| HTML markup without scripts | 21 KB | 4 KB | 4 KB |
| Loader data (first stream chunk) | 12 KB | 3 KB | 3 KB |
| Deferred opening production (JSON string) | 482 KB | 94 KB | 31 KB |
| … of which module code | 356 KB | | |
| … of which duplicated (`source` = `compiled.code`) | 178 KB | | |

The rest is escaping: the production travels as JSON inside a turbo-stream string inside a script,
so quotes are escaped twice. Precompilation stores the same JavaScript in both `source` and
`compiled.code`. The comment in `precompile.server.ts` assumes turbo-stream deduplicates the two
strings, but the opening snapshot is a single JSON string, so it does not. Brotli's large window
removes the duplicate (40 KB). gzip's 32 KB window does not for modules over 32 KB (123 KB).

The 656 KB is therefore mostly the opening production, delivered on purpose in the same response
and after the shell. It is not markup or hydration data.

## 3. Changes

### A. Initialisation: route-specific dependency isolation

- The admin AI routes load the AI runtime and policy on first use (`await import(...)`), and the
  export route loads the renderers on first use. Rollup now emits them as separate chunks
  (`runtime.server` 327 KB, `production-graph.server` 102 KB, `render.server`,
  `benchmark.server`). LangGraph, Playwright and three.js no longer load in a cold start.
  `BENCHMARK_TASKS` moved to `app/ai/models/benchmark-tasks.ts`, so request validation no longer
  pulls in the benchmark runner.
- Text extraction (`codeText`, `extractProductionText`) moved from `seo.server.ts`, which every
  public page imports, to `production-text.server.ts`. That module and the precompiler are loaded
  on demand by `production.server.ts`. Resource precompilation in the delivery route loads the
  compiler only for code resources.
- `vite.config.ts` bundles `lucide-react`, `zod`, `cookie` and the Supabase client packages into the
  server build (`ssr.noExternal`). Rollup keeps only the icons and code the server uses, and a
  cold start reads one chunk instead of thousands of files. lucide-react alone is ~1,600 icon
  modules. This step took initialisation from ~585 ms to ~430 ms (icons) and then to ~255 ms.

Result: server-entry imports went from 33 packages to 24, all of them small. Measured
initialisation fell from 2.45 s to ~0.26 s and heap from 146 MB to 28 MB.

### B. Production preparation: once per revision, and only as much as the caller needs

`app/public/production.server.ts` now prepares a revision in stages:

1. retrieval and authorisation (the `public_production` RPC), then schema validation;
2. text extraction from the authored source;
3. compilation, run only when a caller needs the executable (`prepared.executable()`), once per
   revision per process.

`readAuthorizedText` (Journey, Library entry, the Exploration's text) never compiles.
`readAuthorizedProductionDetails` (delivery) still returns the compiled production, as before.

In `/flow` and `/flow/<slug>`, the loader waits only for what the page renders. For a pinned Flow
that is text and library links; for the feed it is nothing. The opening production starts
downloading at once. CPU-bound preparation for the streamed snapshot (parser load, validation,
compilation) waits until **the response has started**. A new per-request signal
(`responseStarted()`) resolves one macrotask after the first chunk of the document or `.data`
response has been handed on, so the stream's hops to the socket run first. TypeScript's ~300 ms
synchronous evaluation then cannot hold back the first byte. Crawlers, whose response waits for all
content, have the signal released at shell-ready so that wait can finish. A 2 s safety timer bounds
the wait.

Pages that will render production text (`/flow/<slug>`, Journey, Library entry) start loading the
parser when their loader begins, so its evaluation overlaps their database round trips.

The Journey loader now reads the featured episode's text in parallel with history, reactions and
related Flows. It previously waited for all three, although it depends on none of them.

Not moved to the publishing lifecycle; see [Rejected and deferred](#6-rejected-and-deferred-experiments).

### C. Caching

- **Coalescing:** a revision's preparation is shared by all concurrent requests (`slot`). A
  concurrent request for the **same entry** shares the in-flight RPC's authorisation and outcome.
  Any other caller (a later request, or a concurrent one for another entry) is authorised against
  its own entry's current publication, exactly as a cache hit always has been. Failures are never
  cached. If another entry's preparation fails, the caller prepares on its own terms. Ten
  concurrent cold requests now make one `public_production` call.
- **Persistent, cross-instance cache for revision documents:** `/public-production/:entry/:revision`
  (full, `?manifest`, `?scene=N`, and resource documents) now sends
  `Vercel-CDN-Cache-Control: max-age=300` beside the unchanged browser policy
  `Cache-Control: private, max-age=300`. Vercel's CDN can then answer a revision another visitor
  loaded within five minutes without a function invocation or cold start. These branches now read
  with a cookie-free Supabase client (`anonymousSupabase()`), so the response cannot depend on the
  caller and cannot carry `Set-Cookie`. See [Security](#8-security-and-cache-correctness).
- The process-local caches are kept as a fast path. Correctness never depends on them: every hit is
  re-authorised, as before.

### D. Initial document

Unchanged by design. The production document is 40–43 KB over Brotli, which Vercel serves to every
current browser, so it is under the 100 KB target. The raw size is analysed in 2.3, and two
reduction options with their trade-offs are in Recommendations.

### E. Parallelism

- The opening production's download no longer waits for anything it does not depend on.
- Journey featured-episode text runs in parallel with the visitor's history and reactions.
- The parser load overlaps the catalogue and feed round trips on pinned pages.

Database requests per page are unchanged (cold `/flow/<slug>` 9, warm 4; `/flow` 4, then 3), and
fewer under concurrency because of coalescing.

## 4. Results

### 4.1 Server benchmark (`server-benchmark.json`; medians of 3 rounds)

Cold = first request to a fresh process. Spawn→first byte adds process start and initialisation,
which is what a cold Vercel instance pays. Warm = 10 sequential requests to the same process.
Burst = 3 × 10 concurrent requests.

| Scenario | Build | Listen | Cold TTFB | Spawn→first byte | Cold last byte | Warm P50 | Burst P50 / P95 / P99 | RSS after |
|---|---|---:|---:|---:|---:|---:|---|---:|
| Home | main | 2,807 | 204 | 3,009 | 261 | 60 | 150 / 220 / 227 | 330 MB |
| | branch | 608 | 232 | **835** | 285 | 64 | 140 / 224 / 236 | **139 MB** |
| `/flow` | main | 2,844 | 294 | 3,139 | 1,186 | 93 | 272 / 454 / 478 | 465 MB |
| | branch | 639 | 255 | **894** | 1,352 | 65 | 220 / 377 / 399 | **222 MB** |
| `/flow/<slug>` | main | 2,891 | 1,434 | 4,325 | 1,440 | 82 | 315 / 439 / 444 | 471 MB |
| | branch | 622 | **905** | **1,545** | 1,444 | 65 | 231 / 401 / 408 | **265 MB** |
| Journeys | main | 2,876 | 221 | 3,087 | 222 | 69 | 136 / 188 / 221 | 310 MB |
| | branch | 618 | 229 | **848** | 230 | 64 | 138 / 181 / 188 | **125 MB** |
| Journey | main | 2,974 | 1,010 | 3,960 | 1,011 | 155 | 229 / 297 / 309 | 319 MB |
| | branch | 593 | **810** | **1,402** | 810 | **102** | 208 / 292 / 300 | **163 MB** |
| Library | main | 2,770 | 206 | 3,004 | 207 | 59 | 108 / 154 / 157 | 296 MB |
| | branch | 605 | 216 | **820** | 216 | 55 | 98 / 134 / 138 | **120 MB** |
| Production `?manifest` | main | 2,827 | 959 | 3,780 | 960 | 53 | 82 / 113 / 118 | 327 MB |
| | branch | 597 | 1,214 | **1,821** | 1,214 | 52 | 75 / 114 / 123 | **185 MB** |
| Same production ×10 cold | main | 2,794 | 4,186 | 6,953 | — | 51 | 79 / 94 / 97 | 453 MB |
| | branch | 608 | **1,286** | **1,918** | — | 50 | 80 / 107 / 119 | **170 MB** |
| Different productions ×10 cold | main | 2,946 | 2,952 | 5,897 | — | 52 | 72 / 85 / 92 | 407 MB |
| | branch | 619 | **1,368** | **1,987** | — | 50 | 72 / 110 / 112 | **177 MB** |

All times in ms. No HTTP errors in any scenario except `invalid-session` (next section).
Throughput under bursts is the same within noise (25–115 req/s depending on page).

Cold TTFB on the delivery endpoint is ~250 ms higher on the branch, because TypeScript now loads in
that request (it used to load during initialisation). Spawn→first byte, which is what a cold
instance actually pays, is 2.0 s lower.

Server CPU on the branch (`initCpuMs` / cold-request `cpuMs`; CPU time includes V8 background
compiler and GC threads, so it can exceed wall time):

| Scenario | Initialisation CPU | Cold request CPU | DB calls cold / warm |
|---|---:|---:|---|
| Home | 405–562 ms | 235–328 ms | 4–5 / 3–4 |
| `/flow` | 484–593 ms | 220–281 ms | 4 / 3 |
| `/flow/<slug>` | 531–593 ms | 1,016–1,203 ms | 9 / 4 |
| Journey | 374–562 ms | 594–782 ms | 8 / 5 |
| Production (cache miss) | 452–655 ms | 2,140–2,235 ms | 1 / 1 |

The production cache miss is where the remaining CPU sits: TypeScript load and compilation.

### 4.2 Sizes

| Document | Raw | gzip | Brotli |
|---|---:|---:|---:|
| `/flow` | 657,175 | 123,713 | 39,926 |
| `/flow/<slug>` | 674,940 | 127,999 | 43,195 |
| Home | 42,129 | 10,944 | 9,893 |
| Journeys | 19,165 | 5,471 | 5,040 |
| Journey | 30,256 | 8,729 | 7,975 |
| Library | 16,020 | 4,313 | 3,985 |

Unchanged from `main` (±100 bytes).

### 4.3 Cinematic start-up

`cinematic-benchmark.json`, `/flow/nature-of-matter`, medians of 3 interleaved rounds. Navigation
starts once the fresh server is listening, so these times **exclude** initialisation:

| Profile | Build | Listen | TTFB | Document done | Production ready | First frame | First advancing frame | Narration ready | FPS | Gaps > 100 ms |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Desktop | main | 2,890 | 1,519 | 1,594 | 1,971 | 2,318 | 2,912 | 2,543 | 30.0 | 0 |
| | branch | 674 | 1,292 | 1,737 | 2,071 | 2,433 | 3,117 | 2,501 | 30.0 | 0 |
| Mobile (4× CPU, 80 ms, 10 Mbps) | main | 2,900 | 1,653 | 1,711 | 4,371 | 5,141 | 5,665 | 5,161 | 30.0 | 0 |
| | branch | 736 | 1,638 | 2,145 | 4,564 | 5,244 | 5,972 | 5,266 | 30.1 | 0 |

- **Playback continuity and quality are unchanged**: 30 fps, no frame gap over 100 ms (max 40–52 ms),
  no playback errors, narration ready at the same point relative to the first frame.
- **Excluding initialisation**, the first frame is ~100 ms later (2–5%), and the first advancing
  frame 200–300 ms later. The snapshot finishes streaming later because TypeScript's evaluation now
  happens inside this request instead of during initialisation. Initialisation itself is excluded
  from these numbers.
- **Including initialisation**, which a cold Vercel instance pays before this request: first frame
  ≈ 2,890 + 2,318 = 5.2 s → 674 + 2,433 = 3.1 s on desktop, and 8.0 s → 6.0 s on mobile.
- On a warm instance with the parser already loaded, the branch's only difference is that
  compilation of a not-yet-cached opening production runs after the first byte instead of before it.

## 5. Targets

| Target | Status | Evidence and constraint |
|---|---|---|
| Cold TTFB < 800 ms | **Met locally for list pages; not verified on Vercel for pinned pages** | Spawn→first byte here: Home 835, `/flow` 894, Journeys 848, Library 820 ms, including ~350 ms of local `react-router-serve` and Node start-up that Vercel replaces with its own launcher. `/flow/<slug>` 1,545 ms and Journey 1,402 ms include ~10 database round trips of 60–130 ms from this machine, which take a few ms from `bom1`. The remaining fundamental cost on pinned pages is the parser: ~300 ms to evaluate TypeScript plus ~150 ms to extract text on a cold instance. The publish-time text recommendation removes it. |
| Warm TTFB < 200 ms | **Met** | Warm P50 50–102 ms locally, including database round trips from this machine. |
| P99 < 1 s at 10 concurrent | **Met** (warm) | Burst P99 112–408 ms. A cold burst for one production finishes in 1.29 s (was 4.19 s) with one database fetch. |
| Initial compressed document < 100 KB | **Met for Brotli, not for gzip** | 40–43 KB Brotli (what Vercel serves to browsers); 124–128 KB gzip. Raw 657 KB is mostly the deliberately streamed opening production; see 2.3 and Recommendations. |
| Desktop PageSpeed 95+, Mobile 90+ | **Not measured** | PageSpeed needs a deployment. A preview deployment was not made (it needs your approval). The production scores were dominated by server response time on cold instances, which is the 2–3 s this branch removes. Mobile Lighthouse on this machine varies by several hundred ms of TBT between identical runs, so local scores would not be evidence. |
| No cinematic regression | **Met for quality and continuity**; start-up +100 ms excluding initialisation, −2.1 s including it | §4.3. |
| No security or correctness regression | **Met** | §8. Tests: §7. |

## 6. Rejected and deferred experiments

1. **Lazy TypeScript without scheduling.** The first version loaded TypeScript lazily inside the
   request. Cold `/flow` TTFB **regressed from 252 to 547 ms**, because the parser's synchronous
   ~300 ms evaluation landed before the shell. Gating on shell-ready still left the first byte late
   (server `app` 210 ms, client TTFB 554–681 ms): the evaluation ran before the stream's hops to
   the socket. Gating on "first chunk handed on + one macrotask" fixed it (254 ms, baseline 271 ms).
2. **Bundling only lucide-react:** 585 → ~430 ms. Adding zod and the Supabase packages reached
   ~255 ms. Kept.
3. **A faster transpiler (esbuild, Sucrase).** Not adopted. It would cut compile time by an order of
   magnitude, but audiences would then run code compiled by a different compiler than the one
   authors preview in Studio. Any semantic difference would be a silent cinematic regression.
4. **Manifest-only opening snapshot** (first scene only, as Journeys use). Not adopted: Flow mode
   plays from the full production, and changing that changes playback architecture and scene
   prefetching.
5. **Removing the duplicated `compiled.code` from the wire.** Deferred. It would cut ~178 KB raw
   (~230 KB escaped) from Flow documents and gzip responses, but Brotli already removes the
   duplicate, and every production consumer (worker validation, main-thread fallback, scene
   windows, manifests) would need to restore it. A missed consumer means a validation failure in
   playback.
6. **CDN caching of HTML documents.** Rejected. Documents depend on the session (viewer, reactions,
   preferences) and on cookies (`wisnip-flow-local`), and Vercel's cache key does not include them.
7. **Persistent prepared artefacts in Supabase.** Not implemented. It needs a migration on the
   shared production database and a server-held signing key, so the server would not trust stored
   executable code merely because it claims to be precompiled. See Recommendations.
8. **Worker thread for TypeScript.** Not implemented. On a 1-vCPU Fluid instance it would not reduce
   total CPU, only interleave it, and the Vite server build would need a separate worker entry.
9. **Node compile cache (`NODE_COMPILE_CACHE`).** Not adopted: the cache is per instance and empty on
   a cold start. Vercel's own bytecode caching for Fluid compute may already reduce parse time after
   the first cold start of a deployment; the remaining cost is evaluation.
10. **Keep-alive or warming requests.** Not used, as instructed.

## 7. Regression tests

- `npm run typecheck` (`tsc --noEmit`): passes.
- `npm run build`: passes.
- `vitest run`: **589 passed, 12 skipped, 1 failed**. The failure,
  `ai-refinement.test.ts › agent execution reliability › never ends with an empty answer`
  (`GraphRecursionError`), **fails identically on `main`** (3 of 3 runs with this branch's changes
  stashed) and is unrelated to this work.
- Delivery smoke test on the production build: manifest, scene and full variants return 200 with the
  intended cache headers and no `Set-Cookie`, even with a session cookie present. An unpublished
  revision returns 404 with no cache or timing headers. Admin AI, export, system and Studio routes
  redirect signed-out visitors as before (lazy imports run without errors).
- `scripts/bench/flow-published.mjs --verify-layout`: byte-identical output on `main` and the branch
  at all ten sizes. Its `fits` assertion reports `false` on both. It predates the current
  edge-to-edge layout and should be updated separately.
- Browser start-up and playback: §4.3, no playback errors.

## 8. Security and cache correctness

- **Authorisation is unchanged per caller.** A miss is authorised by `public_production(entry, revision)`.
  A concurrent caller shares that result only for the same entry, where the same inputs give the
  same answer. Every other caller, including every cache hit, is checked against its own entry's
  current publication dependencies, as before. Failures (404, 503) are never cached.
- **Anonymous reads for revision documents.** `public_production` and `public_production_resource`
  are `security definer` functions over `wisnip_internal.published()`, which consults only
  publication state and time, never `auth.uid()` (verified in the migrations), so the result is the
  same for every caller. Reading them without the visitor's cookies makes that explicit: no
  personalisation, and no `Set-Cookie` from a token refresh. Signed asset URLs (`?asset`,
  `?resolve`) are still issued with the visitor's session and are never shared-cached.
- **CDN window.** A revision body may be served by Vercel's CDN for up to 5 minutes after it is
  unpublished or an edition ends, to visitors who already know the revision's URL (UUIDs that are
  only discoverable from the publication). Browsers could already keep the same body for 5 minutes
  (`private, max-age=300`, unchanged). Lower `max-age` in `revisionResponse` if unpublishing must
  take effect faster; 0 disables it.
- **Preview** responses (`?preview`, admin) are untouched: `private, no-store`, admin session required.
- **Integrity.** Compiled code is still produced only by the server, from the authored source of the
  immutable revision, and bound to it by the existing source digest. Nothing is read back from a
  store or trusted because it claims to be precompiled.
- **Headers and logs** carry only durations, counts, cache outcomes and route patterns.

### Pre-existing issue found: an invalid session cookie breaks public pages (HTTP 500)

A request whose Supabase session cookie holds a token the API cannot verify gets **HTTP 500 on
every public page, on `main` and the branch alike**. This covers a tampered token, a token signed
with a rotated key, or a malformed cookie. supabase-js forwards the token to PostgREST, which
rejects even caller-independent reads such as `public_catalogue` ("JWT cryptographic operation
failed"). The benchmark's `invalid-session` scenario reproduces it. It is not fixed here.
Recommended fix: when `auth.getUser()` fails, treat the visitor as anonymous and use a cookie-free
client for that request, or move public catalogue reads to `anonymousSupabase()`.

## 9. Database and hosting implications

- No migrations, no new services and no new environment variables.
- Database calls per page are unchanged; concurrent duplicates are removed.
- Delivery-endpoint requests no longer read the auth session from cookies.
- The CDN header is free on Vercel. It reduces function invocations, and therefore cold starts, for
  productions after the first one in a session (feed scrolling, Exploration, Journeys).
- Memory per instance: idle RSS 285 → 79 MB; after a burst on Flow 465 → 222–265 MB. Lower memory
  leaves room on smaller function sizes.

## 10. Remaining limitations

- Pinned pages (`/flow/<slug>`, Journey, Library entry) still load TypeScript on a cold instance to
  extract SEO and accessibility text: ~300 ms evaluation plus ~150 ms extraction.
- A cold production cache miss still compiles on the server: 11–500 ms per production, dominated by
  TypeScript JIT warm-up on the first one.
- The cold catalogue index (~200 ms locally, one paged RPC) is on the critical path of slug URLs.
- The opening production is streamed as escaped JSON with duplicated code (§2.3).
- Not verified on Vercel: these results come from a local production build. A preview deployment
  with the `Server-Timing` header and the `wisnip.request` logs would confirm cold and warm TTFB,
  `init`, and CDN hit rates in place.

## 11. Recommendations

1. **Deploy this branch to a preview** and read `Server-Timing` and the `wisnip.request` logs for a
   cold request (`cold`, `uptime`, `init`, `app`). The difference between client TTFB and `app` is
   infrastructure time.
2. **Move text extraction to publishing.** Store `transcript`, `notes`, `durationSeconds` and
   `libraryEntryIds` in the publication snapshot when a Flow, Journey item or Library entry is
   published. This is display text, not executable code, so trusting it adds no risk beyond what an
   editor can already write in the description. Pinned pages would then need neither TypeScript nor
   the production fetch before the first byte. Expected saving on a cold instance: ~450 ms plus one
   database round trip.
3. **Persist compiled artefacts at publishing, signed.** A server-only table
   `(revision_id, compiler_version, source_sha256, artefact, hmac)`, written by the publishing
   action with a server-held key and verified (HMAC over source hash and code) before use. This
   removes compilation from public requests entirely without trusting unsigned executable code.
   It needs a migration and a secret.
4. **Fix the invalid-session 500** (§8).
5. **Deduplicate `compiled.code` on the wire** with a restore step in
   `production-validation.ts`/the worker, covered by a test for every consumer. It halves the raw
   opening production and the gzip size.
6. **Resolve slugs without the full index on a cold instance**, for example with a single-slug RPC.
   The index stays as the warm path and for the sitemap.
7. Consider the `@vercel/react-router` preset with `serverBundles` to deploy administration as a
   separate function, if admin traffic grows. After this branch the public cold start no longer
   pays for it either way.
