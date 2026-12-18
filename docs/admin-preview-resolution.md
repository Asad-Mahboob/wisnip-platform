# Admin resource preview resolution

The resource editor now defaults to **Standard**. Use **Adaptive** to trade pixels for speed, **High** for detailed work and **Ultra** to inspect fine edges. The selector sits beside LOD in the character toolbar and next to the turntable controls for executable resources. It changes only the local preview. It never updates the saved resource or production.

## Matched captures

Chrome rendered revision `33035c6` and the fix at 1680 × 1100, DPR 1, using ANGLE SwiftShader. The fixture reports two logical CPUs to reproduce a low initial governor tier. The same frame-zero pose, lighting, high geometry detail and camera were used within each pair. The images are screenshots of the fitted sandbox iframe.

| Before | Ultra |
| --- | --- |
| ![Face before](preview-resolution/character-before.png) | ![Face at Ultra](preview-resolution/character-ultra.png) |
| ![Full body before](preview-resolution/full-before.png) | ![Full body at Ultra](preview-resolution/full-ultra.png) |
| ![Executable character before](preview-resolution/factory-before.png) | ![Executable character at Ultra](preview-resolution/factory-ultra.png) |

At [Standard](preview-resolution/character-standard.png) the jaw, irises and fringe have fewer visible pixel steps. Ultra further resolves the lashes and hair clip. The [factory character](preview-resolution/factory-standard.png) shows the difference on the antenna, outline and chest ring. The patterned patch at the crown and small dark patches on the robot remain visible at high resolution. Overlapping surfaces and shading can produce those artefacts. The comparison does not establish their precise cause. No existing meshes, materials, face parameters or lighting were changed.

## Cause and implementation

High LOD selects mesh tessellation. The old governor independently multiplied the renderer's requested pixel ratio by the low tier's 0.5 render scale and a display factor capped at one. This could shrink the buffer even when CSS enlarged the iframe. Low quality also suppressed the existing antialias request. The character stage requested its own DPR and the factory renderer used Three's default ratio of one.

The two resource previews now pass a host-only viewport setting. The display host supplies DPR because the opaque frame sometimes reported 1 when the host reported 2. The sandbox computes one absolute drawing-buffer ratio from the fitted CSS scale, host DPR and multiplier. It substitutes this ratio for the renderer request in the editor. This avoids counting DPR twice. A display density change or a resized viewport refreshes even a paused frame. Fixed modes ignore adaptive resolution reductions. Adaptive mode still uses the active render scale. The existing geometry selector continues to choose the character mesh. Code factories choose their own geometry, so the executable test fixture uses a segment-count parameter.

Buffers are limited to 4,096 pixels per side and 8,000,000 pixels in total, preserving aspect ratio. Large fullscreen views may therefore render below the requested multiplier. With four MSAA samples even a single eight-megapixel colour and depth pair can require roughly 256 MB before resolve surfaces and other allocations. This is a sizing estimate, not measured VRAM.

Both preview renderers already request antialiasing when constructed. WebGL context attributes are immutable, so the editor honours that request from the start, including Adaptive. A mode change resizes the existing buffer and redraws. It needs no replacement WebGL context, new asset preparation or new camera. Existing open previews should be reloaded once to acquire the new context. Browser and GPU support determine the actual MSAA level.

The LOD selector sends inspection input to the existing session. A detail change replaces the stage's actors and WebGL renderer while retaining the inspection orbit, pan, zoom and camera reset token. The production clock continues running. Editing the document still creates a new session and restores its playhead. Only resource previews run the extra page-hide cleanup. This handles iframe removal when a queued disposal message cannot reach the sandbox.

## Measured drawing buffers

These first measurements used SwiftShader. The portrait stage was 720 × 900 displayed at 583.2 × 729 CSS pixels. The executable resource stage was 960 × 540 displayed at 1,146 × 644.625 CSS pixels. Both retained these CSS dimensions as resolution changed. WebGL returned zero samples before the fix and four samples for every tested editor mode afterward. Buffer dimensions below come from the WebGL context. Three rounds down to whole pixels.

| Mode | Mirei DPR 1 | Mirei DPR 2 | Factory DPR 1 | Factory DPR 2 |
| --- | ---: | ---: | ---: | ---: |
| Before, low tier | 295 × 369 | — | 480 × 270 | — |
| Adaptive, low tier | 291 × 364 | 583 × 729 | 573 × 322 | 1,146 × 644 |
| Standard 1× | 583 × 729 | 1,166 × 1,458 | 1,146 × 644 | 2,292 × 1,289 |
| High 1.5× | 874 × 1,093 | 1,749 × 2,187 | 1,719 × 966 | 3,438 × 1,933 |
| Ultra 2× | 1,166 × 1,458 | 2,332 × 2,916 | 2,292 × 1,289 | 3,771 × 2,121 |

The original measured buffer-to-stage ratios were 0.410 and 0.500. Standard at DPR 1 yielded 0.810 and 1.194. These correspond to about one drawing pixel per displayed CSS pixel. Ultra at DPR 2 on the factory hit the area limit at approximately 3.29 drawing pixels per CSS pixel. [Baseline data](preview-resolution/before.json) · [DPR 1](preview-resolution/playback.json) · [DPR 2](preview-resolution/retina.json)


## Intel UHD hardware comparison

The browser reported Intel UHD Graphics 0x00009B41 via ANGLE Direct3D 11. The test forces two logical CPUs to exercise a low governor tier (render scale 0.5). It keeps the same 1680 × 1100 window, CSS dimensions, High character LOD, 64 factory segments and face framing across revisions. Each DPR has one reference run per asset on `33035c6`, which had no resolution selector. Compare all four modes to the Before row in their own group.

Each playback starts at zero with 500 ms warmup. FPS counts sandbox render acknowledgements over five seconds. Frame times are intervals between acknowledgements in milliseconds. They include scheduling and messaging. GPU time is the mean of available WebGL timer samples. A short run near the playback cadence can hide differences in GPU workload. These measurements do not establish sustained throughput, physical presentation rate or a speedup across machines.

| Preview | DPR | Mode | Buffer | MP | FPS | p50 / p95 ms | CPU¹ / GPU ms | Calls / triangles | Programs / buffers / textures |
| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Mirei | 1 | before | 295 × 369 | 0.11 | 30 | 33.2 / 37.7 | 3.04 / 1.83 | 12 / 37272 | 8 / 72 / 5 |
| Mirei | 1 | adaptive | 291 × 364 | 0.11 | 30.2 | 33.2 / 39.5 | 3.51 / 2.45 | 12 / 37272 | 8 / 72 / 5 |
| Mirei | 1 | standard | 583 × 729 | 0.43 | 30 | 33.3 / 34.6 | 1.85 / 6.72 | 12 / 37272 | 8 / 72 / 5 |
| Mirei | 1 | high | 874 × 1093 | 0.96 | 30 | 33.4 / 36.4 | 2.31 / 13.33 | 12 / 37272 | 8 / 72 / 5 |
| Mirei | 1 | ultra | 1166 × 1458 | 1.70 | 30 | 33.3 / 37.2 | 3.19 / 20.57 | 12 / 37272 | 8 / 72 / 5 |
| Factory | 1 | before | 480 × 270 | 0.13 | 30 | 33.4 / 34.5 | 0.85 / 0.32 | 15 / 44288 | 1 / 60 / 5 |
| Factory | 1 | adaptive | 573 × 322 | 0.18 | 30 | 33.3 / 35.1 | 0.68 / 0.65 | 15 / 44288 | 1 / 60 / 5 |
| Factory | 1 | standard | 1146 × 644 | 0.74 | 30 | 33.3 / 37.2 | 1.31 / 2.28 | 15 / 44288 | 1 / 60 / 5 |
| Factory | 1 | high | 1719 × 966 | 1.66 | 30 | 33.4 / 43.7 | 0.67 / 3.52 | 15 / 44288 | 1 / 60 / 5 |
| Factory | 1 | ultra | 2292 × 1289 | 2.95 | 30 | 33.4 / 37.9 | 0.52 / 6.28 | 15 / 44288 | 1 / 60 / 5 |
| Mirei | 2 | before | 720 × 900 | 0.65 | 30 | 33.2 / 38.1 | 4.78 / 6.12 | 12 / 37272 | 8 / 72 / 5 |
| Mirei | 2 | adaptive | 583 × 729 | 0.43 | 30.2 | 33 / 36.8 | 2.19 / 6.26 | 12 / 37272 | 8 / 72 / 5 |
| Mirei | 2 | standard | 1166 × 1458 | 1.70 | 30 | 33 / 49.3 | 5.94 / 14.44 | 12 / 37272 | 8 / 72 / 5 |
| Mirei | 2 | high | 1749 × 2187 | 3.83 | 24.4 | 40.4 / 54.7 | 7.38 / 29.69 | 12 / 37272 | 8 / 72 / 5 |
| Mirei | 2 | ultra | 2332 × 2916 | 6.80 | 15.2 | 60.8 / 101.9 | 3.79 / 51.62 | 12 / 37272 | 8 / 72 / 5 |
| Factory | 2 | before | 480 × 270 | 0.13 | 30 | 33.3 / 37.2 | 0.73 / 0.3 | 15 / 44288 | 1 / 60 / 5 |
| Factory | 2 | adaptive | 1146 × 644 | 0.74 | 30 | 33.4 / 38.4 | 0.73 / 1.7 | 15 / 44288 | 1 / 60 / 5 |
| Factory | 2 | standard | 2292 × 1289 | 2.95 | 30 | 33.3 / 37.1 | 0.66 / 5.87 | 15 / 44288 | 1 / 60 / 5 |
| Factory | 2 | high | 3438 × 1933 | 6.65 | 30 | 33.3 / 33.8 | 0.61 / 10.55 | 15 / 44288 | 1 / 60 / 5 |
| Factory | 2 | ultra | 3771 × 2121 | 8.00 | 29.6 | 33.7 / 55.7 | 4.02 / 15.25 | 15 / 44288 | 1 / 60 / 5 |

¹ CPU is the mean elapsed sandbox render-to-commit time, including any waits. This is a proxy for main-thread cost. [Hardware samples and statistics](preview-resolution/intel.json) include GPU sample counts, percentiles, host and sandbox DPR, CSS size, display scale, governor scale, MSAA and exact pixel counts. Draw metrics count GL submissions in the last observed frame. Allocations count cumulative WebGL object creations in the iframe at measurement time. All hardware cases used one context per preview, with zero samples before and four after. Buffer storage can grow on resize without creating new GL objects.

## Reproduction

Build with `npm run build`. Run `node scripts/verify/character/workspace-e2e.mjs <output-directory>` with these environment variables in separate runs. Use a new directory per run.

- Set `WISNIP_PREVIEW_GPU=native` for system graphics. Omit for SwiftShader. Verify the actual renderer in the JSON.
- Set `PREVIEW_DPR` to 1 or 2. Set `WISNIP_PREVIEW_CHECK` to `playback` for timings or `layout` for controls, resizing and navigation.
- For the reference build, set the check to `before` and append the path to a separately built checkout of `33035c6`. The current harness serves that build with the same mock and assets.
- Omit the check variable for the normal workspace regression run. The Productions list RPC returns an empty array. No live backend is needed.

## Interpretation

Standard maintained 30 FPS for both fixtures at both DPRs. At DPR 2 the character's mean GPU time increased from 6.12 ms before to 14.44 ms at Standard. The p95 frame interval rose from 38.1 to 49.3 ms. High fell to 24.4 FPS and Ultra to 15.2 FPS. Use Standard for playback on this GPU and Ultra for paused close inspection. The simpler executable fixture averaged 29.6 FPS at the area limit. The first Adaptive timing at DPR 1 was close to the end of another workspace verification run. Small timing differences should be treated cautiously.

## Verification

- **Passed** Production build, TypeScript, 152 focused tests in 16 files and 24 workspace browser checks. The two reference runs passed 6/6 each. Both hardware playback runs passed 44/44, including explicit disposal.
- **Passed** The public Flow and Journeys fixture catalogues loaded without requesting the character extension. The shared visual bundle grew by 220 gzip bytes and the separately loaded character extension by 141 gzip bytes relative to the reference (LF-normalized, Node gzip).
- **Unverified** Driver VRAM reclamation timing, long-session leaks, physical frame presentation, real backend cold starts and other hardware. JavaScript can check context loss and object creation counts but cannot directly measure driver allocations. Generic resources own their mesh parameters. The test changes segments before exercising resolution controls and does not guarantee playback continuity across arbitrary source or parameter edits.
- **Passed** The [layout and navigation checks](preview-resolution/navigation.json) passed 58/58 at each DPR, including Visual, Split, fullscreen, window resizing and assistant resizing. The initial DPR 2 test failed both drags. Windows Chrome cropped the emulated iframe and the pointer missed the canvas. Matching the browser process scale to the page DPR restored the full view. Both canvases received real pointer movement and changed their rendered image. The hardware table uses the repeated DPR 2 benchmark with this correction.
- **Passed** Eight resolution switches at low detail preserved the exact rotated screenshot, paused position, context and allocation counts for each fixture. After forced GC the JS heap grew by 63,280 and 87,544 bytes for Mirei at DPR 1 and 2, and 29,988 and 30,212 bytes for the factory. These are short-run deltas.
- **Passed** Five further LOD changes through Medium, High and Low preserved time, released each old context and returned to an identical low-detail image. Playback advanced through a resolution change on both paths and a character LOD change. Pause and seek responded afterward.
- **Passed** While playing, navigation to Productions triggered context loss on every observed WebGL2 context in the active sandbox. Chromium detached the frame. Render acknowledgement counts remained unchanged for 650 ms after settling for 650 ms. Explicit sandbox disposal also removed the canvas and lost the context.
- **Failed** The browser-enabled full suite finished with 636 passed, 9 skipped and 1 failed. The existing persistent-empty-reply test in `tests/ai-refinement.test.ts` hit LangGraph's recursion limit of 25. Flow, Studio and long Journey playback passed on this run, including the checks for absent editor resolution overrides. An earlier run timed out clicking Journey Pause.
