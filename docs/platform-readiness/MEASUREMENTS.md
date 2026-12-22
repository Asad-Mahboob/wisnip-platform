# Local evidence

Production builds on the same Windows workstation with installed Chrome. Baseline 1177e9e versus this branch. Both builds passed npm run typecheck and npm run build. The second typecheck also passed --noUnusedLocals --noUnusedParameters. The separate strict baseline scan reported seven unused declarations. React Router upgrade notices, bundle warnings and annotation warnings remain. No claim about hosted speed or cost.

## Guest Home

scripts/bench/home.mjs against the same loopback Supabase fixture, published Home snapshot with The Scene Beyond Seen and two Flows, same original and prepared WebPs. Three Lighthouse trials per profile per build, performance and accessibility categories, desktop preset and default mobile simulation. Independent medians, milliseconds except CLS, score and bytes. Browser work overlapped regression runs on both builds and the extra compiler scan during baseline. Differences this small do not demonstrate a speedup.

| Profile | Score | Accessibility | FCP | LCP | Speed Index | TBT | CLS | Bytes |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Desktop before | 99 | 100 | 708 | 788 | 708 | 0 | .00010 | 293232 |
| Desktop after | 99 | 100 | 621 | 765 | 689 | 0 | 0 | 293181 |
| Mobile before | 90 | 100 | 2362 | 3238 | 2362 | 29.5 | 0 | 293230 |
| Mobile after | 90 | 100 | 2365 | 3208 | 2365 | 23.5 | 0 | 293180 |

* Cold Chrome resource timing including navigation, 34 entries both builds. Desktop 1366 transferred 290278 → 290226 bytes. Phone 393 and tablet 768 each 275916 → 275864. JS paths 147604 → 147602. No measured canvas context, AudioContext, iframe or download of visual runtime, character extension, transpiler, validation worker or Kokoro. Vercel analytics script URLs can return local 404s. Resource timing entries include browser activity and are not counts of billed invocations.
* Separate server fetch and Sharp toBuffer probe, three fresh production processes per build, robots readiness first, three visits per process. Navigation responseStart first visits 522/564/375 → 298/300/975 ms. Second visits 60/283/67 → 39/38/53. Third visits 568/70/79 → 26/37/61. Cold median 522 → 300, worst 564 → 975. Treat variance as load-sensitive. Both builds had 8 public/wisnip RPC requests and 1 storage read on each first visit, 6 and 0 on revisits, zero Sharp conversions across 18 visits. Fixture RPCs only, no live SQL counts or function cold boot timing.
* Uncompressed asset bytes from production files before → after. Client entry 182641 unchanged, visual runtime 1048191 unchanged, character extension 91476 → 91451, TypeScript transpiler 3581028 unchanged, Kokoro worker 2309434 unchanged, validation worker 117287 unchanged. Do not sum these as initial page weight.
* PNG files byte-identical across builds at 360, 393, 768, 1024, 1366 and 1920. One copy per selected pair retained. [Desktop](home-1366.png) · [Tablet](home-768.png) · [Phone](home-393.png). Desktop CTA and metadata remain legible. On the phone the next horizontal card peeks in and the floating navigation sits over the lower footer region. Verify access at maximum scroll and enlarged text.

## Route and test results

* Full Vitest with two workers, 60 s default timeout, local Chromium and export tooling. Baseline 650 passed, 9 skipped and one persistent-silence GraphRecursionError. After 652 passed and 9 skipped across 71 files (67 passed, 4 skipped). Additional focused run of ai-refinement and video-export passed 45/45, including 12-frame H.264/AAC smoke and cancellation. The short MP4 took 3.73 s for 0.40 s of video. It gives no long-form throughput guarantee. Live AI and optional voice synthesis are outside this result.
* Local tests include database migrations and RLS fixtures, duplicate draft and revision checks, Home history and publication, permission tests, visual transport, character ownership, interaction validation, Studio edits, Flow browser gestures and a long Journey fixture at 2670 s. Guest login redirects do not test an actual account login.
* Additional guest browser smoke using a temporary extension of scripts/bench/public-fixture.mjs with an index, text-only Library entry, subject and topic. 18 navigations each at 1366, 768 and 360. Library, entry, query, Journeys, Sign in, four information pages and both taxonomy pages returned 200. Profile/settings/notifications went to sign-in, Admin to Home, disabled Clusters and missing subject/topic returned 404. No horizontal overflow, iframe/canvas or matching heavy runtime requests at the 300 ms post-load sample. No browser page errors. The first mock omitted required Library fields and index data, causing 500/404 responses. Rechecked after correcting the fixture. Invalid fixtures are excluded. This is a point sample, with no manual authenticated moderation or analytics exercise.

## Character workspace

scripts/verify/character/workspace-e2e.mjs with WISNIP_HARU=1 and WISNIP_PREVIEW_GPU=native, local mock staff session. 52/52 checks passed. One forward order under background activity. Reported stage figures, ms. FPS is the harness sample estimate around a 30 FPS target. GPU timer results are samples, not utilization.

| Actor | LOD | FPS | Interval p95 | Mean GPU | Stage triangles | Calls | Switch |
|---|---|---:|---:|---:|---:|---:|---:|
| Native | Low | 31 | 37.3 | 2.09 | 11722 | 11 | 80.8 |
| Native | Medium | 29.4 | 49.2 | 4.11 | 19274 | 11 | 90.3 |
| Native | High | 30 | 35.6 | 2.32 | 31658 | 11 | 72.5 |
| Custom | Low | 30 | 36.3 | 1.97 | 12562 | 26 | 218.6 |
| Custom | Medium | 30 | 40.1 | 2.24 | 43230 | 26 | 119.4 |
| Custom | High | 29.6 | 46.3 | 4.20 | 102266 | 26 | 179.3 |

[Native wave](native-wave.png) · [Custom wave](custom-wave.png) · [Seated](custom-seated.png) · [Studio insert](studio.png)

Checked idle, walk, seat, wave, seek replay, manual pose/reset, gaze, blink, expression, dialogue, live LOD switches, resolution round trip, resize/fullscreen, one current context and disposal. High Custom retains the 102888-triangle source sculpt. Stage metrics count rendered work. The two waves clearly differ in silhouette, hair, hands, lighting and costume. The native raised wrist reaches the preview crop and the shoulder has a sharp contour. Custom seated has no physical seat in this fixture. The straight tie and simplified fingers still need art direction for close work. No gross detachment in inspected Custom frames. Pixel differences establish response, not contact quality or frame-by-frame anatomical correctness.

## Additional verification

Nine skipped cases comprise five live AI scenarios (still, cinematic, interactive, narrated and Flow), one provider benchmark, one live interactive agent run, one unified conversation and one opt-in Kokoro synthesis test requiring model download. This leaves live tool completion, token cost, model quality and neural voice generation unverified. Encoded playback and exported audio were exercised independently. Mock staff and database tests do not cover real staff credentials.

Intel UHD, scripts/bench/public-playback.mjs --synthetic mixed, 36 seconds at 30 FPS. Both paths reached the harness completion threshold within half a second of the end, without page errors. Journey 1300 × 852 reached first acknowledgment / advance at 885 / 1125 ms from navigation. Flow 393 × 852 reached 1034 / 1193 ms. Per-scene acknowledged FPS in order (SVG, physical, raw GL, canvas, composite, standard) were 29.7/30/29.8/30/29.5/30 and 29.9/30/30/30/29.7/30. No sampled boundary frame exceeded the black or white threshold across five cuts per route. Journey presentation waits were 164/33/32/32/100 ms with no forced handover. Largest reported audio drift was 7.1 ms on Journey. A narrow desktop viewport does not measure mobile GPU throughput.

Published film [desktop](play-1366.png), [tablet](play-768.png), [phone](play-393.png). The Scene Beyond Seen exercised Watch, seek to 25 seconds, subtitles, fullscreen, exit, iframe removal, stopped acknowledgments and Resume. Original one-second naturalWidth assertion failed once. A diagnostic rerun recorded an artwork redirect and successful 1920-wide image, and the original test passed on retry. A fixed delay measured loading as failure. The original failed request had no status trace, so a transient delivery failure cannot be ruled out. The corrected test awaits decode and still fails on broken image data. For warm startup the old script cleared session storage while persistent playback lived in IndexedDB. A resumed position could satisfy the first advancement threshold immediately. Clear IndexedDB only inside the disposable benchmark origin between paired visits and require Watch now.

## Isolated startup

[Per-visit data](startup.csv) from node scripts/bench/journey.mjs readiness-clean. Five fresh browser contexts per profile, each followed by a same-context warm reload. One browser process and local server, public film reads, no other audit browser workloads during timing. This isolates browser cache state, not the OS, network or driver cache. Mobile emulates 393 × 852 with 4× CPU slowdown, 80 ms latency and 1.25 MB/s download. Desktop 1366 × 840. Watch follows hydration and a 500 ms pause.

CSV times in ms. TTFB is document responseStart. sumRequest adds manifest, scene and resolve request durations including server time, potentially overlapping. Resources, first audio clip ready, sandbox acknowledgment, first acknowledgment with playhead above 0.01 seconds and first output signal are relative to Watch. Shader poll spans the first observed WebGL completion-status query through the first positive result. This is elapsed waiting including scheduling, not measured GPU busy time. Transfer covers browser resource timing through advance, excluding navigation and potentially cross-origin opaque bytes. Heap is main target JS bytes, excluding GPU memory. earlyRequests counts matching player/production requests before Watch.

The earlier concurrent 15,284 ms observation measured initialization to visual acknowledgment. Its trace lacked shader polls. Another isolated exploratory cold start took 6462 ms from Watch including a 5591 ms poll window. On the first corrected cold desktop visit, manifest transfer and server processing took 832 ms, resources were ready at 929 ms, audio at 3782 ms, and visual acknowledgment at 8714 ms after a 7506 ms shader poll window (663 queries). Advancement followed at 8826 ms. Parallel waits overlap. The long tail reproduces without competing tests, though the full 15.3 seconds did not recur. Evidence points to shader readiness on the isolated outlier. It cannot prove the exact cause of the earlier uninstrumented stall. Character initialization was not separately observed in this opening. Do not attribute the delay to a character rig. Character setup is measured separately in the workspace. Avoid removing compilation gates or lowering art quality without a controlled driver comparison.

| Profile | TTFB | Request sum | Resources | Shader poll | First frame | Audio ready | Advance median / max | Signal | Transfer bytes | Heap MB |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Desktop cold | 427 | 128 | 227 | 22 | 547 | 1727 | 1847 / 8826 | 2747 | 747596 | 10.0 |
| Desktop warm | 218 | 2 | 176 | 22 | 360 | 1638 | 1746 / 1979 | 2612 | 1200 | 15.5 |
| Mobile cold | 203 | 254 | 785 | 22 | 983 | 3049 | 3214 / 3631 | 4060 | 747596 | 9.4 |
| Mobile warm | 155 | 3 | 722 | 22 | 905 | 3024 | 3200 / 5224 | 4073 | 1200 | 15.7 |

Independent medians unless marked max. All 20 visits advanced. Typical advancement tracks audio readiness more closely than first render. The worst warm mobile run reached audio readiness at 5176 ms and advanced at 5224 ms despite only 3 ms of measured production requests. Profile score preparation and scheduling next. No comparable corrected baseline Journey trial exists, so these results characterize the branch without claiming a Journey speedup.
The final CHECK_UI run with the decode assertion passed at 1366, 768 and 393 pixels.
