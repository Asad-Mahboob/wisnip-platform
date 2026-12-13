# Flow content sizing and authoring specification

This is the official sizing standard for Flow Summaries. One production serves
phones, tablets and desktops. You do not make a phone version and a desktop
version. Every number here was measured in the running Flow with
`scripts/verify/responsive-preview.mjs`, which renders productions in the real
`/flow` page against a local in-memory catalogue. The numbers are not assumed.

## The standard at a glance

| | Standard |
|---|---|
| **Reference canvas** | **1080 × 1350** (4:5), 30 fps, `settings.responsive = { minAspect: 0.45, maxAspect: 1.8 }` |
| **Safe area (primary rule)** | Compose to `props.viewport.safeArea`, which the player measures live on every surface. It is the authoritative clear region; everything below describes what it will contain. |
| **Core composition (fallback)** | For code that cannot read the safe area: **840 × 800** units, centred **100 units above the stage centre**. This box is clear on every supported surface, down to a 320 × 568 phone (`flowCoreComposition` in `viewport.ts`, checked by `tests/viewport.test.ts`). |
| **Atmosphere** | Backgrounds bleed to the full stage, which runs to ≈ 850 × 1720 on phones and 1610 × 906 at 16:9. |
| **Supported aspect** | 0.45–1.8. Flow surfaces measure 0.48–0.63 on phones and exactly 0.80 on tablets and desktops. Outside the range the stage stops reshaping and letterboxes. |
| **Safe area, phone** | top **56** · bottom **152** CSS px (about 121 / 330 units at 393 px), the same at every phone size, plus the device's own bottom inset where it has one |
| **Safe area, desktop** | top **60** · bottom **72** CSS px from 1024 px wide (about 107 / 129 units at 1366 × 840), where the actions pill shares the Summary's caption row; **62** on narrower two-panel screens (760–1023 px), where it floats on the Exploration |
| **Partial zones, phone** | Actions column: 44 px wide, 14 px from the right, 218 px tall, 8 px above the bottom inset. Subtitles: up to 64 px, 8 px above the bottom inset, 70 px clear of the right edge. While paused only: the audio control above a 64 px play button at the centre (64 × 122 px). |
| **Partial zones, desktop** | Subtitles: up to 64 px, 76 px above the panel's bottom. From 1024 px the actions are in the Summary's bottom inset, so nothing but the filter control floats over the Exploration. |
| **Minimum text** | 12 CSS px, which is `12 / viewport.displayScale` stage units (about 26 units on a phone, 21 on a laptop) |
| **Render buffer** | `stage × displayScale × min(DPR, 2) × quality.renderScale`. Clamp each stage unit to 0.5–1.5 device px and cap the total at 2.8 MP (1500 × 1875 at 4:5). |

## Content dimensions per viewport

The Summary frame is what the production fills. *Clear content* is the frame
minus the full-width overlays (the safe area). Stage units assume the 1080 ×
1350 reference with Flow's aspect range.

| Viewport | Summary frame (CSS px) | Aspect | Clear content (CSS px) | Stage (units) | CSS px / unit | Insets top / bottom (units) | Clear content (units) | 12 px text (units) | Buffer at DPR 2 |
|---|---|---|---|---|---|---|---|---|---|
| 320×568 phone | 320×505 | 0.63 | 320×297 | 962×1518 | 0.333 | 168 / 457 | 962×893 | 36 | 640×1010 (0.65 MP) |
| 360×640 phone | 360×577 | 0.62 | 360×369 | 954×1530 | 0.377 | 148 / 403 | 954×979 | 32 | 720×1154 (0.83 MP) |
| 360×740 phone | 360×677 | 0.53 | 360×469 | 880×1654 | 0.409 | 137 / 372 | 880×1145 | 29 | 720×1353 (0.97 MP) |
| 375×667 phone | 375×604 | 0.62 | 375×396 | 952×1534 | 0.394 | 142 / 386 | 952×1006 | 30 | 750×1208 (0.91 MP) |
| 393×852 phone | 393×789 | 0.50 | 393×581 | 852×1710 | 0.461 | 121 / 330 | 852×1259 | 26 | 786×1578 (1.24 MP) |
| 412×915 phone | 412×852 | 0.48 | 412×644 | 840×1738 | 0.490 | 114 / 310 | 840×1314 | 24 | 824×1704 (1.40 MP) |
| 430×932 phone | 430×869 | 0.49 | 430×661 | 850×1718 | 0.506 | 111 / 301 | 850×1306 | 24 | 860×1738 (1.49 MP) |
| 768×1024 tablet | 384×480 | 0.80 | 384×358 | 1080×1350 | 0.356 | 169 / 174 | 1080×1007 | 34 | 768×960 (0.74 MP) |
| 1024×768 laptop | 512×640 | 0.80 | 512×508 | 1080×1350 | 0.474 | 127 / 152 | 1080×1071 | 25 | 1024×1280 (1.31 MP) |
| 1280×720 laptop | 507×634 | 0.80 | 507×502 | 1080×1350 | 0.469 | 128 / 153 | 1080×1069 | 26 | 1014×1268 (1.29 MP) |
| 1366×768 laptop | 546×682 | 0.80 | 546×550 | 1080×1350 | 0.505 | 119 / 143 | 1080×1088 | 24 | 1091×1364 (1.49 MP) |
| 1366×840 laptop | 603×754 | 0.80 | 603×622 | 1080×1350 | 0.558 | 107 / 129 | 1080×1114 | 21 | 1206×1508 (1.82 MP) |
| 1440×900 desktop | 651×814 | 0.80 | 651×682 | 1080×1350 | 0.603 | 100 / 119 | 1080×1131 | 20 | 1302×1628 (2.12 MP) |
| 1920×1080 desktop | 795×994 | 0.80 | 795×862 | 1080×1350 | 0.736 | 82 / 98 | 1080×1170 | 16 | 1500×1875 (2.81 MP, capped) |
| 2560×1440 desktop | 1083×1354 | 0.80 | 1083×1222 | 1080×1350 | 1.003 | 60 / 72 | 1080×1218 | 12 | 1500×1875 (2.81 MP, capped) |

In stage units, the clear region is between 893 tall (the smallest phone) and
1218 tall (the largest desktop), and 840–1080 wide. That near-constancy is the
reason for the area-preserving stage: one composition, one type scale.

**Why the safe area is primary, and why the fallback core is offset.** Phone
overlays are heavier at the bottom (152 px) than at the top (56 px), so a
phone's clear region sits above the stage centre. Different phone shapes also
leave different clear heights (893–1314 units). A fixed box that must fit every
row is therefore smaller than any single row's clear region: 840 × 808 at most,
centred about 100 units above the stage centre. The earlier "centred 840 × 1000"
figure did not fit the smallest phones, where only 893 units are clear and they
are not centred. Read `props.viewport.safeArea` and compose to it: the camera
then uses all of the clear space on every screen, and the fixed core is only a
floor for code that cannot.

## Overlay map

Positions are CSS px from the Summary frame's edges. They come from the live
measurement at 320–430 px wide (phones) and 384–1083 px wide (desktop panels).
They are identical in CSS px at every phone size.

### Phone (bottom up)

| Layer | Where | Notes |
|---|---|---|
| Seekbar | full width, edge to edge, 0–28 px from the bottom: a 3 px line along the bottom of a 28 px touch target | Above `env(safe-area-inset-bottom)`, so it never sits in a system gesture area. |
| Navigation pill | 256 × 52, centred, 30–82 px from the bottom | Floats on the production; no band is reserved beneath it. It sits at the same height on every page. |
| Caption row | full width, 60 px, 92–152 px from the bottom | The title on the left takes all the width Explore leaves (up to two lines). Explore is right-aligned: 92 × 36 px visually, with a 44 px touch target. |
| **Bottom inset** | **152 px** | Sent to productions as `safeArea.bottom`. A device's own bottom inset (home indicator) adds to every layer above. |
| Subtitles | 160–224 px from the bottom, 14 px from the left, 70 px from the right | Present only during narrated cues. |
| Actions column | 44 px wide, 14 px from the right, 160–378 px from the bottom | Like, save, share, plus transcript when present. Each is a 44 px disc with its own dark fill. |
| Paused controls | centred: a 44 px audio control 14 px above a 64 px play button, whose centre is the frame's centre | Only while paused. Toggling audio there does not resume playback. |
| Metadata | full width, top 56 px; the filter is a 44 px disc at the top right | Sent as `safeArea.top`. |

### Desktop panel

| Layer | Where |
|---|---|
| Metadata | top 60 px (subject at the left of the Summary; filter at the far right of the Exploration, the only control over it from 1024 px) |
| Caption row, ≥ 1024 px | bottom 72 px of the Summary: title on the left, then the actions pill (like, save, share, transcript), then the audio control, on one centre line 48–50 px above the bottom |
| Caption row, 760–1023 px | bottom 62 px of the Summary (title, audio); the actions pill floats at the Exploration's bottom right |
| Seekbar | 20 px at the Summary's bottom edge |
| Subtitles | 76–140 px from the bottom |
| Transcript | opens above the actions, over the Summary from 1024 px |

## Do existing productions already respond to real dimensions?

**Yes, the dimensions reach them; whether they use them well is authoring.**
Every visual component receives `props.width`/`props.height`, and every render
request carries the stage. Since the last change, `props.viewport` (size,
aspect, orientation, safe area, display scale) is also delivered. No further
engine change is needed. What decides the result is how the code uses those
values, which we tested by adding only the `responsive` flag to the
*unmodified* published productions (`immersive/flag-only-*.png`):

- **The Nature of Matter** already sizes its canvas from `width`/`height` with a
  cover transform. It immediately fills the tall phone stage, but crops the
  sides of its square composition, and its scale readout lands off screen.
- **The Weight of Light** draws a fixed 1080 × 1350 canvas and lets CSS scale
  it. With the flag it **stretches**: the sun becomes an oval.

So `settings.responsive` stays an explicit opt-in: without it a production
gets its authored canvas and letterboxes, never stretched or cropped. With
it, the production must compose from `viewport`. Both responsive drafts in
`content/drafts/responsive/` do that.

## Runtime contract

With `settings.responsive` set:

- `props.width` / `props.height` are the **stage**, not the authored size.
- `props.viewport` is
  `{ width, height, aspect, orientation, responsive, designWidth, designHeight, safeArea, displayWidth, displayHeight, displayScale }`.
  `safeArea` is in stage units; `displayScale` is CSS px per stage unit.
- The sandbox re-renders when the surface resizes or the overlays change. It
  does not reload, and playback continues.

Without it, productions receive their authored size and contain-fit, as
before. `props.viewport` still describes that canvas, with whatever overlay
insets fall on the picture. Exports and thumbnails use the authored canvas with
no insets.

## Composition rules (also in the AI standards)

1. **Full bleed.** Backgrounds, skies, fields, grain and vignettes cover the
   whole stage; size radial gradients by `max(width, height)`.
2. **Camera, not stretch.** Define the subject region on the reference canvas
   and fit it, with one uniform scale, into the safe area. Edge elements (a
   sun, a horizon) anchor to stage edges, not to the camera.
3. **Overlay-aware.** Titles, labels, scale bars and legends anchor to the
   measured safe area (`props.viewport.safeArea`), never to fixed pixel
   positions. On phones, keep essential marks out of the actions column and the
   subtitle band; atmosphere may pass beneath them. Avoid small text exactly at
   the centre, where the paused controls appear.
4. **Readable everywhere.** Size from the camera scale with a floor of
   `12 / displayScale`.
5. **Recompose for shape.** Stack side-by-side diagrams on tall stages. Extend
   waves, starfields and timelines to the full width.
6. **Fall back.** Without `props.viewport`, draw the reference canvas with no
   insets. Code that reads the stage size but not the safe area keeps essentials
   inside the fallback core: 840 × 800 units, centred 100 units above the stage
   centre.

## Why 1080 × 1350

- Desktop and tablet panels are exactly 4:5 at every size, so the reference is
  the desktop picture with no resampling. On phones the same area is
  reshaped, keeping 0.33–0.51 CSS px per unit. Type authored once reads within
  a few pixels of the same size on both.
- **1080 × 1920 (9:16)** is narrower than every measured phone frame (0.48–0.63,
  since the header takes height). It would letterbox about 30 % of the desktop
  panel.
- **1920 × 1080 (16:9)** matches no Flow surface. At 393 px, text authored at
  3 % of height renders at 3.6 px.
- **1350 × 1350** costs 25 % more pixels for the same desktop result.
- **Buffers.** Phones need only 0.65–1.5 MP at DPR 2. Large desktops are capped
  at 2.8 MP, beyond which canvas fill and compositing cost more than the
  sharpness is worth at the panel's display size (0.74–1.0 CSS px per unit).

## Where this lives

- Runtime: `app/runtime/visual/viewport.ts` (`stageSize`, `stageViewport`,
  `flowReferenceCanvas`, `flowAspectRange`, `flowCoreComposition`,
  `viewportPresets` with `OverlayZone`s, and `flowAuthoringRules`),
  `visual-preview.tsx` and
  `frame-builder.ts`.
- Studio: the Visual Preview toolbar offers these **Viewport** presets:
  Flow phone 393 × 789, small phone 320 × 505, tall phone 412 × 852, desktop
  panel 603 × 754, large desktop panel 795 × 994, 16:9 and square. Each is laid
  out at its true CSS size and scaled to fit. **Safe area** guides draw the
  insets plus the actions-column, subtitle and paused-controls zones, and a **Responsive** toggle
  sets the aspect range.
- AI: the pipeline gives Flow Summaries the reference canvas and range. Scene
  prompts carry `flowAuthoringRules`, and the `flow-authoring` and
  `svg-canvas-programming` skills hold these rules and numbers.

## Verifying a production

```sh
npm run build
node scripts/verify/responsive-preview.mjs <out-dir> summary.json+exploration.json
# SIZES=393x852,1366x840 SCHEMES=dark,light AT=9 (seconds) PAUSE=1 (capture paused)
# PROBE='<expression>' prints a value computed in the page (for example overlay rectangles)
```
