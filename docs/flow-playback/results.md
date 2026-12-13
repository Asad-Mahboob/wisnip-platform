# Measurements on published Flows

[Architecture and reproduction](README.md) · [All 48 trial records](trials.json)

Chrome with a local production server and the live public catalogue. The two published Flow URLs were /flow/nature-of-matter and /flow/the-weight-of-the-light. The mobile viewport was 393 × 852 with touch, 4× CPU throttling, 80 ms latency and 10/4 Mbps down/up. Desktop was 1366 × 840 with no added throttling. Three fresh contexts per case, each followed by a warm navigation. Trial two requested dark mode. Autoplay was allowed. Trial one cold included CDP profiling and a screenshot. Server and upstream caches were not flushed between contexts. The reference was built from a Git archive on Windows, whose line endings made the compressed bundle 396 bytes larger. The runs were sequential, with no concurrent build or full suite. A previous browser regression ended during the opening seconds of the first baseline trial.

## Startup from navigation in ms

| Case | TTFB | FCP | Data | Runtime | Resources | First frame | Frame range | Audio | Switch |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 393 Matter cold before | 213 | 1356 | 3612 | 3833 | 4762 | 5419 | 4995–8334 | 6033 | — |
| 393 Matter cold after | 239 | 1680 | 3258 | 3395 | 4625 | 4840 | 4266–7577 | 5416 | — |
| 393 Matter warm before | 209 | 780 | 2232 | 2311 | 3105 | 3963 | 3148–5240 | 5185 | 514 |
| 393 Matter warm after | 175 | 644 | 2015 | 2068 | 2763 | 2915 | 2751–2967 | 3573 | 712 |
| 393 Light cold before | 309 | 2272 | 10130 | 10463 | 11192 | 12289 | 5756–13081 | 12770 | — |
| 393 Light cold after | 200 | 1572 | 3448 | 3557 | 3964 | 4126 | 3943–5230 | 4456 | — |
| 393 Light warm before | 207 | 1044 | 2779 | 2788 | 3205 | 3909 | 3707–5412 | 4386 | 3609 |
| 393 Light warm after | 172 | 568 | 1953 | 1992 | 2203 | 2330 | 2309–2427 | 2622 | 1585 |
| 1366 Matter cold before | 168 | 480 | 589 | 606 | 950 | 1340 | 1219–1803 | 2149 | — |
| 1366 Matter cold after | 133 | 448 | 658 | 678 | 1040 | 1148 | 1135–1263 | 2324 | — |
| 1366 Matter warm before | 159 | 316 | 441 | 448 | 742 | 1177 | 1090–1314 | 2219 | 306 |
| 1366 Matter warm after | 172 | 304 | 466 | 476 | 845 | 928 | 839–932 | 1938 | 311 |
| 1366 Light cold before | 246 | 584 | 1001 | 1063 | 1231 | 1701 | 1206–1931 | 1817 | — |
| 1366 Light cold after | 133 | 412 | 588 | 609 | 743 | 985 | 965–1523 | 1103 | — |
| 1366 Light warm before | 195 | 316 | 419 | 424 | 513 | 843 | 745–1318 | 963 | 944 |
| 1366 Light warm after | 174 | 288 | 400 | 411 | 511 | 725 | 666–741 | 835 | 1089 |

## Playback and main thread

| Case | App FPS | Acks/s | P95 gap ms | Drift ms | Tasks ms | JS ms | Long tasks | Heap MiB | Summary | All frames | Runtimes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 393 Matter cold before | 28.6 | 25.7 | 62 | 3.1 | 7710 | 2748 | 11 | 12.7 | 2 | 2 | 2 |
| 393 Matter cold after | 30 | 26.2 | 49.9 | -1.8 | 5821 | 2134 | 12 | 12.1 | 1 | 1 | 1 |
| 393 Matter warm before | 30.5 | 24.2 | 49.2 | -1.5 | 5591 | 1793 | 9 | 20.1 | 2 | 2 | 2 |
| 393 Matter warm after | 30.6 | 26.7 | 45 | 1.6 | 4368 | 1406 | 9 | 19.3 | 1 | 1 | 1 |
| 393 Light cold before | 22.4 | 24.4 | 99.7 | 3.7 | 14433 | 5614 | 24 | 11.9 | 2 | 2 | 2 |
| 393 Light cold after | 30.3 | 29.2 | 51.1 | 1.1 | 5569 | 2039 | 11 | 10.4 | 1 | 1 | 1 |
| 393 Light warm before | 20.7 | 24.1 | 99.9 | -1.3 | 6024 | 1841 | 11 | 19 | 2 | 2 | 2 |
| 393 Light warm after | 30.2 | 29.2 | 44 | 4.3 | 3754 | 1271 | 7 | 18.3 | 1 | 1 | 1 |
| 1366 Matter cold before | 30 | 24.6 | 36.7 | -1.4 | 1056 | 378 | 2 | 13.1 | 2 | 4 | 4 |
| 1366 Matter cold after | 30 | 24 | 36.5 | -0.2 | 1117 | 399 | 2 | 11.6 | 1 | 3 | 2 |
| 1366 Matter warm before | 30.2 | 24.9 | 35 | -2.8 | 861 | 259 | 0 | 21.7 | 2 | 4 | 4 |
| 1366 Matter warm after | 30.1 | 23.8 | 35.3 | -2.9 | 770 | 224 | 0 | 19.5 | 1 | 3 | 2 |
| 1366 Light cold before | 28 | 29.1 | 42.3 | 6.3 | 941 | 353 | 2 | 13.3 | 2 | 4 | 4 |
| 1366 Light cold after | 28 | 29.1 | 36.6 | 4.8 | 892 | 325 | 1 | 11.4 | 1 | 3 | 2 |
| 1366 Light warm before | 27.1 | 28.6 | 45.1 | 0.3 | 718 | 233 | 0 | 20.6 | 2 | 4 | 4 |
| 1366 Light warm after | 28.7 | 29.5 | 36.5 | 2.8 | 624 | 204 | 0 | 17.4 | 1 | 3 | 2 |

Medians of three. Data, runtime and resources are player lifecycle events. First frame is the first render acknowledgment from the opening Summary. Audio is the first observed output signal. Drift is the last sampled signed clock drift. Switch measures a warm scroll to an advancing acknowledgment for the other production. Rows are named for the outgoing Flow. Acknowledgments are distinct from the app FPS counter and do not guarantee physical presentation. Gaps are measured between acknowledgments. The observation window extends at least 3.6 seconds past the third acknowledgment. CDP TaskDuration and ScriptDuration are top-level target counters, including earlier work on warm navigation where Chrome retains counters. Heap is sampled without forced collection. The trials file reports parent resource timing only in transferKiB. The scripts arrays separately record trace initiator, encoded runtime bytes and request duration in ms. Do not add the two columns because the host fetch is already included after the change.


## Interpretation

Cold median startup improved in all four groups. The large Light mobile change is especially sensitive to two slow baseline data-ready events. It cannot be credited entirely to the renderer. The mobile opening still spends seconds before the player sees the definition, followed by resource and audio work. TTFB is the first response byte, not the end of streamed route data. Cold desktop Matter audio signalled 175 ms later despite an earlier first image. Measured signed drift remained small. The output probe cannot establish perceived lip sync or audible quality on physical devices.

Prepared switching is mixed. The reference could resume a previously mounted player. Now the code, resource graph, audio and visual state must be initialized in isolation. The idle prefetch saves a definition request but does not pre-render the visual. Mobile Matter to Light increased from 514 to 712 ms and Light to Matter fell from 3609 to 1585 ms. Desktop switches took 311 and 1089 ms. An observed switch should not be interpreted as a confirmed prefetch hit.

### Runtime transfer and attribution

The reference mobile traces show two parser-initiated requests from separate opaque documents with 281,339 encoded bytes each. Both are Summaries. No mobile Exploration was opened. Desktop showed four authored frames with three runtime requests. The updated cold traces each have one script-initiated request of 280,943 bytes. That removes 281,735 bytes on mobile and 563,074 bytes on desktop in these traces. The reference asset is missing from the top-level Resource Timing and Lighthouse network lists. This makes simple parent-only transfer comparisons misleading.

Mobile script evaluation after the change took 97 ms for Matter and 124 ms for Light in the two traced startups. Their nested V8 compile slices were 56 and 70 ms, followed by 41 and 53 ms running the bundle. Inline delivery trades away external script streaming compilation. The bundle still statically imports Three.js and controls. Canvas scenes do not construct a WebGL renderer by default. Splitting the bundle would require resolving synchronous runtime imports before activating code, including code in resources. No unmeasured split or quality reduction was applied.

An earlier loaded-machine Light trace recorded a 148.865 ms EvaluateScript slice with 139.188 ms in MinorGC, mostly parallel scavenge roots. This did not recur in the sequential comparison. The longest mobile minor collections went from 7.8 and 11.9 ms to 3.9 and 5.5 ms. Total minor collection time in the captured windows went from 45.2 and 64.6 to 23.6 and 33.9 ms. No major GC event was observed in these eight traces. In the desktop traces, profiler initialization itself accounted for 141–163 ms inside the longest script events. These observations do not identify the cause of every historical deployed 150 ms task.

The GPU process recorded aggregate raster slices of 1422 → 1264 ms for Matter and 912 → 557 ms for Light on emulated mobile. Layout went from 816 → 958 and 954 → 880 ms respectively. These are sums of trace slices across threads over different startup windows. They are not wall-clock savings or GPU memory measurements. The browser reports no reliable per-production GPU byte total here.

## Lifecycle and fixtures

The mixed SVG, Canvas, raw WebGL and Three.js fixture soak traversed 36 entries forward, backward and forward, with ten alternating wheel inputs per round. All 108 scheduled activations advanced, with zero page errors. A DOM observer saw at most one mounted Summary and two total iframes including the pristine standby. Rapid wheel inputs were additional stress, not counted as 30 successful selections. In the self-driven animation fixture only the active card had a sandbox, and the sampled canvas changed before and after navigation.

| Round | Median / worst advancing ms | Heap after GC MiB | DOM nodes | Listeners | Host interval p50 / p95 ms |
| --- | --- | ---: | ---: | ---: | --- |
| 1 | 615 / 1032 | 8.4 | 1823 | 416 | 16.7 / 33.4 |
| 2 | 835 / 1201 | 9.3 | 1822 | 430 | 16.7 / 33.4 |
| 3 | 791 / 2125 | 9.5 | 1822 | 430 | 16.7 / 50.0 |

The fixture runs overlapped other validation, unlike the published comparison. Use them for lifecycle evidence. These counters cover the inspected target, not all browser processes. They show bounded rendering slots in this run and do not establish a permanent memory plateau. Audio node totals, worker callbacks, GPU allocation and physical frame presentation were not directly measured.

| Fixture | Two cold first frames in ms | Two prepared advancing frames in ms |
| --- | --- | --- |
| SVG | 1355, 1140 | 201, 177 |
| Canvas | 1723, 1776 | 388, 181 |
| Raw WebGL | 1335, 1131 | 178, 178 |
| Three.js | 2737, 2235 | 271, 334 |

## Screenshots

| Published Flow | Mobile | Desktop |
| --- | --- | --- |
| Nature of Matter | [Before](before-393-nature-of-matter.png) · [After](after-393-nature-of-matter.png) | [Before](before-1366-nature-of-matter.png) · [After](after-1366-nature-of-matter.png) |
| The Weight of Light | [Before](before-393-the-weight-of-the-light.png) · [After](after-393-the-weight-of-the-light.png) | [Before](before-1366-the-weight-of-the-light.png) · [After](after-1366-the-weight-of-the-light.png) |

Images are live playback at different clock positions. They verify composition and interface placement, not pixel identity.

## Lighthouse

Lighthouse 13.8.0 against the local Nature of Matter direct URL. Three performance-only audits per condition, using the standard mobile simulation or desktop preset. Parentheses give the observed range. [Numerical audit records](lighthouse.json) include individual breakdowns.

| Profile | Score | TBT ms | Main thread ms | FCP / LCP ms | Speed Index ms | Long tasks |
| --- | --- | --- | ---: | --- | ---: | ---: |
| Mobile before | 76 (69–81) | 628 (374–1439) | 4583 | 1377 / 1377 | 4575 | 13 |
| Mobile after | 64 (63–64) | 1318 (1111–1333) | 4276 | 1376 / 1376 | 4038 | 15 |
| Desktop before | 100 (99–100) | 60 (33–62) | 1179 | 386 / 386 | 942 | 1 |
| Desktop after | 99 (97–99) | 75 (73–129) | 1096 | 387 / 387 | 835 | 1 |

Mobile blocking regressed. Median mobile script evaluation fell from 2245 to 1779 ms and style/layout from 818 to 606 ms, while Other rose from 1196 to 1659 ms. Two updated reports contained unattributed 788–789 ms tasks. A separate diagnostic run with trace saving enabled did not reproduce that exact event. It showed a 137 ms main-target task containing 130 ms of microtasks, plus a 232 ms iframe HTML parse with 225 ms of script evaluation, including 67 ms of compilation. Separate GPU tasks overlapped page activity. These cannot be summed into the Other category. The deployed 13 s Other figure and deployed 150 ms tasks remain unverified without the original trace. No deployed or physical-device numbers are inferred from local audits.

The desktop score target was met locally. The mobile score, TBT, main-thread and first-frame targets were missed. The text LCP precedes programmable playback. The next experiment should compare streamed, self-contained core and Three-capable bundles against inline delivery, measuring compile stalls, dependency resolution across resources, transfer and switching together. The current policy retains the full engine in every clean realm.

## Verification scope

The final CSS adjustment applies only below 691 px height or at most 350 px width. It followed the timing comparison. The final production build passed geometry checks at 320×568, 360×640, 390×780, 412×915, 768×1024, 844×390, 1024×768, 1280×720, 1440×900 and 1920×1080. Summary ratio was within 0.001 of 0.8, both visible panels had equal dimensions and the document did not overflow. At 320×568 the Summary went from 69×86 to 164×205 after tightening short-screen spacing. The 844×390 landscape case still provides only about 93×116 for each panel. Fine detail is difficult to read there.

[Small phone](layout-320.png) · [Dark theme](layout-390.png) · [Tablet](layout-768.png)

The local browser fixture exercised wheel, touch, keyboard, chevron, seek, centre tap, audio controls, subtitle and Library navigation, retained mobile Exploration, desktop Exploration, pagination, filters, guest and simulated account history, Journey and Studio. It verifies disconnection of the previous iframe, loss of a window marker on replacement and return to the saved position. The fixture now supports the existing Studio v2 save RPC and Library link semantics. No real account or hosted write was used. Interactive Timeline and branch behavior were covered by automated tests. No additional published cinematic or interactive checkpoint Flow was available in the observed public sitemap. Physical touch hardware, assistive technology, sustained thermal behavior, real account writes, explicit audio-node leak counts and GPU memory remain unverified.

## Regression results

Production build and TypeScript passed. The final focused suite with Chrome enabled passed 175 tests across 19 files. The broader suite reported 575 passes, 10 skips and one failure. The same empty-answer test in tests/ai-refinement.test.ts failed with GraphRecursionError on the archived d7d6bf0 reference, where the other 40 AI refinement tests passed. No AI orchestration code was changed.

The viewport probe runs with `node scripts/bench/flow-published.mjs after --verify-layout` and FLOW_LIGHTHOUSE unset. The raw browser logs remain in the ignored workspace cache.
