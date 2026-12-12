---
name: interactive-timeline
description: "Designing, building and verifying Interactive Timelines (production mode hybrid): cinematic, narrated playback in which the learner acts continuously while it plays, and at blocking checkpoints where the clock waits, with conditional branches and shared state carried across scenes. Covers when to use one, the canonical `interaction` JSON, the @wisnip/interaction sandbox API, narration and audio rules, and the execute-observe-refine verification loop."
compatibility: Wisnip Visual Runtime hybrid mode (timeline playback + @wisnip/interaction bridge), execute_production, set_interaction
metadata:
  version: "1.0.0"
  stages: "requirements,storyboard,program,correct,flow"
  triggers: "interactive timeline,hybrid,checkpoint,branch,branching,learner decides,learner chooses,prediction,predict,pause until,while it plays,interactive film,interactive video,interaction state,consequence"
  depends: "studio-production-schema,interactive-simulation,narration-audio-sync"
---

# Interactive Timelines

An Interactive Timeline is a film the learner takes part in. It plays like a cinematic production, with real narration, subtitles and
animation. The learner can act while it plays, and at chosen moments the film waits for them. What they do changes what happens next
and is remembered in later scenes. Internally the mode is `hybrid`; the product calls it **Interactive Timeline**.

## When it is the right form (and when it is not)
Use one when the learner's own action **is** the explanation. Examples:
- they set a parameter and then watch its consequence play out;
- they commit to a prediction before the reveal;
- they steer a process and the film follows the path they chose.

A good checkpoint changes understanding:
- **Predict, then reveal:** "Where will the ball land?" The learner places a marker; the film shows the real trajectory against their mark.
- **Set up the experiment:** choose the gravity, the mass or the angle; then the cinematic sequence plays it out with those values.
- **Act inside the system:** drag the Moon's orbit while the narration explains tidal locking; the narration continues while they do.
- **Choose a path:** decide which hypothesis to test first. The branch shows the consequence; a later scene compares what happened with what the learner predicted.

Do not:
- add a quiz, a "Click to continue", or a button wall to a film;
- block where nothing meaningful is asked; every checkpoint is a pause in someone's learning, so it needs a real reason;
- branch when the branches would teach the same thing;
- use an Interactive Timeline when pure exploration is wanted (use `interactive`) or when no learner action matters (use `timeline`).

## Structure (canonical production JSON: `production.interaction`)
Author it with `set_interaction`, which validates it and reports reachability. The full schema is in the studio-production-schema skill. The building blocks:
- **variables:** typed shared state (`number` with min/max/step, `boolean`, `choice` with options, `text`). Every variable has a `default`.
  `viewer: true` lets production code write it from learner actions; derived results (for example `regime`) stay `viewer: false` and are set by outcomes.
- **checkpoints:** `{ id, label, sceneId, frame, prompt, require?, requireMessage?, outcomes[], skippable? }`.
  Playback stops exactly at `frame` (scene-local), and narration and timeline audio stop.
  `require` is a condition that must hold before Continue is accepted. Outcomes are evaluated in order, and the first whose `when` holds is chosen.
  The chosen outcome can `set` state and `goto` a later scene. Jumps are **forward-only**, so there are no loops.
- **regions:** continuous interaction while playing: `{ sceneId, startFrame, durationInFrames, keys[], hint }`. During the region, production code
  may write the listed viewer variables while the film keeps playing.
- **routes:** `{ sceneId, when }`. The scene plays only when the condition holds; otherwise it is skipped. This is how branches are written:
  sibling scenes, each with a route on the state an outcome set.
- **sounds:** interaction-only effects and ambience. They reference audio clips with `properties.interactionOnly: true`; these clips are excluded from
  the timeline mix and can play while a checkpoint waits.
- **Conditions:** `{key, op: eq|ne|gt|gte|lt|lte, value}`, `{key, op: "in", value: [...]}`, `{all:[...]}`, `{any:[...]}`, `{not: c}`, `{completed: id}`,
  `{checkpoint: id, outcome: id}`.

Pattern for a branch: checkpoint outcomes `set` a choice variable. Two sibling scenes follow, each with a `route` on that variable, then a shared scene.
State carried across scenes (the learner's value, their prediction, the outcome) is read in later scenes to compare and conclude.

## Production code (`@wisnip/interaction`)
```jsx
import { useInteraction } from "@wisnip/interaction";
export default function Experiment({ frame, fps, width, height }) {
  const ix = useInteraction();          // re-renders when state, checkpoint or region changes
  const g = Number(ix.state.g ?? 9.8);  // shared state (read everywhere, in every scene)
  // ix.checkpoint: the waiting checkpoint {id, label, prompt, ready} or null; ix.region: the active region or null
  // ix.canSet("g"): whether a viewer write is allowed now (a region listing g, or a waiting checkpoint)
  // ix.set({ g: 20 }) and ix.submit() / ix.submit({ values: {...} }) (never positional strings) return promises of { ok, error? }; ix.playSound(id) plays an interaction sound
  ...
}
```
- Writes are validated by the host. Out-of-range values, unknown keys, keys outside the active region or checkpoint, and writes when nothing is
  waiting are all rejected. Requests are rate-limited. Production code has no other host access.
- **While a checkpoint waits, the clock is paused, but your scene still runs.** `frame` does not advance, so animate the learner's experiment
  with a `requestAnimationFrame` loop inside an effect (with cleanup), driven by the rAF timestamp and never by `Date.now()`. When the film resumes,
  return to frame-driven animation.
- Render controls as real elements (`<input type="range">`, `<button>`) with ≥ 44 px targets, keyboard support and visible labels.
  Enable them only when `ix.canSet(key)` is true, so the learner can see when acting is possible.
- The player shows a checkpoint card with the prompt and an accessible Continue button that applies the same validated completion. Do not
  duplicate it with your own Continue button. Put your controls where the card does not cover them: the card sits at the top right
  (a slim bar along the top on phones), and the player's controls fade while a checkpoint waits.
- Every scene must look right with **default** state and when entered directly (seek, restore, branch), because viewers can arrive by any path.

## Narration, audio and pacing
- Narration must **end before** a checkpoint frame. Clips that span a checkpoint are cut, and `set_interaction` warns about it. Put the
  checkpoint's spoken prompt just before the checkpoint, and resume narration in the first clip after it.
- Pace with **measured** narration (`prepare_narration` returns real durations), never estimates. Subtitles follow the measured speech.
- Ambience or effects while waiting: use an interaction-only clip plus `interaction.sounds` (each sound is `{id, audioElementId}`; set the checkpoint's `ambience` to the sound id). Keep it
  quiet (≥ 10 dB under narration level) and never use it as a substitute for narration.

## Behaviour you can rely on (and must test)
- Forward seeking stops at the first incomplete checkpoint on the learner's path. Seeking back before a checkpoint reopens it and restores
  the state the learner had when they first reached it. Restart resets everything.
- Viewer sessions (state, completed checkpoints, branches) persist per viewer and revision, so a resumed viewer is not sent back.
- Studio previews in the **author** policy: scrub anywhere, every scene visible, no blocking. Switch to "Test as viewer" to experience it.
  The canonical policy (default path, no blocking) is used for deterministic renders.

## Verification loop (required before claiming it works)
1. `set_interaction`: fix every error, and every reachability warning that is not intended.
2. `prepare_narration`, then pace scenes and subtitles to the measured durations; `analyze_audio` checks cut-offs, subtitle offsets and balance.
   `listen_narration` checks intelligibility, if an audio-capable model is available.
3. `execute_production` with a viewer script. Example:
   - `advance` to the region; `fill` the slider; `expect` the state;
   - `advance` to the checkpoint; `expect {blocked: true, checkpoint}`;
   - `complete` (expect the requirement message);
   - act with `click`/`fill`; `complete`; `advance`; `expect {sceneId}` for the branch;
   - `capture` at the key moments; `seek` into a skipped branch and `expect` the redirect;
   - run it once more for the other branch.
   Test viewer actions only through the production's own controls (`click`/`fill`/`press`). The `set` step is an author shortcut:
   it shows what the timeline does with a state, never that a viewer can reach it. Every region needs a visible control in its scene
   that writes its keys; a region without one is a defect (the code check reports it).
4. Look at the captures. Report only what you saw, and say so when images could not be inspected.
5. Record weaknesses with `record_finding`, refine, re-execute, and `resolve_finding` only after re-verification.
