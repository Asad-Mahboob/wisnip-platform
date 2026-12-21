# Journey viewing and startup

Local production builds, 20 December 2026. Baseline 5971c6a. Primary publication The Scene Beyond Seen, 1280 × 720, 30 fps, 417 seconds. [Per-run measurements](journey-viewing/timings.json) use milliseconds except heap (MiB), bytes, fps and drift (signed ms).

## What held playback

The old Watch action mounted a paused player. The first diagnostic attempt had a genuine frame at about 8.6 s after Watch and remained at zero at 12 s. The old control required a second Play action. In addition, the master clock correctly waited for the imminent audible clip. The soundtrack starts at frame zero. Narration starts at frame 720 (24 s). The first synthesized note starts at 0.9 s. A rendered black opening, a moving playhead, scheduled audio, and a nonzero master signal are four distinct events.

The main recurring cost was rendering 127 seconds of procedural stereo audio, with 617 oscillators connected up front. An isolated Chrome replay at 48 kHz compared every sample from the same notes rendered in one graph and with staggered scheduling. Wall time fell from 31,856 to 1,850 ms and the maximum absolute difference over both channels was 5.96e-8. This is a single diagnostic comparison. The new code schedules four-second groups on a single suspended offline timeline. A guard before each new batch accommodates render-quantum rounding. Attack, decay, release, overlap, panning and sample offsets remain on the original timeline. Disposal stops scheduling additional voices. Web Audio cannot close an offline context mid-render, so aborted work can finish silently. Short and sparse compositions keep the existing path.

The visual path had separate costs. The detail loader authorizes the publication, validates the whole snapshot and extracts accessible text for SEO. It still needs that full snapshot. Previously the manifest forced compilation of all scenes and carried the first even for late seeks. The runtime also prepared every resource before visual mount, including the 24 narration references on this film. The client already validated in a worker and Flow already supplied the shared sandbox host, verified runtime bytes and cancellable prefetch.

## Changes and boundaries

- The detail route prepares one indexed manifest with FlowHost. The index comes from the selected revision's frame counts and the requested, history or session time. Only that scene's visual modules compile for this request. Immutable module hashes, per-entry authorization, response variants, full validation and fallback compilation remain in force. The manifest retains timing, subtitles, interactions and the complete audio schedule. Server compilation still caches within the revision.
- The runtime restores interactive state and seeks before installing the scene window. A checkpoint can redirect the initial seek. The existing window handles a missing target, cancels stale requests and retains its normal limits (four scenes, 180 seconds and a 2 MiB look-ahead threshold, with separate checkpoint outcomes). It does not instantiate a second player. Listing pages do no new work.
- Only prepared narration references unused by any visual in the full scene tree bypass eager preparation. The same registry and signed asset resolver validate them when the audio window requests them. Audio has two concurrent loads, a six-second look-ahead and a half-second imminent gate. Ordinary resources remain eager, as arbitrary executable scenes can use shared dependencies.
- A single responsive film surface holds the poster through actual visual readiness. This release has no catalogue artwork. Its bundled WebP comes from the rendered production paused at 75 s and is keyed to the immutable revision. Authored artwork takes precedence. Other releases without either use a gradient. The page preserves social actions, transcript, text, episode selection and related Flows. Watch explicitly requests playback. Timestamp links open paused. Space/K toggles and left/right seek five seconds when the surface has focus. Native form controls and interactive targets keep their own keys.

## Measurement method

Use Node 24 and installed Chrome on Windows. Build both trees with npm run build. From the revised tree run node scripts/bench/journey.mjs baseline <baseline-root> and node scripts/bench/journey.mjs final. Set RESUME_ONLY=1 with separate output names baseline-resume and resume for the 135 s second-scene check. CHECK_UI=1 exercises the live publication without CPU throttling. Local raw output stays under node_modules/.cache/journey-<name>. The tests do not require production writes.

Five fresh contexts per profile, each followed by a new warm document retaining browser cache. Session position is cleared to keep the opening identical. The server and browser process persist within a build, so only the very first context exercises both a cold process and cold browser caches. Desktop is 1366 × 840. Emulated touch mobile is 393 × 852 at 4× CPU slowdown, 80 ms latency, 1,250,000 B/s down and 500,000 B/s up. These are local measurements against the configured public catalogue. Host load, driver cache and network vary. Some baseline runs overlapped diagnostic work. There is no claim of physical phone or field performance.

Watch follows diagnostics availability and a 500 ms dwell. The old page receives its required Play click when the first frame arrives. The new one needs only Watch. The first frame is the active sandbox's non-handover rendered message, excluding the poster. Advance is the next such acknowledgment observed with the displayed seek position over 0.01 s beyond the requested time. This is a conservative proxy because the slider updates at about 10 Hz. Signal is the first measured nonzero master peak while the scheduler has active nodes. The original opening trace ended 700 ms after advance, before that first note, so its signal latency is unavailable. Final traces sample for 2.3 seconds after advance. Resume uses a paused timestamp URL and explicit Play in both versions. The original resume probe mistook the seek for advancement. Its replacement requires a value over 135.01 s.

Script and V8 compilation times are CDP main-target counters through advance, including work outside the player. The heap is a JS sample, excluding GPU memory and native audio buffers. Blocking sums long-task excess over 50 ms through advance. Manifest time spans fetch start to response end, including server time or cache. Validation is the residual from both manifest availability and player initialization to the worker result. It includes parse, schema, hash verification, messaging and scheduling. A separate Node replay of the opening manifest measured first/median JSON parse 2.15/1.96 ms, schema 37.01/0.98 ms, source digest 1.87/0.20 ms and precompiled visual lookup with its own check 1.41/0.20 ms (one first and 30 repeats). This replay does not isolate browser worker CPU. WebGL calls measure synchronous submission, not asynchronous driver completion. The sandbox interval includes frame attachment, authored code, shader work and the first draw. The original sandbox instrumentation encountered an unavailable SubtleCrypto global in the opaque iframe after installing WebGL hooks. Parent diagnostics and frame messages remained available. The revised probe guards that API.

## Matched results

Medians of five visits in ms. Each cell with an arrow compares baseline → revised. Navigation times include server and the scripted delay. Watch times start at the CTA. Audio start is the Web Audio source scheduling call. Signal is measured separately.

| Profile | Navigation to frame | Watch to frame | Watch to advance | Watch to audio start | Final Watch to signal |
|---|---:|---:|---:|---:|---:|
| Desktop cold | 1,643 → 1,207 | 749 → 169 | 18,844 → 1,796 | 18,732 → 1,689 | 2,706 |
| Desktop warm | 1,463 → 977 | 586 → 131 | 16,678 → 1,715 | 16,558 → 1,606 | 2,618 |
| Mobile cold | 3,657 → 3,059 | 1,584 → 600 | 25,991 → 2,976 | 25,872 → 2,831 | 3,807 |
| Mobile warm | 3,630 → 1,773 | 1,682 → 246 | 27,706 → 2,415 | 27,562 → 2,285 | 3,295 |

The post-Watch frame targets were met at the median. The first process-cold desktop Watch still took 7,686 ms versus 11,624 ms before. Four subsequent cold contexts took 134–215 ms. Cold mobile took 496–776 ms. From navigation the cold mobile and both warm targets were missed. No profile reached the frame targets for advancing playback. The observed absolute scheduler drift at the first signal stayed within 8.4 ms in all 20 revised visits. This is internal audio clock evidence, not speaker or display latency.

| Profile | Document TTFB | Manifest | Validation window | Runtime creation | Resource phase | Sandbox to frame | Soundtrack ready from prepare |
|---|---:|---:|---:|---:|---:|---:|---:|
| Desktop cold | 230 → 272 | 87 → 197 | 43 → 30 | 1 → 1 | 163 → 7 | 133 → 106 | 18,310 → 1,638 |
| Desktop warm | 279 → 211 | 3 → 9 | 42 → 30 | 0 → 0 | 144 → 3 | 78 → 83 | 16,199 → 1,565 |
| Mobile cold | 217 → 223 | 154 → 454 | 71 → 102 | 4 → 7 | 764 → 77 | 111 → 148 | 25,177 → 2,558 |
| Mobile warm | 351 → 204 | 4 → 3 | 148 → 38 | 2 → 2 | 986 → 30 | 118 → 101 | 27,014 → 2,175 |

The opening manifest remains 67,190 encoded bytes. Prefetch can contend with player chunks and took longer cold. It overlaps the watch decision. On the first final visit the soundtrack was ready at 5,034 ms from navigation, while sandbox attachment at 2,773 ms was followed by the first frame at 10,029 ms. The authored renderer builds a tiled floating-point map and a per-frame lookup shader. In that visit the visual path dominated. Synchronous shader calls cannot isolate driver compilation from first draw and map generation.

| Profile | Script ms | V8 compile ms | Blocking ms | JS heap MiB | Canvas context calls ms | WebGL compile/link calls ms | Final GPU ms per frame | Final FPS |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Desktop cold | 231 → 186 | .89 → .89 | 0 → 0 | 9.61 → 9.05 | 6.9 → 6.1 | .3 → .2 | 5.54 | 29.89 |
| Desktop warm | 127 → 90 | .14 → .10 | 0 → 0 | 7.79 → 15.00 | 5.2 → 5.1 | .2 → .3 | 5.15 | 29.97 |
| Mobile cold | 1,347 → 1,111 | 4.00 → 4.32 | 204 → 429 | 9.91 → 8.90 | 6.1 → 6.2 | .3 → .2 | 1.19 | 30.12 |
| Mobile warm | 1,071 → 504 | .78 → .80 | 130 → 38 | 7.87 → 14.99 | 6.8 → 5.4 | .3 → .1 | 1.11 | 30.05 |

Cold mobile blocking regressed. Median blocking before Watch increased from 183 to 360 ms, with 30 → 51 ms after Watch through the frame. There was no further long-task excess between the first frame and advance on those runs. Attribution within hydration, imports and prefetch needs another controlled trace. Warm heap samples also increased. The samples were taken at different document ages without forcing garbage collection, so they do not establish retained growth. The first PCM clip occupies 48,768,000 bytes outside JS heap. GPU numbers are medians of per-run sampled GPU timers. Emulation shares the desktop GPU. The earlier baseline did not log GPU timers or FPS.

### Second-scene resume

One cold URL visit per profile per build at 135 s. Baseline shipped the opening manifest and then requested scene one. Both revised visits fetched only manifest index 1 (67,454 encoded bytes). Desktop navigation to frame was 7,598 → 6,955 ms and explicit Play to advance was 18,824 → 110 ms. Mobile navigation to frame was 5,566 → 3,287 ms and Play to advance was 20,924 → 1,538 ms. The revised desktop soundtrack was ready before Play. Desktop Play to signal was 105 ms, mobile 1,671 ms. The long cold visual delay remains visible in these results. This is a spot check, not a distribution. The timings file omits resume music spans because multiple clips load concurrently.
