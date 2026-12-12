# Interactive Timeline and AI Execution Environment: validation report

Branch `feature/unified-ai-intelligence`, 2026-12-12. Nothing was pushed, merged, deployed or published.
The migration `supabase/migrations/20261214100000_ai_workspace.sql` has **not** been applied to the real database (it needs approval).
Until it is applied, the AI workspace falls back to in-memory storage, and the brief says so.

## Automated checks (final)

| Check | Result |
|---|---|
| `npx vitest run` | 53 files passed, 5 skipped; **569 tests passed**, 12 skipped (opt-in live/Kokoro), 0 failed |
| `npx tsc --noEmit -p .` | clean |
| `npm run build` (+ `build:visual`) | OK |
| Public Journey e2e, `scripts/verify/interactive-timeline-e2e.mjs` (fixture) | 20/20 |
| Studio e2e, `scripts/verify/studio-interactive-e2e.mjs` (fixture) | 11/11 |
| Replay script on known fixture, `scripts/verify/replay-ai-production.mjs` | 28/28 |

## Live benchmarks

All three runs used real NVIDIA models (Ultra as the main model, Super VL for vision, Nano Omni for audio), server-side Kokoro narration and headless
Chromium execution. The database and storage were in memory. A scripted human approved one-click change-permission cards, and nothing else.

### Smaller: "falling together" (run 2, after the fixes from run 1): `build/ai-live/interactive/`

- **Production:** 68 s (target 40–60 s), hybrid.
  - Interaction: 3 variables, 1 checkpoint (no requirement), 2 regions, 1 route.
  - 3 prepared Kokoro narrations, measured at 4.0, 8.0 and 8.0 s on first preparation. Subtitles are synchronised: `analyze_audio` shows the speech spans inside the subtitle spans.
- **Audio perception is real:**
  - `listen_narration` (Nano Omni) heard 3/3 clips with **100 % word accuracy**;
  - `analyze_audio` results were labelled "technical measurements (not listening)";
  - no perception was claimed for failed requests.
- **Loop:**
  - turn 3 executed the production and recorded 4 findings;
  - turn 4 fixed the blocking checkpoint defect, re-executed until all 21 steps passed, then resolved that finding;
  - two findings remain open: a too-dark Earth scene and overlapping Moon labels.
- **Independent review:** 6.8/10. Observed mobile text clipping; it judged from static frames only.
- **Public Journey replay (desktop and mobile): 20/22.** Passing:
  - playback, subtitles and narration;
  - blocking at the checkpoint;
  - smooth return to playback;
  - seek-back reopens the checkpoint;
  - resume after reload;
  - 60 fps, 0 long tasks, 0 errors.

  **Failed (real AI defect):** the Earth region has no control in its scene. The AI had "verified" it with the `set` author shortcut. This is now caught by a code check and a note in `execute_production`.

### Larger: "colours of the sky": `build/ai-live/interactive-large/`

- **Production:** 204 s, 12 scenes.
  - Interaction: 2 checkpoints with 3-way branches into sibling scenes, 9 routes, 1 region, 5 variables.
  - **No narration or subtitles were ever added:** the build turn spent its step budget on interaction and scene code.
- **Turn 3** (restrained "don't change anything yet"): execution found blank frames and no interaction, so findings were recorded. A change attempt was refused by the server, as designed.
- **Turn 4** fixed the interaction and scenes and ended at the step limit.
- **Turn 5** ("independent review"): the review ran. The AI then requested change permission and the **scripted harness approved it**, so the turn edited scenes. Authorization behaved as designed, but the AI should not have proposed edits in a review turn.
- **Public Journey replay of the turn-4 version: 28/38.** Passing on desktop and mobile:
  - both checkpoints block exactly;
  - early Continue is refused;
  - the first checkpoint is satisfied through the production's own controls, and the branch returns smoothly to playback;
  - seek-back reopens the checkpoint;
  - resume after reload;
  - 60 fps.

  Failed (AI content):
  - no subtitles or narration;
  - the second checkpoint cannot be satisfied, because the AI wrote `ix.set('cloudPrediction', choice)`, the wrong signature (now flagged by a code check);
  - a GLSL shader compile error (console).
- **Replay of the final (post-turn-5) version: the browser tab crashed** (`Target crashed`) after about 12 s, at the region step. **Not investigated: open.**

### Context per main-model call (prompt tokens)

The baseline was about 35k per call.

| Turn type | Measured |
|---|---|
| Discussion | 18–22k |
| Test / review turns | 22–37k |
| Build / refine turns | 35–55k average, max 66k (larger run) |

Tool selection cut tool specs from about 21k to 10–13k tokens. Two further changes:
- old tool-call arguments are compacted;
- images are shown for one step only, which ends the run 2 pattern where half the calls went to the vision model.

Build turns of the larger run are still large: pinned skills take about 10k, and every scene's source passes through the conversation. This target is **not met for build turns**.

## Defects found by live validation and fixed on this branch

1. `set_interaction` and nested arguments sent as JSON text were refused, so no Interactive Timeline could be created.
2. `execute_production` could not observe productions without an interaction.
3. Repeated identical failures were not escalated.
4. The Studio playhead rewound when the author clicked inside the preview.
5. On phones, the player's control strip swallowed taps on the production's own controls.
6. Reload always restarted at 0.
7. A permission card was offered after "don't change anything yet".
8. The step-limit reply was uninformative. The first fix echoed a marker, which is now fixed with a deterministic tool record.
9. Regions without controls, and positional `ix.set`/`ix.submit` calls, went undetected.
10. The skill documentation had wrong interaction field names (`sounds`, `in` conditions, required `viewer`).
11. Images kept the whole turn on the vision model.

## Remaining limitations and unverified items

- The post-turn-5 larger production crashes the public player tab. Unknown whether this is GPU or memory exhaustion from AI scene code, or a platform issue.
- The larger production has no narration. Narration quality was verified only on the smaller one.
- Build turns are long: 10–14 minutes, with the step limit reached in 3 of 10 turns. Context stays above the original 35k target for build turns.
- The independent review judges static frames. It does not pass interaction steps unless the AI provides them.
- The AI still proposes edits in review turns. Cards keep this safe, but it adds noise.
- Workspace persistence in Supabase is untested until the migration is applied.
- Content-safety 503s did not recur in any run, so the media circuit breaker was verified by unit tests only.
- Fixes 8–10 and the image change were added after or during the last live run and are verified by unit tests only.

## Readiness

- **Interactive Timeline (runtime, schema, Studio, public player): ready to merge, with the tab crash investigated first.** All fixture e2e checks pass. Two AI productions exercised it on desktop and mobile.
- **AI Execution Environment: functional but not merge-ready without a decision.** The loop works end to end, including real listening, execution, findings and verified fixes. However, build-turn cost, step-limit exhaustion and review-turn edits are open, and the last fixes have no live re-run.

## Artifacts

`build/` is erased by every `npm run build`. A copy is kept at `D:\TempD\claude\s\006887361796\scratchpad\ai-live-final\`.

| Item | Production document | Narration resources |
|---|---|---|
| Smaller ("Galileo's Insight") | `build/ai-live/interactive/production.json` | `build/ai-live/interactive/resources.json`: 3 Ogg narration assets, base64 with their resource documents |
| Larger ("colours of the sky") | `build/ai-live/interactive-large/production.json` | none (no narration was produced) |

Play one in the real public Journey player (production build, local in-memory catalogue, nothing is published):

    node scripts/verify/replay-ai-production.mjs --dir build/ai-live/interactive

Transcripts: `transcript.md`, `turns.json` and `usage.json` in each folder. Replay screenshots and results are in `replay*/`.
