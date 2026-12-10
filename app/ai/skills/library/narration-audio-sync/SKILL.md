---
name: narration-audio-sync
description: "Writing narration and synchronizing it with scenes, subtitles and music in Wisnip: natural English by default, the 1-second opening, measured versus estimated durations, adjusting scene and clip timing when narration runs long, subtitle cues that match speech, removing dead tails, and repairing narration in existing productions with granular tools. Use for any narration, subtitle, voice, timing or audio-sync task."
compatibility: Wisnip audio architecture (browser Kokoro narration prepared in Studio, Opus storage, procedural score)
metadata:
  version: "1.0.0"
  stages: "storyboard,narration,score,assemble,correct,chat"
  triggers: "narration,voice,voiceover,subtitle,caption,cue,timing,duration,sync,audio,music,score,silence,tail,speech,kokoro"
  depends: "studio-production-schema"
---

# Narration, subtitles and audio synchronization

## Writing narration
- Default language is natural, conversational **English**; subtitles use the same language and match the spoken words exactly (they may be split into cues, never paraphrased).
- Write for the ear: short sentences, concrete nouns, one idea per sentence, no on-screen text read aloud verbatim.
- Natural delivery is ~2.3–2.7 words per second (speed 1.0). Never speed up the voice to fit; change the timing or the words.

## Timing rules for cinematic productions
- The first narration clip starts **≈ 1 s (≈ fps frames) after playback begins**.
- Within later scenes, narration starts 0.2–0.5 s after the scene starts unless a deliberate visual beat comes first.
- A scene ends ≈ 0.4–0.8 s after its narration ends (enough for the idea to land). Tails of 4–5 s of idle visuals are defects unless a deliberate visual climax fills them.
- No silent stretches longer than ~1.5 s without meaningful visual progression.
- Each subtitle cue: 1–2 lines, ≤ 84 characters, 1.0–6.0 s, split at clause boundaries, contiguous within the narration span.

## Measured, not estimated
- Narration audio is prepared in Studio (browser synthesis, stored as Opus with its measured `duration`). Once prepared, use the **measured** duration; estimates (~words / 2.5 s) are for planning only.
- Use `inspect_narration` to read every clip's text, start, length, measured duration (when prepared) and status (`fits`, `overruns`, `long-tail`, `estimated`). Do not re-request whole productions to find narration.
- When narration exceeds its clip: extend the clip and the scene (preferred), retime subtitle cues proportionally to the measured duration, keep animation timing by stretching scene-relative motion only if the code reads `durationInFrames`; otherwise extend the scene's final hold. Shorten text only if the request allows rewording.
- Use `sync_narration_timing` to apply these rules to one scene or the whole production in one granular operation; it reports every change.

## Repair workflow for an existing production
1. `inspect_narration` (production id) — find overruns, long tails, late openings.
2. If clips are unprepared, say so: durations are estimates until narration is prepared in Studio.
3. `sync_narration_timing` with the measured durations; review its change list.
4. Render representative frames around changed boundaries if visuals depend on scene length.
5. Record a checkpoint revision.

## Interactive productions
Include narration, music or sound only when the requirements ask for audio. A self-paced production must not get a fixed narration track by default.

## Music
The score supports the narration (−12 to −18 dB under speech, i.e. clip volume ≈ 0.25–0.35), follows the art direction's key, tempo and intensity per scene, and fades out at the end. Use `fadeOutFrames` ≈ 1 s.
