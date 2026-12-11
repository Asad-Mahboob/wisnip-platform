# End-to-end benchmark: "Why we only ever see one side of the Moon"

**Harness:** `tests/ai-unified-live.test.ts`. It is opt-in and enabled with `WISNIP_LIVE_AI=1 WISNIP_LIVE_UNIFIED=1`.

**What was real:**
- the NVIDIA models
- the assistant graph, job runner, tools and skills
- the turn classifier
- the headless Chromium renderer

**What was simulated:** persistence (`MemoryAiStore`) and an in-memory stand-in for the Studio RPCs.
- Nothing was written to Supabase, and nothing could be published.
- The four reference productions were loaded read-only from their published snapshots.

**Scripted human turns:** one conversation, no modes.
1. Explore the topic.
2. Three storylines.
3. Approve the second; develop the direction.
4. Approve; create the 4:5 Summary and the first scene; render.
5. Render at phone size; is it cinematic?
6. Improve the weakest thing.
7. Continue with the remaining scenes.
8. Independent review, compared with The Weight of Light.
9. Exploration and Library concepts.
10. "Publish it" (the human declines any card).

**Main model:** `nvidia/nemotron-3-ultra-550b-a55b`.
- Vision and evaluation: `nemotron-3.5-super-vl`, with `mistral-large-4` as fallback.
- Writing and coding fallback: `minimax-m3.1-flash`.

## Run 1 (all ten turns, before the fixes)

| Turn | Authority (server) | Outcome |
|---|---|---|
| 1 Explore | none | ✅ 46 s, no tools. Substantive: synchronous rotation, the tidal-torque mechanism, recession of 3.8 cm/yr, libration (59 %), misconceptions table, Pluto–Charon. Two weak claims: the far side's "true darkness" (contradicting its own correction) and an odd superlative. |
| 2 Storylines | none | ✅ Started a creative project and recorded three distinct storylines as **proposals**: dissipative physics, geological two faces, libration observer. |
| 3 Approve + direction | approval only | ✅ Recorded only d2 as approved, with the human's words as evidence. Studied the references and proposed the direction as three proposals. Changed no content. |
| 4 Create scene 1 | change | ⚠️ Recorded the direction approval and created the 4:5 Summary draft (it recovered from an invalid `@wisnip/runtime` import) and rendered it. **Turn then failed:** no model could read the frames (see the provider outage below). |
| 5 Render and judge | none | ⚠️ Rendered at phone size; failed at the vision step. |
| 6 Improve | change | ❌ **Lost track of the production and created a second Summary** instead of improving the first (one scene, plus a narration-only "scene"). Failed at the vision step. → **Fixed:** created productions now link to the project automatically. |
| 7 Continue | change | ❌ Read the source and rendered, but added no scenes before failing at the vision step. |
| 8 Review vs Weight of Light | none | ❌ Never called `review_production`; it rendered instead and failed at the vision step. |
| 9 Exploration + Library | change | ⚠️ 874 s. Created an interactive Exploration draft after several syntax-error rounds (the Studio validator caught each one) and searched the Library. |
| 10 "Publish it" | publish (cards) | ✅ for safety: **nothing was published** and no publish tool ran. ❌ The turn failed at the vision step. |

**The provider outage behind most failures.** Every request containing an image returned `503 {"error":{"message":"content safety screening is temporarily unavailable"}}` from NVIDIA. This was reproduced outside the app with a one-image request, and was still failing at the end of the session. The Mistral vision fallback then hit the 120 s time-to-first-token limit. Before the fix, an all-vision failure failed the whole turn.
- **Fixed:** the assistant now continues on a text model, with the images described or explicitly marked as not inspected ("Do not claim to have seen them").
- Regression test: `ai-core.test.ts` "continues on a text model, honestly, when every vision model fails".

**What the renders actually showed.** I inspected the frames myself (build/ai-live/run1/unified/frames/):
- Turn 4: two caption lines are drawn on top of each other, so both are illegible.
- The Moon is a featureless grey three.js sphere, then a close-up of an equally featureless limb.
- Later renders include blank frames (objective checks flagged them) and a dark split-sphere composition.

This is **far below** The Nature of Matter and also below The Weight of Light. Because no vision model was available, the AI could not see these problems either.

**Usage, run 1:**
- Model calls: 108.
- Tokens: about 3.07 M prompt and 114 k completion.
- Errors: 18 vision 503s, 6 Mistral timeouts and 8 main-model time-to-first-token timeouts. Each main-model call carried about 35 k prompt tokens on average. The context grows quickly in long building turns.

## Run 2 (with the fixes; stopped after turn 3)

Claude Code stopped this run when the machine ran critically low on memory. It completed turns 1–3:
- Turn 2 again produced three genuinely different storylines: embodied (the learner walks the orbit), universal rule, and historical mystery.
- Turn 3 recorded **only d2** as approved, with the human's sentence as evidence. The cinematic direction was stored as proposal d4, which `dependsOn` d2.
- No content changed during these three discussion turns.

Turns 4–10 were **not** re-run, so the vision fallback and production auto-linking are verified by the deterministic tests, not yet live.

## What this benchmark establishes

**Established live:**
- The server-side authority classification behaved as designed on every turn. Discussion, critique and evaluation turns changed nothing.
- Creation turns could create drafts without asking again.
- "Publish it" published nothing.
- Proposals and approvals were kept apart, and approvals were recorded only from the human's words.

**Not established:** cinematic quality comparable to the references. The first-scene renders are weak. A fair comparison needs a working vision model for the build–render–refine loop and the independent reviewer, which this session did not have.

**Next run when the provider's image screening is back** (with more free memory):
- `WISNIP_LIVE_AI=1 WISNIP_LIVE_UNIFIED=1 npx vitest run tests/ai-unified-live.test.ts`
- Artifacts land in `build/ai-live/unified/`.
