# Flow content authoring specification

One production serves phones, tablets and desktop. You do not make a phone
version and a desktop version. Every value below comes from the running Flow,
measured with `scripts/verify/responsive-preview.mjs`, which renders
productions in the real `/flow` page against a local in-memory catalogue.

## The specification

| | Value | Why |
|---|---|---|
| Reference canvas | **1080 × 1350** (4:5), 30 fps | Desktop Flow panels are exactly 4:5 at every desktop size, so the reference *is* the desktop picture. Phones use the same area reshaped, not a separate design. |
| Responsive range | `settings.responsive = { minAspect: 0.45, maxAspect: 1.8 }` | Measured Flow surfaces run from 0.48 (tall phones) to 0.80 (desktop). Small phones reach 0.63. 0.45 covers 21:9 handsets. 1.8 covers 16:9 embeds and Studio. Beyond the range the stage stops growing and letterboxes. |
| Stage size | Same area as the reference (1.46 MP) at the surface's aspect, rounded to even integers | Keeps the canvas's pixel and draw cost constant across devices. Also keeps one authored type size readable everywhere: the scale is 0.41–0.56 CSS px per unit on phones and laptop panels. |
| Safe area, phone | top **56 CSS px**, bottom **198 CSS px** (≈ 121 / 429 stage units at 393 × 789) | Subject row at the top; title (up to two lines), actions, seekbar and navigation pill at the bottom. |
| Safe area, desktop panel | top **60 CSS px**, bottom **62 CSS px** (≈ 107 / 111 units at 603 × 754) | Subject at the top, title and seekbar at the bottom. On desktop the actions sit over the Exploration, not the Summary. |
| Minimum text | 12 CSS px, i.e. `12 / viewport.displayScale` stage units | Platform floor for on-picture labels; subtitles are separate (16 px+). |
| Canvas buffer | stage × displayScale × min(devicePixelRatio, 2) × `quality.renderScale`, with each unit at 0.5–1.5 device px and a cap near 2.8 MP | Sharp on phones (about 1.2–1.5 MP buffers), bounded on 4K desktops. The adaptive quality controller lowers `renderScale` under load. |

The safe area is passed to productions measured live, not taken from this
table. It changes with the theme's type size, the title length and the
navigation offset. Productions must read `props.viewport.safeArea`; the numbers
above are for planning and for Studio's presets.

### Measured surfaces

The Summary frame is in CSS px. The page viewport is in brackets.

| Surface | Aspect | Stage (units) | CSS px / unit | Safe top / bottom (units) | 12 px text (units) | Buffer at DPR 2 |
|---|---|---|---|---|---|---|
| 320×505 (320×568 phone) | 0.634 | 962×1518 | 0.333 | 168 / 595 | 36 | 640×1010 (0.65 MP) |
| 360×677 (360×740) | 0.532 | 880×1654 | 0.409 | 137 / 484 | 29 | 720×1353 (0.97 MP) |
| 393×789 (393×852) | 0.498 | 852×1710 | 0.461 | 121 / 429 | 26 | 786×1578 (1.24 MP) |
| 412×852 (412×915) | 0.484 | 840×1738 | 0.490 | 114 / 404 | 24 | 824×1704 (1.40 MP) |
| 430×869 (430×932) | 0.495 | 850×1718 | 0.506 | 111 / 391 | 24 | 860×1738 (1.49 MP) |
| 546×682 (1366×768 desktop) | 0.800 | 1080×1350 | 0.505 | 119 / 123 | 24 | 1091×1364 (1.49 MP) |
| 603×754 (1366×840 desktop) | 0.800 | 1080×1350 | 0.558 | 107 / 111 | 21 | 1206×1508 (1.82 MP) |
| 795×994 (1920×1080 desktop) | 0.800 | 1080×1350 | 0.736 | 82 / 84 | 16 | capped ≈ 2.8 MP |
| 1083×1354 (2560×1440 desktop) | 0.800 | 1080×1350 | 1.003 | 60 / 62 | 12 | capped ≈ 2.8 MP |
| 1280×720 (16:9 embed, Studio) | 1.778 | 1610×906 | 0.795 | 0 / 0 | 15 | capped ≈ 2.8 MP |

Two consequences shape composition:

- **Phones are tall stages.** About 25 % of a phone's height sits under
  overlays (50 % on a 320 × 568 handset). The subject must fit the band
  between them. That band is roughly 850 × 1160 units on a 393 px phone,
  nearly the same shape as the desktop panel's safe band.
- **The subject is the same size on both.** A camera that fits a ~1000-unit
  subject region into the safe band shows it at ≈ 85 % of the panel width on
  phones and on desktop. So the reading size and the picture's weight match
  across devices.

### Why not other references

- **1080 × 1920 (9:16).** Narrower than every measured phone frame (0.48–0.63,
  because the header and nav take height). It would also letterbox heavily on
  the 4:5 desktop panel, wasting about 30 % of the desktop picture.
- **1920 × 1080 (16:9).** No Flow surface is landscape. At 393 px a 16:9
  frame is 393 × 221 CSS px: text authored at 3 % of height renders at 3.6 px.
- **1350 × 1350 (square).** Works, but carries 25 % more pixels than 4:5 for the
  same on-screen result on the desktop panel, and is not the panel's shape.

## Runtime contract

`settings.responsive` opts a production in. Then:

- `props.width` / `props.height` are the **stage**, not the authored size.
- `props.viewport` is
  `{ width, height, aspect, orientation, responsive, designWidth, designHeight, safeArea, displayWidth, displayHeight, displayScale }`.
  `safeArea` is in stage units; `displayScale` is CSS px per stage unit.
- The sandbox re-renders when the surface resizes or the overlays change.

Productions **without** `settings.responsive` behave exactly as before. They
receive their authored `width`/`height`, contain-fit with letterboxing, and
are never stretched or cropped. `props.viewport` is still provided: it
describes the authored canvas with the overlay insets that fall on the picture
(none when they fall in the letterbox). Exports and thumbnails without a
display use the authored canvas with no insets.

## Composition rules (also in the AI standards)

1. **Full bleed.** Backgrounds, skies, fields, grain and vignettes cover the
   whole stage; size radial gradients by `max(width, height)`.
2. **Camera, not stretch.** Define the subject region on the reference canvas
   and fit it, with one uniform scale, into the safe area. Edge elements (a
   sun, a horizon, a margin label) anchor to stage edges, not to the camera.
3. **Overlay-aware text.** Titles, labels, scale bars and legends anchor to the
   safe area's edges. Nothing essential goes under the overlays.
4. **Readable everywhere.** Size from the camera scale with a floor of
   `12 / displayScale`.
5. **Recompose for the shape.** Stack side-by-side diagrams on tall stages.
   Extend waves, starfields and timelines to the full width instead of
   leaving bands.
6. **Fall back.** Without `props.viewport` (older players), draw the reference
   canvas with no insets.

## Where this lives

- Runtime: `app/runtime/visual/viewport.ts` (`stageSize`, `stageViewport`,
  `flowReferenceCanvas`, `flowAspectRange`, `viewportPresets`,
  `flowAuthoringRules`), `visual-preview.tsx` and `frame-builder.ts`.
- Schema: `settings.responsive` in `app/production/types.ts` and `validation.ts`.
- Studio: the Visual Preview toolbar has **Viewport** presets (Flow phone,
  small phone, tall phone, desktop panel, large desktop panel, 16:9, square).
  Each lays the preview out at the device's true CSS size and scales it to fit,
  so a production measures exactly what it would in Flow. The toolbar also has
  **Safe area** guides and a **Responsive** toggle.
- AI: Flow Summaries created by the production pipeline default to 1080 × 1350
  with `responsive` set, and scene prompts carry `flowAuthoringRules`. The
  `flow-authoring` and `svg-canvas-programming` skills document the rules.
- Examples: `content/drafts/responsive/` holds local, unpublished responsive
  copies of *The Nature of Matter* and *The Weight of Light*, generated by
  `build.mjs` from the published documents. They were never written to the
  database.

## Verifying a production

```sh
npm run build
node scripts/verify/responsive-preview.mjs <out-dir> summary.json+exploration.json
# SIZES=393x852,1366x840 SCHEMES=dark,light AT=9 (seconds) to vary
```
