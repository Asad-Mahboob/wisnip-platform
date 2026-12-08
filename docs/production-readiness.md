# Production readiness, performance and SEO refinement

Branch: `refine/production-readiness`. Nothing has been deployed or merged.

## Confirmed root causes

| Symptom | Root cause | Evidence |
|---|---|---|
| Narration flutter / robotic sound on some phones (Galaxy A70) at first playback, gone after pause → seek → resume | `AudioScheduler` compared the `performance.now()` production clock with `AudioContext.currentTime` and, above 50 ms drift, **stopped and restarted every audio node**. While an Android output stream warms up, `currentTime` stalls and then advances in hardware-buffer steps, so drift repeatedly crossed 50 ms and the narration was restarted several times per second. After a pause/seek the stream is warm and drift stays small, which matches the report. | `tests/audio-cold-start.test.ts` reproduces it: **36 restarts in 8 s** (280 ms stall, 85 ms buffer steps) before the fix, **0** after. |
| Adaptive quality had no visible effect on photorealistic productions | Published scenes (e.g. *Matter — A World Within a Drop*) create their own `THREE.WebGLRenderer({antialias:true})` at a fixed size and never read `context.quality`. The controller changed state but nothing consumed it. | Static inspection of the published production; all six scenes ignore `quality`. |
| Rendering failures on older phones | Each scene creates a new WebGL context and disposes the renderer without `forceContextLoss()`; mobile browsers cap live contexts and drop the oldest. Full-resolution ray-marched shaders with MSAA regardless of device. | Production code inspection; governor now releases contexts and scales the drawing buffer. |
| Adaptation could not react to severe stalls | Gaps > 750 ms reset the measurement window, so a device rendering at 1–3 fps never accumulated a valid window; frame acknowledgements were sent in a layout effect *before* scenes issued their WebGL draws. | Unit tests; real-player run below. |
| Library modal CLS 0.55–0.91 | The dialog was vertically centred with only a `max-height`, so it resized and re-centred as the skeleton, player and authored content arrived. | Layout-shift attribution: `dialog.wp-library-modal` moved from y=487/h=357 to y=16/h=828. |
| Clusters and header shifts | Web font swap re-wrapped the filter row and navigation. | Attribution: `form.wp-composer` moved 48 px; `nav.wp-desktop` width change at ~450 ms. |
| 3.6 MB JavaScript on every public player | The visual compiler imported the TypeScript compiler statically, so every player downloaded and parsed it (~1 MB gzip) to transpile published code in the browser. | Build output: `compiler-*.js` 3,581 kB. |
| Likes/saves feel slow | `useFetcher` disabled the button until the mutation returned and then revalidated every loader on the page. | Code inspection. |
| N+1 database reads | Journeys “featured” (one RPC per saved item, up to 40), Home “continue watching” (one per history row), Clusters references (one per referenced content). | Code inspection. |

## Changes

### Audio engine
- `app/runtime/audio/scheduler.ts`: audio is authoritative during audible playback. Drift inside a 12 ms deadband is ignored; larger drift is corrected by slewing the production clock (bounded to half of each tick, so visuals never move backwards). Nodes are rebuilt only for genuine discontinuities (> 1 s); output stalls are detected and visuals continue. Lookahead raised to 0.5 s so slow rendering does not delay clip starts. New metrics: `clockCorrections`, `stalled`.
- `app/runtime/clock.ts`: `MasterClock.correct()` for non-emitting slew.
- `app/runtime/audio/mixer.ts`, `audio-runtime.ts`: silent players detach their mixer from the shared destination, so only the audible graph runs on the audio thread.

### Adaptive quality and visual engine
- `quality-controller.ts`: severe overload is judged on a ~1 s window (two levels at cadence < 0.35); long stalls trigger an immediate step down; recovery needs four healthy windows, doubled for each previous failure of that level; transition log for diagnostics; manual modes untouched.
- `device-quality.ts`: initial level from non-identifying capability signals (software rendering via `failIfMajorPerformanceCaveat`, fragment `highp`, `MAX_TEXTURE_SIZE`, memory, cores, Save-Data, touch + pixel load) and the level this device last sustained, stored per tier (`graphics` / `standard`). No renderer/vendor strings are read.
- `sandbox-entry.tsx`: a rendering governor wraps `THREE.WebGLRenderer` for authored code: drawing buffer = authored pixel ratio × quality render scale × displayed size (capped), MSAA off on `low`, WebGL context released on dispose and for renderers left detached. High/ultra on full-size displays are unchanged. Authors can opt out with `{ wisnipQuality: false }`. Frame acknowledgements now run after the scenes' effects, so round trips include the WebGL work.
- `visual-preview.tsx`: scene changes reset the measurement window (one-off shader compilation is not a stall); quality decisions are persisted.
- `compiler.ts` / `typescript-transpiler.ts` / `precompile.server.ts`: published productions and resources are transpiled once on the server and carry `compiled: { hash, code }` (FNV-1a digest of the source; a mismatch is ignored). The executable form is published as the module source, so payloads are not duplicated. The TypeScript compiler loads only for unpublished drafts. Per-frame compilation lookups use object identity.
- `transport.ts`: no per-frame JSON serialisation of module code or import maps.

### Optimistic interactions (`app/public/interactions.ts`)
Session store with immediate UI and counts, one in-flight request per target/action, coalesced rapid toggles (toggling back sends nothing), idempotent server mutations, retry with backoff for network/5xx/429, revert with a message for rejected changes, sign-in prompt on 401, durable per-account pending queue (replayed after reload, not dependent on page-close events), BroadcastChannel sync between tabs, flush and clear on sign-out. Requests use `fetch(..., { keepalive })` and no longer revalidate loaders.

### Authentication
- The sign-in modal posts directly to `/auth/login` (Google button per Google's branding colours, light and dark). OAuth errors and cancellations return to the original page and reopen the modal with a message; the like/save that prompted sign-in is completed after return. `/sign-in` remains for no-JS and private-page redirects.
- Branded sign-out confirmation (account menu and Settings) with pending and error states; flushes pending interactions, clears account state and reloads to drop all client caches. `/auth/logout` returns JSON when asked; plain form posts still work.

### Layout stability and responsiveness
- Fixed-size Library dialog, matching skeletons, supporting sections shown after the production settles, stable scrollbar gutter.
- Inter Latin preloaded; metric-matched fallback face.
- Memoised platform context and navigation; players' `blocked` flag deferred so dialogs paint first.

### SEO
- Canonical URLs: `/flow/:slug`, `/library/:slug` (new page, UUIDs 301 to the slug), `/journeys/:slug` (UUIDs still work), `/subjects/:slug`, `/topics/:slug`. Old `/flow?entry=` links keep working and declare the slug canonical.
- Server-rendered per-route title, description, canonical, Open Graph/Twitter, robots and JSON-LD (Organization, WebSite, LearningResource with real `timeRequired`, DefinedTerm/DefinedTermSet, BreadcrumbList, CollectionPage, DiscussionForumPosting). No ratings, authors or durations are invented. `VideoObject` is not used: productions are programmable scenes, not video files.
- Text equivalents from published content: narration transcripts and authored prose parsed (never executed) from production JSX. Shown as collapsed, user-visible disclosures (“Transcript and key ideas”, “Read as text”), not hidden text.
- `noindex` for search results, filtered feeds, thin hubs and discussions, account pages and admin; `robots.txt` disallows admin, auth, account and API routes; dynamic `sitemap.xml` (empty hubs excluded).
- Library entries everywhere are crawlable links that still open the dialog on a plain click.

### Payload and caching
- Publication dependency lists and filter-taxonomy avatars removed from loader data; batched catalogue reads replace three N+1 patterns.
- Anonymous pages: `private, no-cache` + `Vary: Cookie` (back/forward cache eligible). Signed-in pages stay `private, no-store`. The sitemap is public-cacheable and never carries session headers.

## Database migration

`supabase/migrations/20261208120000_public_catalogue_index.sql` adds `public_catalogue_index(p_kinds, p_after, p_limit)`: a keyset-paginated list of published entries (id, kind, slug, parent, title, subject, topic, publication time) built on the existing `wisnip_internal.published()`. It exposes nothing beyond what `public_catalogue` already returns, plus the publication time for `<lastmod>`. No tables, data or policies change. Until it is applied, the app falls back to paged `public_catalogue` reads and omits `<lastmod>`.

No indexes were added: without access to query plans or statistics for the production database, adding them would be speculative.

## Measurements (local production build, Chrome, before → after)

Mobile emulation (390×844, DPR 3), no throttling:

| Page | LCP | CLS | INP (measured click) | Transfer |
|---|---|---|---|---|
| Library + modal | 348 → 380 ms | **0.914 → 0** | 80 → 96 ms | 1,216 → 163 KB |
| Home + Library modal | 1,776* → 292 ms | **0.914 → 0** | 64 → 64 ms | 1,186 → 110 KB |
| Flow | 756 → 700 ms | 0.099 → 0 | 40 → 56 ms | 1,232 → 163 KB |
| Clusters | 596 → 400 ms | 0 → 0 | 96 → 80 ms | 197 → 131 KB |

Desktop (1440×900): Library-modal CLS 0.341 → 0, Home-modal CLS 0.222 → 0, Flow CLS 0.023 → 0, Clusters 0.001 → 0.

Mobile with 4× CPU throttling and 1.6 Mbps / 150 ms network:

| Page | CLS | INP | Long tasks | Transfer |
|---|---|---|---|---|
| Library + modal | 0.638 → 0 | 200 → 224 ms | 1,401 → 773 ms | 1,281 → 296 KB |
| Clusters | 0.153 → 0 | 320 → 200 ms | 578 → 857 ms | 247 → 250 KB |
| Flow | 0 → 0 | 232 → 144 ms | 3,074 → 1,594 ms | 1,644 → 388 KB |

\* baseline TTFB spike (cold Supabase round trip). Single runs; ±50 ms variation between runs is normal.

Interpretation: CLS meets the ≤ 0.02 target on every measured page. Unthrottled INP is ≤ 100 ms; under 4× throttling, opening a dialog is ~130 ms of processing plus presentation (painting the top-layer dialog and backdrop), so Library-modal INP is not yet ≤ 100 ms on slow hardware. Unthrottled LCP is ≤ 1.5 s except Flow on desktop (the player's loading overlay is the LCP element).

## Adaptive quality and audio, verified in the real public player

`/flow/matter-a-world-within-a-drop`, mobile emulation, narration on (headless Chrome, software GL):

| Scenario | Result |
|---|---|
| 6× CPU | Steady ~29–30 fps at `high`, correctly no downgrade; drift within ±6 ms; 1 synchronisation (initial anchor), 0 corrections. |
| 20× CPU (severe overload, 2–3 fps) | `high → medium` (stall) 3.4 s after the first frame, `medium → low` (severe overload) 2.2 s later, persisted. Narration never restarted (1 synchronisation); drift held within −49…+12 ms by 15 smooth clock corrections. |
| Stored `low`, 1× CPU | Started at `low`, recovered to `medium` after the 8 s hysteresis window and stored it. |
| First audible narration | ~110–200 ms after the first rendered frame; first-signal drift 1–10 ms. |

## Tests

- `npm run typecheck`: passes.
- `npm test`: 330 tests (327 pass, 3 skipped). `stage8-media` “encodes validated PCM as compressed Ogg Opus” intermittently exceeds the 5 s default timeout when the whole suite runs in parallel. It passes alone and on the committed state (not related to these changes).
- `npm run build`: passes.
- New regression tests: `audio-cold-start`, `interactions`, `visual-precompile`, `seo-text`, extended `quality-controller` and `audio-runtime`.
- There is no lint script in the project.

## Limitations and manual steps

1. **Real devices were not tested.** The audio diagnosis is reproduced in simulation and the fix verified in desktop Chrome. Confirm on a Galaxy A70 (Chrome and Samsung Internet), an iPhone (Safari) and another budget Android phone: first playback, pause/resume, seeking and rapid Flow scrolling. Watch `playback-sample` in `window.wisnipPlaybackDiagnostics()` for `resynchronizations` (should stay 1 per play) and `clockCorrections`.
2. **GPU behaviour** was measured with software rendering; real low-end GPUs need a manual check of the governor (drawing buffer size, MSAA on `low`).
3. **Database:** no service-role, access token or logs were available. Apply the migration, then run `EXPLAIN (ANALYZE, BUFFERS)` on `public_catalogue` (it scans `wisnip_internal.published()` and, for searches, runs a correlated subquery per row) and `wisnip_discover_flows` before adding indexes.
4. **Vercel:** no project access and no `vercel.json` in the repository; region, function logs, SSR timings and CDN behaviour were not inspected. Locally the server compresses responses (Brotli) and serves hashed assets as `immutable`.
5. **Set `APP_ORIGIN=https://wisnip.in` in production.** Canonical URLs, sitemap and structured data use it, so preview or alternate hosts never become canonical.
6. **Search Console / Bing:** verify `wisnip.in` as a Domain property (DNS TXT), submit `https://wisnip.in/sitemap.xml`, inspect `/`, `/flow/matter-a-world-within-a-drop` and `/library/atom`, then validate structured data with the Rich Results Test and the Schema Markup Validator. Repeat in Bing Webmaster Tools (it can import from Search Console). Of the types used, only BreadcrumbList and DiscussionForumPosting are Google rich-result features; the rest are valid schema for understanding, not rich-result eligibility.
7. **Library descriptions are empty in the catalogue.** Text equivalents come from the productions; filling the Library `description`/`definition` fields would give authors direct control of search snippets.
8. No Journeys are currently published, so Journey slug pages were verified by type checking and shared code paths, not live data.

---

# Round 2: startup performance, navigation shell, database audit

Commits after `b724805` on `refine/production-readiness`. Nothing pushed, merged or deployed.

## Confirmed root causes (from Chrome traces of the production build)

| Report | Root cause | Evidence |
|---|---|---|
| Bottom navbar disappears while Flow loads | The Flow loading skeleton's subject strip is a flex item without `min-width: 0`; it grew to 491 px on a 375 px phone. Wider content enlarges the mobile layout viewport (innerHeight 667 → 872), so the `position: fixed` bar was placed below the visible screen until the real page replaced the skeleton. | Sampled every 150 ms during navigation: `scrollWidth 491`, bar top 808 > viewport 667; overflowing element `header.wp-flow-discovery > div.wp-skeleton > div.wp-skeleton-subject-strip`. |
| LCP 8.2 s at 4x CPU | The LCP element was the visual preview's technical status text (“Initializing Visual Runtime…”/“Waiting for first rendered frame…”), which is painted late, behind the designed skeleton. | Baseline trace: LCP 8,472 ms, element `div.absolute.inset-0` (the status overlay). |
| Slow client-side navigation to Flow | A strict request waterfall: route data → render → player chunk → effect → visual-preview chunk → production → resources → sandbox runtime. Player JS was requested 6.1 s and the visual module 8.5 s after the click (4x CPU). | Click-anchored trace timeline. |
| Main thread saturated while loading | The skeleton shimmer animated `background-position`, repainting every skeleton block every frame; ~45 inline SVG avatars (including the closed topic menu) decoded synchronously. | ~1 s busy per second for 5 s after the click; CPU profile 3 s of native `(program)` time, paint/style dominant. |
| Several productions start at once | The visible Flow and both neighbours (and their explorations on desktop) mounted and initialised simultaneously: up to six runtimes, iframes and WebGL contexts. | Code inspection and request timeline. |
| Shader compilation blocks the sandbox | three.js compiles on first `render()` and blocks on `LINK_STATUS`; for the full-screen ray-marching scenes this was ~1 s of the sandbox thread at 4x CPU (software GL). On Android the sandbox usually shares the page's main thread. | CPU profile: three.js program check `T` 981 ms. |
| Intermittent FFmpeg test failure | The test launches FFmpeg twice; ~0.1 s warm, ~1.1 s cold, > 5 s under full-suite CPU contention on Windows. The encoder's own budget is 45 s per process; the test used the 5 s default. Not a logic failure. | Timed alone three times; two consecutive full-suite runs pass after the change. |

## Changes

- **Navigation shell**: skeleton strip clipped; `main` clips horizontal overflow (`overflow-x: clip`, keeps sticky and focus scrolling). Header and bottom bar stay mounted (they were never unmounted; they were displaced). Verified for Home ↔ Flow, Journeys, Clusters, Library at 4x CPU: bar stays at the same position throughout.
- **Loading cost**: skeletons pulse with composited opacity (no per-frame repaint; reduced motion still disables it). Avatars: `loading="lazy"`, `decoding="async"`, explicit size.
- **Waterfall**: the Flow route starts loading the player, and the player starts loading the visual runtime module, when the modules evaluate, in parallel with data.
- **Startup priority**: the visible Flow initialises alone; neighbours and explorations mount after its first frame (an already prepared neighbour stays mounted, so scrolling remains seamless). Explorations show their skeleton meanwhile.
- **LCP correctness**: public players no longer render the technical status text; their skeleton is the loading state. This removes a late text paint; it does not hide content.
- **Non-blocking shader compilation**: the sandbox governor compiles a renderer's first on-screen frame with `compileAsync` when `KHR_parallel_shader_compile` exists, then draws the latest frame. Output and quality are unchanged; without the extension behaviour is unchanged.
- **Carousel**: scrollbar hidden (`scrollbar-width: none` and WebKit equivalent) while touch, wheel, trackpad and keyboard scrolling keep working; labels never wrap (`Mathematics` stays on one line); avatar size fixed at 44 px.
- **Revision caching**: immutable production/resource revision bodies are `private, max-age=300` (were `private, no-cache`): repeat loads within a session skip the round trip; never shared-cached; authorization is re-checked at least every five minutes. Responses that contain signed URLs stay `no-cache`.

## Database and API audit (static: no live database access)

Live Supabase access, statistics and query plans were still unavailable, and the local Docker daemon was not running, so these findings come from the migrations, RPC definitions and application queries. No indexes were added. Exact SQL for the recommendations is in `docs/sql/recommended-query-optimizations.sql` (not a migration).

| # | Finding | Impact | Status |
|---|---|---|---|
| D1 | `wisnip_internal.published()` is a non-inlinable SQL function (CTEs, `ORDER BY … LIMIT`): each call materialises every current publication. | Every catalogue RPC scans the whole catalogue. Acceptable at today's ~60 entries; grows linearly. | Recommendation (R1, R2) |
| D2 | `wisnip_public_target()` calls `published()` and is evaluated **per row** by the `read_posts` RLS policy and inside `wisnip_discussions`. | Listing Clusters costs O(posts × catalogue): the most severe scaling risk found. | Recommendation R1 (primary-key lookup with identical rules) |
| D3 | Library search runs a correlated `published()` subquery per candidate row to match subject/topic titles. | O(catalogue²) per search. | Recommendation R2 |
| D4 | `wisnip_discussions` filters with `case when p_id … then p.id = p_id …`, hiding the primary-key predicate; `wisnip_discussions_by_id` calls it once per id. | Single-post pages and profile activity may scan posts. | Recommendation R3 |
| D5 | Likes are counted per post with a correlated `count(*)`; trending sorts on it. | Covered by `wisnip_reactions_target_action`; fine at 24 rows per page. | No change |
| D6 | N+1 catalogue reads in Journeys featured, Home watching and Clusters references. | Up to 40 / 8 / 25 RPCs per request. | **Fixed in round 1** (batched `wisnip_catalogue_entries`) |
| D7 | Publication dependency lists and filter avatars in loader payloads. | ~90 KB per Journeys/Clusters document. | **Fixed in round 1** |
| D8 | `publicRequest` validates the viewer with `auth.getUser()`, a network call to Supabase Auth per signed-in document/data request. | One extra round trip per navigation for signed-in users. | Recommendation: switch to `auth.getClaims()` after enabling asymmetric JWT signing keys in the Supabase dashboard (local verification); requires external access. |
| D9 | RLS policies use the `(select auth.uid())` initplan pattern; reactions, history and follows are keyed by their primary keys. | Good. | No change |
| D10 | Production revisions were revalidated on every request (`no-cache`). | One round trip per scene window / replay. | **Fixed**: `private, max-age=300` |

Caching and invalidation: production and resource bodies are cached per immutable revision on the server (bounded LRU) and authorization is re-checked against the current publication on every request; the catalogue index refreshes every 5 minutes and on a slug miss; the sitemap is publicly cacheable for 15 minutes. Publishing a new revision changes the revision id, so no stale body can be served; unpublishing takes effect immediately on the server and within 5 minutes in a browser that already holds the body.

## Measurements (round 2)

Method: production build (`npm start`) of this branch versus the branch at `b724805` (start of round 2), served side by side on one machine, headless Chrome. Scenarios run in alternation between the two builds. Each cell shows the median for each of two rounds of 3 runs (`round 1 / round 2`); single runs varied by up to 2x on this machine, so medians from separate rounds are shown rather than the best run. “First frame” is the first rendered visual frame of the visible Flow, which is also when playback is ready. Network throttling is off unless stated. Software GL (SwiftShader) is used, so GPU timings are not representative of phones.

| Scenario (`/flow` unless noted) | Metric | Before | After |
|---|---|---|---|
| iPhone SE, 4x CPU, cold, hard load | LCP | 2,588 / 2,584 ms | **688 / 736 ms** |
| | First frame | 3,570 / 2,927 ms | **2,596 / 2,343 ms** |
| | TBT | 539 / 479 ms | 519 / 230 ms |
| | Requests | 97 | **57** |
| iPhone SE, 4x CPU, client navigation from Home | First frame (after click) | 8,598 / 6,662 ms | **3,287 / 2,535 ms** |
| | TBT | 1,610 / 1,532 ms | **702 / 467 ms** |
| | Requests | 71–73 | **33** |
| iPhone SE, 4x CPU, warm cache (5 alternating runs) | LCP | 2,208 ms | **436 ms** |
| | First frame | 2,651 ms | **2,053 ms** |
| Mobile, 4x CPU + Fast 4G, cold (5 alternating runs) | LCP | 1,960 ms | 1,692 ms |
| | First frame | 5,402 ms | 5,429 ms (no change) |
| Mobile, no throttling, cold | LCP | 696 / 372 ms | 576 / 388 ms |
| | First frame | 1,994 / 926 ms | 1,346 / 826 ms |
| Desktop, no throttling, cold | LCP | 1,304 / 1,352 ms | **464 / 408 ms** |
| | First frame | 1,514 / 2,095 ms | **982 / 1,079 ms** |
| Home, iPhone SE 4x, cold | LCP | 2,176 / 984 ms | 1,116 / 1,016 ms |
| Library, iPhone SE 4x, cold | LCP | 820 / 1,608 ms | 1,076 / 1,352 ms (within noise) |

CLS was 0 on every run in both builds. Across all Flow runs, narration drift stayed within 1–11 ms with exactly one audio synchronisation per playback (the initial anchor), and sustained frame rate was 28–30 fps once playing. Note on LCP: part of the hard-load LCP improvement comes from removing the late technical status text, which had been the LCP element. The first-frame and blocking-time columns measure the real startup work independently of that.

Other verification:
- Bottom navigation stays visible and in place during client navigation from Home to Flow, Journeys, Clusters and Library, and back, at 4x CPU (sampled every 150 ms; layout viewport stays 375 × 667). Profile and Settings redirect guests to sign-in, so their loading state was not exercised with an account.
- Subject carousel (iPhone SE, tablet, desktop): scrollbar 0 px; scrolls by wheel (full 66 px overflow on SE), touch and keyboard focus; no label wraps; avatars all 44 px.
- Library modal opened and closed 12 times: JS heap after GC settles at 5.5–5.8 MB, no sandbox iframes remain after closing, opening takes ~110 ms after the first time.
- `npm run typecheck`, `npm test` (327 passed, 3 skipped; two consecutive full runs), `npm run build`: pass.

## Remaining limitations (round 2)

- **No real devices.** All numbers are desktop Chrome emulation with software GL. Real GPU shader-compile times, the benefit of non-blocking compilation, and Samsung Internet / Safari behaviour need manual checks on a budget Android phone and an iPhone.
- **Network-bound first frame.** With Fast 4G and 4x CPU the first frame is still ~5.4 s: the production, its audio and the ~1 MB (uncompressed) sandbox runtime must download before a frame can render. Next candidates (not done): start the sandbox iframe while resources prepare instead of after, and split rarely used parts (model loaders) out of the sandbox runtime.
- **Database recommendations are unverified.** R1–R3 need EXPLAIN ANALYZE on a production copy (steps in `docs/sql/recommended-query-optimizations.sql`).
- **No Vercel or Supabase dashboard access.** Not inspected: region, function logs, CDN behaviour. Not changed: JWT signing keys (needed for D8).

## Actions requiring external access

1. Supabase: apply `supabase/migrations/20261208120000_public_catalogue_index.sql`. On a production copy, run the EXPLAIN and result-comparison queries in `docs/sql/recommended-query-optimizations.sql`, then promote R1–R3 to migrations if results are identical and plans improve. Enable `pg_stat_statements` if it is not enabled, to find the next hot queries.
2. Supabase Auth: enable asymmetric JWT signing keys, then switch `publicRequest` to `auth.getClaims()` (D8).
3. Hosting: set `APP_ORIGIN=https://wisnip.in`. Confirm that the function region is close to the Supabase region. Confirm that the CDN honours `Vary: Cookie` and never caches `private` responses; HTML is already `private`, and only `/sitemap.xml`, `/robots.txt` and hashed `/assets/*` are publicly cacheable.
4. Search Console and Bing: as described in round 1.
