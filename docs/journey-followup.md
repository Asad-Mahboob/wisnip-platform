# Journey viewing follow-up

21 December 2026 · refine/journey-viewing-experience · local build from 5971c6a. The [original audit](journey-viewing.md) and [original trials](journey-viewing/timings.json) are retained. The results here supersede the speculative prefetch build. [New per-run data](journey-viewing/intent-timings.json) labels the old optimized build "final" and the current build "intent". No publishing or catalogue writes were performed.

## Rendered review

| View | Poster | Playback with captions |
|---|---|---|
| Desktop 1366 × 852 | [Hero](journey-viewing/1366-hero.png) | [Playing](journey-viewing/1366-play.png) |
| Tablet 768 × 1024 | [Hero](journey-viewing/768-hero.png) | [Playing](journey-viewing/768-play-intent.png) |
| Phone 393 × 852 | [Hero](journey-viewing/393-hero.png) | [Playing](journey-viewing/393-play-intent.png) |

[Previous layout](journey-viewing/before.png). Captures use real production frames. All three hero captures and the desktop playback capture matched the earlier revised build byte for byte. Playback captures are at roughly 26 seconds. The poster comes from the same production at 75 seconds. The film's opening is intentionally dark.

## Benchmark

Same desktop and 4× CPU throttled touch profiles, manifest, Watch protocol and opening as the original audit. Five cold contexts and five warm navigations in each profile per build. A single browser and server per build means the first desktop run also paid process and graphics cache startup. Mobile is an emulation using the desktop GPU. Only the original build needs the second Play click. Results include that action. Local machine load and driver state varied across days.

Each pair below is **median / maximum** in milliseconds except where units are given. TTFB and navFrame start at navigation. Frame starts at Watch and ends at the active sandbox acknowledgment. Advance requires a subsequent acknowledgment with a seek position past 0.01 s. AudioReady ends at the opening soundtrack buffer's ready notification. Signal ends at detected output above the master peak threshold. The first note begins at 0.9 s. The baseline capture window ended too early to measure it. TBT here is long-task time above 50 ms until advance, not Lighthouse's simulated score. Heap is the CDP main-target JS heap in MiB sampled at that point. No poster, skeleton or progress indicator counted as a frame.

| Build and profile | ttfb | navFrame | frame | advance | audioReady | signal | tbt | heapMiB |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| baseline-desktopcold | 229.5 / 1302.6 | 1642.7 / 13793.1 | 749.4 / 11624 | 18844.4 / 39697.9 | 18728.2 / 39558.8 | — | 0 / 100 | 9.6 / 9.7 |
| baseline-desktopwarm | 278.9 / 321.7 | 1463 / 1713.8 | 586.2 / 785.3 | 16677.5 / 26942.7 | 16555.3 / 26825.5 | — | 0 / 0 | 7.8 / 12.1 |
| baseline-mobilecold | 216.9 / 288.4 | 3657.4 / 11621.6 | 1584.2 / 8672.8 | 25991.1 / 28098.1 | 25838.8 / 28034.8 | — | 204 / 435 | 9.9 / 10.1 |
| baseline-mobilewarm | 351.1 / 441.1 | 3630.1 / 4080.6 | 1682.3 / 1817.3 | 27705.5 / 53697.3 | 27542.3 / 53485 | — | 130 / 406 | 7.9 / 8 |
| intent-desktopcold | 241.8 / 1395.2 | 1364.3 / 9541.8 | 419.6 / 7373.4 | 1561 / 7485.7 | 1445.4 / 3754.6 | 2460.4 / 8396.6 | 0 / 170 | 9.4 / 9.5 |
| intent-desktopwarm | 225.5 / 335.4 | 1265.8 / 1690.7 | 414.9 / 549.8 | 1830.5 / 1975 | 1711.1 / 1860.1 | 2629.1 / 2776.1 | 0 / 0 | 14.7 / 14.7 |
| intent-mobilecold | 193.5 / 238.2 | 3221.5 / 3462.2 | 1033.8 / 1207.3 | 3153.3 / 3864.9 | 3007.1 / 3810.4 | 4047.1 / 4759.4 | 297 / 374 | 8.8 / 8.9 |
| intent-mobilewarm | 171.3 / 188.1 | 2274 / 2310.9 | 854.2 / 959 | 3061.6 / 3241.4 | 2927.1 / 3092.1 | 3928.9 / 4096.1 | 66 / 100 | 14.9 / 14.9 |

| Build and profile | manifestMs | resourceBytes | preBlock | postBlock | script | v8 | sandbox | shaderPoll | gpuMs | drift |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| baseline-desktopcold | 86.7 / 722 | — | 0 / 100 | 0 / 18 | 230.6 / 566 | 0.9 / 1.4 | 132.7 / 10340.1 | — | — | — |
| baseline-desktopwarm | 2.9 / 3.8 | — | 0 / 0 | 0 / 0 | 127.3 / 225.3 | 0.1 / 0.3 | 77.8 / 188.8 | — | — | — |
| baseline-mobilecold | 153.7 / 176.1 | — | 183 / 418 | 30 / 90 | 1346.5 / 1417.6 | 4 / 8.1 | 110.5 / 7398.6 | — | — | — |
| baseline-mobilewarm | 3.7 / 4 | — | 127 / 139 | 1 / 275 | 1070.9 / 1500.3 | 0.8 / 1.1 | 118.1 / 142.6 | — | — | — |
| intent-desktopcold | 146.1 / 715 | 845771 / 845771 | 0 / 170 | 0 / 0 | 201.9 / 406.8 | 0.9 / 2.1 | 158.3 / 6380.8 | 21.4 / 5829.6 | 5 / 10.3 | 3.4 / 5.9 |
| intent-desktopwarm | 2 / 2.9 | 1200 / 1200 | 0 / 0 | 0 / 0 | 91.1 / 159.5 | 0.1 / 0.2 | 196.8 / 293.4 | 23.3 / 33.3 | 5.3 / 5.9 | 5.6 / 6.6 |
| intent-mobilecold | 256.5 / 272.5 | 845771 / 845771 | 239 / 287 | 66 / 126 | 939.9 / 1089.3 | 3.7 / 7.5 | 129.2 / 168.9 | 22.6 / 24.1 | 0.9 / 1.2 | 4.1 / 6 |
| intent-mobilewarm | 2.8 / 3.5 | 1200 / 1200 | 48 / 68 | 30 / 33 | 537 / 594.5 | 0.8 / 1 | 141 / 146.9 | 22.4 / 23.9 | 0.9 / 1.2 | 4.7 / 8.4 |

Manifest time includes server response and transfer. The encoded opening manifest is 67,190 bytes in both builds. Resource bytes are the sum of Resource Timing transferSize for completed entries by advancement, excluding the document, native driver memory, and inaccessible cross-origin sizes. The baseline did not record the aggregate. Pre/post blocking buckets use task start relative to the Watch event. A task including the click can start before the event, so its entire excess falls in the earlier bucket. Script and V8 compile are main-target counters. Sandbox measures attachment to acknowledgment. Shader poll measures first KHR completion query to first successful response. GPU ms is the median sampled GPU timer within each run. Drift is absolute scheduler drift at first detected signal. These are internal measurements, not physical display and speaker latency.

The current median cold frame meets both post-Watch targets. Desktop warm meets 500 ms at median, mobile warm misses. Navigation-to-frame exceeds 2.5 s on cold mobile. Warm navigation and advancing playback remain over 500 ms. The first browser-cold desktop run took 7.37 s to frame. The opening score uses 48,768,000 bytes of PCM outside JS heap. The larger warm heap versus baseline was sampled much earlier in the lifetime of the page. In a separate earlier three-cycle GC check after navigation, heap samples were 6.09, 6.61 and 6.82 MB with zero iframes and about 730 kB backing storage. This does not establish a leak or rule out long-session growth. Windows recorded 27 nonzero Chrome 3D engine samples in the previous UI walkthrough, averaging 17.96% with a 56.46% peak. That excludes idle samples and is not per-device utilization.

## Critical path

The previous optimized build eagerly imported the player, initialized a validation worker, inserted an iframe, fetched verified runtime bytes and prefetched the manifest at hydration. A passive visitor needed none of that. The new Watch handler starts the player import, high-priority scene manifest and sandbox bootstrap together. The live Web Audio context is resumed within the gesture. Timestamp links still request their scene directly. Flow's normal low-priority look-ahead remains unchanged. No new listing page work was added.

Before the change, the second mobile DevTools trace recorded the following long tasks. Times are relative to navigation. Chrome's task attribution is available for these separate diagnostic runs only. The original five benchmark traces retained start times and durations without stacks. Trace overhead changes the distribution, so these are not exact stacks for the original 429 ms median.

| Start ms | Long task ms | Observed work |
|---:|---:|---|
| 649 | 59 | Style recalculation |
| 1,169 | 116 | Layout, 105 ms inside Layout |
| 1,535 | 82 | React entry callback during hydration |
| 1,684 | 87 | FlowHost standby timer, iframe window creation |
| 2,176 | 169 | Player module evaluation, 165 ms |
| 2,708 | 128 | Input dispatch and React entry callback |
| 2,990 | 129 | React callback and layout during player setup |

The two speculative tasks accounted for 156 ms of blocking in that trace. The first trace also showed 123 ms of style work and a 95 ms hydration task. Delaying the work removed the speculative cost but did not eliminate the need to initialize on Watch. Cold mobile blocking dropped 429 → 297 ms, still above the original 204 ms. Mobile cold Watch to advance changed from 2.98 to 3.15 s and warm mobile from 2.42 to 3.06 s. Desktop cold improved from 1.80 to 1.56 s. This is the measured cost of avoiding speculative work. More optimization should address player chunk evaluation and input-task work without reintroducing background playback initialization.

The 6.8 s outlier reproduced. Three.js compileAsync in the governed sandbox waits for KHR_parallel_shader_compile completion before the first visible draw is acknowledged. In a dedicated cold probe 603 status polls spanned 6,400 ms. On the next load three polls spanned 21.4 ms. A synchronous getProgramInfoLog call on the first load cost 101 ms. In the new benchmark the first desktop visit spent 5,830 of 6,381 sandbox milliseconds awaiting shader readiness. On the second-scene check 6,728 of 6,808 ms were in this wait. This isolates a cold graphics pipeline delay. The browser cannot apportion it among GPU queueing, translation and driver compilation. The implementation keeps the real draw gate. It does not skip the effect, weaken the authored shader or allocate an extra renderer to hide this delay.

## Audio, poster and lifecycle

The [sample comparisons](journey-viewing/audio-comparison.json) compare the optimized function to the original all-at-once Web Audio graph using the same tone and envelope implementation. All fourteen stereo comparisons passed at 44.1 and 48 kHz. They included sparse, chordal, dense and delayed passages with sine, triangle, sawtooth and square voices, stereo panning, release tails, unsorted input and overlaps. The transition cases joined two buffers from zero, from 170 ms before the boundary and from 4.375 s into the second scene. Peak absolute error was 1.87e-8 and maximum RMS error was 1.29e-9, both rounded up. These are synthesized instruments, not sampled instrument libraries. The offline transition test exercises buffer scheduling rather than an entire film watched through every boundary. The real walkthrough separately tested seeking, paused captions, audio playback and history resume. Narration decode took 17–34 ms on the three walkthroughs.

Both separate 135 s checks requested manifest index 1 only. Navigation to frame took 9.18 s desktop and 4.48 s mobile. Play to advance took 138 ms and 2.88 s respectively. Play to detected signal took 107 ms and 3.02 s. Type checking overlapped these single spot checks, which should not be compared as medians.

The bundled 1181 × 664 WebP is 99,970 bytes. It has a revision-specific path and a Vite content hash. Chrome measured 100,270 bytes cold including response overhead, zero warm, and a public immutable one-year cache policy. A different revision cannot match the old poster key. Authored art takes priority. The detail page still loads the poster, shared site code, catalogue and server-derived accessible text. Across all 20 new opening visits no player, visual runtime, validation worker or manifest request started before the click. The separate UI run verified no idle iframe, no production fetches and no render messages before Watch. The original standby realm used no WebGL contexts before Watch either.

## Reproduction

Build with npm run build. Run node scripts/bench/journey.mjs intent from the revised checkout. Use a different phase name for repeats to preserve artifacts. Set CHECK_UI=1 for the three viewport walkthroughs or RESUME_ONLY=1 for timestamp checks. Run node scripts/bench/journey-audio.mjs for the sample tests. Use a baseline-prefixed phase and the older build directory as the second argument for the original two-click player. Local traces and raw output remain under node_modules/.cache. The checked-in summaries exclude request URLs and publication data.

## Final verification

Two additional 4× mobile traces waited three seconds after hydration. Each recorded 358,901 bytes of visible resource transfers, only the top document frame, zero canvas contexts and zero player, sandbox runtime, production validation worker or manifest fetches before Watch. In the second trace, style and layout tasks lasted 80 and 95 ms before Watch. The click task lasted 110 ms, player module evaluation 86 ms and the subsequent React callback task 104 ms. In the first trace these last three tasks were 233, 123 and 128 ms. These measurements explain why residual blocking varies. The standby iframe and player evaluation were absent during idle time. A fresh browser starting with mobile also reproduced a 6,103 ms sandbox wait. The five mobile trials conducted after desktop therefore understate risk on a truly cold graphics stack.

Production build, TypeScript and all 51 focused tests passed. All three public browser walkthroughs passed, including first playback, keyboard pause and seek, actual narrated playback, captions, fullscreen, stable surface bounds, navigation, iframe removal, stopped frame messages and local Resume. The browser fixture passed episode changes, checkpoint branching, subtitle language selection, a long seek, Watch again, and switching from a release with a bundled poster to one without a match. The full suite recorded 640 passes, nine skips and one failure in the AI refinement empty-reply test. The same recursion-limit failure was independently recorded on clean 5971c6a. No AI code changed. Real mobile hardware, long-session native memory, browser engines other than Chromium and physical audiovisual latency remain unverified.
