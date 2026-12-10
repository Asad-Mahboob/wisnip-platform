# Wisnip AI — Intelligence, Reliability and Content Production Refinement: implementation report

Branch `feature/intelligent-admin`, commits `30baa95` … (this report). Nothing was deployed or published.
Builds on `architecture.md` and `implementation.md` in this folder.

## 1. Status at a glance

| Area (spec §) | Status |
|---|---|
| Product knowledge skill (§2) | Done: `wisnip-product-knowledge` skill, always loaded for chat; Ask/Plan/Agent vs. authority in the system prompt |
| Agent Skills (§3) | Done: 15 built-in skills, versioned store, admin page, evaluation with/without |
| Layered verification (§4) | Done: sandbox check + runtime lint + rendered-frame analysis + vision review; scene code limit raised to 400 kB |
| Visual perception (§5) | Done: real frames/contact sheets/mobile/dark/interaction states sent to vision models; vision verified by a structured test image |
| Requirements contract (§6) | Done: persisted, explicit wording wins, compliance checked at the end |
| Creative concepts and Creative Standards (§7, §8) | Done: concept stage; registry with human approval kept apart from AI proposals |
| NVIDIA orchestration (§9) | Done: benchmarks, per-model config, measured routing, streaming + continuation; Kimi root cause found |
| Execution control (§10) | Done: active deadline, pause/resume/extend/redirect/cancel, `incomplete` status, best-revision retention |
| Admin tools and Studio context (§11) | Done: granular Studio tools, repeated-call detection, Studio context with unsaved-edit warnings |
| Narration (§12) | Done: 1 s opening, pause-aware estimates, measured durations, tail trimming, cue retiming |
| Evaluation (§13) | Done: four dimensions with anchors, blocking conditions, "unverified" instead of invented scores |
| Complete Flow (§14) | Done in code: Summary + Exploration child job, Library entries (reuse first), intended links recorded |
| Transparency (§15) | Done: models, tools, timings and budgets shown; chain-of-thought removed from the UI |
| Migration (§16) | Done: `20261210100000_ai_intelligence_refinement.sql` with regression tests |
| Admin audit (§19) | Done (structural audit; see §7) |
| Export system (§20) | Done: still images, ZIP, SVG for vector only, Resource Library, unified panel, MP4 metrics and faster capture |
| Live acceptance scenarios (§17, §21) | **Not completed**: see §6 |

## 2. Retained capabilities

LangGraph pipeline, Supabase persistence over the delegated user session, Studio, the sandbox contract, the single headless-Chromium render path, MP4 export, prerender attachment, autosave and revision handling were kept and extended. Nothing was replaced. No dependencies were added.

## 3. Problems found and root causes

| Problem | Root cause | Fix |
|---|---|---|
| Kimi timeouts | Non-streaming 12k-token generations under a 240 s *total* timeout, no continuation; partial output discarded. Provider also returns 503 "overloaded" under load | Streaming with first-token (120 s) and idle (75 s) watchdogs, no short total cap, partial output kept and continued. Measured: old path failed 2/2, new path succeeded 2/2 (171 s and 202 s, first token 20–30 s, ~25 tok/s) |
| 79-minute job despite a 30-minute budget | Budget was checked only when a model call was charged | Active deadline `AbortSignal` aborts in-flight work; job ends `incomplete` with partial results; live extension |
| Interactive requests came back as narrated timelines | Schema defaults (90 s, Flow, landscape, narration, score) overrode the request | Requirements contract: explicit wording wins; interactive defaults to no narration/music/timeline |
| AI "looked" at frames without seeing them | Render tool returned only text | Tool results carry images (frames or contact sheet + flagged frames) |
| Repeated inspection calls | `get_production` lacked narration text/timing | Included; duplicate-call detection in the registry |
| Narration started late / 4–5 s tails | Estimated durations without pauses; fixed lead | Pause-aware estimates, measured durations from prepared audio, 1 s opening, tail trimming |
| Continuation failure lost work | A failed continuation round fell through to fail-over, discarding minutes of output (seen live: Mistral 400) | Partial result returned; empty rounds stop the loop |
| Chain-of-thought displayed | Job card rendered `reasoning` | Removed |
| Weak vision probe | Solid red image | 64×32 structured test image (two colours + positioned shape) |

## 4. New features (by area)

- **Skills**: `app/ai/skills/*` (catalog, format, store, evaluate), admin page `/admin/ai-skills` (versions, diff against active, approve/reject with note, activate/rollback to built-in, enable/disable, ZIP import/export, 30-day usage, with/without evaluation). The AI can only *propose* versions.
- **Creative Standards**: `app/ai/creative/references.server.ts`, admin page `/admin/creative-standards` (filter, approve/reject with required reason, add a reference whose code is taken from the saved production). AI proposals stay candidates.
- **Benchmarks and routing**: `app/ai/models/benchmark.server.ts` (chat, JSON, tools, code, long output, vision), stored in `ai_model_benchmarks`; routing demotes models measured unreliable (≥6 calls, >50 % failed) and uses pass rate per role as a tie-breaker. `/admin/ai` shows measured reliability and a Benchmark action.
- **Execution**: pause, +15 min, redirect (guidance), resume (incomplete jobs get ≥10 min more), cancel — in the job card and `/admin/ai`.
- **Studio tools**: `get_studio_state`, `get_scene_details`, `inspect_narration`, `sync_narration_timing` (dry run), `update_audio_clip`, `update_subtitle_cue`, `update_layer`, `add_layer`, `remove_layer` (approval), `set_production_settings`, `reorder_scenes`, `list_revisions`, `restore_revision` (checkpoints first).
- **Studio context**: Studio publishes production, scene, mode and unsaved state; the assistant resolves "this scene" and warns before changing a draft with unsaved edits.
- **Export**: `app/export/image-export.server.ts`; Studio **Export** panel with Video (MP4) and Images tabs; AI tool `export_production_images` (Agent mode, saves draft resources).

## 5. Files and migrations

- Migration: `supabase/migrations/20261210100000_ai_intelligence_refinement.sql` — (1) `wisnip_current_admin_role()` EXECUTE for `anon` (public media regression), (2) `paused`/`incomplete` job states, (3) skill versions, state and usage with RLS and audited decision RPCs, (4) Creative Standards with immutable content and audited decisions, (5) model benchmarks and a reliability RPC.
- Main new files: `app/ai/pipeline/{requirements,evaluation,narration-timing}.ts`, `app/ai/tools/{studio-tools,knowledge-tools,narration-measure}.server.ts`, `app/ai/models/benchmark.server.ts`, `app/ai/skills/evaluate.server.ts`, `app/ai/creative/references.server.ts`, `app/ai/studio-context.ts`, `app/export/image-export.server.ts`, `app/lib/diff.ts`, `app/routes/admin/{ai-skills,creative-standards}.tsx`, `app/studio/image-export-panel.tsx`, `app/ai/skills/library/*` (15 skills).
- Tests: `tests/ai-refinement.test.ts`, `tests/export-images.test.ts`, `tests/ai-benchmark-live.test.ts` (opt-in), `tests/ai-live.test.ts` (rewritten, opt-in), additions to `tests/ai-pipeline.test.ts`, `tests/ai-server.test.ts`, `tests/database-migrations.test.ts`.

## 6. Tests, live results and measurements

**Automated suite**: 431 passed, 7 skipped (opt-in live tests), typecheck clean.

**Live renderer (local Chromium/FFmpeg)** — passed: transparent 2× PNG (640×360 with alpha), clean SVG from a vector frame, WebP sequence as ZIP, SVG refused for canvas content; MP4 A/V sync, subtitles and cancellation.

**MP4 performance (1080p, 90 frames, measured twice each)**: capture is ~90 % of frame time. Pipelined encoder writes gave no measurable gain; Chromium's speed-optimized lossless capture did: WebGL 41.6 s → 34.4 s (−17 %, byte-identical MP4), SVG 22.2 s → 20.1 s (−10 %). Encoding itself is ~0.5–0.7 s.

**Live NVIDIA benchmark (run 1, 22.5 min)**:

| Model | chat | json | tools | code | long output | vision |
|---|---|---|---|---|---|---|
| kimi-k3.1-pro | ✗* | ✓ 50 s | ✗ overloaded | ✓ 134 s | ✗ overloaded | ✗ overloaded |
| nemotron-3-ultra-550b | ✓ | ✓ | ✓ | ✓ 70 s | ✗* | no image input |
| laguna-xs-2.1 | ✓ | ✓ | ✓ | ✓ 6.7 s | ✗* | no image input |
| nemotron-3.5-super-vl-120b | ✗* | ✓ | ✓ | ✓ 25 s | ✗* | ✓ 2.6 s |
| nemotron-3.5-lightning-30b | ✗* | ✓ | ✓ | ✓ 42 s | ✗* | no image input |
| minimax-m3.1-flash | ✓ | ✓ | ✓ | ✓ 100 s | ✗* | ✗* |
| mistral-large-4 | ✗* | ✓ 88 s | ✓ | ✗ timeout | ✗ 400 on continuation | ✓ 4.3 s |
| glm-5.3-flash | no response within 120 s on every task |||||
| nemotron-3-nano-omni-30b | ✓ | ✓ | ✓ | ✗ lint (timers) | ✗* | ✗* |

\* Measurement error in run 1, not a model verdict: token caps (200–1 200) were consumed by hidden reasoning (finish `length`, empty content), and the long-output check only counted one definition style. Both were fixed (`7cd6ea3`). The corrected re-run of chat/tools/long output/vision **was stopped by the system for low memory** and has no results.

**Live pipeline scenarios (interactive, narrated, Flow)**: rewritten test ready (`WISNIP_LIVE_AI=1 WISNIP_LIVE_SCENARIOS=… npx vitest run tests/ai-live.test.ts`), using the real renderer and in-memory services (no database writes, nothing published). All three runs **were stopped by the system for low memory** before finishing; there are no live pipeline results for this refinement. No mocked result is presented as live. The pipeline is covered by scripted-model tests (`tests/ai-pipeline.test.ts`), including an interactive production with no audio and a narrated timeline with a 1 s opening.

## 7. Admin panel audit (§19)

Every admin route's loader and action calls an authorization guard (`requireAdmin`, `requireProductionStaff` or `requireAiAccess`), and every action validates the request origin. Non-super-administrators see only Productions in the sidebar; AI pages require `ai.use` on the server; skill and standard decisions require `ai.configure` in the database. Fixed: a garbled "Uploading prerender…" label; the MP4 button became a unified **Export** panel. New pages were typechecked and their actions tested via unit tests, but **not opened in a browser with a signed-in session**.

## 8. Security

No RLS was disabled; no bucket was made public; the only grant is `EXECUTE` on `wisnip_current_admin_role()` to `anon` (returns null for anonymous users; tested). Skill and Creative Standards decisions go through audited RPCs; the AI has no approve/activate/enable tools. Page context is sanitized server-side (UUIDs/ids only, e-mails masked). Exported SVG is stripped of scripts, event handlers, `foreignObject` and external references. Export jobs are owner-scoped and expire after 15 minutes. Chain-of-thought is not displayed.

## 9. Limitations and open items

- Live pipeline scenarios and the corrected benchmark re-run need to be run on a machine with more free memory (run one scenario at a time).
- Flow links require published revisions, so the AI records intended links; an administrator links and publishes.
- SVG export is limited to frames that are a single `<svg>` with no raster content; SVG cannot be stored as an asset resource (not an allowed asset type).
- Edition backgrounds are chosen as a colour in the export panel, not picked from the edition list.
- Narration durations are measured only when prepared audio exists; otherwise the pause-aware estimate is used and labelled as estimated.
- Image export and MP4 export share one worker per server process; a busy worker returns 409.

## 10. Administrator actions

1. Apply migration `20261210100000_ai_intelligence_refinement.sql`.
2. In `/admin/ai`, run **Benchmark** on each enabled model (results feed routing); consider disabling GLM-5.3-flash and lowering Kimi's priority until it stops being overloaded.
3. Review `/admin/ai-skills` (built-in versions are active) and start approving references in `/admin/creative-standards`.
4. Set `WISNIP_EXPORT_CHROMIUM` (and `WISNIP_EXPORT_FFMPEG` for MP4) on the export server.
5. Re-run the live scenarios and the corrected benchmark one at a time, then review drafts in Studio before publishing anything.
