# Wisnip AI: execution reliability, artistic intelligence and production quality

Branch `feature/intelligent-admin`, commits `fe63faf` to `2e3161a` (after `e28f7f1`). Nothing was deployed or published. Every test production was made with in-memory persistence. No database migrations were added.

## 1. Status at a glance

| Capability | Implemented | Tested (unit) | Live-demonstrated | Result |
|---|---|---|---|---|
| Single-frame requests become a 1-frame still: no research, audio, Library or timeline | yes | yes | yes, scenario B ×2 | The contract was correct in both live runs |
| Purpose (educational, artistic, entertainment) and mandatory vs delegated requirements | yes | yes | yes, B and E | B became artistic; E became entertainment and non-factual |
| Black, empty and shader-failed frames are blocking | yes | yes | yes | Failed drafts were reported as `blocked`, never as complete |
| Runtime probe (draw calls, canvases, shader logs) and frame diagnosis | yes | yes, live renderer | yes | Distinguishes not-drawn, drawn-invisible, shader-failed and visible |
| Evidence-driven correction, with redesign when the same failure repeats | yes | yes | partly | B run 2's correction made the scene render (see §3) |
| Agent never answers "(no response)"; retries announce-only replies | yes | yes, scripted models | **no** (scenario F not run) | |
| Complete source access: paged read, outline, search, hash-checked patch with checkpoint, diff | yes | partly | **no** | |
| Skills ZIP export (`atob` error), SKILL.md and files viewer | yes | typecheck only | **no**: needs a signed-in browser | |
| Readable model table | yes | typecheck only | **no**: needs a signed-in browser | |
| Single-frame export: PNG 2×, JPEG, WebP | yes | yes, live renderer | yes | 1920×1080 verified |
| One crashing scene no longer hides the rest from capture | yes | yes, live renderer | not yet in a full pipeline run | |
| Lint for nonexistent three.js classes and methods, and string `style` props | yes | yes | caught the failures of B and E retrospectively | |

## 2. Root causes found

### Lunar Nocturne
I inferred these from the code and reproduced them in scenario B. I have not inspected the production itself (see §8).

1. **A single frame became 10 seconds.** `requirementsSchema.targetSeconds` had a minimum of 10 and defaulted to 90 s for anything non-interactive. There was no frame count and no purpose.
2. **Unnecessary research and objectives.** The graph ran research, verify and objectives unconditionally, and every prompt framed the work as a lesson.
3. **Black frames passed validation.** Only `blank` frames were blocking; `dark` and `near-empty` frames were not.
4. **The Agent misdiagnosed the problem.** Tool results were cut at 12k characters with no marker, so the model reasoned about code it had not seen. There was no paged source access.
5. **The Agent promised a repair, then said "(no response)".**
   - A reply that announced an action without calling a tool ended the turn.
   - An empty reply was stored as "(no response)".
   - Tool evidence from earlier turns was dropped from history.
   - `maxTokens` was 6000, which reasoning models used up before answering.

### Found in this round's live runs
6. **React error #62 (B, run 1).** The model wrote `style="opacity:0.15"`. The minified error number gave the correction model nothing to act on.
7. **Hallucinated `THREE.PointsBasicMaterial` (B, run 2).**
8. **The best-revision choice preferred a crashing revision (B, run 2).** It counted reviewer complaints the same as crashes. Iteration 2 rendered, but iteration 1, which crashed, was restored because it had fewer listed issues.
9. **One broken scene hid the rest (E).**
   - The export page's runtime stays in an error state after a scene throws. Every later frame then failed.
   - The reviewer saw scene 1 of 5 only.
   - The correction pass rewrote four scenes without seeing them.
10. **Hallucinated `shape.close()` (E).**
11. **The Skills ZIP export failed with "atob … not correctly encoded".**
    - The page sent a JSON POST to its own UI route, and React Router answers that with HTML.
    - The client turned it into `{}` and called `atob(undefined)`.
    - Compare and evaluation results were lost the same way, and Creative Standards had the same defect.

## 3. Live acceptance results
Real NVIDIA models and the real export Chromium ran with the job runner and in-memory stores. One scenario ran at a time with memory monitoring.

| Run | Minutes | Model calls | Result | Notes |
|---|---|---|---|---|
| B: single-frame Moon, run 1 | 26.1 | 11 | blocked | The contract was correct: 1 frame, artistic, research and verify skipped, no audio. React #62 crash. Corrections took 875 s, with Laguna taking 381 s and 493 s per revision. |
| B: run 2 (after the #62 fix) | 12.5 | 11 | blocked | A `PointsBasicMaterial` crash. Correction 2 rendered a frame, but iteration 1 was restored (defect 8). The rendered frame is visible but poor: flat stacked rectangles, Moon barely visible. The reviewer scored it 3/10 on every dimension. |
| E: cinematic paper boat, 20 s, 5 scenes | 28.6 | 25 | blocked | The contract was correct: entertainment, non-factual, no audio. `shape.close()` crash in scene 2. Only scene 1 was ever captured (defect 9). |

**Honest summary.** The pipeline now refuses to call broken work complete. That is the main reliability gain. It has **not yet produced a good still or film in a live run**:
- Each run hit a new class of model API hallucination.
- Each of those is now caught before rendering, by the lint, or recovered from, by capture isolation.
- B and E have not been re-run with all of the fixes; that is the next step.
- C (interactive), D (Flow), F (Agent), G (failure recovery) and A (Lunar repair) were **not run** in this round.

**Stage timings.**
- In B run 2, planning took about 5.5 min: requirements 26 s, objectives 27 s, concepts 92 s, storyboard 118 s and direction 63 s, all on Nemotron Ultra.
- Code generation took 152 s on Laguna and evaluation 32–37 s on Super VL.
- With these models, a still would take about 10 minutes without corrections. A Flow is not yet feasible within 30 minutes; see §5.

**Memory** (7.8 GB machine, monitored every 5 s):
- Minimum free memory was 656 MB in B and 575 MB in E.
- Peak render Chromium was 844 MB in B and 1,505 MB in E (5 scenes).
- No processes were killed and no orphaned Chromium processes remained.
- The earlier kills fit concurrent workloads: three scenarios plus a benchmark alongside a browser and VS Code. Single-scenario runs were stable. I did not find a leak.

## 4. Changes by area
- **Agent execution** (`app/ai/graphs/assistant.server.ts`, `app/ai/jobs/assistant-executor.server.ts`, `app/routes/admin/ai-api.ts`):
  - Bounded retries (two) for empty, cut-off and Agent-mode announce-only replies.
  - The model and finish reason are named when a reply is still empty.
  - Tools run are carried into later turns.
  - `maxTokens` is 12k, rising to 16k on a retry.
  - Approval boundaries are unchanged.
- **Tool output**: `forModel` keeps up to 48k characters, with an explicit `OUTPUT_TRUNCATED` marker. Large scene code is omitted, with a pointer to the source tools.
- **Source tools** (`app/ai/tools/source-tools.server.ts`):
  - `read_source`: up to 2000 lines per page, with numbered lines, `hasMore` and `nextStartLine`.
  - `outline_source` and `search_source`.
  - `patch_source`: text or line-range edits with `expectedHash`, sandbox check and runtime lint, a one-time checkpoint revision, and a diff.
  - `diff_source`.
- **Requirements** (`app/ai/pipeline/requirements.ts`):
  - New fields: `purpose`, `factual`, `exactFrames` and `delegated`.
  - Detection of still, illustration, art and story wording.
  - A `frames` compliance check.
- **Pipeline** (`app/ai/pipeline/production-graph.server.ts`):
  - Research and verify are skipped for non-factual work.
  - Objectives become artistic intentions for non-educational work.
  - The storyboard, scene prompt and evaluator prompt are specific to stills.
  - A one-frame production is composed for stills.
  - Diagnosis-led correction, plus redesign on a repeated failure signature.
  - The report states that narration timing is estimated.
- **Evaluation** (`app/ai/pipeline/evaluation.ts`): black, empty, white and shader-failed frames block. Best-revision choice ranks crashes, then evidence, then opinion.
- **Renderer** (`app/export/render.server.ts`, `app/export/frame-diagnosis.ts`, `app/ai/render/frames.server.ts`):
  - A WebGL and canvas probe.
  - Three.js and WebGL warnings are captured; GPU-stall driver noise is ignored.
  - React errors are explained in words and de-duplicated.
  - Scenes are isolated through session reopening.
- **Lint** (`app/ai/tools/scene-code.server.ts`):
  - `THREE.X` must exist.
  - Methods on `new THREE.X` objects must exist.
  - No string `style` props.
- **Skills**:
  - threejs-runtime, production-debugging and cinematic-storytelling are now at 1.1.0, with single-still guidance, a black-frame bad pattern, diagnosis levels, quality levels and a good vs bad repair.
  - A new verified reference, `references/still-moonlit-landscape.jsx`, renders visibly on frame 0 with 13 draw calls. Its first version had mist banding and edge gaps, which I fixed after inspecting the image.
- **Admin UI**:
  - `ai-skills-api` and `creative-standards-api` JSON routes re-export the same authorized actions.
  - A SKILL.md and files viewer.
  - The model table now has wrapped names, role chips, a capability checklist and padded reliability cells.
  - One-frame productions open on image export.

## 5. Model findings (NVIDIA only)
- **Nemotron Ultra** (planning): reliable structured output in every run, but slow: 25–230 s per stage, and one storyboard needed a continuation. It returned correct tool calls in the earlier first-step probe. Its "describing without executing" behaviour matches the announce-only failure, which now gets a retry instead of ending the turn. Multi-step Agent behaviour was **not** re-measured live.
- **Laguna XS** (coding): always returned code, but the code had API hallucinations in 3 of 3 runs. It took 70–490 s per module and was slowest on revisions with long prompts.
- **Super VL** (evaluation): consistent, and it judged honestly. It named the exact faulty API, gave the poor frame a low artistic score, and marked dimensions without frames as unverified.
- No model was permanently excluded.
- **Recommendation:** benchmark the coding role on lint-pass rate as well as compile rate. Try Nemotron Ultra or MiniMax for corrections, since a correction is a smaller, diagnosis-led edit.

## 6. Tests
- **Full suite:** 451 passed, 9 skipped. The skipped tests are live or opt-in.
- **New unit tests** cover:
  - the still and purpose contract;
  - the frames check;
  - a one-frame pipeline run with no research;
  - black-frame correction with redesign;
  - the announce, empty and nudge Agent behaviour;
  - `forModel` truncation and `historyMessages`;
  - `applyEdits` and `outline`;
  - the diagnosis levels;
  - React error explanations;
  - the three lint rules, checked against all skill reference scenes;
  - best-revision ranking;
  - single-frame export planning.
- **Live renderer tests:**
  - the unlit cube is diagnosed as drawn-invisible;
  - the reference still is visible with more than 5 draw calls;
  - a crashing middle scene no longer blocks the scenes after it;
  - a one-frame still exports as 1920×1080 PNG, JPEG and WebP.

## 7. Security
- No RLS changes, no new secrets, no publishing.
- The new API routes re-export existing actions, which still apply `requireAiAccess` and origin validation.
- The anon `EXECUTE` grant (the media-access fix) is recorded in section 1 of migration `20261210100000`.

## 8. Limitations and next steps
1. **Re-run B and E** with all of the fixes, then run C, D, F and G sequentially.
2. **Scenario A (repair Lunar Nocturne `b8aafad7…`)** needs either the production JSON (Studio export) or a signed-in browser. Without a service-role key or browser tools, I cannot read it.
3. **Signed-in browser verification** of the Skills export, viewer, model table and Creative Standards is still outstanding.
4. **Artistic quality is the weakest dimension.** The only rendered live frame was poor even though it was "visible". The skills now teach value design and techniques for stills, but the effect has not been measured. No with/without-skill comparison was run this round.
5. **The 30-minute Flow target is not met** with the current model latencies. Per-task routing of correction, and parallel scene correction (already up to 3 at a time), are the levers.
6. **Narration:** Kokoro runs in the administrator's browser, so the pipeline only scripts narration and estimates its timing, and now says so. Measured syncing remains a Studio step.
