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

## Scene-entry follow-up

### Equivalent startup measurements

Three sequential trials per build used the same local SVG Flow and DOM Studio fixtures, with a fresh Chrome profile per trial and a same-context reload for warm Flow. Both fixtures use the same first-acknowledgement path in all builds because they do not use asynchronous Three.js draws. The follow-up column is the candidate with concurrent sandbox and compiler startup. The previous headline regressions of 35.2% and 39.6% did not reproduce. The same workloads showed median regressions of 7.5% and 2.9% at `5d386d4`, respectively, with overlapping trial ranges. The change in Three.js measurement semantics cannot explain these particular fixture timings.

| Metric | 0781cc6 median / worst | 5d386d4 median / worst | Follow-up median / worst |
| --- | ---: | ---: | ---: |
| Flow cold first acknowledgement | 922 / 1,384 ms | 991 / 1,065 ms | 890 / 900 ms |
| Flow warm first acknowledgement | 650 / 724 ms | 685 / 793 ms | 475 / 715 ms |
| Studio first acknowledgement | 1,526 / 1,743 ms | 1,571 / 2,067 ms | 1,399 / 1,543 ms |

In these trials, the follow-up candidate's medians were 10%, 31% and 11% lower than `5d386d4`, respectively. These are lightweight fixture results. They do not establish a general improvement for heavy scenes or explain the difference between past live Matter timestamps.

The local Studio harness uses read-only exports of the archived original and the active Specialised Shaders draft. Both contain five scenes spanning 138.5 seconds at 30 FPS. The harness leaves visual source, subtitles and the authored 640 × 800 drawing buffers intact. It omits audio and external resource references from the local fixture to isolate rendering. Neither database document was changed.

An initial run of the archived original on `5d386d4` acknowledged its first frame 17.9 seconds after Studio activation. It sampled median GPU times of 49.9, 58.0 and 58.0 ms in the first three scenes. The first three scenes therefore exceed a 33.3 ms budget even outside their entrances. Playback stopped at the fourth scene boundary after its first frame was acknowledged. In a second baseline run with the Specialised Shaders draft at fixed high, the opening median was 14.3 ms, but the first scene boundary produced a 45.4 s acknowledgement gap and stopped at frame 600. The remaining scenes were never reached in those baseline runs.

Studio paused the master clock when it encountered an unfinished shader, then updated readiness without restoring the user's playback intent. The preview now restores readiness after the incoming frame acknowledges, and Studio resumes if the user still intends playback. The Inspector tracks counts in the first 500 ms, 1 s, 2 s and 5 s of each observed playback entry separately from its rolling FPS. It timestamps the host's scene observation and counts matching acknowledgements that arrive while playing. Those counts include time lost to a preparation pause and are distinct from compositor presentation. Inspector history is bounded to 64 entries.

Studio starts the sandbox while the optional TypeScript transpiler loads and hands visual resources to the preview as soon as they resolve so required audio preparation can continue concurrently. The GPU diagnostics sample every fourth commit and avoid querying disjoint status until a result is available. Three.js avoids reapplying a governed pixel ratio already in effect. Raw shader lookups reuse the exact source key across frames. These changes retain the authored drawing buffer size, shader inputs and render order.

The final scheduling change submits speculative Studio shader work after the current scene's first acknowledgement during playback. That avoids launching the next compilation before the current scene's context creation and initial mount. A compile already submitted to the driver can still compete with ongoing draws. The fixed-quality runs below measured the earlier candidate with playback recovery and reduced timing-query frequency, before this ordering change and the final resource and cache changes.

Each Death of a Star scene creates one WebGL context and draws a full-screen triangle with a different fragment shader. The sources allocate neither textures nor render targets. A texture cache, render-target pool or geometry batching therefore cannot remove the cost measured in this production. WebGL program handles are context-local. Reusing them across authored canvases would require an explicit shared-context API and careful ownership of mutable state. Three.js already manages its program cache inside each renderer. A benchmark of opt-in resource reuse needs a workload that uses the same resources repeatedly.

### Specialised draft at fixed high

One updated-build run reduced Studio activation to first draw from 3,174 to 2,884 ms. Each run launched Chrome with a fresh profile. The updated run advanced through scenes 2 and 3 before the 190 s watchdog at frame 1993. The harness counted acknowledgements in wall-clock windows from the preceding scene's last acknowledgement, using the Studio playhead to assign scenes. The opening windows include time spent setting the fixed preset. These are indicative entry measurements, with frame attribution limited by the Studio playhead update cadence.

| Scene | Before entry at 0.5 / 1 / 2 / 5 s | After entry at 0.5 / 1 / 2 / 5 s | After boundary gap | After median GPU time |
| --- | ---: | ---: | ---: | ---: |
| A living star | 0 / 14 / 22 / 26.8 FPS | 8 / 19 / 24.5 / 27.8 FPS | Opening | 14.3 ms |
| The hidden furnace | 0 / 0 / 0 / 0 FPS | 0 / 0 / 0 / 0 FPS | 27.1 s | 57.6 ms |
| The point of no return | Unreached | 0 / 0 / 0 / 0 FPS | 44.5 s | 81.6 ms |
| The collapse and explosion | Unreached | Unreached | — | — |
| A new beginning | Unreached | Unreached | — | — |

GPU timer sampling frequency changed, so isolated maxima are especially sensitive to which commits were sampled. The harness timed 5.3–6.3 ms for scene WebGL context creation once the raw shader warmer let each scene mount. Authored synchronous status calls each took at most 8 ms at those mounts. This rules out measured canvas creation and shader status waits inside the mounted component as an explanation for the tens-of-seconds gaps. The runtime holds the previous frame before mounting while it waits for the speculative shader task. Waiting can include driver compilation, scheduling and GPU/process contention. The browser exposes completion status and elapsed wall time, so those contributions remain unresolved. No comparable sustained baseline exists for scenes 2–5 in this run.

### Archived original at fixed high

The updated build reached the final frame, 4154, across all five scenes. Studio activation to the opening draw took 16.09 s in this run. The first row uses the Play click as its window origin. Remaining rows use the last acknowledgement before the boundary.

| Scene | Entry at 0.5 / 1 / 2 / 5 s | Boundary gap | GPU p50 / p95 | Acknowledgement interval p95 |
| --- | ---: | ---: | ---: | ---: |
| A living star | 20 / 18 / 15.5 / 13.4 FPS | 4 ms from Play | 69.5 / 89.7 ms | 92.5 ms |
| The hidden furnace | 12 / 14 / 15.5 / 15.2 FPS | 325 ms | 61.3 / 85.2 ms | 93.6 ms |
| The point of no return | 0 / 10 / 12 / 13.4 FPS | 627 ms | 68.9 / 99.8 ms | 98.5 ms |
| The collapse and explosion | 0 / 0 / 0 / 0 FPS | 16.08 s | 76.4 / 107.3 ms | 105.1 ms |
| A new beginning | 0 / 0 / 0 / 0 FPS | 28.11 s | 87.8 / 128.5 ms | 129.5 ms |

The first three contexts took 5, 110 and 374 ms to create and the total timed authored status waits at their mounts were about 8, 131 and 51 ms. That work accounts for much of the sub-second entry gaps at scenes 2 and 3. At the two expensive late boundaries, context creation took about 6 and 10 ms and total timed status waits about 10 and 34 ms. Most of those gaps occurred before the component mounted. The last two shaders also have the highest sustained GPU time. The fixed-high original exceeds budget throughout the production. Completion demonstrates playback recovery. It provides no evidence of improved GPU capacity, zero-flash transitions or restored 30 FPS.

## Engine stabilisation: transitions, shader preparation and scene entry

### Root causes (measured on Intel UHD, Chrome/ANGLE Direct3D 11)

A standalone benchmark compiled each Death of a Star fragment shader in a fresh browser profile with `KHR_parallel_shader_compile`:

| Shader | Archived original | Specialised draft |
| --- | ---: | ---: |
| Scene 1 | 12,630 ms | 1,567 ms |
| Scene 2 | 19 ms (same program as scene 1) | 38,353 ms |
| Scene 3 | 6 ms (same program) | 49,095 ms |
| Scene 4 | 21,768 ms | 85,052 ms |
| Scene 5 | 39,452 ms | 4,050 ms |

After the host page had compiled them, a separate context in an opaque-origin sandboxed iframe linked all five with synchronous status queries in 5–8 ms each. The tens-of-seconds waits are therefore real driver compilation (the HLSL compiler inlines the noise functions and unrolls constant loops), not polling, duplicate work or readiness detection. Warming in the host page does let the sandbox reuse the compiled program, so one compile per program per browser session is enough.

Concurrency: five programs submitted together took 65.6 s of wall time and stretched the opening program from 12.6 s to 41.7 s. Two late programs together took 45.6 s, against 61.3 s one after the other.

The boundary stalls came from scheduling. Studio started compiling only the *next* scene, and only after the current scene's first acknowledgement during playback. The archived original's 39.5 s fifth-scene shader therefore began about 26 s before it was needed. The fourth scene's program was still compiling when the fourth boundary arrived, and in the baseline run below playback stopped there.

Two structural sandbox defects could expose the host surface or remount content:

- The visual tree was keyed by a signature of *all* visual ids. Any layer appearing or ending within a scene remounted every visual in it, recreating canvases, WebGL contexts and shaders mid-scene.
- At a scene change, the outgoing scene's DOM was removed in the same commit that inserted the incoming scene, before the incoming scene had drawn. Three.js scenes compile asynchronously on their first draw, and `requestAnimationFrame`-driven scenes draw on the next frame. In both cases the browser could paint the transparent sandbox over the host background: black in Studio, the theme surface (white in light themes) in public playback.

### Changes

| Area | Change |
| --- | --- |
| Atomic handover (`sandbox-entry.tsx`) | Each scene renders in its own layer keyed by scene id. A new scene mounts behind the outgoing one, which stays visible and frozen at its last frame. The layers swap in a single synchronous commit once the incoming scene has run its effects and finished its pending three.js first draws, every WebGL canvas in it has drawn (bounded at 1.5 s for canvases that never draw), and one animation frame has passed. The incoming layer stays composited behind a 1 px clip so WebGL presents normally. The outgoing scene's modules stay loaded until the swap. The sandbox reports `wisnip:scene-presented` with the wait. Fit-width documents keep a single in-flow tree. |
| In-scene layers | The error boundary resets when the visual structure changes instead of remounting the scene, so layers mount and unmount individually. |
| Shader scheduling (`shader-warmup.ts`) | Requests made in one task are prioritised together. Foreground work (the visible or about-to-be-visible scene) runs alone. Upcoming-scene work runs two programs at a time (on devices with at least 4 cores) and never starts while foreground work is in flight or queued. Foreground completion is polled every 16 ms and background every 100 ms. Exact-source deduplication and cancellation of queued work are unchanged. |
| Studio and Flow look-ahead (`visual-preview.tsx`) | Once the visible scene has drawn, the next scenes within 4 scenes or 180 s are queued nearest-first. Preparation also continues while paused and is released on seek, suspension or unmount. The opening scene's compile now starts at preview setup and overlaps sandbox start-up and asset preparation. Journey playback keeps its fetch-and-prepare scene window and gains the same concurrency policy. |
| Adaptive quality (`quality-controller.ts`) | A 2 s scene-entry grace period: mounting, first compilation and first draws cannot trigger reductions. Stall-triggered reductions no longer count as a failed level, so recovery after a transient stall needs the normal 8 s of healthy playback instead of doubling for the rest of the session. |
| Diagnostics | Scene-entry windows count only frames visible on screen and record time to presentation and the handover wait. |
| AI authoring | The GLSL and performance skills and the Create-mode guidance explain the measured Direct3D compile behaviour, reuse of noise results, WebGL2 uniform-bounded loops, static/dynamic separation and the runtime's handover semantics. Scene-source review flags fragment shaders with 12 or more calls to looping functions. |

### Death of a Star in Studio (fixed high, Intel UHD)

The continuity harness (`node_modules/.cache/wisnip-death-continuity.mjs`) adds composited-frame capture (CDP screencast, PNG) from 1.5 s before to 2.5 s after every boundary. Each frame's preview area is analysed for exact `#000` (the Studio host surface) and `#fff` pixels; a frame counts as a flash when more than 30% of the preview is either. The authored space background is about rgb(2, 2, 5), so the test separates authored darkness from an exposed host surface. Same fixture, viewport, Chrome build and fresh profile for each run; one run each.

| Run | Reached | Boundary stalls | Handover waits | Flash frames (black / white) | Studio activation to first frame |
| --- | --- | --- | --- | --- | ---: |
| Archived original, `5d386d4`, fixed high | Frame 1996 of 4155; stopped at the fourth boundary until the 330 s watchdog | 15.2 s, then stopped | — | 0 / 0 over 179 captured frames (3 boundaries) | 15,486 ms |
| Archived original, this change, fixed high | End (4154) | None; entry gaps 173–401 ms | 41, 167, 159, 131 ms | 0 / 0 over 268 frames (4 boundaries) | 16,772 ms |
| Archived original, this change, adaptive | End | None; entry gaps 289–620 ms | 232, 156, 106, 219 ms | 0 / 0 over 229 frames | 14,204 ms |
| Specialised draft, this change, fixed high | End | 41.9 s (scene 2) and 62.5 s (scene 4) | 32, 82, 20, 41 ms | 0 / 0 over 520 frames | 3,133 ms |

Entry gaps count from the last acknowledgement before the boundary to the first visible acknowledgement of the incoming scene. They include the incoming scene's context creation, its first draw of a full-screen program and the one-frame handover.

Per-scene playback at fixed high, this change:

| Scene | Original entry 0.5 / 1 / 2 / 5 s (FPS) | Original GPU p50 / p95 | Specialised entry 0.5 / 1 / 2 / 5 s | Specialised GPU p50 / p95 |
| --- | ---: | ---: | ---: | ---: |
| A living star | 18 / 19 / 20 / 20.2 | 47.1 / 55.0 ms | 30 / 30 / 30 / 30 | 14.3 / 17.2 ms |
| The hidden furnace | 10 / 13 / 15 / 16.6 | 61.2 / 78.7 ms | 0 (41.9 s compile wait) | 48.0 / 50.8 ms |
| The point of no return | 4 / 8 / 11.5 / 13 | 64.8 / 75.4 ms | 4 / 6 / 6.5 / 9.2 | 49.9 / 110.5 ms |
| The collapse and explosion | 8 / 10 / 10 / 11.4 | 81.3 / 100.0 ms | 0 (62.5 s compile wait) | 17.9 / 47.7 ms |
| A new beginning | 4 / 7 / 6.5 / 7.8 | 90.9 / 106.3 ms | 20 / 26 / 28 / 28.8 | 17.9 / 23.1 ms |

Interpretation:

- **Playback reliability.** Both versions now play to the end. The archived original has no boundary stall: its fourth- and fifth-scene programs finish compiling, two at a time, while the first three scenes play. Before this change it stopped at the fourth boundary.
- **Visual continuity.** No captured frame exposed the host surface at any boundary, in either version, at fixed or adaptive quality. The pre-change run also showed none at its three boundaries: in this Studio fixture, raw WebGL scenes draw synchronously in their mount effect, so the old swap rarely left a painted gap. The structural exposure remains for asynchronously drawn three.js scenes, `requestAnimationFrame`-driven scenes and light public themes; the handover now prevents it by construction, but this production does not exercise those paths.
- **Remaining stalls are authored compile cost.** The specialised draft's scene 2 and scene 4 programs need 38 s and 85 s of driver compilation, while the scenes before them last 20 s and 22 s (plus preceding preparation time). Measured from the start of playback, no scheduler can have them ready. During the wait, the outgoing frame stays on screen and the Studio clock pauses with the picture, then resumes; no flashes or stops occurred. Fix: rewrite those two shaders as the GLSL skill describes (its scene 1 and 5 shaders compile in 1.6 s and 4 s).
- **Frame rate is authored GPU cost.** The archived original's scenes cost 47–91 ms of GPU time per frame at its authored 640 × 800 buffer, above the 33.3 ms budget at any quality. Adaptive quality cannot reduce raw-WebGL drawing buffers the scene sizes itself: the governor scales three.js renderers only. The specialised draft's scenes 1 and 5 hold about 30 FPS.
- **First frame** is dominated by the opening program's compile (12.6 s for the original, 1.6 s for the specialised draft) in a fresh profile. Starting that compile at preview setup overlaps about 1 s of sandbox start-up, but run-to-run compile variance exceeded that saving (15.5 s versus 16.8 s and 14.2 s). Chrome's on-disk shader cache makes repeat visits much faster in real profiles. The harness uses fresh profiles, so these are worst-case cold numbers.

Regression checks after the change:

- Studio Canvas, raw WebGL and three.js smoke fixtures drew non-blank pixels, then played, entered fullscreen and seeked without errors. First frames were 1,055–1,216 ms, against 1,696–2,191 ms in the earlier smoke table. The raw WebGL and three.js pixel hashes match earlier recorded runs byte for byte.
- The 90-scene Journey fixture resumed after boundary seeks at 30 seconds, 25 minutes and 44.5 minutes, with a first frame at 604 ms.
- 77 targeted Vitest tests passed, along with typecheck and the production build.

### Still open

- The specialised draft's scene 2 and 4 shaders need authored compile-cost reductions; the engine cannot prepare 38–85 s of driver work inside a 20 s scene.
- Raw WebGL scenes size their own drawing buffers, so adaptive quality cannot reduce their GPU cost. A sandbox-level canvas-size governor would change authored resolution semantics, so it needs a design decision and visual review.
- Public Flow feed scrolling, long-session memory and mobile thermal behaviour were not re-measured in this pass. The live-catalogue playback check returned no Flows from the local environment.
- The flash test is calibrated to the Studio host surface and this production's palette. A light-theme public fixture with a three.js scene would exercise the remaining asynchronous path directly.

## Public playback and final platform stabilisation

All measurements in this section are from one machine: i7-10510U (4 cores, 8 threads), Intel UHD 620 (`0x9B41`) through Chrome 158 with ANGLE on Direct3D 11, and the production server build. Every run used a fresh browser profile unless it is labelled warm. "Before" is the `d4b0b3a` build, served from a copy of that build. "After" is this change. Results are from viewport emulation on a desktop machine. No real phone was measured and no thermal behaviour is claimed.

### Benchmark method

The live catalogue was unavailable, so `scripts/bench/public-fixture.mjs` stands in for the Supabase RPC and storage endpoints with an in-memory catalogue. It runs the real production server (`@react-router/serve` with `build/`) against that catalogue. Every page and player path is the real one:

- `/flow?entry=…` and `/journeys/<id>#watch` routes;
- the server-side discovery loader with pagination;
- precompilation in `production.server.ts`;
- signed resources and narration audio (generated locally with ffmpeg);
- the Flow feed, the player and the sandbox.

No credentials or production data are involved. Productions come from local exports or the synthetic sources in the same folder.

| Script | Measures |
| --- | --- |
| `public-playback.mjs --production <file>` or `--synthetic mixed` | One production through the Flow or Journey route. Records:<br>• navigation to first rendered and first advancing frame;<br>• per-scene acknowledged FPS, entry windows at 0.5/1/2/5 s, and GPU time;<br>• sandbox handover waits;<br>• CDP-screencast frames from 1.5 s before to 2.5 s after each boundary, checked for an exposed host surface, pure black and pure white;<br>• host animation-frame intervals, long tasks and audio drift. |
| `public-startup.mjs` | For SVG, Canvas 2D, raw WebGL and three.js Flows, three trials each:<br>• cold start (new context);<br>• warm start (reload);<br>• prepared activation (scroll to the already-mounted next Flow). |
| `public-feed.mjs [--mobile]` | Soak test over 16 mixed-technology Flows. Each round scrolls card by card, then makes ten rapid direction changes. Records:<br>• host frame intervals while scrolling;<br>• time to advance for each newly active card;<br>• heap, DOM nodes and mounted sandboxes after a forced GC. |
| `public-dormancy.mjs` | Self-driven `requestAnimationFrame` canvases, several on screen at once. Checks from inside each sandbox whether inactive cards keep drawing. |
| `public-mixed-sources.mjs`, `public-startup-sources.mjs` | Synthetic productions:<br>• SVG;<br>• three.js with physical and standard materials (asynchronous first draw);<br>• raw WebGL and Canvas 2D that opt into engine-managed resolution;<br>• a self-driven canvas;<br>• a composite scene whose three.js layer appears at 2 s and whose Canvas layer disappears at 4 s. |

### Root causes found on public routes

1. **A prepared Flow did not start when scrolled into view.** This was the dominant feed defect, and it is present in `d4b0b3a`.
   - On activation, the player enables audio output. The audio runtime sees the upcoming narration window, enters buffering and pauses the clock. The player's `play()` request arrives during that buffering, so the runtime does not start the clock.
   - The clip was already decoded, so buffering ended in the same task. React batched the player's `buffering` state from true back to false into no change, so the effect that requests playback never ran again.
   - The card stayed paused at 0:00 with its first frame showing. This happened for 12 of 12 prepared activations (all four technologies, three trials) on the before build. The play rejection path was also silent (`.catch(() => {})`).
2. **Inactive cards kept rendering self-driven content.** A suspended preview stops submitting frames, but authored `requestAnimationFrame` loops (three.js animation loops, particle sketches) ran on inside the sandbox. On the before build, every visible inactive card in `public-dormancy.mjs` kept drawing.
3. **Heavy shaders starved the page.** An acknowledgement means the sandbox committed a frame, not that the GPU finished it. For the archived Death of a Star, 47–91 ms of GPU work per frame against a 33 ms budget, the host kept submitting at the clock rate. The GPU queue stayed full, and the page's own compositor and main thread waited behind it. Host animation-frame p95 was 116.6 ms and p99 199.9 ms during public playback.
4. **Death of a Star's public first frame is its opening shader compile.** Production, runtime, audio and resources were ready about 0.6 s after navigation. The remaining 16–21 s is the Direct3D compile of the opening program, the same cost Studio sees. Public routes add nothing measurable on top.
5. **Bundle cost is moderate and not the bottleneck.**
   - The sandbox runtime is 1,045 KB, of which three.js and its controls are 792 KB. Loading and evaluating it in an opaque-origin sandbox takes about 260 ms per sandbox (repeat loads, HTTP-cached), of which three.js accounts for about 80 ms.
   - The 3.58 MB TypeScript transpiler never loads on public routes: published code is precompiled on the server, and only Studio drafts load the transpiler.
   - Cold first frames for efficient content are 0.5–0.66 s (median), well inside the 2 s target. Splitting three.js out would need the sandbox's governed renderer to be restructured. For about 80 ms per sandbox, that restructuring is not justified now; see the remaining limitations.

### Changes

| Area | Change |
| --- | --- |
| Playback resumption (`production-runtime.ts`, `audio-runtime.ts`) | A play request held by scene or audio buffering, or playback interrupted by buffering, is remembered. It resumes when buffering ends, unless the viewer or host paused in the meantime. Hosts no longer need to observe a momentary buffering transition. |
| Play failures (`player.tsx`) | A rejected automatic `play()` is recorded as a `play-rejected` playback diagnostic instead of being discarded. |
| Sandbox dormancy (`sandbox-entry.tsx`, `visual-preview.tsx`) | When a preview is suspended (inactive Flow card, hidden or blocked player, video fallback), the host sends `wisnip:activity`. The sandbox then defers authored `requestAnimationFrame` callbacks and releases them on the next frame after reactivation. Its own handover and measurement scheduling uses the native functions. Canvases, contexts and scenes stay mounted, so nothing is recreated on activation. |
| GPU-aware pacing (`visual-preview.tsx`) | When the smoothed GPU time per frame (from the sandbox's timer queries) exceeds the frame budget, frames are submitted no faster than the GPU completes them. The clock, audio and subtitles are unaffected, and the latest frame is always the one drawn. The estimate resets at each scene. |
| Journey look-ahead (`scene-window.ts`) | Scene look-ahead continues while paused: time before the viewer presses Play is preparation time. |
| Engine-managed resolution, opt-in (`resolution.ts`, `sandbox-entry.tsx`, types) | Raw WebGL and Canvas 2D scenes can size their drawing buffer from `context.resolution` (`{ scale, width, height }`) while keeping CSS size and coordinates.<br>• Automatic quality follows the governor's factor, quantised to 1/20 so buffers are not reallocated for small changes.<br>• A fixed quality uses its level's render scale; fixed high is 1, which is the authored resolution.<br>• Scenes that ignore the prop are untouched, so no authored canvas is overridden silently.<br>The performance skill and the Create-mode guidance document the prop. |

### Results

**Cold, warm and prepared start-up, public Flow route.** Medians of three trials; worst cold first frame in brackets. Times are in milliseconds from navigation, or from the scroll for prepared activation. A frame counts only when the sandbox acknowledges a visible, drawn frame.

| Content | Before: cold first / advancing | After: cold first / advancing | Before: warm first / advancing | After: warm first / advancing | Before: prepared activation | After: prepared activation |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| SVG | 541 / 661 (673) | 517 / 629 (771) | 447 / 557 | 366 / 475 | never started (3/3) | 134 |
| Canvas 2D | 536 / 643 (639) | 512 / 625 (734) | 389 / 504 | 361 / 476 | never started (3/3) | 132 |
| Raw WebGL | 500 / 620 (680) | 513 / 634 (944) | 409 / 516 | 355 / 461 | never started (3/3) | 129 |
| three.js | 565 / 681 (935) | 657 / 783 (923) | 486 / 616 | 469 / 585 | never started (3/3) | 126 |

Cold and warm start-up are unchanged within run-to-run variance, as expected: no change targeted them, and both are already well under the 2 s target. The prepared-activation figure is the fix for root cause 1. The 126–134 ms is the time from the scroll to the first frame at a later playback position. It includes the IntersectionObserver activation and at least one frame interval at 30 FPS.

**Flow feed soak, after this change** (desktop 1300 × 860; 16 Flows; 4 rounds of 16 activations plus 10 rapid direction changes):

| Round | Host frame p50 / p95 / p99 while scrolling | Activation median / worst | Failed activations | Heap after GC | DOM nodes | Sandboxes |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| 1 | 16.7 / 17.1 / 17.2 ms | 133 / 135 ms | 0 | 7.2 MiB | 893 | 3 |
| 2 | 16.7 / 17.0 / 17.2 ms | 151 / 158 ms | 0 | 8.3 MiB | 893 | 3 |
| 3 | 16.7 / 17.1 / 17.3 ms | 149 / 226 ms | 0 | 8.4 MiB | 893 | 3 |
| 4 | 16.7 / 17.1 / 17.2 ms | 149 / 154 ms | 0 | 8.5 MiB | 893 | 3 |

Live sandboxes stay bounded at three (the anchor and its neighbours). DOM size is constant, and the heap settles at about 8.5 MiB after the first round. All 64 activations played. The same soak on the before build would have failed every activation after the first (root cause 1). That baseline soak and the mobile-emulation soak were not completed in this pass; see the remaining limitations.

**Inactive-card rendering** (`public-dormancy.mjs`; 1300 × 2400 viewport, so several self-driven canvas Flows are visible at once):

| Phase | Before: inactive cards still drawing | After: inactive cards still drawing | After: active card drawing |
| --- | --- | --- | --- |
| Opening Flow active | 1 of 1 | 0 of 1 | yes |
| Next Flow activated | 2 of 2 | 0 of 2 | yes, resumed |

**Scene transitions, mixed technologies on the public Flow route** (6 scenes of 6 s: SVG, three.js physical, raw WebGL with engine-managed resolution, self-driven canvas, composite with layers appearing and disappearing, three.js standard):

| Build | Handover waits | Flash frames (surface / black / white) | Entry window at 0.5 s (lowest scene) | Host p95 / p99 | Audio drift (max) |
| --- | --- | --- | --- | --- | --- |
| Before | 135, 32, 16, 32, 115 ms | 0 / 0 / 0 of 696 | 20 FPS (three.js) | 17.1 / 17.3 ms | 5.5 ms |
| After | 106, 32, 33, 31, 100 ms | 0 / 0 / 0 of 710 | 22 FPS (three.js) | 17.2 / 17.3 ms | 2.6 ms |

No boundary exposed the host surface. Waits of 100–135 ms are three.js scenes finishing their asynchronous first compile and draw behind the outgoing scene, which is the intended behaviour. The public Flow player surface is black in both themes, so an exposed surface would have shown as black, and none did. Light theme surfaces appear only behind theme-inheriting players (explorations and the Library). The atomic handover covers them by construction, but this pass did not capture them.

**The Death of a Star (archived original), public Flow route, fixed high, Intel UHD:**

| Measure | Before | After (GPU-aware pacing) |
| --- | ---: | ---: |
| Navigation to first frame / first advancing frame | 16,676 / 16,826 ms | 16,056 / 16,207 ms |
| Initialisation to first frame | 16,385 ms | 15,699 ms |
| Handover waits | 172, 126, 295, 324 ms | 163, 164, 202, 272 ms |
| Flash frames at 4 boundaries | 0 of 192 | 0 of 235 |
| Host animation-frame p50 / p95 / p99 | 16.7 / 116.6 / 199.9 ms | 16.7 / 16.8 / 66.7 ms |
| Longest task | 168 ms | 87 ms |
| Scene FPS (1–5) | 18.3, 15.2, 15.9, 14.0, 12.1 | 16.3, 14.6, 14.5, 13.9, 12.1 |
| Scene acknowledgement-interval p95 | 97–195 ms | 69–89 ms |
| Audio drift (max) | 7 ms | 6.9 ms |

Pacing keeps the page responsive while a production is GPU-bound: host frame p95 fell from 117 ms to 17 ms. Frame delivery also became more even: acknowledgement-interval p95 fell from 97–195 ms to 69–89 ms. Acknowledged FPS fell by 0–2 FPS per scene. Some acknowledgements counted before pacing were commits the GPU had not yet completed. The production remains GPU-bound at 47–91 ms of shader time per frame.

The specialised-shader draft before this change, for comparison:

- first frame 5.7 s;
- scene 1 at 30 FPS;
- compile waits of 42 s (scene 2) and 64 s (scene 4) on the public route;
- the same authored compile cost as in Studio.

### Engine limitations versus authored cost

| Observation | Classification |
| --- | --- |
| Death of a Star first frame 16–21 s; specialised draft scene 2 and 4 waits of 42–64 s | Authored. Driver compile time of the scenes' fragment shaders on Direct3D. The engine starts the compile first, prioritises the visible scene and holds the previous frame, but cannot shorten driver work. The GLSL skill gives the fixes. |
| Death of a Star at 12–18 FPS | Authored. 47–91 ms of GPU time per frame at the authored buffer size. Opting into `context.resolution` would let adaptive quality reduce it. |
| Prepared activation never starting | Engine defect, fixed. |
| Inactive self-driven content rendering | Engine defect, fixed. |
| Host jank under GPU-bound content | Engine behaviour, fixed (pacing). |
| About 80 ms of three.js evaluation per sandbox for non-three content | Engine cost, accepted for now. |

### Release readiness

| Criterion | Status |
| --- | --- |
| Cold first frame under 2 s for efficient content | Met: 0.5–0.66 s median, worst 0.94 s (all four technologies). |
| Prepared Flow under 200 ms | Met: 126–134 ms median. The worst in the soak was 226 ms (one of 64). |
| Warm activation near-instant | Met for prepared cards. Warm reload is 0.36–0.47 s to first frame. |
| No flashes at scene boundaries | Met on every captured public boundary (mixed technologies, Death of a Star). The light theme-inheriting surface is not yet captured. |
| Audio and clock coherent | Met: maximum drift 2.6–7 ms. Subtitles follow the same clock. |
| Bounded feed resources | Met: 3 sandboxes, constant DOM, about 8.5 MiB heap across 4 rounds. |
| Inactive cards idle | Met for self-driven content (deferred), and for clock-driven content as before. |
| Mobile | Not verified in this pass (emulated run stopped; real hardware not available). |

### Remaining limitations and work not completed

- **Runs stopped before completion.** The machine ran low on memory, and three runs were stopped: the Journey route run with the mixed fixture in a light theme, the before-build feed soak and the mobile-emulation feed soak. None has a result in this section. The harness fix the Journey run needed (opening the player from the watch cover) is in place.
- **Not exercised here.**
  - Library open/close during Flow;
  - distant seeks and fullscreen on the Journey route;
  - long-session (over 30 minutes) memory.
  The earlier 90-scene Journey seek check (604 ms first frame) still applies to the scene-window path. The feed soak exercises Flow activation, pause and resume, but not the Library.
- **Lazy three.js.** Splitting three.js from the sandbox runtime would save about 80 ms of evaluation per non-three sandbox. Doing it needs the governed `WebGLRenderer` subclass to be created after a dynamic load, a second CSP-permitted script, and export-renderer changes. Revisit if cold start becomes the constraint.
- **Engine-managed resolution is opt-in.** Productions that size raw WebGL or Canvas buffers themselves keep their authored cost. The AI guidance now recommends the prop for new work.
- **Live catalogue.** The live-catalogue check was not repeated. All public measurements here come from the local fixture running the real routes and server build.

## Public playback refinement (source review, December 2026)

Changes from a source-level review of the public playback path. No measurements were taken
for this pass; the owner verifies on devices.

- **Timeline resolution per frame, not per tick.** The clock ticks at the display rate
  (60–144 Hz), above most productions' frame rate. `ProductionRuntime` now resolves a frame's
  scene, visuals (with evaluated keyframes), audio and subtitles once and reuses them until the
  frame changes or `updateSceneVisuals` replaces a scene. Snapshots are read-only to consumers.
- **No deep copies of the production.** `VisualPreview` and `AudioRuntime` read the runtime's
  validated production through `getProductionRef()` instead of `getProduction()`
  (`structuredClone` of the whole definition, three times per player start-up).
- **Player renders at ~2 Hz while playing**, on discrete changes (status, scene, subtitles,
  interaction) and on half-second clock boundaries. The seek bar is uncontrolled and follows
  the runtime at ~10 Hz through direct DOM writes. The diagnostics sampler polls at 10 Hz only
  until audible output is detected, then wakes for its two-second samples.
- **Definitions parse off the main thread.** Production definitions are read as text and the
  validation worker parses them (`readText` / `RawJson`), instead of `JSON.parse` on the main
  thread followed by a structured clone into the worker. The Flow loader streams the opening
  production as one JSON string (the size check's serialization is the payload) rather than
  an object graph decoded value by value on the main thread.
- **Standby sandbox on intent.** On capable desktops the spare sandbox for the next Flow is
  created when the viewer starts moving through the feed (wheel, touch, scroll, navigation
  keys), not during passive viewing beside the playing Summary and Exploration.
- **Smaller per-frame costs.** Frame deduplication in `VisualPreview` compares fields instead
  of building a key string per tick; the sandbox's draw-call counters forward fixed arguments
  instead of allocating a rest array per draw call; precompiled-code digests are computed once
  per module.
