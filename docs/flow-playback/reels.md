# Flow: edge-to-edge layout and mobile main-thread work

The persistent playback architecture is unchanged:

- One active Summary sandbox.
- One standby frame, moved into place with `moveBefore`.
- An inline runtime verified by SHA-256 hash.
- The same sandbox flags.

What changed is the shape of the page and the work done on the main thread before the first Summary plays.

## Layout

- **Rows fill the scroller.** Each row fills the scroll root between the header and the navigation bar, with no padding, border or radius. Rows snap with `scroll-snap-stop: always`, so a swipe, wheel step, PageDown or the chevron moves exactly one Flow.
- **Mobile.** The stage takes every pixel above a compact caption, which holds:
  - the title, subject and topic, with a Transcript disclosure;
  - the social actions and Explore;
  - a small upward chevron.

  The caption uses dark tokens so it continues the stage. The seekbar stays 3 px at the frame's lower edge. Centre-tap play/pause and the audio control are unchanged.
- **Desktop.** Summary and Exploration are two equal panels with no gutter, sized as one block with `min(100cqw, 200cqh × ratio)`. The caption spans both panels. A 36 rem minimum keeps it usable on short landscape screens.
- **Aspect ratio.**
  - The player reports the production's `width × height` once the definition is validated. The row sets `--wp-flow-ar`, clamped to 0.4–2.5, and the ratio is cached per revision so revisits lay out correctly at once. The fallback is 4:5, which is what every current production uses.
  - VisualPreview contain-fits with `min(w/W, h/H)`, so productions are never cropped or stretched.
  - VisualPreview measures in `useLayoutEffect` before the first paint. Every earlier build painted one frame at scale 1 first, which produced a layout shift of 0.21–0.29 on mobile.
- **Chevron inset.** The chevron sits 2 px above the row's fractional bottom edge. Previously, clicking it while a snap was still settling first scrolled it into view, which snapped to the next row, and then advanced again. The browser test caught this double advance.

| Viewport | Summary before | Summary now |
| --- | --- | --- |
| 393×852 | 4:5 card inside padding and border | 393×491, full width |
| 320×568 | 164×205 | 212×265 |
| 844×390 | 93×116 per panel | 152×190 per panel |
| 1366×840 | — | 489×611 per panel, flush |

Screenshots are in [`reels/`](reels/): mobile dark and light, a small phone, landscape, and desktop light and dark.

## Mobile regression: what the traces showed

The traces were Playwright captures with V8 CPU samples at 4× throttling, filtered to the page's main thread. The long tasks attributed to Flow at `58aad89` were:

| Work | Cost (4× CPU) | Change |
| --- | --- | --- |
| Cold zod validation of the definition and resources | ~113 ms inside the init task | Validation now runs in a module worker. The runtime and registry accept `validated: true`, and the registry still checks identity and revision. If the worker fails, validation falls back to the main thread. |
| Zod schema construction at module evaluation | 74 + 78 ms | Schemas are built lazily, on first use. |
| `new AudioContext` plus audio attachment, in the same task as validation | ~90 ms | The shared context is created in its own early task. The init chain yields (`scheduler.yield`, otherwise `setTimeout`) between stages. |
| Procedural audio note scheduling | ~95 ms | Yields every 8 ms. |
| Standby iframe creation inside React's effect flush | ~85 ms | The bootstrap still starts immediately. The iframe is created in a later task. |
| First-paint layout shift | CLS 0.209 | 0, as described above. |

The server already runs the same validators, so moving client validation to a worker changes nowhere that a definition is trusted. The client still validates every definition before it reaches the sandbox.

**Not changed:** a 400 ms layout task before first paint. It is native text and font work that predates this branch. Route module evaluation and hydration also remain.

**Investigated and left alone:** an occasional opaque 150–800 ms main-thread task at about 1.3–1.6 s in Lighthouse runs. Lighthouse cannot attribute it, and it is the main source of the run-to-run spread below. In a captured trace, the renderer task's posting site is `widget_base.cc` `Shutdown`, and it overlaps a GPU-process ANGLE worker task of the same length. A trace of `d7d6bf0` shows the same pattern, at 85 ms. I tried removing the standby frame, the inline runtime and the subject avatars, but under Playwright throttling the task reproduced in only one of twelve runs, so that bisect was inconclusive. I found no application cause and changed nothing for it.

## Measurements

The runs used Lighthouse 13.8 with simulated mobile throttling on the same machine. The builds were interleaved, rotating first position, and each is a full production build served by `scripts/start.mjs`. Values are medians of six runs, with ranges in parentheses.

| Build | Score | TBT | CLS | FCP | Speed Index |
| --- | --- | --- | --- | --- | --- |
| `d7d6bf0` (before the host) | 89 (74–92) | 406 ms (335–537) | 0 | 1.38 s | 2.34 s |
| `58aad89` (host) | 71.5 (63–72) | 730 ms (695–1524) | 0.209 | 1.37 s | 1.88 s |
| This change | 85 (77–92) | 553 ms (282–1048) | 0 | 1.59 s* | 2.55 s |

\* Three of the six runs here, and one `d7d6bf0` run, had FCP around 1.8 s. That is the simulated-network variance seen in every build, not a rendering change.

An earlier five-run round produced the same pattern:

- Mobile medians: 82 / 68 / 80. TBT 409 / 940 / 803 ms.
- Desktop medians: 99 / 98 / 99. TBT 54 / 115 / 94 ms. CLS 0.067 / 0.064 / 0.

The host's mobile regression is largely recovered and its layout shift is gone, but the median TBT is still above `d7d6bf0`. The difference is the always-on sandbox bootstrap, which `d7d6bf0` deferred. The remaining spread is dominated by the opaque task above.

I measured deferring the Feed-level `host.warm()`, interleaved over six runs. It did not help: the median score was 86 with it against 85 without. The bootstrap is therefore left as it was, because it keeps the first Summary's start time.

Startup times from `scripts/bench/flow-published.mjs` (median of the three runs per Flow, with `58aad89` → this change in each cell):

| Viewport | Load | Nature Of Matter | The Weight of the light |
| --- | --- | --- | --- |
| 393 | cold | 4.39 → 4.04 s | 3.77 → 3.53 s |
| 393 | warm | 2.63 → 2.67 s | 1.98 → 2.05 s |
| 1366 | cold | 1.07 → 1.05 s | 0.91 → 0.93 s |

The desktop warm runs were within noise.

The layout probe (`flow-published.mjs after --verify-layout`) passes at 320, 360, 390, 412, 768, 844×390, 1024, 1280, 1440 and 1920 widths:

- The frame ratio matches the production ratio.
- The sandbox exactly fills the frame.
- Desktop panels are equal.
- There is no horizontal overflow.

## Tests

- `tests/production-validation.test.ts` covers four cases:
  - the main-thread fallback;
  - worker routing, and the fallback when the worker fails;
  - the runtime's `validated` option;
  - the registry's identity check under `validated`.
- `tests/flow-browser.test.ts` now covers the following:
  - The Summary frame follows the fixture's 16:9 production rather than 4:5.
  - The sandbox fills the frame.
  - Rows are edge to edge and match the scroller's height, with no border, radius or padding.
  - The Summary fills the stage in at least one dimension.
  - On desktop, Exploration is flush against the Summary.
  - Existing gestures, the chevron and isolation checks still pass.

## Refinements: subject selector, subtitles, buffering

> The overlay selector button and the pinned-Flow ratio below were superseded by the
> next section (subject row above the visual; fixed panel shapes).

- **Subject selector.**
  - The fixed subject strip is gone, so its height now goes to the stage.
  - Each Flow's visual carries one translucent button at the top left, showing the selected subject's artistic avatar and name, and the topic when one is set. It is a flat fill rather than a backdrop blur, so the composited visual under it is not re-filtered every frame.
  - The button opens a compact, non-modal panel beside it. The panel holds the same subject avatars, and below them the topics for the current subject, using the same filter URLs and pending state as before.
  - The panel closes on Escape (returning focus to the button), on a press outside it, on choosing a filter, or when the active Flow changes.
  - Only the active Flow's button is in the tab order. When a filter matches no Flows, the button appears above the empty-state message.
- **Subtitles.**
  - Authored styling is kept, with a platform floor applied as `max(var(--wp-subtitle-min), authored size)`. The floor is 1 rem (16 px) below 760 px and 1.125 rem (18 px) above.
  - Cues render in a layer that is the player's size container, so authored `cqh` sizes resolve against the player.
  - In Flow, cues sit above the seekbar's hit area and are inset clear of the audio control. On frames narrower than 22 rem, they lift above that control instead.
  - Library references in cues stay interactive.
- **Buffering.**
  - The text message is replaced by a 2.5 rem accent arc on a small translucent disc. The arc rotates with a transform animation, so it stays on the compositor.
  - The arc appears only after a stall has lasted 450 ms, so short stalls show nothing. In a slow-audio probe, the 150–170 ms stalls drew nothing and the 3–4 s stalls showed the arc.
  - The visual is not dimmed and nothing moves.
  - While a Journey scene buffers, the prerendered video keeps its last frame, paused, instead of being dropped, which used to reveal a stale coded canvas.
- **First-paint ratio for pinned Flows.** The loader already awaits a pinned Flow's definition for its transcript, so it now also returns the frame ratio, and `/flow/<slug>` paints at the right shape. Desktop CLS fell from 0.064 to 0 now that "Nature Of Matter" is published square.

Interleaved Lighthouse against `d6251a0`:

| Run | Score | TBT | CLS |
| --- | --- | --- | --- |
| Mobile, 6 runs | 86.5 → 87 | 532 → 492 ms | 0.028 → 0 |
| Desktop, 3 runs | 99 → 99 | — | 0.064 → 0 |

Screenshots in [`reels/`](reels/):

- `selector-*`: the selector button, and the panel open
- `subtitles-*`: the fixture at 390 and 1366
- `buffering-393.png`: the buffering indicator

## Final layout: subject row, fixed panels, Clusters off

- **Row structure.** Each Flow is, top to bottom:
  - a compact subject row: the Flow's artistic subject avatar, subject and topic (linking to that subject's filter), with an icon-only filter button at the right end that opens the same subject and topic selector, aligned to the button's right edge. An accent dot on the button marks an active filter;
  - the visual;
  - the caption: the title at 1.19 rem/700 (1.125 rem on phones), then the like, save and share actions, Explore on phones, Transcript when present, and the chevron.
- **Fixed shapes.** Desktop is always two equal, flush 4:5 panels, whatever the production's authored dimensions; the production contain-fits inside the Summary panel on the stage colour. On phones the frame fills the space between the subject row and the caption and the production contain-fits inside it, so nothing is cropped or stretched. The frame depends only on the viewport, so the ratio tracking (`--wp-flow-ar`, the loader's `format`, `onFormat` in the route) is removed.
- **Identical space in every state.** Row parts are sized from fixed tokens (`--wp-flow-gap`, `--wp-flow-meta`, `--wp-flow-caption`, `--wp-flow-chevron`), and the list skeleton renders the same subject row, stage and caption. Measured at 393×852, 1366×840 and 320×568, the subject row, stage, frame and caption rectangles are identical to the pixel while the player is loading, while a filtered feed is loading, and once rendered. Buffering only overlays the frame.
- **Gap.** A 0.5 rem gap separates the header from the Flow (padding on the Flow section, outside the scroller); the player has no padding.
- **Chevron.** It now follows the caption inside the row instead of being positioned at the row's bottom edge, so it is always wholly in view.
- **Navigation.** The search button is gone from the mobile header and desktop navbar (Library keeps its own search). The mobile bar's four items share its width equally.
- **Clusters disabled.** `app/public/features.ts` holds `clustersEnabled = false`. While it is false:
  - Clusters is absent from the desktop and mobile navigation, the About page's experiences, the sitemap, the profile tabs (Cluster activity, saved Discussions) and the admin Edition preview;
  - the discussion action is gone from Flow and Journey social actions, as is the Journey episode discussion section;
  - `/clusters`, `/clusters/:id`, its `.data` requests and `/cluster-image/:id` answer 404, and the `post` and `delete-post` actions are refused;
  - notifications that point at a Cluster thread show as no longer available instead of linking to a 404.
  The routes, components, actions and data are unchanged, so setting the flag to true restores the feature.

Interleaved mobile Lighthouse against `35e437b`, 6 runs each (medians; this machine was noisy, with per-run TBT ranging 224–1449 ms, so read this as "no regression" rather than a gain): score 79.5 → 88, TBT 1008 → 464 ms, main-thread work 4.39 → 3.72 s, LCP 1.37 s in both, CLS 0 in both.

Screenshots in [`reels/`](reels/): `row-393-*`, `row-1366-*` (both themes), `row-*-filter.png` (selector open), `skeleton-393-dark.png` (filtered feed loading) and `skeleton-1366-light.png` (player loading).
