---
name: journey-authoring
description: "Creating Journeys — long-form cinematic films and series — incrementally across sessions: treatment, series bible, chapters and sequences, screenplay and storyboard, character and environment identities as reusable resources, scientific foundations across the whole work, scene-by-scene production with continuity checks, musical and emotional progression, and keeping creative project memory current so work resumes cleanly. Use for any Journey, film, documentary, series, episode or chapter."
compatibility: Wisnip administration assistant
metadata:
  version: "1.0.0"
  stages: "creative,storyboard,direction"
  triggers: "journey,film,movie,documentary,series,episode,episodes,chapter,chapters,season,screenplay,storyboard,character,characters,world,continuity,trailer"
  depends: "narrative-development,cinematic-storytelling,character-animation"
---

# Journey authoring

A Journey is a film or a series, not a long Flow. It needs narrative, artistic and intellectual continuity over a long time, and it will be made over many sessions.

## Layers of development (each recorded in creative memory)
1. **Treatment** — premise, intellectual through-line (what understanding grows across the whole work), tone, audience, length and form (`movie`, `collection`, `episodic`).
2. **Series bible** — recurring characters (role, silhouette, palette, voice, how they move), places (light, palette, scale, sound), visual motifs and their meanings, the scientific foundations, rules of the world.
3. **Structure** — chapters or episodes, each with its question, its revelation and how it changes the whole; sequences within them.
4. **Screenplay** per chapter — scene headings, action, narration/dialogue, music and silence notes.
5. **Storyboard** per sequence — shots, framing, camera movement, transitions, on-screen text.
6. **Production** scene by scene.
Approve each layer with the human (or as delegated) before relying on it downstream. A change to an approved layer is a superseding proposal; list the chapters and scenes it affects.

## Reusable identity
Characters, environments, materials and motifs that recur should become **resources** (code modules) used by every scene, so they stay consistent and improve everywhere at once. Record resource ids in memory.

## Working incrementally
- At the start of a session: read `get_creative_project` — approved layers, scene progress, open questions, needs-review flags.
- Work on one sequence or scene at a time; render it; compare with the storyboard and the neighbouring scenes (palette, light direction, camera continuity, music key, narration voice).
- Update scene progress and validation results after each step. A later session should be able to continue from memory alone.
- Never regenerate approved, untouched scenes to fix something elsewhere.

## Continuity checks
Before a chapter is called finished: the same character looks and moves the same way; light direction and colour temperature match the location; camera conventions hold; motifs recur with their meaning; the science stated in chapter 5 agrees with chapter 1; music develops rather than restarts.

## Science across the whole
Keep one foundations record for the Journey. Each chapter cites the foundations it uses. When a later chapter refines an earlier simplification, the story should acknowledge it ("Earlier we drew the orbit as a circle; it isn't").
