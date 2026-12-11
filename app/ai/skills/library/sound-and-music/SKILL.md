---
name: sound-and-music
description: "Sound design and musical direction for Wisnip productions: what sound adds to understanding, leitmotifs tied to ideas, harmonic and rhythmic development across scenes, mixing music under narration, meaningful silence, procedural score clips in the production schema, and continuity of key, tempo and timbre. Use when directing or writing music, score, sound effects, ambience or silence."
compatibility: Any model
metadata:
  version: "1.0.0"
  stages: "direction,score"
  triggers: "music,score,soundtrack,sound,audio,ambience,ambient,silence,motif,leitmotif,melody,harmony,chord,tempo,mood,rhythm,drone"
  depends: "narration-audio-sync"
---

# Sound and music

## Purpose before notes
Sound should make an idea felt: scale (low, slow, wide for vastness; high, close, dry for the microscopic), tension and release around the central question, and recognition (a motif that returns when the idea returns). If music does none of these, it is decoration — use less of it.

## A musical direction you can build
Decide once and record in the creative direction:
- **Key and mode** with a reason (a modal, unresolved colour for mystery that resolves at the revelation).
- **Tempo and pulse** — often none for contemplative scenes; a pulse when process or time matters.
- **Timbre** — sine and soft triangle pads for clarity under narration; brighter waveforms sparingly for accents.
- **Motifs** — one short figure per central idea; vary it (inversion, register, rhythm) as understanding deepens.
- **Arc** — how density, register and harmony develop scene by scene, and where the music stops.

## Under narration
Keep music out of the speech band while narration plays: low volume (score notes around 0.03–0.08), simple harmony, no melody competing with words. Swell into pauses, recede on speech. Avoid strong rhythmic events on stressed syllables unless deliberate.

## Silence
A cut to near-silence before or at a revelation is one of the strongest tools available. Plan it in the beat sheet with a duration, and make sure something meaningful happens on screen during it. Dead time is silence with nothing to look at; meaningful silence is not.

## In the production
Scores are audio clips with a code source holding note events (start time, frequency, duration, waveform, volume, pan, envelope). Keep one key and tuning across scenes unless a modulation is a story beat; align attacks to scene boundaries and narration pauses; fade tails so scene cuts never click. Use `set_scene_score` for a scene and keep continuity with neighbours.

## Explorations
Usually no music. Use small, informative sounds only where they carry information (a click per measurement, pitch following a quantity) and never autoplay loud audio.
