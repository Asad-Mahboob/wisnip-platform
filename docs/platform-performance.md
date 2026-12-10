# Wisnip platform performance

The comparison starts at `0781cc6` on `feature/collaborative-ai-performance`. The changes target live playback work shared by the public player and Unified Studio. The Intel UHD results for Matter show how the revised runtime behaves on one published production. The cold and prepared targets still require repeatable results across representative catalogue content.

## Scheduling and rendering

| Area | Finding | Change |
| --- | --- | --- |
| Raw WebGL | Every Studio scene entered the shader queue at startup. A queue entry retained demand from abandoned scenes and previews. | Queue the opening scene first. Studio adds one upcoming scene during playback. Journey playback uses its bounded scene window. Seeks promote the current scene and release obsolete requests. Exact shader source pairs share queued work across consumers. |
| Shader timings | The old compile timer started after selection from the queue and after context acquisition. Its wall-clock duration covered API calls, driver work and waits between completion polls. | Record queue wait, synchronous API submission and elapsed time until observed completion. Recent completion samples belong to the requesting runtime. Page queue and cache counts describe the shared warmer. |
| Three.js | The passive React acknowledgement could run before the governed renderer's asynchronous first draw. | Delay acknowledgement while a governed on-screen first draw is pending. Disposal and context loss release the wait. The sandbox still owns the scene, its renderer and its resources. |
| Frame construction | The host compiled and built a tree, then copied the nodes and contexts to attach quality and filter decoration. | Apply the current quality while building the request. Skip a subtree before compilation when the existing quality profile omits it. |
| Journeys | The look-ahead allocated collections and repeatedly summed scene durations during clock updates. Shader readiness could change between clock updates. | Advance from the current scene's end frame using each next duration, enforce the byte budget over retained scene data, and refresh the current snapshot when preparation finishes. |
| Flow | Active-card selection sorted candidates. Card rendering repeatedly searched taxonomy arrays. | Select the highest intersection ratio in one pass and memoize taxonomy lookups. The existing bounded live-player window and feed pagination continue to control mounted player count. |
| Adaptive quality | Low cadence is ambiguous when CPU and GPU timing are sparse. | Use host tick rate and cheap frame commits to hold reductions on clearly host-limited samples, with GPU evidence required for graphics-class previews. Manual modes continue through the same governor. |
| Create mode | Visual proposals could pass functional validation before anyone checked live rendering cost. | Add authoring guidance and an on-demand source review in the Performance Inspector. It points to shader variants, uploads, readbacks, GPU object lifetimes and extra passes. Stage a draft, review the source hints, then play its opening and scene boundaries to validate on the target device. |

Public startup diagnostics mark production availability and runtime creation in addition to the existing initialization, resource-ready, live-acknowledgement and audio events.

The first-frame and first-advancing-frame fields are host-observed acknowledgements measured from preview setup. The advancing marker records a changed frame while the clock is playing. Presentation delay is a requestAnimationFrame proxy. Browser APIs expose completion status for the raw shader queue, so time inside the driver and delay between completion and the next poll remain indistinguishable. The historical 142 s value could describe observed elapsed completion time under the previous implementation. Its cause and magnitude require the original trace or a reproduction.

## Platform audit

- The route build already splits playback, Studio's AI panel and the TypeScript transpiler. Flow starts the player import during route module evaluation and can consume an opening-production promise from the route payload. The next bundle investigation is the roughly 1 MiB minified sandbox bundle, which includes Three.js for every visual technology. The lazy TypeScript transpiler is roughly 3.58 MB minified and can still cost first-use latency for authored source that needs client compilation.
- Public playback already coalesces duplicate in-flight GETs, aborts unused requests and validates access before serving cached revisions. Browser HTTP cache and page request coalescing cover different lifetimes. The production-body server cache is capped at 16 MiB and 64 revisions. Resource signing and decode latency depend on the media used by each production.
- The existing public snapshot publisher restricts most React playback updates to about 10 Hz, with immediate updates for scene and cue changes. Transport registration sends compiled modules once per sandbox and replaces pending frames when the sandbox falls behind. Inactive prepared previews can still perform a first draw. The feed retains card DOM as pagination grows.
- The page shares a public AudioContext and bounded decoded audio caches. The fixture exercises an actual encoded narration clip. Cache limits bound cached entries, and resource lifetimes still require a soak test with actual productions and multiple contexts.
- Studio's baseline uses a memoized preview and the timeline clock subscription improvement from `a7f3b9d`. Studio startup still includes route data, authoring assets and sandbox initialisation. Inspector sampling runs at 2 Hz while open or recording. The panel has a bounded share of the preview column so a long source review can scroll while the live visual keeps its space. Scene-source review runs on demand and has heuristic coverage of inline code.

## Browser measurements

Three paired runs used Chrome 158 in a 1300 × 860 public viewport and 1366 × 840 Studio viewport. Each pair started a new browser. Warm Flow reloaded the same page in the same context. The production route and sandbox were real. The catalogue, revision and audio responses came from local fixtures. Flow contained animated SVG, narration, subtitles and an accompanying exploration. Studio loaded a 90-scene draft with a lightweight DOM visual and 15 revision summaries. Network event collection and audio output timing used the existing Playwright fixture harness.

| Metric | Before median / worst | After median / worst |
| --- | ---: | ---: |
| Flow navigation to cold first live acknowledgment | 1,129 / 3,145 ms | 1,526 / 1,860 ms |
| Flow navigation to warm first live acknowledgment | 919 / 1,417 ms | 777 / 1,340 ms |
| Flow initialization to cold first live acknowledgment | 603 / 1,120 ms | 790 / 982 ms |
| Flow initialization to warm first live acknowledgment | 568 / 916 ms | 533 / 838 ms |
| Flow initialization to cold audio output signal | 716 / 1,248 ms | 900 / 1,104 ms |
| Flow initialization to warm audio output signal | 679 / 1,038 ms | 640 / 951 ms |
| Flow cold host animation interval p95 | 19.9 / 33.5 ms | 33.4 / 50.0 ms |
| Flow warm host animation interval p95 | 17.0 / 33.2 ms | 17.0 / 17.1 ms |
| Flow cold playback acknowledgement rate | 28.5 / 26.0 FPS | 28.1 / 27.4 FPS |
| Flow warm playback acknowledgement rate | 29.9 / 29.1 FPS | 30.1 / 29.9 FPS |
| Admin listing navigation to visible draft heading | 562 / 822 ms | 730 / 883 ms |
| Studio link activation to first live acknowledgment | 1,082 / 1,860 ms | 1,510 / 1,755 ms |

Warm Flow median first live acknowledgement improved by 142 ms. Cold Flow and Studio first-frame medians were 397 ms and 428 ms slower, respectively. The range between trials and the movement in the unchanged listing path limit attribution. The cold host interval p95 also rose. These runs provide no evidence of a general cold-start or interface speedup. The paired runs preceded final scene-window and reentrant seek fixes and two additional startup event marks.

One read-only live check of the default public Flow measured 1,443 ms from initialization to live acknowledgement on direct load and 614 ms on a soft return. First audio output signals were 1,553 ms and 729 ms from initialization. Cold LCP was 1,536 ms. The audio transfer measured 410 ms to headers on direct load and 2 ms on the soft return. These are single-run observations with live catalogue and storage traffic.

### Published Matter Flow on Intel UHD

Chrome reported ANGLE on Intel UHD Graphics using Direct3D 11. The secure browser ran anonymously against each local production build with the real catalogue. One fresh-context pass and one reload of the search result per build gave these values.

| Metric | Before cold / warm | After cold / warm |
| --- | ---: | ---: |
| Navigation to first live acknowledgement | 1,580 / 659 ms | 2,043 / 776 ms |
| Player initialization to first live acknowledgement | 677 / 386 ms | 1,271 / 464 ms |
| Navigation to first audio output signal | 1,701 / 767 ms | 2,152 / 883 ms |
| Early playback acknowledgement rate | 27.5 / 28.6 FPS | 28.4 / 28.8 FPS |
| Early p95 frame round trip | 18.2 / 7.1 ms | 8.8 / 16.9 ms |

The updated cold run spent 1,035 ms between resource readiness and first acknowledgement. The baseline spent 374 ms. The updated acknowledgement includes the governed first draw, so the older timestamp can precede the actual draw when the renderer uses asynchronous compilation. The browser exposed no direct time spent in GPU compilation for this interval. The first updated playback samples used about 8.42 MiB of decoded audio and recorded a single initial synchronization. Absolute drift at those samples was under 9 ms.

One pass through the primary navigation reached all five sections. Home returned HTTP 200 in both builds. Click to destination heading was 399 → 519 ms for Flow, 158 → 237 ms for Journeys, 209 → 171 ms for Clusters and 144 → 148 ms for Library. Each result includes the live loader and normal browser navigation work.

Direct visits to Matter's canonical page measured 1,655 → 2,350 ms cold and 740 → 848 ms on reload. Across the two live entry paths, the updated cold runs exceeded the 2 s target by 43–350 ms. The updated build spent 982–1,035 ms between resource readiness and the first live acknowledgement. Death of a Star had no result in the anonymous Flow search, and the attempted direct slug returned HTTP 404 on both builds. A published entry link or a Studio session with access to that draft is required to repeat its 21.7 s result.

Both warm canonical runs played the full 114.13 s and collected 55 rolling playback samples. Each row groups readings taken during that scene. The FPS column is the median acknowledgement rate. The round-trip column is the highest reported rolling p95, which includes transport and scheduling.

| Scene | FPS before → after | Round trip before → after |
| --- | ---: | ---: |
| The visible world | 29.94 → 29.88 | 35.1 → 8.0 ms |
| Inside a drop | 29.87 → 29.75 | 5.9 → 7.8 ms |
| Three states | 29.94 → 30.00 | 6.9 → 8.2 ms |
| Chemical identity | 30.00 → 30.00 | 4.6 → 5.3 ms |
| A changing mixture | 30.00 → 30.00 | 7.4 → 5.5 ms |
| The hidden world | 30.00 → 30.00 | 6.0 → 6.8 ms |

Peak sampled absolute audio drift was 6.6 → 6.0 ms. Both runs recorded one synchronization and peaked at 47.8 MiB of decoded audio cache. Atom in the public Library rendered a first live frame at 661 → 881 ms on one direct visit per build.

### Renderer and seek smoke checks

| Smoke fixture | First live frame | Verified |
| --- | ---: | --- |
| Studio Canvas 2D | 1,766 ms | Canvas contained drawn pixels. Playback, fullscreen and seek completed. |
| Studio raw WebGL | 1,696 ms | Canvas contained drawn pixels. Playback, fullscreen and seek completed. |
| Studio Three.js | 2,191 ms | Canvas contained drawn pixels. Playback, fullscreen and seek completed. |
| Journey at 1300 × 860 | 685 ms | Playback resumed after three boundary seeks. Five scene reads returned HTTP 200 in 11–14 ms. |
| Journey at 390 × 844 | 546 ms | Playback resumed after three boundary seeks. Five scene reads returned HTTP 200 in 7–11 ms. |

Studio smoke times start at the Studio link, and Journey smoke times start at player initialization. The Journey used a 90-scene timeline and tested positions near 30 seconds, 25 minutes and 44.5 minutes. These checks cover drawn pixels, pause stability, seek recovery and elapsed rendering. Artistic equivalence and frame-by-frame transition continuity are still unverified. The paired Flow fixture retained 384,624 bytes of decoded audio for one clip, with one cache miss and one audio transfer on each first Flow sample. This is a resource observation from a short sample.

## Verification

- TypeScript typecheck and production build.
- 38 targeted Vitest tests across scene windows, shader preparation, performance monitoring, performance recording, visual resources and public playback loading.
- Browser checks of public narration and SVG playback, Studio playback and same-iframe fullscreen, rendered Studio Canvas and WebGL pixels, and desktop- and mobile-sized Journey seeks.
- The final Studio browser check verified live frame timing, source guidance, and visible raw WebGL playback with the Performance Inspector expanded.

## Remaining acceptance work

The host can drop queued shader demand, while WebGL supplies no preemption API for a link already submitted to the driver. Raw shaders assembled at run time remain synchronous when authored code queries link status immediately. Safe earlier preparation requires an authored declaration of exact inputs or a sandbox-owned asynchronous lifecycle. Three.js material preparation currently belongs to the renderer that will draw it. Compilation status and React acknowledgement have different meanings for arbitrary user effects, and only their instrumented paths can support startup claims.

An incoming shader can still miss its scene boundary. The existing recovery holds or pauses playback while the incoming scene prepares. A guaranteed visual handover for arbitrary authored effects would require an incoming surface with an explicit ready signal from the sandbox and an atomic compositor switch. The cost of keeping both rendering surfaces live needs GPU and memory testing. Compositor cadence, exact GPU memory, driver-only compile time and individual upload timings remain unavailable from the measurements in this pass.

The code changes leave authored assets and production documents intact. Artistic equivalence on existing catalogue content, zero transition flashes, mobile thermal behaviour, steady-state GPU time, extended browse memory growth and the prepared Flow target require representative hardware traces and frame comparisons.

## Changed files

- Public playback and feed `app/public/player.tsx`, `app/public/scene-window.ts` and `app/routes/public/flow.tsx`.
- Visual runtime `app/runtime/visual/frame-builder.ts`, `app/runtime/visual/sandbox-entry.tsx`, `app/runtime/visual/shader-warmup.ts`, `app/runtime/visual/visual-preview.tsx` and the rebuilt `public/runtime/visual-runtime.js`.
- Studio and Create mode `app/studio/live-preview.tsx`, `app/components/admin/performance-inspector.tsx` and `app/ai/graphs/assistant.server.ts`.
- Performance data and source review `app/runtime/performance/performance-monitor.ts` and `app/runtime/performance/visual-source-review.ts`.
- Regression tests `tests/scene-window.test.ts` and `tests/shader-warmup.test.ts`.
