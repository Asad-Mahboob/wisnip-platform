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

## Immersive layout, responsive productions, compact navigation

**Artistic direction.** The Flow is one picture. Nothing about the platform sits
*beside* it; everything quiet sits *on* it, in the same light ink, and gets out
of the way. No platform-coloured bars, cards or rows remain around the visual.
There is no decorative motion, and there is one gradient per edge: a scrim with
a held plateau behind the text, then a fade.

- **Top left:** the subject avatar, subject and topic.
- **Top right:** the icon-only filter, on its own small dark disc so it reads
  over any picture. An accent dot shows when a filter is active.
- **Bottom:** the title (up to two balanced lines on phones, one on desktop),
  then like, save, share, transcript, the next-Flow chevron and, on phones,
  Explore as the single filled pill. Social actions are a row, never a side
  column. The audio control aligns with the title line, the thin seekbar runs
  along the very bottom of the picture, and subtitles sit above the caption,
  never under it.
- **Desktop:** the two flush 4:5 panels (Summary and Exploration) form one
  surface, and the overlays span it. The Summary carries identity and title; the
  Exploration carries the filter and a dark translucent actions pill, so its
  content stays fully visible, scrollable and interactive (the overlay layer is
  `pointer-events: none` except on its controls).
- **Contrast.** Overlay text is light (`#f6f4ef`) with a soft shadow. The
  Summary's scrim holds ≥ 56 % black behind each text band. Measured against
  a pure-white production, the backdrop behind every overlay label is
  5.2–5.8 : 1 against white, and the darkening is barely perceptible on dark
  productions.
- **Compact navigation (phones).** A floating pill sized to its content (256 px
  at 393 px wide). The current destination shows its icon and name in a
  108 px slot with a tinted fill; the others are 44 × 44 icon targets. Every
  name stays in the accessibility tree, and `aria-current` marks the active
  item. Over Flow the pill takes the stage's dark tone. Width changes animate
  only without reduced motion. Home, Flow, Journeys and Library remain;
  Clusters and search stay hidden.

**Architecture.**

- The overlays (`header.wp-flow-meta`, `footer.wp-flow-caption`) live inside
  `.wp-flow-pages`, absolutely positioned over the frame or panels, so the row
  has one box and the skeleton mirrors it exactly.
- `flow.tsx` measures the overlays' real extent with a ResizeObserver. On
  phones it reserves a second title line so every Flow gets the same insets.
  It passes the result as `safeArea` through `Player` to `VisualPreview`.
- `VisualPreview` measures its box and computes the stage. For responsive
  productions the stage follows the box (see `authoring.md`); for fixed ones
  it is the authored canvas. It maps the insets to stage units and sends
  `width/height/viewport` in every render request. A resize or inset change
  re-renders the current frame and resizes the persistent host iframe in place:
  no reload, no new realm, no playback interruption.
- `settings.responsive` (schema-validated, 0.2–5, min ≤ max) is the only opt-in.
  Without it, nothing changes for existing productions.

**Responsive drafts.** `content/drafts/responsive/` holds local copies with new
ids; nothing was written to the database or published.

- *The Weight of Light*: rewritten as one scene module.
  - The sky, stars and vignette bleed to the stage edges.
  - The sun is anchored to the left edge.
  - The beams, sail and diagrams are framed by a camera fitted to the safe band.
  - Captions anchor to the band's top and bottom.
  - The radiation-wave chapter extends the wave across the full stage width.
- *The Nature of Matter*: the six scenes share helpers. `build.mjs` patches
  them so the backdrop, vignette and grain draw in stage space, the
  composition sits behind a camera fitted to the safe band, and the chapter
  mark and scale bar anchor to the safe area (the bar's length follows the
  camera, so its label stays true).

**Measurements.**

- **Lighthouse, mobile.** Five interleaved runs against `6591390` on
  `/flow/nature-of-matter`, medians:

  | | `6591390` | Now |
  |---|---|---|
  | Score | 75 | 87 |
  | Simulated LCP | 1.371 s | 1.373 s |
  | TBT | 1320 ms | 478 ms |
  | Main-thread work | 4.40 s | 3.77 s |
  | CLS | 0 | 0 |

  The LCP element is the Flow title link in both. As before, the machine was
  noisy: read this as no regression, not a gain.
- **First paint under 4× CPU.** Playwright traces of first loads, six
  interleaved runs each, medians: FCP = LCP was 797 ms before and 788 ms now.
  Layout before first paint is 290 ms before and 257 ms now; style recalc is
  39 ms before and 37 ms now. Lighthouse's unthrottled "observed" FCP read 0.51
  vs 0.77 s in that A/B, but the controlled traces do not reproduce it, so it
  was run-order noise.
- **The 4.24 s local LCP.** A local production server's *first* Flow request
  takes 1.4–2.1 s: the process builds its catalogue index and makes cold
  Supabase round trips. Warm requests take 0.10–0.14 s. Add the client's
  ~0.8 s first paint at 4× CPU, plus the slow-4G transfer of the HTML and the
  three render-blocking stylesheets, and a cold-server, throttled local run
  lands near 4 s. The cost sits in server cold start and the network, not in
  Flow rendering, and this change does not move it. Warming the catalogue
  index at boot would remove most of the first-request cost. That change is
  not made here; it is a server-start decision.
- **Skeleton parity.** At 393 × 852, 1366 × 840 and 320 × 568, the subject
  overlay, stage and frame are identical to the pixel while the player loads,
  while a filtered feed loads, and once rendered. The phone caption is also
  identical. On desktop the skeleton caption is 2 px taller; it is an overlay,
  so nothing shifts.
- **Measured surfaces and safe areas:** see `authoring.md`.

**Tests.**

- `tests/viewport.test.ts`: stage sizing, insets, fixed passthrough, schema,
  presets.
- `tests/responsive-drafts.test.ts`: the drafts validate, compile and read
  `viewport`.
- `tests/flow-browser.test.ts`, updated:
  - overlay positions;
  - seekbar above the pill on phones;
  - subtitles clear the caption and the audio control;
  - the next-Flow control is present;
  - the swipe is longer, since the row now runs under the navigation;
  - Studio viewport presets and the Responsive toggle.

**Limitations.**

- The responsive drafts are local files. To review one, open it in Studio:
  create a production and replace its Production JSON. Audio was not
  re-checked against the new compositions, since the timing is unchanged.
- The Nature of Matter adaptation is mechanical. It frames the existing square
  compositions inside the safe band and bleeds the atmosphere to the stage, so
  phones gain sky above and below the subject rather than a recomposed
  layout. A hand pass per scene, like The Weight of Light's, would use the
  tall stage more fully.
- Safe areas reserve two title lines on phones, so a one-line title leaves
  ≈ 28 px more clear picture than reserved.
- Studio presets simulate the surface size and insets, not device pixel ratio.
  The preview renders at the desktop's DPR.
- The desktop actions pill floats over the Exploration's lower right corner.
  The Exploration scrolls beneath it, and its content stays reachable.

Screenshots in [`immersive/`](immersive/):

- responsive drafts at 320, 393, 1366 and 1920 in both themes;
- the unmodified fixed-ratio original, letterboxed and not stretched;
- the pure-white contrast fixture;
- skeletons.

## Final refinements: actions column, floating navigation, no chevron

**Phones.**

- Like, save and share (plus transcript where present) stand in a quiet
  column of 44 px discs at the right edge, rising from just above the caption.
  Each disc carries its own 52 % dark fill, so its icon keeps at least 4.2:1
  over a pure-white production with no extra scrim on the picture. Counts sit
  beneath their buttons.
- The caption is one row: the title on the left (up to two balanced lines,
  clamped), then the audio control, then Explore right-aligned as the only
  filled control. That is the order of importance read left to right.
- Moving audio into the caption row keeps the column at three or four discs.
  An early version stacked audio on top, and the five-disc column climbed
  halfway up the picture.
- The navigation pill is now simply an overlay on the production. The visual
  runs to the bottom of the viewport, no band is reserved beneath the pill, and
  the seekbar is a hairline 8 px above it.
  - The pill is a translucent disc of the stage's tone (64 %), with no
    backdrop blur, which would cost a full-screen filter on every frame.
  - The active destination's slot widens from 44 to 108 px over 360 ms on a
    soft ease-out, and its name fades in 100 ms later. Leaving, the name fades
    first.
  - The pill keeps one size (256 × 52) and position on every page, nothing
    animates continuously, and reduced motion turns the transitions off. Every
    name stays in the accessibility tree, with `aria-current` on the active
    item.
- Every position derives from fixed tokens (`--wp-flow-row`,
  `--wp-flow-action`, `--wp-flow-explore`), so nothing moves with title length
  or between Flows. The caption measures 60 px at 320–430 px wide, and the
  feed skeleton draws the same caption, column and Explore to the pixel.

**Desktop** is unchanged: two flush 4:5 panels, with the actions as a pill at
the bottom of the Exploration.

**Swipe arrow removed** on both phone and desktop. Navigation is by swipe
(scroll snapping), wheel, and ArrowUp/ArrowDown and PageUp/PageDown, as before.
The browser test now advances with the keyboard.

**Sizing standard.** `authoring.md` is rewritten as the official
specification. It covers the reference canvas, content dimensions at 13
measured viewports, the supported aspect range, every overlay zone (metadata,
caption, audio, Explore, seekbar, navigation, actions column, subtitles) and
render buffers. It also records the result of testing whether existing code
already responds to real viewport dimensions; the short answer is that the
dimensions arrive but only viewport-aware code uses them well.

- Studio presets use the new phone inset (150 px) and draw the actions-column
  and subtitle zones.
- The AI rules and the `flow-authoring` skill describe both zones.
- No engine change was needed for this round.

**LCP: the 5.66 s, measured.** Interleaved first loads at 393 × 852 under
*applied* Slow 4G (150 ms RTT, 1.6 Mbps) and 4× CPU, the conditions DevTools
uses. Median LCP:

| Condition | Route | `cb223d8` | Now |
|---|---|---|---|
| Warm server, 7 runs | `/flow` | 1.74 s | **1.31 s** |
| Warm server, 7 runs | `/flow/nature-of-matter` | 1.68 s | **1.39 s** |
| Lighthouse simulated mobile, 5 runs | `/flow` | 1.38 s | **1.02 s** (same in every run) |
| Cold server, 4 runs | `/flow` | 2.68 s | 2.98 s |

The cold-server row is dominated by TTFB, which ranged 1.2–6.6 s across runs.
LCP lands 1.1–1.5 s after the first byte in every run.

**Client side.** The HTML head listed a logo preload, 26 module preloads and
a font preload *before* the three render-blocking stylesheets. On the local
HTTP/1.1 server (six connections) the stylesheets queued behind scripts, and
on any network they shared bandwidth with them, so `platform.css` finished at
2.07 s and first paint waited for it.

- `app/root.tsx` now issues high-priority stylesheet preloads from the route
  manifest during render, ahead of the module preloads.
- The page's JavaScript is unchanged (+1.7 KB).
- Main-thread work dropped from 3.87 to 3.63 s.
- TBT swings 300–1180 ms run to run in both builds, so its medians are noise.
- CLS is 0.

I also tested dropping the font preload. FCP improves (1.36 s), but the late
font swap re-paints the title as a later LCP (3.40 s), so the preload stays.

**Server side: the remaining seconds.** A cold server's first Flow request
issues four parallel Supabase RPCs (`public_catalogue` ×2,
`public_platform_status`, `wisnip_discover_flows`). Each takes 0.77–1.38 s,
against 0.07–0.29 s once warm: connection setup plus the database's cold
path. Then `public_production` runs sequentially for 0.2–0.4 s. Occasional
cold database responses stretch TTFB to 6.6 s, which is where 5–7 s local LCPs
come from. A warm server or kept-alive connections remove it. Warming at boot
alone would not help: the HTTP client drops idle connections after about 4 s.
This is a hosting decision and is documented, not changed.

**Next opportunity (not taken).** The Flow page inlines the first production's
snapshot in its loader data: 351 KB raw, ≈ 45 KB compressed of a 49 KB
document. It is not on the LCP path (the title paints before the script tail
arrives), but it costs ≈ 250 ms of transfer on Slow 4G before hydration.

Screenshots in [`immersive/`](immersive/):

- responsive drafts at 320, 393, 412, 1366 and 1920;
- the fixed original;
- the white contrast fixture;
- `flag-only-*` (originals with only the responsive flag);
- `nav-*` (states and mid-transition);
- skeletons.

## Final phone refinements: paused audio, compact Explore, seekbar at the edge

**Phones** (desktop is unchanged):

- **Audio while paused.** The audio control has left the caption row. While a
  Flow is paused, a 44 px audio control appears directly above a 64 px central
  play button, both centred on the frame, and the brief pause flash is skipped
  because the overlay already shows the state.
  - Toggling audio there never resumes playback: it only resumes the audio
    context and flips the mute preference. The browser test pauses, mutes, and
    checks that the state and position hold.
  - The play glyph repeats the accessible Play/Pause button. That button stays
    in the tab order and draws its focus ring in the same place.
  - The overlay appears with a 160 ms fade, or none under reduced motion.
    There is no continuous animation and no blur.
- **Compact Explore.** Explore is now a 92 × 36 px pill (88 px at ≤ 350 px),
  down from 104 × 44.
  - An invisible extension keeps its touch target at 44 px.
  - It is centred on the title's last line.
  - The title keeps its typography (20 px, up to two balanced lines) and now
    takes all the remaining width: 261 px at 393 wide, up from 209.
- **Seekbar at the bottom edge.**
  - It runs edge to edge along the bottom of the content viewport, beneath the
    pill: a 3 px line along the bottom of a 28 px touch target.
  - It sits above `env(safe-area-inset-bottom)`, so it never falls in the home
    indicator's gesture area. With an emulated 34 px inset (an iPhone home
    indicator), the seekbar, pill and caption all rise by 34 px, and the
    production still fills to the screen's edge (`immersive/safe-area-inset-393.png`).
- **The pill sits 20 px higher** (30 px above the bottom, plus the device
  inset), clearing the seekbar's touch target. It keeps the same height on
  every page.

Layers measured from the bottom of the frame (identical at 320–430 px):

| Layer | Span from the bottom |
|---|---|
| Seekbar | 0–28 |
| Navigation pill | 30–82 |
| Caption row | 92–152 |
| Actions column | 160–378 |

The bottom safe area sent to productions is therefore 152 px, up from 150.

**Standards.** `authoring.md`, the Studio presets and zones (now including a
"Paused" zone), `flowAuthoringRules` and the `flow-authoring` skill (1.3.0)
carry the final positions.

The specification corrected one inconsistency. It recommended a centred
840 × 1000 core, but the smallest phone has only 893 units of clear height,
and that clear space sits above centre.

- **Primary rule:** compose to `props.viewport.safeArea`, which is measured
  live.
- **Fallback core:** 840 × 800 units, centred 100 units above the stage centre.
  This is the largest box clear on every surface (`flowCoreComposition`,
  asserted in `tests/viewport.test.ts`).

### The 24.68 s LCP: a development-server failure, not latency

That figure comes from the Vite development server (`npm run dev`), not the
production build.

React Router supplies Vite's dependency scanner with entry files only when
`future.unstable_optimizeDeps` is set. Without it, the scanner logged "Scan
completed in 0.96 ms: no dependencies found". Whenever the pre-bundle cache is
empty or invalidated (first run, a lockfile or config change), this sequence
follows:

1. The first page request discovers `lucide-react`, `zod`, `@supabase/ssr`,
   `cookie` and others mid-load.
2. Vite re-bundles them and force-reloads the page.
3. The reloaded page combines the old React chunk (`v=425abf54`) with the new
   `react-dom` (`v=b86c40d0`).
4. Rendering fails with "Invalid hook call" /
   `Cannot read properties of null (reading 'useContext')` in `root.tsx`.
5. The largest paint is the error page's stack-trace `<pre>`.

`react-router.config.ts` now sets `unstable_optimizeDeps: true`, which affects
development only. The scanner now crawls the routes up front and finds every
dependency, so nothing is reloaded.

Lighthouse mobile against `react-router dev`, on the same machine, interleaved:

| Development server `/flow` | Lab LCP | Observed LCP | LCP element |
|---|---|---|---|
| Before, empty dependency cache (2 runs) | 44.1 s, 43.5 s | 15.2 s, 9.3 s (25.7 s in a separate run) | error page `<pre>` |
| Before, warm cache | 4.5 s | 3.4 s | title |
| After, empty dependency cache (2 runs) | 4.7 s, 4.5 s | 1.8 s, 2.3 s | title |
| After, warm cache (2 runs) | 4.7 s, 4.5 s | 2.3 s, 2.1 s | title |

The remaining 4.5 s lab figure is inherent to an unbundled development server:
about 130 module requests and 7.5 MB, including 1.4 MB of unbundled
`lucide-react`. Measure performance on `npm run build && npm start`.

**Production build** (applied Slow 4G + 4× CPU at 393 × 852, interleaved
against the previous commit `eefe9c2`):

| Production build | Before | After |
|---|---|---|
| Warm server, 9 runs, `/flow` (median LCP) | 1.63 s | 1.54 s |
| Warm server, 9 runs, `/flow/nature-of-matter` (median LCP) | 1.53 s | 1.51 s |
| Cold server (restarted per load), 5 runs, `/flow` (median LCP) | 3.02 s | 2.95 s |

- CLS is 0 in every run.
- The LCP element is the Flow title throughout.
- Both builds range 1.36–1.72 s warm, tracking TTFB from the shared Supabase
  project; cold runs add 1.4–2.2 s of first-request TTFB.
- This round changed layout only, so nothing moved beyond noise.

Screenshots in [`immersive/`](immersive/):

- `*-paused.png`: the phone paused overlay, and desktop paused unchanged;
- `safe-area-inset-393.png`: an emulated home-indicator inset;
- `bright-contrast-393.png`: paused discs at ≥ 4.2:1 over pure white;
- refreshed phone, desktop and skeleton captures.

## Filter and desktop refinement

**Filter (phone and desktop).**

- One opaque floating surface in the Flow overlay tone, the same in both
  themes. There is no blur, and the panel is opaque because even 2%
  translucency ghosted the action discs beneath it.
- The avatar and chip colour variables are pinned to the overlay palette, so
  avatars no longer turn cream in light theme.
- Small "Subject" and "<Subject> topics" labels head the two sections; they are
  hidden from assistive technology because the `nav` labels already name them.
- **Subjects:** All, Physics, Mathematics, Chemistry and Biology sit in one row,
  which scrolls sideways (touch, trackpad, wheel, keyboard) when it does not
  fit.
  - All five fit at 393 px; at 320 px the row scrolls.
  - The selected subject is scrolled into view inside its row only, never
    moving the feed.
  - Selected state: an accent ring around the avatar and the name in full
    white.
- **Topics:** 36 px chips, with the selected chip filled in the navigation
  pill's accent.
- **Height:** follows the contents and scrolls inside the panel. On phones it
  spans the frame between the subject row and the caption.
- **Desktop:** the popover is 480 px wide, with 52 px avatars, anchored to the
  filter control.
- **Unchanged:** filtering, URL synchronisation, Escape returning focus to the
  filter, and outside-press closing. Opening the panel shifts nothing and does
  not touch playback.

**Desktop.**

- From 1024 px, the actions pill joins the Summary's caption row (title,
  actions, audio on one centre line). It sits inside the Summary's reserved
  bottom inset, so only the filter control floats over the interactive
  Exploration. The transcript also opens over the Summary.
- Between 760 and 1023 px the Summary is too narrow, so the pill stays at the
  Exploration's bottom right.
- The desktop bottom safe area is now 72 px at ≥ 1024 px (62 px below that).
  The spec, Studio presets, AI rules and skill (1.4.0) carry it.
- A neutral 1 px hairline separates the two equal panels.
- The Exploration's scrollbar thumb is drawn in the surface's text colour, so
  it reads on light and dark Explorations.

Screenshots: `immersive/filter-*.png`, `immersive/desktop-1024-dark.png`.
