---
name: flow-authoring
description: "Authoring a complete Wisnip Flow end to end: research and verification, objectives, creative development, a cinematic Summary, a complementary Exploration that deepens rather than repeats, the essential Library entries (reused before created), Library links in subtitles and scenes, metadata, catalogue relationships and verification, ending in an unpublished draft for human review. Use for any request to create a Flow, a complete Flow, or a Summary/Exploration pair."
compatibility: Wisnip catalogue (flow drafts with summary/exploration production links) and Unified Studio
metadata:
  version: "1.0.0"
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

## Order of work
Research → verify → objectives → creative concepts → choose → Summary storyboard and Exploration design together (so they complement) → Library concepts (reuse/create) → program → narration and subtitles (Summary only, unless audio is requested for the Exploration) → render and inspect → correct → link → report. Independent work (Summary scenes, Exploration, Library entries) can proceed in parallel.

## Complementarity test
Write one sentence each: "After the Summary the learner knows …" and "After the Exploration the learner can …". If the second restates the first, redesign the Exploration.

## Boundaries
Never publish. Never overwrite an existing Library entry's published content; propose a draft update instead. Avoid duplicate slugs. Keep every generated item unpublished and clearly labelled as AI-generated for review.
