# Haru rendered verification

[Geometry contract](programmable-characters.md) · [Measurements](haru-evidence/metrics.json) · [Checks](haru-evidence/checks.json)

## Balanced playback benchmark

| Character | LOD | FPS | Frame p50 / p95 ms | CPU mean ms | GPU mean / p50 / p95 ms | GPU samples | Asset / stage triangles | Stage calls |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| native | low | 30 | 33.3 / 34.9 | 0.63 | 3.06 / 2 / 12.55 | 111 | 5564 / 11722 | 11 |
| native | medium | 30 | 33.3 / 35.2 | 0.6 | 2.19 / 2.21 / 2.41 | 111 | 9340 / 19274 | 11 |
| native | high | 30 | 33.3 / 34.8 | 0.61 | 2.29 / 2.26 / 2.57 | 111 | 15532 / 31658 | 11 |
| custom | low | 30 | 33.4 / 35.5 | 1.21 | 1.86 / 1.83 / 2.25 | 112 | 12100 / 12562 | 26 |
| custom | medium | 30 | 33.4 / 34.6 | 1.05 | 2 / 1.95 / 2.42 | 111 | 43140 / 43230 | 26 |
| custom | high | 30 | 33.3 / 35 | 0.92 | 4.82 / 2.4 / 12.29 | 111 | 102888 / 102266 | 26 |

| Character | LOD | Warmup mean ms | Steady means by run, ms | Largest GPU sample ms | CPU p95 ms |
| --- | --- | ---: | ---: | ---: | ---: |
| native | low | 3.82 | 1.91, 1.97, 5.31 | 13.25 | 1.2 |
| native | medium | 2.21 | 2.21, 2.27, 2.1 | 2.69 | 1.2 |
| native | high | 2.32 | 2.34, 2.26, 2.28 | 2.9 | 0.9 |
| custom | low | 3.02 | 1.81, 1.92, 1.85 | 2.29 | 1.8 |
| custom | medium | 1.92 | 2.03, 1.92, 2.03 | 2.65 | 1.6 |
| custom | high | 2.33 | 3.72, 2.21, 8.53 | 12.78 | 1.5 |

### What the timings mean

The Intel UHD Graphics 0x00009B41 run used Chrome with ANGLE D3D11, Standard resolution at DPR 1, a 583 × 729 drawing buffer and four MSAA samples. Both characters played the same idle clip, full body, front view, studio lights, starting from zero. Native ran first. Each used Low–Medium–High, Medium–High–Low and High–Low–Medium so every level occupied every position once. Each selection built a new stage. The profiler waited for matching diagnostics and 550 ms of settling, then separated the first two seconds of playback from seconds 2–7. All 18 windows delivered 150 diagnostics each. The regression suite ran separately from profiling.

CPU is the mean of the summed character update and Three render-submission durations per frame. These elapsed times exclude most application work and are not CPU utilisation. Frame intervals use arrival times in the parent, excluding gaps between trials. The GPU result is asynchronous WebGL elapsed time from the sandbox, sampled every fourth frame when available. It excludes display scanout. The first table pools the three trials without trimming. The second reports GPU timing except for the last column. The 30 FPS playback cap limits what FPS differences can reveal.

[Raw time series](haru-evidence/profile.json) · [Profiler checks](haru-evidence/profile-checks.json). Each frame tuple holds relative arrival time, update duration, submission duration and program count. GPU tuples hold relative result arrival and elapsed time, in milliseconds. Times start at the first playback diagnostic. Results may arrive several frames after execution.

### Why Low occasionally looked slower

**The earlier ranking can be reproduced by changing only the measurement window.** Re-slicing the same Custom Haru samples over 0.8–5.8 seconds (the earlier warmup convention) gives Low 2.17 ms, Medium 1.97 ms and High 4.03 ms. During the second Low trial, four readings between 1.05 and 1.59 seconds exceeded 8 ms. That trial averaged 2.95 ms in the earlier window and 1.92 ms in the later one. With the full two-second warmup, the three Low means were 1.81, 1.92 and 1.85 ms. The final Low median was below both Medium and High. The archived runs contain means only, so the exact cause of each earlier spike cannot be reconstructed.

- **Shader setup:** Every native switch issued 16 shader compile calls and eight links. Custom issued 18 and nine. No further calls occurred from the settled pre-playback snapshot through the end of any trial. The instrumented API calls rule out repeated application shader rebuilding during playback. Deferred driver work and GPU frequency changes were not measured.
- **Warmup and scheduling:** Spikes also occurred after warmup. Eleven of 111 native Low samples and 30 of 111 custom High samples exceeded 6 ms, concentrated in bursts. These raise the respective means to 3.06 and 4.82 ms despite medians of 2.00 and 2.40 ms. Native Low's third trial and custom High's third trial both sustained 30 FPS. Browser scheduling affects diagnostic intervals and when asynchronous queries arrive. These counters cannot distinguish GPU contention, clock changes or driver scheduling. The GPU bursts are real elapsed-time observations and remain in the means.
- **Actual work:** Custom Low removes 88.2% of High's asset triangles. All three levels still use the same materials, 26 stage calls, nine programs, animation controls, lighting, resolution and MSAA. Reducing tessellation cannot eliminate those costs. CPU update and submission averaged more on Low in this run. This is not evidence of universal speedup. There is no additional Low-specific code path in per-frame pose or face evaluation. The sculpt scales segment counts only at construction. Medium is a reasonable working choice on this GPU. High preserves the original sculpt for close inspection.

### Repeating the investigation

Run the PowerShell command under Reproduction with `$env:WISNIP_HARU_PROFILE = "1"` for the balanced timings. Set it to `"0"` for the normal screenshot and interaction run. Add `$env:WISNIP_HARU_REVERSE = "1"` for the reversed screenshot run. Compare equal windows on the same hardware and check the reported renderer. Avoid concurrent builds or unrelated workloads while timing.

## Recovered forward order

| Character | LOD | FPS | p50 / p95 ms | Asset triangles | Stage triangles | Calls | Geometries | Update ms | Render submission ms | GPU ms | Switch ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| native | low | 30 | 33.3 / 34.6 | 5564 | 11722 | 11 | 11 | 0.22 | 0.39 | 1.86 | 61.6 |
| native | medium | 30 | 33.4 / 34.3 | 9340 | 19274 | 11 | 11 | 0.19 | 0.35 | 2.02 | 94.8 |
| native | high | 30 | 33.4 / 34 | 15532 | 31658 | 11 | 11 | 0.19 | 0.33 | 2.17 | 110.4 |
| custom | low | 30 | 33.4 / 38.5 | 12100 | 12562 | 26 | 26 | 0.31 | 0.80 | 2.38 | 73.7 |
| custom | medium | 30.2 | 33.3 / 34.3 | 43140 | 43230 | 26 | 26 | 0.27 | 0.73 | 1.84 | 82.1 |
| custom | high | 30 | 33.3 / 34.2 | 102888 | 102266 | 26 | 26 | 0.22 | 0.72 | 2.18 | 101.2 |

## Recovered reverse order

[Reverse measurements](haru-evidence/reverse-metrics.json) · [Reverse checks](haru-evidence/reverse-checks.json)

This pass selected High, Medium and Low after setting Low once for a fresh context. The first table used Low, Medium and High.

| Character | LOD | FPS | p50 / p95 ms | Asset triangles | Stage triangles | Calls | Geometries | Update ms | Render submission ms | GPU ms | Switch ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| native | high | 27.4 | 32.2 / 60.8 | 15532 | 31658 | 11 | 11 | 1.17 | 2.02 | 8.79 | 290.0 |
| native | medium | 28.4 | 32.6 / 50.3 | 9340 | 19274 | 11 | 11 | 0.87 | 1.41 | 2.42 | 153.6 |
| native | low | 29.4 | 33.1 / 47.8 | 5564 | 11722 | 11 | 11 | 0.75 | 1.21 | 2.63 | 84.9 |
| custom | high | 28.6 | 34.3 / 54.0 | 102888 | 102266 | 26 | 26 | 1.20 | 4.14 | 2.94 | 247.1 |
| custom | medium | 29.2 | 33.0 / 49.3 | 43140 | 43230 | 26 | 26 | 0.83 | 2.42 | 2.12 | 150.9 |
| custom | low | 27.6 | 31.6 / 56.1 | 12100 | 12562 | 26 | 26 | 0.88 | 3.89 | 2.75 | 132.8 |

## Rendered comparisons

| Test | Native Haru | Custom Haru |
| --- | --- | --- |
| Idle | ![Native idle](haru-evidence/native-idle.png) | ![Custom idle](haru-evidence/custom-idle.png) |
| Walk | ![Native walk](haru-evidence/native-walk.png) | ![Custom walk](haru-evidence/custom-walk.png) |
| Wave at 1.0 s | ![Native wave](haru-evidence/native-wave.png) | ![Custom wave](haru-evidence/custom-wave.png) |
| Wave at 1.3 s | ![Native wave-later](haru-evidence/native-wave-later.png) | ![Custom wave-later](haru-evidence/custom-wave-later.png) |
| Look-around | ![Native look](haru-evidence/native-look.png) | ![Custom look](haru-evidence/custom-look.png) |
| Camera gaze | ![Native gaze](haru-evidence/native-gaze.png) | ![Custom gaze](haru-evidence/custom-gaze.png) |
| Manual elbow pose | ![Native posed](haru-evidence/native-posed.png) | ![Custom posed](haru-evidence/custom-posed.png) |
| Hand-on-chest IK | ![Native hand-on-chest](haru-evidence/native-hand-on-chest.png) | ![Custom hand-on-chest](haru-evidence/custom-hand-on-chest.png) |
| Neutral | ![Native neutral](haru-evidence/native-neutral.png) | ![Custom neutral](haru-evidence/custom-neutral.png) |
| Friendly | ![Native friendly](haru-evidence/native-friendly.png) | ![Custom friendly](haru-evidence/custom-friendly.png) |
| Blink | ![Native blink](haru-evidence/native-blink.png) | ![Custom blink](haru-evidence/custom-blink.png) |
| Dialogue | ![Native speech](haru-evidence/native-speech.png) | ![Custom speech](haru-evidence/custom-speech.png) |
| Same frame without speech | ![Native silent](haru-evidence/native-silent.png) | ![Custom silent](haru-evidence/custom-silent.png) |
| Low | ![Native low](haru-evidence/native-low.png) | ![Custom low](haru-evidence/custom-low.png) |
| Medium | ![Native medium](haru-evidence/native-medium.png) | ![Custom medium](haru-evidence/custom-medium.png) |
| High | ![Native high](haru-evidence/native-high.png) | ![Custom high](haru-evidence/custom-high.png) |
| Fullscreen | ![Native fullscreen](haru-evidence/native-fullscreen.png) | ![Custom fullscreen](haru-evidence/custom-fullscreen.png) |
| Resized | ![Native resized](haru-evidence/native-resized.png) | ![Custom resized](haru-evidence/custom-resized.png) |

| Custom seated pose | Custom inserted in Studio |
| --- | --- |
| ![Seated](haru-evidence/custom-seated.png) | ![Studio](haru-evidence/studio.png) |

## Scope and setup

Both recovered runs completed with 52 checks each. The original screenshots and results remain in the local cache. Custom Haru's geometry source, control points, toon materials and rig bindings are unchanged in the follow-up profiling work.

The recovered comparison uses the same production build, local mock resource database, Chrome on Intel UHD Graphics via ANGLE D3D11, 1680 × 1100 window, DPR 1, full framing, front view, studio lighting, Standard resolution and 583 × 729 drawing buffer. Both examples use the same native idle clip at 30 production frames per second. Each trial starts at zero with 800 ms warmup and five seconds of diagnostics. The quality order is High → Low → Medium → High. The screenshots for comparing LOD use the shared look-around clip at 0.8 s.

FPS and percentiles use the arrival times of stage diagnostic messages. Counts can vary slightly around 30 from timer boundaries. Update and render submission are mean CPU-side elapsed milliseconds. GPU times use the sandbox's sampled WebGL timers. Switch time spans selecting the LOD through receiving matching stage diagnostics and includes browser automation. It does not include display scanout. Asset triangles include hidden surfaces. Stage counts reflect what Three submitted, including the backdrop, ground, shadow and any procedural outline.

## Visual and interaction findings

- Both variants render idle, walk, wave, look-around, hand-on-chest IK and manual left elbow flexion. The same native clip visibly changes the pose between 1.0 and 1.3 seconds. Returning to walk after switching clips reproduced the same pixels, with camera gaze both enabled and disabled. Resetting a manual pose also restored the frame. This checks deterministic targets. The workspace switches clips directly and does not automatically crossfade them.
- The custom wave now keeps the upper sleeve attached. A small fold remains under the raised shoulder. The hand reaches the shirt during the IK test. The seated pose uses a native embedded clip with a lowered root. There is no chair or seat collision in this fixture. The torso and trousers overlap around the hip. The fingers stay with the hand and do not articulate independently.
- Custom Haru's fitted head sphere keeps the hair in the face shot. The closed lash covers the iris during the blink. Friendly changes the mouth and eyelids. The same-time speech and silent frames show the mouth response to text-estimated visemes. No audio alignment was measured. The head group keeps the hair cap and all 15 locks attached. This short hairstyle has no simulated chains. A separate unit test covers a deterministic programmable spring chain.
- High retains the supplied spline control points and tessellation, individual locks, finger surfaces and three-step toon ramp. Lower levels reduce segment counts while keeping those features. Curves become more faceted, especially the hair silhouette. Colour and lighting differ between the native shader and the custom toon material. There is no automatic native ink pass for the custom surfaces. The face module declares its supported channels. It omits eyeHappy, browInnerUp, browAngry, mouthPout and blush.
- Native Haru retains visible angular shoulders, simplified hands and pinching at high arm raises. Its raised hand meets or crosses the top edge of the default full-body view. Use the existing wheel zoom for additional headroom. The native asset and its original proportions were preserved. No sampled still proves that every transition is free of clipping.
- Standard → Adaptive → High → Ultra → Standard retained the context and reproduced the same screenshot. Adaptive and Standard both measured 583 × 729 in this run, High 874 × 1093 and Ultra 1166 × 1458. Fullscreen enlarged the drawing buffer and a smaller window reduced it. Both characters continued playing through simultaneous clip, resolution and LOD changes. Studio inserted and rendered the custom revision from the mock library.

## Reproduction

After `npm run build`, run the following in PowerShell from the repository root. Use a fresh output directory to retain prior evidence.

```powershell
$env:WISNIP_HARU = "1"
$env:WISNIP_PREVIEW_GPU = "native"
node scripts/verify/character/workspace-e2e.mjs node_modules/.cache/haru-review
```

The script exports the pinned geometry module as a resource JSON, renders both examples, writes measurements and screenshots, checks context loss, and inserts Custom Haru into a local Studio fixture. Neither authoring nor insertion writes to a live library. Omit the environment variables for the original Mirei suite.

## Initial load and memory

Navigation through the first High diagnostic took 1,658 ms for native and 1,276 ms for custom. Network cache was disabled. The native run went first in a shared Chrome process, so these single samples include differences in startup, server and compiler state. They do not establish faster startup for the larger sculpt.

| Main-page JS heap after forced GC, bytes | Before LOD sequence | After first sequence | After four more LOD changes | After sandbox disposal |
| --- | ---: | ---: | ---: | ---: |
| Native | 14,169,712 | 14,918,424 | 14,922,880 | 14,916,400 |
| Custom | 15,299,468 | 15,952,460 | 15,954,748 | 15,951,904 |

Each sandbox created ten observed WebGL2 contexts across the test. Only one was live before leaving the stage. Explicit disposal disconnected the canvas and every observed context reported loss. The probe holds references to inspect loss. Main-page CDP heap data may exclude out-of-process frames and includes the harness. The extra four changes grew collected heap by 4,456 and 2,288 bytes. These data do not measure driver VRAM, a long-session leak rate or the cost of many simultaneous actors.

## Optimisation and regression checks

- The first native-rig integration of Custom Haru had 75 stage calls. Combining compatible opaque parts by material within the same bind space reduced that to 26, preserving the triangle counts, toon texture and separate animated features. In 12 matched before/after images, at most 20 of 425,736 RGB pixels changed per image. At most one pixel per image changed by over eight channel levels. Walk and manual pose were pixel identical. Comparisons cover idle, walk, wave, look-around, blink, seated, IK, manual pose, neutral and three LOD views.
- **Passed** The production build, TypeScript, 158 focused tests in 17 files, the original 24 workspace checks including Mirei, and 52 Haru browser checks. After batching, the standalone six-test programmable suite also passed, including a new topology and skeleton regression test. The isolated Flow, Studio and long Journey browser run passed.
- **Failed** The earlier full suite recorded 641 passed, 9 skipped and two failures. The Flow pagination assertion observed 12 titles while waiting for 24 during concurrent testing. It passed in isolation. The pre-existing empty-response AI refinement test reached the LangGraph recursion limit of 25. The follow-up investigation is below.
- **Unverified** Live database persistence, publishing, video export of this specific sculpt, audio sync against recorded speech, mobile GPU budgets, continuous motion through all possible authored poses and production-scale casts. All verification used local fixtures.

## Final verification and regression assessment

- **Passed** The locally rebuilt production app passed TypeScript, 158 focused tests, 22 profiler checks and [52 browser checks](haru-evidence/final-checks.json). All 38 PNGs in this report matched the fresh captures byte for byte. The [earlier unbatched measurements](haru-evidence/before-batching.json) show 75 stage calls and 75 geometries per LOD. Both recovered orders, the balanced trials and the final run used 26 of each with the same asset triangle counts. Compare topology and calls across those datasets. The unbatched playback used a different interval and clip.
- **Flow pagination passed on retest.** The unchanged test passed against a separately built archive of branch point `5971c6a` and previously passed in isolation on this branch. The earlier failure observed 12 entries at the first asynchronous pagination wait. Flow sets its active iframe around 51% visibility during smooth keyboard scrolling. The test could therefore initiate the next jump before the previous scroll finished. The test now waits for scroll alignment and uses an instant jump and the same 15-second polling budget as the following page. Assertions still require 24 entries and then 36 unique entries and the correct offsets. The updated test passed in isolation with the skill tests and in the full suite while the Haru browser run was active. This supports a timing-sensitive test failure. No public Flow implementation changed, and the exact original scheduling race was not captured.
- **Full suite failed on one confirmed baseline issue.** 642 passed, 9 skipped and one failed. The persistent empty-response test in `tests/ai-refinement.test.ts` failed with the same LangGraph recursion limit of 25 on the unmodified branch point and the current working tree. In `app/ai/graphs/assistant.server.ts`, the retry branch handles every empty answer before the fallback can run. It increments the nudge count without bounding that branch. The graph was left untouched. This failure is independent of Haru.
- **Review status** The programmable path is ready for local authoring and review. The full suite remains red. Keep the changes local until the baseline failure is fixed or explicitly accepted and the working tree is reviewed and committed.

## Files changed

| Area | Files |
| --- | --- |
| Document and save validation | `app/character/definition.ts`, `app/character/document.ts`, `app/resources/service.server.ts` |
| Compiler and native runtime | `app/runtime/visual/resource-compiler.ts`, `app/runtime/character/{extension,instance,programmable}.ts`, `app/runtime/character/stage.tsx`, generated `public/runtime/character-runtime.js` |
| Workspace and authoring | `app/components/admin/character-workspace.tsx`, `app/ai/tools/content-tools.server.ts`, `app/ai/skills/library/character-animation/SKILL.md` |
| Fixtures | `content/characters/haru.resource.json`, `haru-custom.resource.json`, `haru-sculpt.js` |
| Tests | `tests/flow-browser.test.ts`, `tests/programmable-character.test.ts`, `scripts/verify/character/haru.mjs`, `scripts/verify/character/workspace-e2e.mjs` |
| Contract and evidence | `docs/programmable-characters.md`, `docs/haru-verification.md`, `docs/haru-evidence/` |

