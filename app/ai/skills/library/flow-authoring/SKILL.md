---
name: flow-authoring
description: "Authoring a complete Wisnip Flow end to end: research and verification, objectives, creative development, a cinematic Summary, a complementary Exploration that deepens rather than repeats, the essential Library entries (reused before created), Library links in subtitles and scenes, metadata, catalogue relationships and verification, ending in an unpublished draft for human review. Use for any request to create a Flow, a complete Flow, or a Summary/Exploration pair."
compatibility: Wisnip catalogue (flow drafts with summary/exploration production links) and Unified Studio
metadata:
  version: "1.4.0"
  stages: "requirements,objectives,creative,flow,library,finalize"
  triggers: "flow,complete flow,summary,exploration,lesson,unit,topic,subject,library links,catalogue"
  depends: "wisnip-product-knowledge,library-authoring"
---

# Complete Flow authoring

## Deliverables
1. **Summary** — `timeline` production: concise, cinematic, the essential idea made memorable. Length follows the idea.
2. **Exploration** — `interactive` production, or an Interactive Timeline (`hybrid`) when a narrated film in which the learner acts and decides teaches better: lets the learner probe the mechanism, vary parameters, test predictions, see edge cases. It must add depth the Summary could not: different representation, quantitative reasoning, counter-examples, or learner agency.
3. **Library entries** — for each essential concept the Flow depends on (typically 2–5): reuse an existing entry when one fits (search by title and aliases first); create a new one only when none exists.
4. **Links** — subtitle cues reference Library entries through `libraryReferences` (character ranges of the cue text) and interactive scenes use `data-library-id`.
5. **Flow draft** — catalogue `flow` with title, description, subject/topic when known, artwork when available, `summary` and `exploration` links (`{ productionId, revisionId }` — a revision is pinned when one is saved; drafts may link with `revisionId: null` until review).
6. **Verification report** — conceptual, technical, artistic, experiential evaluation per deliverable, plus complete-content readiness.

## Responsive canvas (one production for phones and desktop)
A Flow Summary is authored once and adapts; never make separate phone and desktop versions.
- **Settings:** `width: 1080, height: 1350, fps: 30, responsive: { minAspect: 0.45, maxAspect: 1.8 }`. The stage keeps the reference area (1.46 MP) and follows the screen: about 852×1710 on phones (aspect ≈ 0.5), 1080×1350 on the desktop panel (4:5), 1610×906 in 16:9. Outside 0.45–1.8 it letterboxes.
- **Read `props.viewport`:** `width, height, aspect, orientation, safeArea {top, right, bottom, left}` (stage units), `displayScale` (CSS px per stage unit, ≈ 0.46 on phones, 0.56 on desktop).
- **Full bleed:** backgrounds, skies, fields, grain and vignettes cover the whole stage (size them by `max(width, height)`).
- **Camera, not stretch:** define the subject region on the reference canvas and fit it inside the safe area with a uniform scale; anchor edge elements (a sun, a horizon, a margin label) to stage edges.
- **Safe area:** `viewport.safeArea` (measured live) covers the full-width overlays: subject and filter at the top (56 CSS px on phones, 60 on desktop ≈ 107–121 stage units) and, at the bottom, the caption row (title, Explore), navigation pill and seekbar (152 CSS px on phones ≈ 330 units; on desktop 72 ≈ 129 units, the title, actions and audio on one row). Titles, labels, scale bars and diagrams go inside it; anchor them to the safe area, never to fixed positions.
- **Fallback core:** code that cannot read the safe area keeps essentials inside 840 × 800 units centred 100 units above the stage centre, the only fixed box clear on every screen (phones are clear for 893–1314 units of height, and their clear region sits above centre).
- **Partial overlays (phones):** like, save, share and transcript stand in a 44 px column 14 px from the right edge, rising ≈ 230 CSS px above the bottom inset; subtitles take ≈ 64 CSS px directly above the bottom inset, left of that column. While paused, an audio control and a 64 px play button sit at the centre: avoid small text exactly there. Divide CSS px by `displayScale` for stage units. Keep essential marks (labels, readouts, the focal point) out of both; atmosphere may pass beneath.
- **Text:** size from the camera scale with a floor of 12 CSS px (`12 / displayScale`). One reading size works on both phone and desktop because the reference canvas maps to ≈ 0.46–0.56 CSS px per unit on both.
- **Composition:** recompose by orientation where it helps: stack side-by-side diagrams on tall stages, spread them on wide ones; extend waves, starfields and timelines to the stage width instead of leaving bands.
- **Resolution:** size the canvas buffer to `stage × displayScale × devicePixelRatio (≤ 2) × quality.renderScale`, capped near 2.8 MP; it re-renders on resize.
- **Verify** in Unified Studio's Viewport presets (Flow phone, small phone, tall phone, desktop panel, large desktop panel, 16:9, square) with Safe area guides on.

## Order of work
Research → verify → objectives → creative concepts → choose → Summary storyboard and Exploration design together (so they complement) → Library concepts (reuse/create) → program → narration and subtitles (Summary only, unless audio is requested for the Exploration) → render and inspect → correct → link → report. Independent work (Summary scenes, Exploration, Library entries) can proceed in parallel.

## Complementarity test
Write one sentence each: "After the Summary the learner knows …" and "After the Exploration the learner can …". If the second restates the first, redesign the Exploration.

## Boundaries
Never publish. Never overwrite an existing Library entry's published content; propose a draft update instead. Avoid duplicate slugs. Keep every generated item unpublished and clearly labelled as AI-generated for review.
