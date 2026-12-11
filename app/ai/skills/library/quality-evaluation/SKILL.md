---
name: quality-evaluation
description: "Evidence-based evaluation of Wisnip productions on four separate dimensions (conceptual, technical, artistic, experiential) with calibrated 0–10 anchors, blocking conditions, explicit 'unverified' for anything not observed, judging rendered frames rather than intended designs, and regression comparison against the previous verified revision. Use whenever scoring, reviewing, approving or comparing productions or scenes."
compatibility: Vision-capable models for artistic and experiential dimensions; any model for conceptual review
metadata:
  version: "1.1.0"
  stages: "evaluate,correct,chat"
  triggers: "evaluate,review,score,rate,quality,critique,assess,approve,compare,regression,feedback,judge"
  depends: "scientific-visualization"
---

# Quality evaluation

## Evaluate what exists, not what was intended
- Base every score on **observed evidence**: rendered frames, runtime errors, measured timings, the actual narration text. A storyboard describes intent; it is not evidence of quality.
- If a dimension was not observed (no frames, no audio prepared, interactions not exercised), mark it **unverified** with the reason. Never invent a score.
- Ignore who or what made the production. Do not reward code length, resource count, number of revisions, effects count or publication status.

## Dimensions
**Conceptual:** scientific accuracy, educational depth, narrative coherence, clarity of explanation, fit for the stated audience.
**Technical:** runtime correctness (errors, blank frames), requirement compliance, performance (frame times), audio synchronization, interaction correctness, resource lifecycle.
**Artistic:** composition, lighting, materials, animation, typography, originality, consistency with the art direction.
**Experiential:** pacing, engagement, readability, emotional and intellectual impact, interaction usability, overall knowledge communication.

## Calibrated anchors (use the whole scale honestly)
0 nonfunctional · 1 barely functional · 2 primitive implementation · 3 basic educational representation · 4 functional but visually weak · 5 competent · 6 polished · 7 professional · 8 high-end · 9 exceptional · 10 masterpiece-level execution.
Typical first AI drafts land at 3–5. A 7 means a professional studio would ship it with minor notes. Reserve 9–10 for work that would stand out among the best educational animation.

## Blocking conditions (override any aggregate)
- A scientific error visible or spoken.
- A critical runtime failure (crash, blank or broken scene, error overlay visible).
- An explicit requirement violated (wrong mode, unwanted narration/music, wrong language, wrong orientation, missing deliverable).
A blocked production is "not approvable" whatever its average.

## Scope
Evaluate the deliverable as what it is: a standalone Summary is not penalized for lacking an Exploration; a Library entry is judged as a Library entry. Report separately: **technical readiness**, **artistic quality**, and **complete-content readiness** (are all required parts of the Flow present and linked?).

## Per-scene findings
For each scene give: observed problems (specific, visible, with frame numbers), severity (blocking / major / minor), and a concrete correction a programmer can act on. "Make it more cinematic" is not actionable; "the subject sits dead-centre with an empty background; add a foreground silhouette and push the camera in over the first 2 s" is.

## Regressions
When evaluating a correction, compare to the previous verified revision scene by scene. If any dimension drops or a new blocking issue appears, recommend keeping the previous version of that scene.

## Independent review (conversation)
In conversation, use `review_production`: a separate reviewer that never sees the authoring conversation scores eleven dimensions (scientific accuracy, conceptual depth, narrative, artistic direction, cinematic execution, interactive experience, technical correctness, accessibility, performance, originality, overall) and marks each **observed** (seen in rendered images), **inferred** (from source or structure) or **unverified**. Report the basis with the score. Use `compareWith` to review reference productions under the same rubric. Scores compare; the evidence and the recommendations matter more. Do not count scenes, experiments or effects as quality, and do not penalise deliberate artistic choices that work.
