# Flow startup performance audit

15 December 2026 · baseline `a1f7338` · branch `refine/flow-startup-performance`

**Final result.** Mobile Lighthouse rose from 76 to 85. Median TBT fell from 1,093 to 581 ms and Speed Index from 3.65 to 2.64 s. Desktop remained at 99. Mobile score and TBT still miss the targets. Against the repeated baseline, first mobile visual arrived 276 ms earlier and advancing playback 517 ms earlier. Warm desktop first visual was 55 ms slower. The original baseline overstated the startup gain relative to the repeat.

Read [final measurements](#final-before-and-after), [renderer trials](#renderer-comparison) and [the high-blocking trace](#follow-up-on-the-mobile-tail) for the decision. The intermediate results below are retained to show how the conclusions changed.

## Scope and reproduction

These are local production builds backed by the configured public catalogue. Results do not estimate field percentiles or a hosted PageSpeed score. The first run includes a cold server publication cache. Later runs use the same process, with fresh browser storage for each cold visit. Each warm visit keeps the previous visit's storage, cookies, HTTP cache and viewing history. In the baseline the cold opening was Nature Of Matter and the warm opening was the Physics publication. The warm comparison exercises unseen-first selection. Comparing cold to warm within one build would mix content and cache effects.

- Node 24.21.0, Windows, headless Chrome 158.0.0.0, Lighthouse 13.8.0. Five sequential mobile/desktop pairs at `http://127.0.0.1:4522/flow`, performance category only, standard simulated mobile and desktop presets. These scores and blocking times use Lighthouse's simulation.
- A separate Playwright run used Chrome with autoplay permission. Five fresh contexts per viewport, cold then warm. The phone used 393 × 852, touch, 4× CPU slowdown, 80 ms latency, 1,250,000 B/s down and 500,000 B/s up. Desktop used 1366 × 840 without throttling. Trial index 1 used dark mode in both builds. The first cold trial per viewport captured DevTools timeline, CPU samples, V8, GPU events and a screenshot. Trace overhead is included in the range.
- For each build run `npm run build`, set `FLOW_LIGHTHOUSE` to the Lighthouse CLI entry file, then run `node scripts/bench/flow-published.mjs startup-revised --feed`. To use a separate baseline, supply its build root after the phase name and use a different phase. Run `node scripts/bench/flow-feed-results.mjs startup-base startup-revised` to summarize. The original baseline used an equivalent temporary adaptation of the named-Flow script. The checked-in version additionally records the first acknowledgment after seek position exceeds 0.01 s. Local traces, screenshots and reports stay under `node_modules/.cache/flow-<phase>` because network logs can contain publication and storage URLs.

## What blocked startup

### First document and first paint

`loadFlow` in `app/public/flow.server.ts` runs taxonomy and discovery in parallel. A fresh anonymous visitor gets the first page in HTML and a streamed opening promise. On a visit with the local-history cookie the feed waits for `BrowserFlowHistory.hints()` and `/flow-page` so the ranking includes the current owner's history. The layout starts IndexedDB independently. No extra client discovery request appeared on the fresh baseline. The initial document and feed are small enough that this measurement cannot establish the cost of long histories or large catalogues.

In the first mobile Lighthouse run the document finished at 3,450 ms. The player request spanned 1,604–3,435 ms and the runtime 1,727–3,782 ms. The player completed alongside the stream. On a cache miss `readAuthorizedProductionDetails` synchronously transpiled the entire production in the HTTP process via `precompileProduction` and `ts.transpileModule`. The new server loop yields to I/O between modules after 8 ms of work. A single large module still runs synchronously. Cache authorization, the revision key and the 512 KiB stream cutoff are unchanged. The requests' temporal overlap alone cannot quantify how much of their wait was server CPU.

`StylesFirst` in `app/root.tsx` already prioritizes route CSS. The first mobile report showed platform CSS finishing at 1,285 ms with VeryHigh priority. `app/routes/public/layout.tsx` also preloads Latin Inter. In the independent 4× trace the first two Layout events lasted 482 and 178 ms. The first preceded player initialization. The browser reported native layout work, with insufficient evidence to charge it to a specific CSS selector. Baseline style/layout work in the first Lighthouse run was 774 ms versus 72 ms of rendering. A zero CLS and early LCP did not mean the authored frame was visible.

### Main thread, worker and visual mount

The first Lighthouse report grouped a 715 ms task under the React entry bundle. This is a simulated duration. The following real task timings come from a separate throttled Chrome trace and cannot be added to the Lighthouse numbers.

| Baseline trace start (ms) | Wall time (ms) | Attribution and response |
| ---: | ---: | --- |
| 544 | 500 | Native initial layout occupied 482 ms. The page was still loading. |
| 1,829 and 2,328 | 120 and 155 | CPU samples in Zod schema construction and module evaluation, including the theme and prepared resource chunks. Split theme validation out of the public style helper. Build interaction, authoring component and model inspection graphs lazily via Zod. Full validation remains available in the worker and fallback. |
| 3,591 | 98 | The player chunk's `sharedPlaybackContext` constructed the shared AudioContext in its own task. It stays shared and retains the same latency setting and activation policy. |
| 4,181 | 175 | `EvaluateScript` in about:srcdoc, nested in 183 ms HTML parsing. Counting both would double-count the work. |
| 5,029 | 213 | React's scheduled callback mounted `VisualPreview`. Samples included `sourceDigest` (50), the layout effect reading wrapper dimensions (41), and the initialization effect (16). The 196 ms FunctionCall was inside this task. |

The worker now checks precompiled scene and nested visual source digests. It sends references to matching modules in the same structured clone as the validated production. The client records the results in a WeakMap keyed by those objects. The cache verifies source, language and hash on lookup. Stale output retains the normal check and transpiler path. No trust flag is read from publication JSON. The digest binds compiled content to source for cache freshness. The separate SHA-256 sandbox integrity check is unchanged.

`Feed` already measures the frame for safe-area insets. It stores the measured dimensions on its own FlowHost. `VisualPreview` uses them on first render and continues observing its real wrapper for resize. Without that measurement it still performs the original synchronous fit. Quiet players skip invisible status updates. Host-owned frames skip the unused React iframe key bump. The preview reuses one detached resource snapshot for quality classification, compilation, binary detection and model preparation. AssetLoader and other consumers retain the defensive registry API.

### Readiness, sound and rendering

On the first cold mobile trace the player logged service readiness at 3,532 ms, validation completion at 3,807 ms, runtime creation at 3,820 ms and resources ready at 4,974 ms. The 1 ms between the initialization and service markers is not a constructor benchmark. Allocation happens before these markers. No dominant service constructor appeared in sampled stacks. `prepareResources` resolves 16 references per group and `prepareVisualModels` uses up to three loaders. This opening showed no model download burst. Reducing the limits would not address the observed task stacks. I compared the real scheduling functions from the first parent of `a1f7338` and the baseline in Node. Five trials used 16 synthetic references, 40 ms latency for indices divisible by three and 10 ms otherwise. Resource resolution dropped from 163 / 166 ms at peak four to 41 / 43 ms at peak 16. Model loading dropped from 247 / 249 to 134 / 137 ms with peak three in both versions. Across ten batches of 1,000 pairs of PerformanceMonitor and QualityController objects, the slowest batch took 4.42 ms. This isolates scheduling and allocation. It does not simulate GLB decode, device memory pressure, or network saturation. No adaptive cap was added without evidence of contention.

The first visual acknowledgment was at 5,425 ms. Narration finished decoding at 5,619 ms after 415 ms of transfer and 330 ms of decode. The opening procedural score finished at 7,781 ms. Buffering ended at 7,848 ms and the first detected master signal arrived at 8,114 ms. The gap was real even when a frame had already appeared. `renderComposition` and `scheduleTone` now share a stereo panner only among mono voices with the same static pan in the same offline mix. Each oscillator, envelope and stop time remains independent. A local two-channel 48 kHz test with 180 overlapping notes and four pan positions took 1,464 ms with one panner per note and 699 ms with sharing. Maximum absolute sample delta across 768,000 samples was 1.49e-8, peak 0.07041. This single microbenchmark is separate from the feed trials.

`FlowHost.bootstrap` fetches the Vite-hashed 1,046,955-byte visual runtime with integrity verification (280,950 transferred bytes in the baseline). `createSandboxDocument` uses the digest in its CSP. The iframe remains opaque and script-only. The mobile trace had one Summary frame. Desktop mounts Exploration after Summary settles. No additional passive standby was introduced. A trial adding an early fetch preload produced one runtime transfer but a mobile median of 68, 1,717 ms TBT and 4,787 ms Speed Index. This was an intermediate build with other differences and variable host load. The preload was dropped. A trace of that build also exposed a redundant digest pass, which the final worker handoff fixes.

`sandbox-entry.tsx` imports Three.js, model support and controls and exposes synchronous modules to authored code. A scene can resolve them dynamically through another resource or switch technology later. A string search of the opening scene cannot safely prove they are unused. This build keeps the unified runtime. Splitting it safely would require a verified dependency declaration covering the entire graph or an asynchronous module loading contract that preserves synchronous authored imports. The trace measured evaluation of the whole iframe, not Three.js alone. GPU flushes on other threads are not main-thread blocking time. The graphics probe, shader warmup, handover gating, authored quality, active clock and adaptive controls are unchanged.

## Intermediate Lighthouse results

Each cell is median / worst of five. Time is in ms, transfer in bytes. Worst means minimum for score or FPS and maximum for cost. The JavaScript total sums Script transfers plus the separately fetched runtime. It is a navigation total from Lighthouse's request log, excluding inline code and requests absent from that log. Long tasks are the rows in the Lighthouse long-task audit, not counts from the separate Chrome run.

| Metric | Mobile base | Mobile revised | Median change | Desktop base | Desktop revised | Median change |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Score | 76 / 67 | 81 / 71 | +5 | 99 / 95 | 99 / 99 | 0 |
| TBT | 1,093 / 1,400 | 758 / 1,520 | −335 | 53 / 142 | 21 / 48 | −32 |
| Speed Index | 3,652 / 7,118 | 2,663 / 4,747 | −989 | 1,417 / 1,682 | 1,214 / 1,459 | −203 |
| FCP | 1,076 / 2,100 | 1,023 / 1,178 | −53 | 326 / 354 | 312 / 316 | −14 |
| LCP | 1,076 / 2,100 | 1,023 / 1,178 | −53 | 326 / 354 | 312 / 316 | −14 |
| CLS | 0 / 0 | 0 / 0 | 0 | 0 / 0 | 0 / 0 | 0 |
| Main thread | 4,849 / 5,293 | 4,241 / 4,941 | −608 | 1,183 / 1,461 | 1,079 / 1,312 | −104 |
| Long tasks | 19 / 20 | 16 / 19 | −3 | 1 / 2 | 1 / 2 | 0 |
| JS transfer | 539,410 / 539,410 | 539,837 / 539,837 | +427 | 539,410 / 539,410 | 539,837 / 539,837 | +427 |
| JS evaluation | 2,388 / 2,661 | 1,740 / 2,768 | −648 | 599 / 740 | 512 / 677 | −87 |
| Parse and compile | 191 / 204 | 159 / 174 | −32 | 44 / 47 | 40 / 47 | −4 |

Mobile scores in order were 67, 76, 76, 81, 74 before and 71, 74, 81, 86, 88 after. The respective host benchmark indices ranged from 825 to 1,191 and 1,027 to 1,474. The revised group ran on a faster host sample despite identical software and settings. These are observations with substantial run-to-run variance. They do not establish a causal five-point gain.

The 95 score and sub-200 ms TBT targets remain unmet on mobile. Even the best mobile run had 488 ms TBT. The worst included an unattributed 979 ms simulated task. The first revised 4× trace still had a 604 ms task with 587 ms in initial native Layout, a 161 ms shared AudioContext constructor, a 148 ms schema/module task and a 138 ms module preload task. The native layout alone exceeded the blocking budget in that trace. These browser operations cannot be subdivided with JavaScript scheduler yields. The revised trace's longest recorded React entry FunctionCall was 86 ms, down from 196 ms in the baseline trace. Startup still needs the rendering engine and the published score. A second independent run on physical mobile hardware and a hosted trace are warranted before drawing conclusions about real-user percentiles.


## Intermediate public playback measurements

Each cell is median / worst across five visits. Times are ms. The first visual is the Summary iframe's first rendered message. Audio is the first detected nonzero master-bus signal, sampled at roughly 100 ms intervals. It excludes physical output latency. FPS and absolute audio drift use the first playing diagnostic sample. P95 is calculated per run from render acknowledgment gaps, including startup, then summarized across runs. Memory is the CDP JS heap in MiB, excluding GPU and native memory. Switch time starts at instant scroll to card two on the warm visit and ends with its own acknowledgment and advancing seek position.

| Mobile | Cold base | Cold revised | Warm base | Warm revised |
| --- | ---: | ---: | ---: | ---: |
| Document TTFB | 189 / 273 | 156 / 167 | 100 / 481 | 104 / 132 |
| Resources ready | 5,658 / 6,759 | 3,836 / 5,527 | 3,244 / 4,220 | 2,418 / 3,414 |
| First visual | 6,008 / 7,117 | 4,103 / 5,712 | 3,410 / 4,393 | 2,535 / 3,517 |
| Second acknowledgment | 7,986 / 9,143 | 4,891 / 6,335 | 3,532 / 4,456 | 2,605 / 3,733 |
| First audio signal | 8,114 / 9,364 | 5,030 / 6,486 | 3,716 / 4,595 | 2,721 / 3,899 |
| Playback FPS | 30.30 / 29.77 | 30.36 / 30.33 | 29.52 / 29.13 | 29.67 / 28.98 |
| P95 frame gap | 49.8 / 60 | 43.8 / 53.7 | 49.8 / 64.8 | 44.1 / 58.1 |
| Absolute audio drift | 2.87 / 10.07 | 1.87 / 3.93 | 2.73 / 3.25 | 2.03 / 6.17 |
| JS heap | 11.39 / 11.44 | 11.57 / 11.96 | 15.27 / 15.93 | 15.69 / 15.93 |
| Flow switch | — | — | 1,031 / 1,582 | 775 / 1,004 |

| Desktop | Cold base | Cold revised | Warm base | Warm revised |
| --- | ---: | ---: | ---: | ---: |
| Document TTFB | 198 / 306 | 171 / 204 | 147 / 237 | 101 / 233 |
| Resources ready | 1,611 / 1,740 | 963 / 1,165 | 1,085 / 1,420 | 660 / 767 |
| First visual | 1,902 / 2,224 | 1,151 / 1,446 | 1,440 / 1,626 | 825 / 968 |
| Second acknowledgment | 4,146 / 6,352 | 1,779 / 2,208 | 1,696 / 1,899 | 835 / 976 |
| First audio signal | 4,251 / 6,460 | 1,881 / 2,307 | 1,627 / 1,873 | 933 / 1,078 |
| Playback FPS | 29.98 / 28.45 | 29.93 / 29.89 | 27.26 / 26.00 | 28.10 / 27.67 |
| P95 frame gap | 40 / 47.6 | 35.2 / 38.9 | 37.4 / 43.2 | 35.4 / 35.8 |
| Absolute audio drift | 1.97 / 7.37 | 1.80 / 4.57 | 4.07 / 7.00 | 1.70 / 4.73 |
| JS heap | 12.40 / 12.72 | 12.38 / 12.79 | 16.75 / 17.80 | 16.36 / 16.79 |
| Flow switch | — | — | 400 / 428 | 269 / 303 |

Mobile cold first visual improved by 1,905 ms and first audio by 3,084 ms. Desktop cold first visual improved by 751 ms and first audio by 2,370 ms. Mobile median JS heap rose by 0.18 MiB cold and 0.42 MiB warm. The warm mobile worst audio drift increased by 2.92 ms. The sample size and host variation do not support a guarantee of unchanged playback on every device. The first advancing frame is reported separately because repeated acknowledgments can present the same frame.

### Follow-up on the mobile tail

The original 1,520 ms report retained the Lighthouse task list but no sampled trace. Its largest simulated task (979 ms at 1,733 ms) was unattributed. The React entry task was 284 ms at 3,940 ms. Assigning that specific outlier to a named application function would be speculative.

I reproduced high blocking with a separate mobile Lighthouse run using `--save-assets` on the same build. It reported 1,095.5 ms TBT and attributed the largest simulated task (797 ms) to the entry chunk. The actual main renderer trace (thread 3932) showed a 199.183 ms RunTask with 3.285 ms thread CPU. Its TimerFire contained a 198.928 ms FunctionCall with 3.081 ms thread CPU at `player-CXeAtlp6.js:4:6460`. The generated callback calls `Mt` at line 4 column 2483, the shared AudioContext constructor in `app/public/player.tsx`. The independently sampled 4× trace placed 250 samples in that same function in a 161 ms task. This is strong evidence of a synchronous browser wait, without enough data to identify the underlying driver. Other main-thread tasks included 68.627 ms Layout and a 50.917 ms HTML parse containing 38.198 ms of V8 compilation. Worker validation was a separate 64.096 ms callback off the main renderer. These traces explain why the simulated script URL alone is insufficient attribution.

The shared audio context already starts in a separate task during definition delivery. The validation worker and preview import start on player module evaluation, the feed warms an isolated frame, and independent engine services are allocated before the validation promise resolves. Creating a second context, probing hardware to guess a fixed sample rate, or opening audio before playback intent on unrelated routes would add cost or change output policy. Moving the existing constructor earlier cannot split its synchronous wait. The rejected runtime preload and sub-millisecond per-instance service costs provide no evidence for additional eager setup. No arbitrary postponement, device-specific rendering restriction or autoplay change was adopted.

## Final verification on 7defd6e

The earlier tables describe the implementation at b4694cb. The follow-up browser test found that a standalone player always received a Summary host. The warmed document lacked the fit-width and inherited-theme attributes needed by Exploration and Library. The test measured a transparent background and normal color scheme instead of the expected light palette. These surfaces now use the existing isolated preview document and its height/theme handshake, with verified inline bytes when supplied. Summary and Journey keep their existing host setup. This also prevents preparing an unusable Summary frame for Exploration.

### Renderer comparison

I excluded the run that overlapped other browser work. A separate sequential run varied substantially as well, with Canvas cold first visual spanning 1,943–4,323 ms. The following matched test used `node scripts/bench/public-startup.mjs --trials 5 --reference node_modules/.cache/flow-startup-reference-a1f7338`. Both local servers served identical in-memory publications. A single headless browser ran one context at a time, closing each before the next and alternating reference-first and candidate-first. Each renderer used five trials per build at 1300 × 860 with a 640 × 360, 30 FPS authored composition, narration and subtitles. Cold means new browser context. Warm means reload after the switch. The switch column is the time from scrolling to advancing on the prefetched next card. All times are median / worst in ms, using the position-based advancing check.

| Renderer | Build | Cold visual | Cold advancing | Warm visual | Warm advancing | Switch |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| svg | reference | 1010 / 1263 | 1151 / 1389 | 589 / 697 | 710 / 833 | 229 / 242 |
| svg | candidate | 819 / 1078 | 961 / 1197 | 503 / 658 | 641 / 776 | 194 / 238 |
| canvas | reference | 905 / 994 | 1045 / 1282 | 483 / 651 | 609 / 783 | 195 / 227 |
| canvas | candidate | 775 / 863 | 888 / 1006 | 461 / 531 | 577 / 644 | 194 / 197 |
| raw | reference | 853 / 1273 | 973 / 1390 | 564 / 606 | 692 / 740 | 213 / 247 |
| raw | candidate | 787 / 1016 | 921 / 1136 | 522 / 615 | 644 / 739 | 227 / 242 |
| three | reference | 870 / 1392 | 989 / 1534 | 549 / 668 | 676 / 793 | 245 / 305 |
| three | candidate | 903 / 915 | 1024 / 1039 | 570 / 577 | 693 / 709 | 244 / 260 |

All 40 prepared activations advanced. Cold first visual medians improved by 191 ms for SVG, 130 ms for Canvas 2D and 66 ms for raw WebGL. Raw WebGL median switch was 14 ms slower, with a 5 ms better worst case. Its warm visual worst was 9 ms slower. Three.js cold visual and advancing medians increased by 33 and 35 ms, warm medians by 21 and 17 ms. Its cold visual improved in three of five matched pairs and its worst case fell 477 ms. No Three.js code or quality settings changed.

### Functional and continuity tests

The six focused files passed 81 tests, including the production browser fixture with authenticated and anonymous states, mobile and desktop layout, Exploration counters and scrolling, Library overlays, theme propagation, Studio edits, Journey seeking and subtitles, worker failure and stale source handling, audio startup, and Interactive Timeline state, routing, checkpoint blocking, resume and seeking. Authenticated sessions used the local RPC fixture. There was no real-account performance matrix.

The mixed playback harness used to exit on reaching the final threshold before recording the latest position. The first run therefore printed 35.45 s with completed false. I moved the position update before the existing threshold test. The final `public-playback.mjs --synthetic mixed` run reached its 35.5 s threshold in the 36 s production. It acknowledged its first frame at 1,079 ms and progression at 1,263 ms. Across all five transitions 698 captured frames contained zero detected black, white or exposed host frames. Handover waits were 148, 32, 32, 31 and 192 ms, none forced. The longest gap entering a scene was 228 ms. A retained outgoing frame can still be perceptible. Scene FPS ranged from 29.3 to 30.2, P95 intervals from 34.7 to 36.2 ms. Six audio starts, one resynchronization, no stalls, maximum sampled absolute drift 5.3 ms, high quality throughout, no browser errors.

### Scrolling

The final Pixel 7 emulation ran `public-feed.mjs --count 8 --rounds 2 --mobile`, cycling all four technologies, reversing direction and injecting ten rapid wheel changes per round. All 16 activations advanced. Only one Summary and one iframe were mounted at peak. Host frame gaps were 16.7 / 16.8 / 66.7 ms at P50 / P95 / P99 in each round. Activation median / worst was 415 / 613 then 366 / 447 ms. Post-GC JS heap rose from 6.0 to 6.9 MiB with 562 nodes in each round. No page errors occurred. Two rounds cannot exclude long-session leaks or occasional scroll hitches.

## Final before and after

Use these tables for the final build. The Lighthouse reference is the original five-run set (`startup-base`). For browser playback the reference is a separate uncontended repeat on the original code (`startup-alone`). Both that repeat and the final run (`startup-verified`) measured advancing position, used the same viewport and throttling settings and opened matching production revisions within each temperature. The advancing measurement is the first non-handover rendered acknowledgment with seek position above 0.01 seconds. The seek bar is sampled, so the actual first moving frame can precede that observation. The reference repeat started a fresh server without a preceding Lighthouse pass. The final browser run followed Lighthouse, so its server publication cache was warm. This particularly affects the first cold trial. The browser contexts were fresh in both cases. The following results are descriptive, with substantial host and network variability.

Each cell is median / worst of five, followed by the difference of medians. Timings are ms. For host benchmark index the second number is the maximum observed index, not a performance target.

### Lighthouse mobile

| Metric | Reference | Final | Median change |
| --- | ---: | ---: | ---: |
| Score | 76 / 67 | 85 / 72 | +9 |
| TBT | 1093 / 1400.48 | 581 / 1239.64 | -512 |
| Speed Index | 3652.15 / 7117.74 | 2644.58 / 6156.06 | -1007.57 |
| FCP | 1076.08 / 2099.76 | 1023.78 / 1172.15 | -52.3 |
| LCP | 1076.08 / 2099.76 | 1023.78 / 1172.15 | -52.3 |
| CLS | 0 / 0 | 0 / 0 | 0 |
| Main thread | 4849.32 / 5293.13 | 3671.35 / 5316.68 | -1177.97 |
| Long tasks | 19 / 20 | 16 / 20 | -3 |
| JS bytes | 539410 / 539410 | 539863 / 539863 | +453 |
| JS evaluation | 2388.41 / 2661.14 | 1877.48 / 2360.16 | -510.93 |
| JS compilation | 190.82 / 204.03 | 159.16 / 219.51 | -31.66 |
| Host benchmark index | 1170 / 1190.5 | 1406.5 / 1499.5 | +236.5 |

### Chrome mobile cold

| Metric | Reference | Final | Median change |
| --- | ---: | ---: | ---: |
| TTFB | 160.5 / 1986.3 | 246.6 / 466.1 | +86.1 |
| Resources ready | 3944 / 6092 | 3694 / 4403 | -250 |
| First visual | 4138.9 / 6423.4 | 3862.7 / 4622.9 | -276.2 |
| First advancing | 4931.3 / 7438.2 | 4413.9 / 4946 | -517.4 |
| First audio | 5078 / 7606 | 4543 / 5098 | -535 |
| FPS | 30.32 / 30.03 | 30.31 / 30.04 | -0.01 |
| P95 frame gap | 48.5 / 50.8 | 47.3 / 50.6 | -1.2 |
| Absolute drift | 3.03 / 4.17 | 4.35 / 6.15 | +1.32 |
| Heap MiB | 11.91 / 11.94 | 11.56 / 11.91 | -0.35 |

### Chrome mobile warm

| Metric | Reference | Final | Median change |
| --- | ---: | ---: | ---: |
| TTFB | 97.5 / 133.3 | 125.5 / 613.1 | +28 |
| Resources ready | 2441 / 2540 | 2361 / 3560 | -80 |
| First visual | 2543.3 / 2613.4 | 2445.9 / 3640.9 | -97.4 |
| First advancing | 2673.5 / 2778.2 | 2598.1 / 3724.4 | -75.4 |
| First audio | 2755 / 2917 | 2647 / 3870 | -108 |
| FPS | 30.25 / 29.78 | 29.77 / 29.46 | -0.48 |
| P95 frame gap | 46.3 / 51.9 | 48.4 / 50.4 | +2.1 |
| Absolute drift | 6.33 / 7.77 | 4.73 / 7.8 | -1.6 |
| Heap MiB | 15.94 / 16.47 | 15.62 / 15.88 | -0.32 |
| Flow switch | 773.8 / 824.1 | 724.3 / 1015.3 | -49.5 |

### Lighthouse desktop

| Metric | Reference | Final | Median change |
| --- | ---: | ---: | ---: |
| Score | 99 / 95 | 99 / 98 | 0 |
| TBT | 53 / 142 | 28.78 / 43 | -24.22 |
| Speed Index | 1417.24 / 1681.59 | 1232.18 / 1494.94 | -185.06 |
| FCP | 325.62 / 354.27 | 321.02 / 328.59 | -4.6 |
| LCP | 325.62 / 354.27 | 321.02 / 328.59 | -4.6 |
| CLS | 0 / 0 | 0 / 0 | 0 |
| Main thread | 1182.95 / 1460.57 | 987.12 / 1266.79 | -195.83 |
| Long tasks | 1 / 2 | 1 / 2 | 0 |
| JS bytes | 539410 / 539410 | 539863 / 539863 | +453 |
| JS evaluation | 599.44 / 739.67 | 506.17 / 589.71 | -93.27 |
| JS compilation | 44.45 / 46.64 | 38.36 / 44.76 | -6.09 |
| Host benchmark index | 986.5 / 1235.5 | 1435.5 / 1479 | +449 |

### Chrome desktop cold

| Metric | Reference | Final | Median change |
| --- | ---: | ---: | ---: |
| TTFB | 135.7 / 774.9 | 127.5 / 176.9 | -8.2 |
| Resources ready | 939 / 1620 | 889 / 1123 | -50 |
| First visual | 1103.4 / 1711.6 | 1057.9 / 1353.4 | -45.5 |
| First advancing | 2299.2 / 3221.6 | 1949.7 / 2452.5 | -349.5 |
| First audio | 2285 / 3214 | 1924 / 2436 | -361 |
| FPS | 29.87 / 29.82 | 30.03 / 29.9 | +0.16 |
| P95 frame gap | 35.3 / 37 | 35.3 / 37.7 | 0 |
| Absolute drift | 2.2 / 6.27 | 0.97 / 9.5 | -1.23 |
| Heap MiB | 12.67 / 12.71 | 9.86 / 11.73 | -2.81 |

### Chrome desktop warm

| Metric | Reference | Final | Median change |
| --- | ---: | ---: | ---: |
| TTFB | 94.1 / 111.6 | 103.5 / 163 | +9.4 |
| Resources ready | 616 / 723 | 683 / 726 | +67 |
| First visual | 781.2 / 932.9 | 836.4 / 933.6 | +55.2 |
| First advancing | 979 / 1072.8 | 989.3 / 1136.1 | +10.3 |
| First audio | 888 / 1043 | 955 / 1049 | +67 |
| FPS | 28.89 / 27.83 | 28.2 / 27.01 | -0.69 |
| P95 frame gap | 35 / 35.4 | 35.1 / 35.6 | +0.1 |
| Absolute drift | 6.1 / 9.37 | 2.93 / 5.6 | -3.17 |
| Heap MiB | 16.72 / 16.91 | 15.74 / 16.82 | -0.98 |
| Flow switch | 267.5 / 315.8 | 281.4 / 301.5 | +13.9 |

### Interpretation

The final mobile Lighthouse median cleared the Speed Index target but missed the score and TBT targets. The host benchmark index was higher during the final batch. JS transfer increased 453 bytes. Worst mobile main-thread time and compilation increased despite lower medians. Early visual improvement was smaller against the repeated reference than against the original run. The more conservative cold mobile estimates are 276 ms earlier visual, 517 ms earlier observed progression and 535 ms earlier detected audio. Those observations should not be extrapolated to all devices.

Warm mobile visual, audio and switch medians improved, while their worst cases increased. The worst warm mobile TTFB rose from 133 to 613 ms. Warm desktop median first visual, audio and switching were 55, 67 and 14 ms slower. Warm FPS medians fell by 0.48 on mobile and 0.69 on desktop. The median mobile warm frame gap at P95 rose 2.1 ms. Worst cold audio drift increased to 6.15 ms on mobile and 9.5 ms on desktop. No corresponding audio stall was observed in the mixed test. These changes cannot establish statistical equivalence. The theme correction restores required behavior and remains in place. No optional early preload, changes to authored resolution, changes to frame rate or changes to device quality policy were retained.

### Independent graphics repeat

A second five-pair run with `--kinds raw,three` checked the first trial's slower medians. All 20 switches advanced.

| Renderer | Build | Cold visual | Cold advancing | Warm visual | Warm advancing | Switch |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| raw | reference | 851 / 1412 | 992 / 1556 | 473 / 519 | 592 / 641 | 211 / 272 |
| raw | candidate | 783 / 1069 | 903 / 1189 | 507 / 720 | 627 / 855 | 211 / 224 |
| three | reference | 881 / 1266 | 1001 / 1380 | 560 / 725 | 691 / 839 | 245 / 278 |
| three | candidate | 878 / 895 | 1000 / 1040 | 547 / 598 | 676 / 724 | 242 / 260 |

The Three.js cold median difference changed from +33 ms to −3 ms, and the raw WebGL switch difference changed from +14 ms to zero. Neither slowdown repeated. Warm raw WebGL changed direction, from a 42 ms visual improvement to a 34 ms slowdown, with a 201 ms higher worst case in the repeat. There is no demonstrated uniform warm-load improvement. The tests do not support a renderer-specific workaround.

### Final checks and scope

- Production build and TypeScript check passed. The emitted visual runtime was identical to the tracked artifact after line-ending normalization.
- Focused Vitest with Chrome enabled passed 81 of 81 across six files. The standard suite with two workers and local FFprobe passed 591, skipped 10 and failed one. The empty-answer retry case in `tests/ai-refinement.test.ts` reaches LangGraph's recursion limit of 25. Running that file on a separate archive of `a1f7338` reproduced the same error with 40 other cases passing. No AI logic or assertions were changed.
- The final public measurements can be summarized with `node scripts/bench/flow-feed-results.mjs startup-base startup-alone startup-verified` while the local cache is present. Use the original Lighthouse baseline and the repeated Chrome baseline for the final comparison. The graphics tests used the same Chrome executable and local FFmpeg for both builds. The scroll and mixed-scene tests are functional checks on the candidate, not paired estimates.
- This is a local review result. There was no deployment, hosted PageSpeed run, physical mobile test or authenticated production benchmark. The remaining variability and blocking preclude a claim that the mobile targets or a universal absence of regressions have been established.
